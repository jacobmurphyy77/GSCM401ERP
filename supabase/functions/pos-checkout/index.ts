import { confirmPayment, corsHeaders, customerContext, json, stripeRequest } from "../_shared/checkout.ts";
import { posSessionParameters } from "../_shared/pos-payment.ts";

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
    const employeeUrl = `${app.href.replace(/\/$/, "")}/employee/`;

    if (body.action === "create") {
      if (!/^[0-9a-f-]{36}$/i.test(body.request_id ?? "") || !Array.isArray(body.lines) || body.lines.length > 100) return json({ error: "Provide a valid POS checkout request." }, 400);
      const { data: order, error } = await customer.rpc("prepare_pos_checkout", {
        p_request_id: body.request_id, p_location_id: body.location_id, p_customer_id: body.customer_id || null,
        p_lines: body.lines, p_discount_code: body.discount_code || null,
      });
      if (error) return json({ error: error.message, reset_request: error.message.includes("checkout was cancelled") }, 400);
      const { data: saved, error: readError } = await customer.from("sales_orders").select("stripe_checkout_session_id")
        .eq("id", order.order_id).eq("created_by", user.id).eq("checkout_channel", "pos").single();
      if (readError || !saved) return json({ error: "Could not recover the POS order. Retry the same payment." }, 502);
      const session = saved.stripe_checkout_session_id
        ? await stripeRequest(stripeSecret, `checkout/sessions/${saved.stripe_checkout_session_id}`)
        : await stripeRequest(stripeSecret, "checkout/sessions", posSessionParameters(order, employeeUrl), `wcw-pos-${order.order_id}`);
      if (!saved.stripe_checkout_session_id) {
        const linked = await admin.rpc("set_checkout_session", { p_order_id: order.order_id, p_session_id: session.id });
        if (linked.error || !linked.data) return json({ error: "Payment linking needs a retry. Resume this sale instead of starting another." }, 502);
      }
      if (session.status === "expired") {
        const cancelled = await admin.rpc("cancel_unpaid_order", { p_order_id: order.order_id });
        if (cancelled.error) throw new Error("Expired checkout needs review before starting another payment.");
        return json({ error: "This checkout expired. Start a new payment.", reset_request: true }, 409);
      }
      if (session.status === "complete") {
        await confirmPayment(admin, session);
        return json({ url: `${employeeUrl}?pos_checkout=success&session_id=${session.id}`, order_id: order.order_id });
      }
      if (session.status !== "open" || !session.url) throw new Error("Stripe did not return an open checkout. Retry this payment.");
      return json({ url: session.url, order_id: order.order_id, session_id: session.id });
    }

    if (!["verify", "cancel"].includes(body.action) || !/^cs_test_[a-zA-Z0-9]+$/.test(body.session_id ?? "")) return json({ error: "Provide a sandbox POS session." }, 400);
    const { data: order } = await customer.from("sales_orders").select("id,order_number,total,payment_status,checkout_request_id")
      .eq("stripe_checkout_session_id", body.session_id).eq("created_by", user.id).eq("checkout_channel", "pos").single();
    if (!order) return json({ error: "POS checkout does not belong to this employee." }, 403);
    let session = await stripeRequest(stripeSecret, `checkout/sessions/${body.session_id}`);
    if (session.metadata?.order_id !== order.id) return json({ error: "Checkout reference does not match." }, 409);
    if (body.action === "cancel" && session.status === "open") session = await stripeRequest(stripeSecret, `checkout/sessions/${session.id}/expire`, new URLSearchParams());
    if (session.status === "complete" && session.payment_status === "paid") {
      await confirmPayment(admin, session);
      return json({ paid: true, order_id: order.id, order_number: order.order_number, total: order.total, request_id: order.checkout_request_id });
    }
    if (session.status === "expired") {
      const cancelled = await admin.rpc("cancel_unpaid_order", { p_order_id: order.id });
      if (cancelled.error) throw new Error("Checkout expired; its stock hold needs review.");
      return json({ cancelled: true, order_id: order.id, request_id: order.checkout_request_id });
    }
    return json({ paid: false, order_id: order.id, status: session.status });
  } catch (error) { return json({ error: error instanceof Error ? error.message : "POS payment could not finish. Resume the saved checkout." }, 400); }
});
