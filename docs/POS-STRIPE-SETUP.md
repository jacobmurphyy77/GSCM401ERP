# Enable Stripe test payments for employee POS

For the complete audited release, follow [the current ERP release guide](ERP-RELEASE.md). It applies the required operations fixes and POS update together in one SQL transaction.

This release replaces the employee POS button that immediately recorded a paid sale. Both guest and selected-customer sales require Stripe sandbox payment. Existing customer online checkout remains on `quick-responder`; do not rename or replace it.

## Deployment status

Source and local tests are prepared. Supabase deployment requires a project maintainer: this chat has no Supabase management credentials or working dashboard-control connection. Keep the frontend pull request unmerged until the backend steps below are complete. Existing hosting remains available while preparation is in progress.

## 1. Deploy the new function

In Supabase project `skfmrqrsmnsmoniyuzdq`, open Edge Functions and create a function named exactly **`pos-checkout`**. Paste the complete contents of [the generated dashboard file](../supabase/dashboard-deploy/pos-checkout.ts) into its editor and deploy it. Its URL must end in `/functions/v1/pos-checkout`.

Disable the platform's **Verify JWT with legacy secret** setting for this function, as with the existing publishable-key checkout functions. The handler independently validates the user's bearer token with Supabase Auth, checks their staff role, and restricts payment operations to POS orders created by that employee. Disabling that legacy gateway check does not make the handler anonymous.

It reuses existing Supabase secrets `STRIPE_SECRET_KEY` and `APP_URL`; platform-provided Supabase keys remain server-side. `STRIPE_SECRET_KEY` must be a sandbox secret beginning `sk_test_`. No new keys should be pasted into chat or committed to GitHub. `APP_URL` must remain the existing HTTPS app root, including `/GSCM401ERP/` when hosted on GitHub Pages.

Also deploy the new `exchange-balance-checkout` function from [its generated single-file copy](../supabase/dashboard-deploy/exchange-balance-checkout.ts) with **Verify JWT with legacy secret** disabled, and update the existing `stripe-webhook` function from [its generated copy](../supabase/dashboard-deploy/stripe-webhook.ts). Both use the existing sandbox key and app URL. Keep the Stripe webhook endpoint URL, signing secret, and event subscriptions.

If a maintainer already uses an authenticated Supabase CLI checkout, the equivalent deployment is:

```sh
supabase functions deploy pos-checkout --project-ref skfmrqrsmnsmoniyuzdq --no-verify-jwt
```

## 2. Apply the additive database migration

Open Supabase SQL Editor, create a new query, paste the complete [complete audited ERP upgrade](../supabase/rollout/20261201_erp_upgrade.sql), and run it once. The result should say **ERP release ready**. Then run migrations 202612010012_paid_order_cancellation.sql and 202612010013_exchange_balance_payments.sql from the repository in that order before publishing the frontend. Do not rerun foundation seeds or reset the project.

This adds an optional order-channel field, staff-only POS preparation, and server-only verified posting. It reserves all units before opening payment and rejects shortages. The existing webhook's `confirm_test_checkout` entry point now routes POS orders into immediate stock fulfillment and POS financial posting; existing online orders retain their original flow. Payment amount, USD currency, sandbox session binding and retry identity are validated.

The old direct `checkout_pos` browser permission is removed so an outdated client cannot skip payment. Internal exchange processing keeps access to its existing helper. Historical orders, prices and stock are preserved. There can be a brief POS interruption between applying this migration and publishing the matching frontend.

## 3. Publish the matching frontend

Merge the POS payment pull request into `main` after backend setup and review. GitHub Actions checks and publishes it. Refresh the employee page after the deployment succeeds. The button should be **Pay with Stripe (test)**. A pending database update or unavailable function must show a setup/payment error, without falling back to a free sale.

## Acceptance check with the demonstration account

1. Select a storefront and add available items. Use a guest for the first check. Note on-hand, reserved and financial totals beforehand.
2. Click **Pay with Stripe (test)**. A stored unpaid POS order should hold the full quantities: reserved increases, on-hand and revenue stay unchanged. The order should not have a paid receipt yet.
3. In Stripe sandbox, enter test card **4242 4242 4242 4242**, a future expiration, any valid CVC and the requested billing information. Use only test cards.
4. Return to the employee page. The server must retrieve/verify Stripe payment before displaying the receipt. The order should be paid and completed at the counter; on-hand and reserved decrease by the sold quantities. Revenue, COGS and sales-tax records post once.
5. Refresh the return URL and use **Check payment** when available. Inventory and financial entries must not duplicate. Closing the browser before returning is recoverable through the existing Stripe webhook and saved POS checkout.
6. Start a different checkout and cancel it using Stripe's return link or the POS **Cancel payment** control. Its stock hold should release, its order should be cancelled and no revenue should post. The cart is stored per employee in this browser so returning from Stripe can restore it. Storage restrictions may prevent local draft restoration; stored unpaid orders can still be resumed.
7. Use Stripe decline test card **4000 0000 0000 0002**. A decline must not create a paid receipt or post the sale. Resume or cancel that checkout before another attempt.
8. Check a selected eligible customer's `WRIGHTISCOOL` discount, a guest discount rejection, mixed bike/part source locations, and the customer website's existing checkout.

**Unfinished POS payments** provides Resume, Check and Cancel controls. A lost network response can leave a saved unpaid order: recover it rather than repeatedly creating fresh payments. Stripe errors retain stock holds until cancelled or expired; the existing `checkout.session.expired` webhook releases them. Verify that webhook event remains enabled in the Stripe sandbox.

## What the payment records mean

The cashier acts as the employee, while `customer_id` identifies the buyer or remains null for a guest. A selected customer's email is prefilled in Stripe; a guest enters an email there. No card number or CVC is stored in Supabase. Only payment/session references and ordinary order data are saved.

Prices and taxes are fixed from database records when checkout is prepared. COGS uses the source inventory's weighted-average cost when verified payment fulfills the sale. Database posting is atomic and repeated payment confirmation does not post another sale. This release does not change the separate supplier-payment or exchange-settlement workflows.

Automated tests cover the SQL hold/pay/cancel flow, amounts, customer eligibility, stock locations, current WAC, repeated confirmations, authorization, online compatibility, internal exchanges, API payment state/ownership and intercepted frontend redirects. They do not establish successful deployment, Stripe secret readiness or an actual end-to-end sandbox payment in the live project. Record that live acceptance separately after deployment.
