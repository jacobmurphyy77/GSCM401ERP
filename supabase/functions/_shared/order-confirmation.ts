import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

type Relation<T> = T | T[] | null;
type OrderLine = { quantity: number; unit_price: number | string; items: Relation<{ name?: string; sku?: string }> };
export type OrderConfirmationRecord = {
  order_number: number | string; payment_status: string; subtotal: number | string;
  discount_amount: number | string; tax_amount: number | string; total: number | string;
  paid_at?: string | null; estimated_available_at?: string | null;
  customers: Relation<{ name?: string; email?: string }>;
  locations: Relation<{ name?: string; city?: string }>;
  sales_order_lines: OrderLine[];
};

const one = <T>(value: Relation<T>): T | null => Array.isArray(value) ? value[0] ?? null : value;
const money = (value: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value ?? 0));
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const displayDate = (value: string | null | undefined, includeTime = false) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return includeTime
    ? date.toLocaleString("en-US", { timeZone: "America/Denver", dateStyle: "medium", timeStyle: "short" })
    : date.toLocaleDateString("en-US", { timeZone: "America/Denver", dateStyle: "medium" });
};

export function composeOrderConfirmation(order: OrderConfirmationRecord) {
  const customer = one(order.customers);
  const location = one(order.locations);
  const lines = (order.sales_order_lines ?? []).map(line => ({ ...line, item: one(line.items) }));
  const pickup = `${location?.name ?? "Wasatch Cycle Works"}${location?.city ? `, ${location.city}` : ""}`;
  const availability = order.estimated_available_at ? `Estimated availability: ${displayDate(order.estimated_available_at)}.` : "Your items are reserved for pickup at the selected store.";
  const itemText = lines.map(line => `${line.item?.sku ?? "No SKU"} · ${line.item?.name ?? "Item"} · ${line.quantity} × ${money(line.unit_price)} = ${money(Number(line.unit_price) * line.quantity)}`).join("\n");
  const text = `Hi ${customer?.name ?? "there"},\n\nPayment received—your order ${order.order_number} is confirmed.\nPaid: ${displayDate(order.paid_at, true)}\nPickup location: ${pickup}\n${availability}\n\nDIGITAL RECEIPT\n${itemText}\n\nSubtotal: ${money(order.subtotal)}\nDiscount: -${money(order.discount_amount)}\nTax: ${money(order.tax_amount)}\nTotal paid: ${money(order.total)}\n\nThis order was placed using Stripe sandbox checkout; no real money was charged.\n\nThank you,\nWasatch Cycle Works`;
  const rows = lines.map(line => `<tr><td>${escapeHtml(line.item?.sku ?? "—")}</td><td>${escapeHtml(line.item?.name ?? "Item")}</td><td>${line.quantity}</td><td>${money(line.unit_price)}</td><td>${money(Number(line.unit_price) * line.quantity)}</td></tr>`).join("");
  const html = `<main style="font:14px/1.5 system-ui,sans-serif;color:#26343f;max-width:720px;margin:auto"><header style="border-bottom:3px solid #496d88;padding-bottom:18px"><h1 style="margin:0">Wasatch Cycle Works</h1><p style="margin:6px 0 0">Order confirmation · ${escapeHtml(order.order_number)}</p></header><h2>Thanks for your order, ${escapeHtml(customer?.name ?? "there")}.</h2><p>Your payment was received and order <strong>${escapeHtml(order.order_number)}</strong> is confirmed.</p><p><strong>Paid:</strong> ${escapeHtml(displayDate(order.paid_at, true))}<br><strong>Pickup:</strong> ${escapeHtml(pickup)}<br><strong>Status:</strong> ${escapeHtml(availability)}</p><h2>Digital receipt</h2><table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left">SKU</th><th style="text-align:left">Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${rows}</tbody></table><p style="text-align:right">Subtotal: ${money(order.subtotal)}<br>Discount: -${money(order.discount_amount)}<br>Tax: ${money(order.tax_amount)}<br><strong>Total paid: ${money(order.total)}</strong></p><p style="background:#f1f5f8;padding:12px">This order was placed using Stripe sandbox checkout; no real money was charged.</p><p>Thank you,<br>Wasatch Cycle Works</p></main>`;
  return { subject: `Order ${order.order_number} confirmed · Wasatch Cycle Works`, text, html };
}

export async function deliverOrderConfirmation(admin: SupabaseClient, orderId: string, send: typeof fetch = fetch) {
  const { data: outbox, error: outboxError } = await admin.from("email_outbox").select("id,recipient,status").eq("order_id", orderId).eq("template", "order_confirmation").maybeSingle();
  if (outboxError) throw new Error("Could not load the order confirmation email.");
  if (!outbox) return { sent: false, skipped: true };
  if (outbox.status === "sent") return { sent: true, alreadySent: true };
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDERS_FROM_EMAIL");
  if (!apiKey || !from) {
    await admin.from("email_outbox").update({ status: "failed", error_message: "Resend sender or API key is not configured." }).eq("id", outbox.id);
    throw new Error("Order confirmation email is not configured.");
  }
  const { data: order, error: orderError } = await admin.from("sales_orders")
    .select("order_number,payment_status,subtotal,discount_amount,tax_amount,total,paid_at,estimated_available_at,customers(name,email),locations(name,city),sales_order_lines(quantity,unit_price,items(name,sku))")
    .eq("id", orderId).single();
  if (orderError || !order || order.payment_status !== "paid") throw new Error("A paid order is required for confirmation email delivery.");
  const message = composeOrderConfirmation(order as unknown as OrderConfirmationRecord);
  const response = await send("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `order-confirmation-${outbox.id}` },
    signal: AbortSignal.timeout(15000), body: JSON.stringify({ from, to: [outbox.recipient], ...message }),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 400);
    await admin.from("email_outbox").update({ status: "failed", error_message: `Resend returned ${response.status}: ${detail}` }).eq("id", outbox.id);
    throw new Error("The email provider could not deliver the order confirmation.");
  }
  const provider = await response.json();
  const { error: updateError } = await admin.from("email_outbox").update({ status: "sent", provider_message_id: provider.id, error_message: null }).eq("id", outbox.id);
  if (updateError) throw new Error("Order confirmation was delivered, but its status could not be saved.");
  return { sent: true, alreadySent: false };
}
