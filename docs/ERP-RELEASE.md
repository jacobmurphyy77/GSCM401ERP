# Deploy the audited ERP release

The release is prepared in PR #16. The existing live site stays online while backend setup is pending. GitHub hosting deploys frontend files only; it cannot apply Supabase SQL or functions without a Supabase management connection. That connection is unavailable in this chat.

Complete these Supabase setup steps before publishing the frontend. No local server or npm command is needed for the dashboard steps.

## 1. Deploy `pos-checkout`

Open Supabase project `skfmrqrsmnsmoniyuzdq` → Edge Functions. Create or update a function named exactly **`pos-checkout`** using the entire [generated single-file function](../supabase/dashboard-deploy/pos-checkout.ts). Its deployed URL must end in `/functions/v1/pos-checkout`.

Turn off **Verify JWT with legacy secret** for this function. Its handler validates the employee bearer token through Supabase Auth and checks the staff role and order ownership itself. It reuses the existing `STRIPE_SECRET_KEY` and `APP_URL` secrets. Keep the current working customer checkout function `quick-responder` and existing Stripe webhook.

Also deploy **`cancel-paid-order`** from [its generated single-file function](../supabase/dashboard-deploy/cancel-paid-order.ts). Leave **Verify JWT** enabled for this function; its handler also checks the signed-in employee role and verifies the Stripe sandbox payment.

Also deploy or update **`exchange-balance-checkout`** from [the generated single-file function](../supabase/dashboard-deploy/exchange-balance-checkout.ts), with **Verify JWT with legacy secret** turned off. It independently validates the employee token and role, and reuses the existing `STRIPE_SECRET_KEY` and `APP_URL` secrets.

Update the existing **`stripe-webhook`** function with [the generated webhook file](../supabase/dashboard-deploy/stripe-webhook.ts). Keep its current Stripe webhook URL, signing secret, and subscribed events. The updated handler verifies exchange checkout payments and clears abandoned checkout sessions.

## 2. Run the atomic SQL upgrade

Open Supabase SQL Editor, start a new query, and paste the entire [complete ERP upgrade](../supabase/rollout/20261201_erp_upgrade.sql). Run it and wait for **ERP release ready**.

The upgrade requires the already working foundation, retail-parts and Stripe setup, migrations 001–003. It includes the additive upgrades 004–011 together, including both receiving and supplier-history migrations numbered 009, so earlier pending operations updates are covered. After it succeeds, run migrations 202612010012_paid_order_cancellation.sql and 202612010013_exchange_balance_payments.sql from the repository in that order before publishing the new frontend. It commits as one transaction and can be reapplied. Do not reset the project or run the foundation seed again.

Existing products, retail prices, stock quantities and customer records are preserved. The merged supplier-history update adds its generated closed purchase history once, without changing stock or financial entries. The upgrade corrects identifiable generated demo sales that were closed but left unpaid, adds missing all-scrap production losses, and adds the payment, receipt, purchasing and planning functions. It does not rewrite historical real-sale costs that were never recorded accurately. New fulfillment uses actual inventory cost and posts the difference from the provisional cost.

The old immediate POS browser RPC is disabled when this SQL commits. Publish the matching frontend next; an older employee page may show a POS error during that brief deployment window.

## Publish and verify

After both Supabase actions succeed, merge the reviewed release PR into `main` and wait for the GitHub Pages deployment. Refresh the employee page. The POS button should read **Pay with Stripe (test)** and Purchasing should begin with a multiline purchase form.

Live acceptance checks:

1. Create a small PO with quoted unit costs, receive part of it, and verify stock, weighted cost and remaining PO quantities. A failed post must preserve the draft.
2. Release a build from the displayed BOM. Record good units and a scrap reason for the remainder on that specific work order. Transfer finished bikes to the storefront.
3. In POS, start a guest sale using available stock. Before payment, stock is held and the order is unpaid. Complete Stripe with test card **4242 4242 4242 4242**, a future expiry and valid CVC. The verified sale completes at the counter and appears in history without packing or shipment tasks.
4. Start another payment and cancel it. Its hold must release without a paid receipt or revenue. Resume/check saved payments after an uncertain network outcome rather than creating another sale.
5. Confirm `WRIGHTISCOOL` is 15% for an eligible selected customer and rejected for guests or repeat customers. Check a mixed bike-and-parts sale and receipt cents.
6. Return a sold item. Verify the physical restock location, original-storefront financial reversal, saved unit cost and exact cumulative refund cents. For a higher-value exchange, collect the difference in the Stripe sandbox and verify the exchange displays Paid without a second sale or inventory deduction. For a higher-value exchange, the Returns screen offers a Stripe Checkout button for only the amount the customer still owes. A lower-value exchange records a refund due for the employee to process separately; the replacement sale and inventory are posted once.
7. Open MRP: finished stock, reservations and active builds must reduce new component demand. Direct part backorders and overdue demand remain visible. Scheduled PO quantities remain incoming stock until actually received.
8. Check Reports with storefront, warehouse, product and supplier filters. Current WIP is shown separately from on-hand value. Costs on paid unfulfilled online orders are provisional until actual fulfillment. Suppliers are not penalized for future, undelivered POs.
9. Scan printed Retail / POS labels on the actual demo device. Bring the physical labels to class.

Automated evidence and known limits are recorded in [the audit report](ERP-AUDIT.md). A local fixture or successful CI build does not establish that the live Supabase upgrade, Stripe key, webhook or printed camera test is working.

## Source maintenance

`npm run prepare:erp` regenerates the SQL bundle from migrations 004–011. `npm run prepare:stripe` regenerates the dashboard function from its source. Commit generated copies with their source changes. Tests exercise the full upgrade again after transactions and verify that repeating it preserves business balances.
