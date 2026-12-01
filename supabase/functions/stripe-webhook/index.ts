import Stripe from "https://esm.sh/stripe@16.12.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { validatePaidSession, requireSandboxKey } from "../_shared/payment-validation.ts";

Deno.serve(async (request) => {
  if (request.method !== "POST") return new Response("POST required", { status: 405 });

  const signature = request.headers.get("stripe-signature");
  const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!signature || !stripeSecret || !webhookSecret || !supabaseUrl || !serviceRoleKey) {
    return new Response("Webhook is not configured", { status: 503 });
  }

  try { requireSandboxKey(stripeSecret); }
  catch { return new Response("Stripe sandbox key required", { status: 503 }); }
  const stripe = new Stripe(stripeSecret, { httpClient: Stripe.createFetchHttpClient() });
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      await request.text(),
      signature,
      webhookSecret,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    return new Response("Invalid Stripe signature", { status: 400 });
  }

  if (event.livemode !== false) return new Response("Live payments are not enabled", { status: 400 });
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;
    const exchangeId = session.metadata?.exchange_id;
    if (exchangeId) {
      const { error } = await admin.rpc("clear_expired_exchange_balance_session", { p_exchange_id: exchangeId, p_session_id: session.id });
      if (error) return new Response("Could not clear expired exchange checkout", { status: 500 });
      return new Response("ok", { status: 200 });
    }
    const orderId = session.metadata?.order_id;
    if (orderId) {
      const { data: order, error: orderError } = await admin.from("sales_orders").select("id,stripe_checkout_session_id").eq("id", orderId).maybeSingle();
      if (orderError) return new Response("Could not load expired order", { status: 500 });
      if (!order || (order.stripe_checkout_session_id && order.stripe_checkout_session_id !== session.id)) return new Response("Unlinked session", { status: 200 });
      const { error } = await admin.rpc("cancel_unpaid_order", { p_order_id: orderId });
      if (error) return new Response("Could not release expired order reservation", { status: 500 });
    }
    return new Response("ok", { status: 200 });
  }

  if (event.type !== "checkout.session.completed") return new Response("ok", { status: 200 });
  const session = event.data.object as Stripe.Checkout.Session;
  const exchangeId = session.metadata?.exchange_id;
  if (exchangeId) {
    if (session.payment_status !== "paid" || session.mode !== "payment" || session.client_reference_id !== exchangeId) return new Response("Exchange checkout is not paid or linked", { status: 400 });
    const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
    const { data: completed, error } = await admin.rpc("complete_exchange_balance_payment", {
      p_exchange_id: exchangeId, p_session_id: session.id, p_payment_intent_id: paymentIntent,
      p_amount_cents: session.amount_total, p_currency: session.currency,
    });
    if (error || !completed) return new Response("Could not confirm exchange balance payment", { status: 500 });
    return new Response("ok", { status: 200 });
  }
  const orderId = session.metadata?.order_id;
  if (!orderId || session.payment_status !== "paid") return new Response("Checkout is not paid", { status: 400 });

  let payment;
  try { payment = validatePaidSession(session); }
  catch { return new Response("Invalid sandbox payment", { status: 400 }); }
  const { error: paymentError } = await admin.rpc("confirm_test_checkout", payment);
  if (paymentError) return new Response("Could not confirm the paid order", { status: 500 });

  const { data: outbox, error: outboxError } = await admin.from("email_outbox")
    .select("id,recipient,status,order_id")
    .eq("order_id", orderId)
    .eq("template", "order_confirmation")
    .maybeSingle();
  if (outboxError) return new Response("Could not load order email", { status: 500 });
  if (!outbox || outbox.status === "sent") return new Response("ok", { status: 200 });

  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDERS_FROM_EMAIL");
  if (!apiKey || !from) {
    await admin.from("email_outbox").update({ status: "failed", error_message: "Resend sender or API key is not configured." }).eq("id", outbox.id);
    return new Response("Payment confirmed; email configuration is missing", { status: 200 });
  }

  const { data: order } = await admin.from("sales_orders")
    .select("order_number,total,discount_amount,tax_amount,estimated_available_at,customers(name,email)")
    .eq("id", orderId)
    .single();
  if (!order) return new Response("Payment confirmed; order details unavailable", { status: 200 });

  const customer = order.customers as unknown as { name?: string } | null;
  const availability = order.estimated_available_at
    ? `Some or all items are on backorder. Estimated availability: ${new Date(order.estimated_available_at).toLocaleDateString("en-US", { timeZone: "UTC" })}.`
    : "Your items are reserved for pickup at your selected Wasatch Cycle Works store.";
  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `order-confirmation-${outbox.id}` },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      from,
      to: [outbox.recipient],
      subject: `Order confirmation ${order.order_number} · Wasatch Cycle Works`,
      text: `Hi ${customer?.name ?? "there"},\n\nYour demo payment was received for order ${order.order_number}. No real money was charged.\nOrder total: $${Number(order.total).toFixed(2)}\n${availability}\n\nThank you,\nWasatch Cycle Works`,
    }),
  });
  if (!emailResponse.ok) {
    const responseText = await emailResponse.text();
    await admin.from("email_outbox").update({ status: "failed", error_message: `Resend returned ${emailResponse.status}: ${responseText.slice(0, 400)}` }).eq("id", outbox.id);
    return new Response("Payment confirmed; email delivery will be retried", { status: 500 });
  }

  const providerResult = await emailResponse.json();
  const { error: sentError } = await admin.from("email_outbox").update({ status: "sent", provider_message_id: providerResult.id, error_message: null }).eq("id", outbox.id);
  if (sentError) return new Response("Email status could not be saved", { status: 500 });
  return new Response("ok", { status: 200 });
});
