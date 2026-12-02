import Stripe from "https://esm.sh/stripe@16.12.0?target=deno";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { validatePaidSession, requireSandboxKey } from "../_shared/payment-validation.ts";
import { deliverOrderConfirmation } from "../_shared/order-confirmation.ts";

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
  const orderId = session.metadata?.order_id;
  if (!orderId || session.payment_status !== "paid") return new Response("Checkout is not paid", { status: 400 });

  let payment;
  try { payment = validatePaidSession(session); }
  catch { return new Response("Invalid sandbox payment", { status: 400 }); }
  const { error: paymentError } = await admin.rpc("confirm_test_checkout", payment);
  if (paymentError) return new Response("Could not confirm the paid order", { status: 500 });

  try { await deliverOrderConfirmation(admin, orderId); }
  catch { return new Response("Payment confirmed; email delivery will be retried", { status: 500 }); }
  return new Response("ok", { status: 200 });
});
