import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: object, status = 200) => Response.json(body, { status, headers: cors });
const money = (value: unknown) => `$${Number(value ?? 0).toFixed(2)}`;
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return reply({ error: "POST required" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("ORDERS_FROM_EMAIL");
  if (!url || !anonKey || !serviceKey) return reply({ error: "Receipt delivery is not configured." }, 503);

  const authorization = request.headers.get("Authorization") ?? "";
  if (!/^Bearer \S+$/.test(authorization)) return reply({ error: "Sign in with an employee account." }, 401);
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const employee = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: userData, error: userError } = await employee.auth.getUser(authorization.slice(7));
  if (userError || !userData.user) return reply({ error: "Your employee session could not be verified." }, 401);
  const { data: profile } = await admin.from("profiles").select("role").eq("id", userData.user.id).single();
  if (!profile || profile.role === "customer") return reply({ error: "Employee access is required to send receipts." }, 403);

  let orderId = "";
  try { orderId = String((await request.json())?.order_id ?? ""); } catch { return reply({ error: "Choose an order to send." }, 400); }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) return reply({ error: "Choose a valid order." }, 400);

  const { data: order, error: orderError } = await admin.from("sales_orders")
    .select("id,order_number,payment_status,subtotal,discount_amount,tax_amount,total,customers(name,email),locations(name,city),sales_order_lines(quantity,unit_price,items(name,sku))")
    .eq("id", orderId).single();
  if (orderError || !order) return reply({ error: "The selected order could not be loaded." }, 404);
  if (order.payment_status !== "paid") return reply({ error: "A receipt can be sent after payment is received." }, 409);

  const customer = (Array.isArray(order.customers) ? order.customers[0] : order.customers) as { name?: string; email?: string } | null;
  const location = (Array.isArray(order.locations) ? order.locations[0] : order.locations) as { name?: string; city?: string } | null;
  const recipient = customer?.email?.trim();
  if (!recipient) return reply({ error: "This order does not have a customer email address." }, 409);
  const lines = (order.sales_order_lines ?? []) as unknown as { quantity: number; unit_price: number | string; items: { name?: string; sku?: string } | { name?: string; sku?: string }[] | null }[];
  const normalized = lines.map(line => ({ ...line, item: Array.isArray(line.items) ? line.items[0] : line.items }));

  const { data: outbox, error: outboxError } = await admin.from("email_outbox").insert({ order_id: order.id, recipient, template: "order_receipt", status: "queued" }).select("id").single();
  if (outboxError || !outbox) return reply({ error: "The receipt email could not be queued." }, 500);
  if (!apiKey || !from) {
    await admin.from("email_outbox").update({ status: "failed", error_message: "Resend sender or API key is not configured." }).eq("id", outbox.id);
    return reply({ error: "Receipt email delivery is not configured yet." }, 503);
  }

  const itemText = normalized.map(line => `${line.item?.sku ?? "No SKU"} · ${line.item?.name ?? "Item"} · ${line.quantity} × ${money(line.unit_price)} = ${money(Number(line.unit_price) * line.quantity)}`).join("\n");
  const text = `Hi ${customer?.name ?? "there"},\n\nHere is your receipt for Wasatch Cycle Works order ${order.order_number}.\nPickup location: ${location?.name ?? "Wasatch Cycle Works"}${location?.city ? `, ${location.city}` : ""}\n\n${itemText}\n\nSubtotal: ${money(order.subtotal)}\nDiscount: -${money(order.discount_amount)}\nTax: ${money(order.tax_amount)}\nTotal paid: ${money(order.total)}\n\nThank you,\nWasatch Cycle Works`;
  const rows = normalized.map(line => `<tr><td>${escapeHtml(line.item?.sku ?? "—")}</td><td>${escapeHtml(line.item?.name ?? "Item")}</td><td>${line.quantity}</td><td>${money(line.unit_price)}</td><td>${money(Number(line.unit_price) * line.quantity)}</td></tr>`).join("");
  const html = `<main style="font:14px/1.5 system-ui,sans-serif;color:#26343f;max-width:720px;margin:auto"><h1>Wasatch Cycle Works</h1><h2>Receipt · Order ${escapeHtml(order.order_number)}</h2><p>Hi ${escapeHtml(customer?.name ?? "there")},</p><p>Pickup location: ${escapeHtml(location?.name ?? "Wasatch Cycle Works")}${location?.city ? `, ${escapeHtml(location.city)}` : ""}</p><table style="width:100%;border-collapse:collapse"><thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${rows}</tbody></table><p style="text-align:right">Subtotal: ${money(order.subtotal)}<br>Discount: -${money(order.discount_amount)}<br>Tax: ${money(order.tax_amount)}<br><strong>Total paid: ${money(order.total)}</strong></p></main>`;
  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": `order-receipt-${outbox.id}` },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ from, to: [recipient], subject: `Receipt for order ${order.order_number} · Wasatch Cycle Works`, text, html }),
  });
  if (!emailResponse.ok) {
    const responseText = await emailResponse.text();
    await admin.from("email_outbox").update({ status: "failed", error_message: `Resend returned ${emailResponse.status}: ${responseText.slice(0, 400)}` }).eq("id", outbox.id);
    return reply({ error: "The email provider could not deliver this receipt. Please try again." }, 502);
  }
  const providerResult = await emailResponse.json();
  await admin.from("email_outbox").update({ status: "sent", provider_message_id: providerResult.id, error_message: null }).eq("id", outbox.id);
  return reply({ sent: true, recipient, message: `Receipt sent to ${recipient}.` });
});
