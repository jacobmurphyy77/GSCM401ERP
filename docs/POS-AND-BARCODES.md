# Understanding POS and barcodes in Wasatch Cycle Works

This guide describes the Stripe POS payment release for the course rubric. Apply the [ERP release setup](ERP-RELEASE.md) before publishing this frontend; the live site retains the earlier immediate-payment behavior until that release is deployed. Values in the worked example are practice arithmetic, not a claim about current stock or prices. During the live demo, let the professor choose the products and quantities and show the resulting changes in stored records.

## The explanation to understand first

“A barcode identifies a product. Scanning adds that product to a proposed transaction. Starting payment asks the database to validate prices, stock, taxes and discounts and hold the items. After Stripe verifies the test payment, the database fulfills the order, reduces inventory and records its financial effects together. The receipt and reports read those saved results.”

Scanning alone never sells, receives or adjusts stock. The employee must submit the relevant operation. All modules use the same Supabase product and location records, so a component sold to a customer is no longer available for production.

```mermaid
flowchart LR
  Label[Printed Code 128 label] --> Decode[Camera or USB reads value]
  Decode --> Match[Find exact catalog item]
  Match --> Cart[Cart: item ID and quantity]
  Cart --> Hold[Prepare unpaid order and hold stock]
  Hold --> Stripe[Stripe test-card payment]
  Stripe --> SQL[Server verifies payment and posts sale]
  SQL --> Stock[Inventory and movement audit]
  SQL --> Order[Saved order and receipt lines]
  SQL --> Ledger[Revenue, COGS and tax records]
  Ledger --> Reports[Financial reports]
```

The frontend is a Next.js/React static website hosted on GitHub Pages. Supabase provides authentication and the PostgreSQL database. GitHub Pages serves the interface; the database performs the authoritative business operations.

## Product ID, SKU and barcode are different identifiers

| Identifier | Purpose | Example |
| --- | --- | --- |
| Internal item ID | UUID used in database relationships | An item's `items.id` |
| SKU | Human-readable stock code | `PART-BAR-MOUNTAIN` |
| Barcode value | String encoded in the printed bars | `302070000000` for the seeded mountain handlebar |

Both SKU and barcode are unique catalog fields. The printed Code 128 pattern encodes the stored value; it does not contain a selling price or inventory count. Copies of the same SKU share its barcode. This is product identification, not individual bicycle serial-number tracking. Internal Code 128 labels do not imply registration as retail UPCs.

Each bike-specific part is its own item. A mountain handlebar and a street handlebar can have different prices, costs and stock. The scanner must never guess a bike model from an old generic handlebar label. A price change does not require a new barcode; a genuinely different product or fit requires its own item identity.

Lookup preserves leading zeroes, removes scanner framing/Enter characters, and tries an exact barcode match first. Typed or USB-scanned SKUs also work, case-insensitively. Ambiguous matches are refused.

## What POS does, step by step

1. The employee signs in with an assigned staff role and opens **Point of sale**.
2. The selected storefront determines the city and stored tax rate for the sale.
3. Clicking a product, entering a barcode followed by Enter, or using **Scan with camera** adds one unit to the cart. Scanning the same item again increases its existing line quantity. Different SKUs remain separate lines.
4. The cart is a browser draft, saved per employee when local storage is available. Its displayed totals are a preview; no stock has moved yet.
5. A customer can be selected, or the sale can be a guest sale. `WRIGHTISCOOL` gives the stored 15% discount. POS requires a selected customer for a first-order-only discount and rejects it if that customer already has a paid sale or an unfinished checkout holding that discount. A preview is not proof of eligibility.
6. **Pay with Stripe (test)** calls the staff-only `pos-checkout` function. It prepares an unpaid order using location, customer, item IDs, quantities and discount code. The database reads authoritative prices and tax rates, validates eligibility and holds all requested stock. On-hand quantities and revenue remain unchanged while payment is pending.
7. Stripe opens a test-card checkout for the stored order total. The selected customer's email is prefilled; guests enter an email in Stripe. No card number or CVC is stored in Supabase.
8. A server retrieves the Stripe session, or receives a verified webhook, and checks sandbox mode, paid status, session/order binding, currency and amount. A success URL alone cannot mark a sale paid.
9. Verified payment fulfills the POS order in one database transaction: on-hand and reserved quantities decrease, movement records and revenue/COGS/tax entries post, and the order becomes paid and completed at the counter. The interface then reads the saved receipt.
10. **Unfinished POS payments** can be resumed, checked or cancelled. Cancelling expires the Stripe session and releases its unpaid stock hold. A failed return or lost response can be recovered without paying a second time. The browser keeps the current cart per employee when local storage is available.

The employee and customer website both use Stripe sandbox payments, with separate order workflows. No real money is charged in test mode. Customer online orders remain available for later fulfillment; verified POS payments fulfill their held items and complete the counter sale immediately; packing and shipment tasks are not added.

Stripe payment occurs outside the database transaction. If payment succeeds but its return or database posting fails, recover/check that saved session before attempting another payment. The webhook and verification paths can retry the same posting.

## Which inventory is reduced?

Inventory is keyed by **item plus location**, not just item. Available stock is:

`available = on_hand − reserved`

Reserved units belong to other orders and cannot be sold as free POS stock. For example, 5 on hand with 1 reserved means 4 available. While its payment is open, one additional unit is reserved. Completing that payment leaves 4 on hand, 1 reserved and 3 available. POS does not remove someone else's reservation.

Finished bikes come from the selected city's storefront. Retail parts come from that city's back warehouse, which also supplies production. A component sale therefore reduces the warehouse row even though its revenue and tax are associated with the storefront. Check that warehouse when demonstrating the before/after quantity.

Selling a completed bike does not consume its components a second time. Production already issued those components when building the bike. POS reduces the finished-bike inventory. Selling a spare tire directly reduces tire inventory and can increase future material shortages.

Database row locks protect stock holds from competing sales. A request ID binds retries to the same employee, customer, storefront, products and discount; a Stripe idempotency key reuses that order's payment session. Payment confirmation also checks whether the sale is already paid. After an uncertain outcome, resume or check the saved checkout instead of creating another request.

## Exactly what is stored when a sale completes

| Record | What changes | Why it matters |
| --- | --- | --- |
| `sales_orders` | Prepared unpaid order becomes paid and completed at the counter, retaining storefront, customer, totals, creator and timestamps | Receipt header and sale history |
| `sales_order_lines` | Item, quantity, saved selling price, saved inventory cost, fulfillment quantity and inventory source | Later price changes do not rewrite old sales |
| `inventory` | Source-location on-hand quantity decreases | Shared availability and valuation update |
| `inventory_movements` | Negative `POS_SALE` movement with order reference, employee, time and unit cost | Audit trail explaining the stock change |
| `financial_entries` | Net revenue credit and cost-of-goods-sold debit | Financial reporting |
| `financial_entries` tax posting | Sales Tax Payable credit for a positive tax amount, through the paid-order trigger | Tax collected remains separate from business revenue |

The final stock and financial posting operations are in the same database transaction, including the tax trigger. This is a simplified operational ledger. It does not post every balancing Cash and Inventory entry of a complete general ledger, so do not describe it as a full double-entry accounting package.

The receipt shows the saved order number, timestamp, item quantities and prices, subtotal, discount, tax and paid total. Reading the receipt happens after the sale commits; a receipt display failure does not automatically undo a successful sale.

## Price, cost, revenue and profit

Selling price is what the customer pays before discounts and tax. Standard cost is a planning/default cost. The cost used by POS is the source inventory row's **weighted-average cost** (WAC), so changing a standard cost does not rewrite the value of stock already held.

When a supplier receipt adds inventory, the weighted average is:

`new WAC = (old quantity × old WAC + received quantity × purchase unit cost) / new total quantity`

For example, 10 tires valued at $15 each plus 10 received at $25 each produces 20 tires at $20 WAC. Selling one then records $20 COGS; its retail price is a separate number. A sale reduces stock value but leaves the remaining unit WAC unchanged. Online orders carry provisional cost when paid; fulfillment saves the actual issued cost and adjusts COGS. Materials issued to an active build are work in process. A fully scrapped build posts its saved cost as an expense; partial normal scrap is absorbed by its good output.

For a sale:

- Subtotal = sum of quantity × stored unit selling price.
- Discount = subtotal × discount percentage, rounded to cents.
- Tax = (subtotal − discount) × the storefront's stored tax rate, rounded to cents.
- Receipt total = subtotal − discount + tax.
- Revenue = subtotal − discount. Sales tax is a liability owed, not revenue.
- COGS = sum of quantity × source inventory WAC.
- Gross profit = revenue − COGS. Other operating expenses still reduce net profit.

Bike-specific part pricing uses the approved allocation of bike production cost and 50% markup. Markup is measured against cost: a $20 cost with 50% markup sells for $30, giving $10/$30 = 33.33% gross margin if actual inventory cost is also $20. Actual WAC can differ from the price-setting cost.

### Arithmetic practice, not a prepared demo scenario

Suppose one bike sells for $1,000 with $600 inventory cost, and two tires sell for $50 each with $20 inventory cost each. Suppose the selected store has a stored 7.3% tax rate and the customer qualifies for the 15% discount.

| Calculation | Result |
| --- | ---: |
| Subtotal: $1,000 + 2 × $50 | $1,100.00 |
| Discount: 15% × $1,100 | $165.00 |
| Net revenue | $935.00 |
| Tax: $935 × 7.3%, rounded | $68.26 |
| Customer's total | $1,003.26 |
| COGS: $600 + 2 × $20 | $640.00 |
| Gross profit: $935 − $640 | $295.00 |

Inventory decreases by 1 finished bike and 2 tires, and its recorded value falls by $640. The customer pays more than revenue because the total includes tax. Changing an input should change the result; the professor can verify this using arbitrary products and quantities.

Reports calculate revenue as revenue credits minus debits, and COGS as COGS debits minus credits. Gross profit subtracts COGS from revenue. Use the correct date and location filters: sales belong to the storefront; retail-part stock belongs to its warehouse. Returns use the original order's saved selling price, discount, tax and cost, rather than today's price. Restocking a return reverses the relevant inventory cost effect.

## Printing and scanning the physical labels

Open **Barcode labels → Print barcode labels**. The default **Retail / POS products** list contains products currently offered in POS, including bike-specific parts. Choose relevant items and copies, then print at actual size / 100% on white paper. Keep the whole label and its white margins. Bring physical labels and spare copies to class; a screen-only demonstration does not meet the printed-label requirement.

**All inventory items** additionally includes historical generic components. These labels are explicitly marked **Inventory only · not for POS**. They still identify their original stock for inventory operations, but cannot silently select a replacement variant in POS.

For a phone, use the HTTPS hosted employee site, open POS → **Scan with camera → Start camera**, allow permission and use the rear camera. Keep the full barcode and white margins visible. Move slightly farther away if the bars blur; screen glare, reflections and display pixels can interfere even when an image looks clear to a person. Test printed paper on the actual phone before class.

The camera uses ZXing in the browser to decode frames locally. This path does not upload video to Supabase. Closing the scanner or completing a scan stops the camera tracks. A normal POS camera scan adds one unit and closes; scan again or use the quantity buttons for more units. One label does not tell the system how many physical units are present.

A USB scanner can act like a keyboard: focus the POS barcode field and configure an Enter suffix. The scanner types the value, then Enter adds the product. The manual barcode/SKU field uses the same product lookup.

### Reading a barcode is separate from accepting it

| Symptom | Meaning / next check |
| --- | --- |
| Camera will not open | HTTPS, browser permission, hardware availability or another app using the camera |
| Camera opens but no value appears | No successful decoding yet; check focus, distance, full bars, quiet margins and glare |
| “Read …” followed by an error | Decoding succeeded; use the displayed value to investigate catalog or operation eligibility |
| Known inventory-only item | Historical/nonretail label; choose the correct bike-specific POS product and print its label |
| Barcode absent from loaded catalog | Check digits and refresh data if the product was recently added; another retailer's label is not automatically in this ERP |
| Duplicate/ambiguous value | Correct the catalog/labels; the system refuses to choose an arbitrary item |
| Insufficient stock at checkout | Product matching worked; the selected source has insufficient unreserved stock |

The earlier generic error “No retail product matches that barcode” combined several causes. Printing legacy generic labels while POS offered only their model-specific replacements was one reproducible cause. The updated UI separates those cases and keeps the decoded value available. A successful software test is not proof that every physical phone/camera will read every print; verify the actual demonstration setup.

## Scan to receive and scan to adjust

**Receiving:** Open **Receiving**, locate the correct PO and choose **Scan items for this PO**. Each accepted scan identifies an exact PO item and adds one to its **Received now** draft quantity. An item not on that PO is rejected. Scanning cannot add more than the outstanding quantity. Any new scan clears that line's quantity confirmation, so the employee must review and check it again. No database stock changes happen until **Post confirmed receipt**. The server revalidates staff access, positive confirmed quantities, PO status and outstanding units, then updates stock, WAC, PO received quantities and the receipt audit together. Partial receipts leave the remaining balance outstanding.

**Inventory adjustment:** Open **Inventory → Cycle count or damage adjustment → Scan barcode**. Scanning selects the item. Choose its actual location, enter a **quantity change**, choose a reason and submit. If the system says 20 and a physical count finds 18, enter **−2**, not 18. The database checks the resulting quantity does not fall below reserved stock, changes inventory and records the employee, time, reason and cost. Negative adjustments also post an inventory-adjustment expense. Receiving belongs against a PO; a correction/damage adjustment is a different business event.

## Demonstrating understanding in the live walkthrough

Use the professor's selected products and quantities, rather than a memorized scenario. Before posting, identify the source location, on-hand units, reserved units and WAC. Scan the printed labels into more than one cart line, explain the discount eligibility and show the tax preview. Open Stripe test payment, complete it once, read the verified saved receipt, then show the negative stock movements and the revenue/COGS changes in reports. Explain any date/location filters used.

For receiving, show that a scan changes the draft only, then that confirmed posting changes inventory and creates a supplier-receipt movement. Receipt request IDs make a repeated confirmation recover the same batch instead of receiving it twice. For adjustments, explain why a count discrepancy is a delta and why the reason code matters. Avoid making an irreversible demo sale merely to check whether the camera works: scanning into a cart and removing the item is enough to test product identification.

Useful answers to likely questions:

- **Why not store everything on the barcode?** The barcode is a stable product key. Current price, stock and cost come from shared records, and historical sales keep their own snapshots.
- **Can a customer edit the browser price?** POS sends IDs and quantities; the database reads the authoritative price and calculates the totals.
- **What if one item is unavailable?** The entire sale fails validation and rolls back; route shortages through ordering, purchasing, production or transfers.
- **Why can stock exist but be unsellable?** It may be reserved, in another city/location or identified by a historical component rather than the requested variant.
- **Why is the receipt total not revenue?** Tax is collected for the tax authority, and discounts reduce revenue.
- **How does POS affect MRP?** Direct component sales reduce stock available to build bikes. Production and material planning read the same inventory. A POS sale already fulfilled does not remain open bike demand.
- **What does “integrated ERP” mean here?** The sale, product catalog, location stock, purchasing, production, returns and financial records are linked through shared database keys and controlled operations.

## Source map for deeper study

- `src/components/operations-workspace.tsx`: cart, POS scan handler, saved receipt and inventory adjustment selection.
- `src/components/pos-payment.tsx`: Stripe redirect/verification, checkout retries and saved-payment controls.
- `supabase/functions/pos-checkout/index.ts`: staff payment endpoint and Stripe verification.
- `src/components/barcode-tools.tsx`: camera lifecycle, manual/USB modal, Code 128 SVG generation and printing.
- `src/lib/barcodes.ts`: normalization, exact lookup, retail eligibility classification and label validation.
- `src/components/receiving-workspace.tsx`: scanned receipt drafts and per-line confirmation.
- `supabase/migrations/202612010010_pos_stripe_payments.sql`: unpaid POS preparation, full stock holds, verified fulfillment and financial posting.
- `supabase/migrations/202611160002_retail_parts.sql`: storefront/warehouse source selection and the legacy internal sale helper used by exchanges.
- `supabase/migrations/202611170005_operations_workflows.sql`: tax posting and returns workflows.
- `supabase/migrations/202611170009_inventory_receiving.sql`: confirmed receiving and manual adjustment operations.
- `src/lib/reporting.ts`: report calculations.
- `supabase/migrations/202612010011_erp_reconciliation.sql`: actual fulfillment cost, receipt/purchase retries, expense attribution and time-phased MRP.

Automated checks cover generated barcode decoding, lookup errors, exact model selection, label scopes, camera video decoding with a local synthetic stream, POS duplicate-click handling and confirmed receipt drafts. UI fixtures block external writes. They do not prove physical Safari camera performance or replace a live before/after acceptance check on the actual deployment.
