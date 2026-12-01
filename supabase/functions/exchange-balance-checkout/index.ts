
const sessionIdPattern = /^cs_test_[A-Za-z0-9]+$/;

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "POST required" }, 405);
  try {
    const { customer, admin, user, stripeSecret } = await customerContext(request);
    const { data: profile } = await customer.from("profiles").select("role").eq("id", user.id).single();
    if (!profile?.role || profile.role === "customer") return json({ error: "Staff access required." }, 403);
    const body = await request.json();
    const app = new URL(Deno.env.get("APP_URL") ?? "");
    if (app.protocol !== "https:" || app.search || app.hash) return json({ error: "Checkout return URL is not configured." }, 503);
    const employeeUrl = new URL(`${app.href.replace(/\/$/, "")}/employee/`);
    const exchangeId = body.exchange_id;
    if (!/^[0-9a-f-]{36}$/i.test(exchangeId ?? "")) return json({ error: "Provide a valid exchange." }, 400);

    if (body.action === "create") {
      let { data: exchange, error } = await admin.from("exchange_records")
        .select("id,original_order_id,replacement_order_id,balance_due,balance_payment_status,stripe_checkout_session_id,balance_checkout_attempt")
        .eq("id", exchangeId).single();
      if (error || !exchange) return json({ error: "Exchange record was not found." }, 404);
      if (exchange.balance_payment_status === "paid") return json({ paid: true, exchange_id: exchange.id });
      if (Number(exchange.balance_due) <= 0 || exchange.balance_payment_status !== "unpaid") {
        return json({ error: "This exchange has no outstanding customer balance." }, 409);
      }

      let existing: any = null;
      if (exchange.stripe_checkout_session_id) {
        existing = await stripeRequest(stripeSecret, `checkout/sessions/${exchange.stripe_checkout_session_id}`);
        if (existing.status === "complete" && existing.payment_status === "paid") {
          const result = await admin.rpc("complete_exchange_balance_payment", {
            p_exchange_id: exchange.id, p_session_id: existing.id,
            p_payment_intent_id: typeof existing.payment_intent === "string" ? existing.payment_intent : existing.payment_intent?.id,
            p_amount_cents: existing.amount_total, p_currency: existing.currency,
          });
          if (result.error || !result.data) throw new Error("Payment was received but could not be verified. Contact a manager.");
          return json({ paid: true, exchange_id: exchange.id });
        }
        if (existing.status === "expired") {
          const cleared = await admin.rpc("clear_expired_exchange_balance_session", { p_exchange_id: exchange.id, p_session_id: existing.id });
          if (cleared.error) throw new Error("Expired checkout could not be cleared. Refresh and retry.");
          const fresh = await admin.from("exchange_records").select("balance_checkout_attempt").eq("id", exchange.id).single();
          if (fresh.error) throw new Error("Could not restart exchange payment.");
          exchange = { ...exchange, stripe_checkout_session_id: null, balance_checkout_attempt: fresh.data.balance_checkout_attempt };
          existing = null;
        }
        if (existing?.status === "open" && existing.url) return json({ url: existing.url, exchange_id: exchange.id });
        if (existing && existing.status !== "expired") throw new Error("Existing Stripe checkout needs review before another payment can start.");
      }

      const cents = Math.round(Number(exchange.balance_due) * 100);
      if (!Number.isSafeInteger(cents) || cents <= 0) return json({ error: "Exchange balance is invalid." }, 409);
      const { data: originalOrder } = await admin.from("sales_orders").select("order_number").eq("id", exchange.original_order_id).maybeSingle();
      const returnUrl = new URL(employeeUrl);
      returnUrl.searchParams.set("exchange_payment", "success");
      returnUrl.searchParams.set("exchange_id", exchange.id);
      const cancelUrl = new URL(employeeUrl);
      cancelUrl.searchParams.set("exchange_payment", "cancelled");
      cancelUrl.searchParams.set("exchange_id", exchange.id);
      const params = new URLSearchParams({
        mode: "payment",
        success_url: returnUrl.href + "&session_id={CHECKOUT_SESSION_ID}",
        cancel_url: cancelUrl.href + "&session_id={CHECKOUT_SESSION_ID}",
        client_reference_id: exchange.id,
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(cents),
        "line_items[0][price_data][product_data][name]": `Exchange balance for order ${originalOrder?.order_number ?? "replacement"}`,
        "metadata[exchange_id]": exchange.id,
        "payment_intent_data[metadata][exchange_id]": exchange.id,
      });
      const session = await stripeRequest(stripeSecret, "checkout/sessions", params, `wcw-exchange-balance-${exchange.id}-${exchange.balance_checkout_attempt}`);
      const linked = await admin.rpc("set_exchange_balance_checkout_session", {
        p_exchange_id: exchange.id, p_session_id: session.id, p_attempt: exchange.balance_checkout_attempt,
      });
      if (linked.error || !linked.data) {
        if (session.status === "open") await stripeRequest(stripeSecret, `checkout/sessions/${session.id}/expire`, new URLSearchParams());
        throw new Error("Payment could not be linked to this exchange. Retry from the exchange record.");
      }
      if (session.status === "complete" && session.payment_status === "paid") {
        const result = await admin.rpc("complete_exchange_balance_payment", {
          p_exchange_id: exchange.id, p_session_id: session.id,
          p_payment_intent_id: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
          p_amount_cents: session.amount_total, p_currency: session.currency,
        });
        if (result.error || !result.data) throw new Error("Payment was received but could not be verified. Contact a manager.");
        return json({ paid: true, exchange_id: exchange.id });
      }
      if (session.status !== "open" || !session.url) throw new Error("Stripe did not return an open checkout.");
      return json({ url: session.url, exchange_id: exchange.id });
    }

    if (!["verify", "cancel"].includes(body.action) || !sessionIdPattern.test(body.session_id ?? "")) {
      return json({ error: "Provide a valid exchange payment session." }, 400);
    }
    const { data: exchange } = await admin.from("exchange_records")
      .select("id,original_order_id,balance_due,balance_payment_status,stripe_checkout_session_id")
      .eq("id", exchangeId).eq("stripe_checkout_session_id", body.session_id).single();
    if (!exchange) return json({ error: "Checkout is not linked to this exchange." }, 403);
    let session = await stripeRequest(stripeSecret, `checkout/sessions/${body.session_id}`);
    if (session.metadata?.exchange_id !== exchange.id || session.client_reference_id !== exchange.id || session.mode !== "payment") {
      return json({ error: "Checkout reference does not match this exchange." }, 409);
    }
    if (body.action === "cancel" && session.status === "open") {
      session = await stripeRequest(stripeSecret, `checkout/sessions/${session.id}/expire`, new URLSearchParams());
    }
    if (session.status === "complete" && session.payment_status === "paid") {
      const result = await admin.rpc("complete_exchange_balance_payment", {
        p_exchange_id: exchange.id, p_session_id: session.id,
        p_payment_intent_id: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id,
        p_amount_cents: session.amount_total, p_currency: session.currency,
      });
      if (result.error || !result.data) throw new Error("Stripe payment could not be verified for this exchange.");
      return json({ paid: true, exchange_id: exchange.id });
    }
    if (session.status === "expired") {
      const cleared = await admin.rpc("clear_expired_exchange_balance_session", { p_exchange_id: exchange.id, p_session_id: session.id });
      if (cleared.error) throw new Error("Cancelled checkout could not be cleared.");
      return json({ paid: false, cancelled: true, exchange_id: exchange.id });
    }
    return json({ paid: false, exchange_id: exchange.id, status: session.status });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Exchange payment failed." }, 400);
  }
});
