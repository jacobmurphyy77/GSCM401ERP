import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { requireSandboxKey } from "../_shared/payment-validation.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: object, status = 200) => Response.json(body, { status, headers: cors });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function stripeRequest(secret: string, path: string, body?: URLSearchParams, idempotencyKey?: string) {
  const response = await fetch("https://api.stripe.com/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + secret,
      ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  let result: Record<string, unknown>;
  try { result = await response.json(); } catch { throw new Error("Stripe returned an unreadable response. Retry this order cancellation."); }
  if (!response.ok) {
    console.warn("Stripe order refund request failed", { status: response.status, request_id: response.headers.get("request-id") });
    throw new Error(response.status===429||response.status>=500
      ? "Stripe is temporarily unavailable. The order is on hold; retry the cancellation."
      : "Stripe could not refund this payment. The order is on hold; contact the store manager before continuing.");
  }
  return result;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "POST required" }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return reply({ error: "Order cancellation is not configured." }, 503);
  const authorization = request.headers.get("Authorization") ?? "";
  if (!/^Bearer \S+$/.test(authorization)) return reply({ error: "Sign in with an employee account." }, 401);
  const employee = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: userData, error: userError } = await employee.auth.getUser(authorization.slice(7));
  if (userError || !userData.user) return reply({ error: "Your employee session could not be verified." }, 401);
  const { data: profile } = await admin.from("profiles").select("role").eq("id", userData.user.id).single();
  if (!profile || profile.role === "customer") return reply({ error: "Employee access is required to cancel this order." }, 403);

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return reply({ error: "Choose an order and enter a cancellation reason." }, 400); }
  const orderId = String(body.order_id ?? "");
  const reason = String(body.reason ?? "").trim();
  if (!uuid.test(orderId) || reason.length < 5 || reason.length > 300) return reply({ error: "Choose an order and enter a reason between 5 and 300 characters." }, 400);

  try {
    const stripeSecret = requireSandboxKey(Deno.env.get("STRIPE_SECRET_KEY"));
    const { data: order, error: beginError } = await admin.rpc("begin_paid_order_cancellation", {
      p_order_id: orderId, p_reason: reason, p_employee_id: userData.user.id,
    });
    if (beginError || !order) return reply({ error: beginError?.message ?? "Cancellation could not be started." }, 409);
    if (order.already_refunded) return reply({ cancelled: true, already_refunded: true, order_number: order.order_number, refund_amount: order.refund_amount });
    const cents = Number(order.refund_amount_cents);
    const paymentIntentId = String(order.stripe_payment_intent_id ?? "");
    if (!Number.isSafeInteger(cents) || cents <= 0 || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId)) {
      return reply({ error: "This order does not have a valid refundable Stripe payment. It remains on hold for review." }, 409);
    }

    const payment = await stripeRequest(stripeSecret, "payment_intents/" + paymentIntentId + "?expand[]=latest_charge");
    const charge = payment.latest_charge && typeof payment.latest_charge === "object" ? payment.latest_charge as Record<string, unknown> : null;
    if (payment.livemode !== false || payment.status !== "succeeded" || payment.currency !== "usd" || Number(payment.amount_received) !== cents || !charge || charge.livemode !== false) {
      return reply({ error: "Stripe payment details do not match this demo order. The order is on hold for review." }, 409);
    }
    const amountRefunded = Number(charge.amount_refunded ?? 0);
    if (!Number.isSafeInteger(amountRefunded) || amountRefunded < 0 || amountRefunded > cents) {
      return reply({ error: "Stripe refund history could not be verified. The order is on hold for review." }, 409);
    }

    let refundId = "";
    if (amountRefunded === cents) {
      const refunds = await stripeRequest(stripeSecret, "charges/" + String(charge.id) + "/refunds?limit=100");
      const data = Array.isArray(refunds.data) ? refunds.data as Record<string, unknown>[] : [];
      const completed = data.filter(row => row.status === "succeeded" && row.livemode === false);
      const paidBack = completed.reduce((sum,row)=>sum+Number(row.amount??0),0);
      if (paidBack !== cents || !completed.length) return reply({ error: "Stripe shows a refund that needs manual review. The order is on hold." }, 409);
      refundId = String(completed[completed.length-1].id ?? "");
    } else {
      const amountRemaining = cents - amountRefunded;
      const refund = await stripeRequest(stripeSecret, "refunds", new URLSearchParams({
        payment_intent: paymentIntentId, amount: String(amountRemaining), reason: "requested_by_customer",
        "metadata[order_id]": orderId, "metadata[order_number]": String(order.order_number),
      }), "order-cancel-" + orderId);
      if (refund.livemode !== false || refund.payment_intent !== paymentIntentId || Number(refund.amount) !== amountRemaining) {
        return reply({ error: "Stripe did not confirm the expected refund. The order is on hold; retry cancellation." }, 409);
      }
      if (refund.status !== "succeeded") {
        return reply({ pending: true, message: "Stripe is still processing the refund. The order is on hold until it completes." });
      }
      refundId = String(refund.id ?? "");
    }
    if (!/^re_[A-Za-z0-9]+$/.test(refundId)) return reply({ error: "Stripe refund confirmation is incomplete. Retry cancellation from the order journey." }, 409);

    const { data: completed, error: finishError } = await admin.rpc("complete_paid_order_cancellation", {
      p_order_id: orderId, p_refund_id: refundId, p_refund_amount_cents: cents,
    });
    if (finishError || !completed?.cancelled) {
      console.error("Order refund succeeded; ERP cancellation needs retry", { orderId, request_id: null });
      return reply({ error: "Stripe refunded the demo payment, but the ERP update needs a retry. Click Retry cancellation in the order journey; it will not create another refund." }, 500);
    }
    return reply({ cancelled: true, already_refunded: completed.already_refunded === true, order_number: completed.order_number, refund_amount: completed.refund_amount, refund_id: refundId });
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Cancellation could not be confirmed. The order remains on hold for review." }, 502);
  }
});
