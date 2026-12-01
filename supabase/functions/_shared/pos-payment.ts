export function posSessionParameters(order: { order_id: string; order_number: string | number; total: string | number; customer_email?: string | null }, employeeUrl: string) {
  const cents = Math.round(Number(order.total) * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error("The stored POS total is invalid.");
  const params = new URLSearchParams({
    mode: "payment", client_reference_id: order.order_id,
    success_url: `${employeeUrl}?pos_checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${employeeUrl}?pos_checkout=cancelled&session_id={CHECKOUT_SESSION_ID}`,
    "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": String(cents),
    "line_items[0][price_data][product_data][name]": `Wasatch POS sale ${order.order_number}`,
    "line_items[0][price_data][product_data][description]": "Stripe sandbox · No real charge. Includes stored discount and sales tax.",
    "line_items[0][quantity]": "1", "metadata[order_id]": order.order_id, "metadata[channel]": "pos",
  });
  if (order.customer_email) params.set("customer_email", order.customer_email);
  return params;
}
