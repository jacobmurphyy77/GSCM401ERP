import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../supabase/functions/_shared/order-confirmation.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { composeOrderConfirmation } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString("base64")}`);

test("automatic order confirmation contains the order, itemized SKU receipt, pickup, and totals", () => {
  const message = composeOrderConfirmation({
    order_number: 418, payment_status: "paid", subtotal: 1200, discount_amount: 120, tax_amount: 78.3, total: 1158.3,
    paid_at: "2026-12-01T18:30:00Z", estimated_available_at: "2026-12-08T18:30:00Z",
    customers: [{ name: "Taylor", email: "taylor@example.test" }], locations: [{ name: "Logan Storefront", city: "Logan" }],
    sales_order_lines: [
      { quantity: 1, unit_price: 999, items: { sku: "BIKE-STREET", name: "Street Bike" } },
      { quantity: 2, unit_price: 100.5, items: { sku: "PART-TIRE-STREET", name: "Street Tire" } },
    ],
  });
  assert.match(message.subject, /418 confirmed/);
  for (const expected of ["BIKE-STREET", "PART-TIRE-STREET", "Logan Storefront, Logan", "$1,158.30", "Dec 8, 2026", "no real money was charged"]) assert.ok(message.text.toLowerCase().includes(expected.toLowerCase()), expected);
  assert.match(message.html, /Digital receipt/);
});

test("confirmation HTML escapes customer and item data", () => {
  const message = composeOrderConfirmation({
    order_number: "<418>", payment_status: "paid", subtotal: 1, discount_amount: 0, tax_amount: 0, total: 1,
    customers: { name: "<script>alert(1)</script>" }, locations: { name: "Store & Shop", city: "Logan" },
    sales_order_lines: [{ quantity: 1, unit_price: 1, items: { sku: "<SKU>", name: "Bike & Bell" } }],
  });
  assert.doesNotMatch(message.html, /<script>alert/);
  assert.match(message.html, /&lt;script&gt;alert/);
  assert.match(message.html, /Bike &amp; Bell/);
  assert.match(message.html, /Store &amp; Shop/);
});
