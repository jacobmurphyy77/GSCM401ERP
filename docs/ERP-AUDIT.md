# ERP reconciliation audit

The audit uses isolated PostgreSQL-compatible fixtures, the actual database functions and application calculation helpers, and a browser harness that intercepts external writes. It preserves the existing project while investigating failures. The examples below are test values, not claimed current live balances or prepared classroom scenarios.

## Reproduced and corrected

| Area | Failure | Result after the fix |
| --- | --- | --- |
| POS arithmetic | Preview rounded discount/tax only when displaying the final floating-point amount, allowing a one-cent difference from the database. | Shared cent arithmetic rounds discount, then tax; the $978.35 example with 15% and 7.3% totals $892.31 in the preview and database arithmetic. |
| Supplier payments | The screen expected `owed`, but the RPC returns `amount_owed`. A saved payment was presented as a failure. | The saved balance is acknowledged and the form clears only after confirmation. |
| PO costs | A three-decimal unit cost could make the rounded header total differ from stored line values. | Server and form reject more than two decimals, fractional units and duplicate lines; quoted vendor costs are editable. Historical parts required by older saved recipes remain purchasable from MRP. |
| Purchasing retries | A repeated creation request could create another PO. | A stored employee/request ID binds the request to the same supplier, location and lines. |
| Receiving inputs | Quantities could be silently clipped to the remaining balance or truncated to an integer. | Invalid quantities remain visible with an error and cannot be posted. |
| Failed receiving/adjustments | A mutation wrapper swallowed an error and forms cleared as though posting succeeded. | Forms use the actual success result and preserve failed entries. |
| Cashier/customer ownership | Customer recovery controls could try to reopen an employee POS quote as another online order. | Both UI and server keep that checkout under employee control; counter sales finish without shipment tasks. |
| Receipt retries | An uncertain response could lead to posting the same delivery twice. | Stored receipt batches make identical retries idempotent; a committed batch can be recovered after a lost response. |
| Fulfillment cost | A $60 quote-time cost remained on a sale after $90 inventory was physically issued. | Fulfillment records the actual $90 unit cost and posts a $30 COGS adjustment. A restocked return reverses the actual saved cost. |
| Full production scrap | Materials disappeared from stock without an expense when a build produced no good bikes. | Fully lost builds post their saved material cost to Production Scrap Expense. Partial normal scrap stays absorbed in the good units' cost. |
| MRP finished supply | Parts were exploded for bikes already reserved, in the warehouse or being built. | Finished supply and active builds are netted before the BOM is exploded. |
| MRP timing | Cumulative differences could purchase an earlier shortage again: `[10, 0, 10]` instead of `[10, 0, 2]`. | Weekly projected balances carry scheduled and planned receipts forward, including weeks with no demand. |
| MRP scope | Direct part backorders and demand dated before the current week could disappear. | Both remain in the plan; backlog is placed in the current week. |
| Return reporting | A part returned into a warehouse escaped the original storefront's refund total. | Financial reversals follow the original sale's storefront; inventory follows its actual physical return destination. |
| Report drilldowns | Product filters could display full journal debits/credits beside an allocated total; repeated fractional shares could lose cents between views. | Each posting is allocated in whole cents before filtering, so product totals and their displayed records reconcile. Clearing a comparison date shows validation without crashing. |
| EOQ/location demand | Company-wide demand was reused for every city, giving a bin different demand/EOQ in company versus location views. | Demand is calculated per stocking location before display filters. |
| Supplier performance | Future unreceived POs lowered a supplier's fill score before their delivery date. | Received and past-due orders determine fill performance; future commitments still appear in balances. |
| Payables dates | A missing invoice due date was invented from the order date, disagreeing with receipt-based terms. | Overdue calculations require the stored due date. Historical closed POs without payment rows remain settled. |
| Demo history | Deterministically generated closed sales retained an unpaid default despite revenue/COGS postings. | Only identifiable generated rows are marked demo-paid using their original fulfillment date; tax liabilities are posted once. |
| Production UI | One shared result form applied to whichever work order was completed. | Each work order owns its good-unit count and reason. The remainder is explicitly scrap. |
| Refreshes | An older report response could overwrite newer data, and a refresh failure could obscure a successful transaction. | Latest responses win; report focus/polling refreshes are available; transaction feedback and data-refresh errors are separate. |

## Coverage

Local validation passed: 120 Node tests, 26 Playwright browser tests, lint, TypeScript checking and the GitHub Pages production export. The GitHub pull request reruns these checks against the committed release. The release incorporates the reporting drilldowns, comparative statements and ratios merged into `main` during the audit.

The Node suite covers sales/Stripe validation and ownership, barcode generation/lookup, inventory and location selection, returns/exchanges, supplier contacts/payments, purchase and receipt retries, BOM/component variants, production cost/yield, MRP/time-phased balances, EOQ, financial filters, customer tracking and employee account validation. The browser suite additionally exercises camera decoding from a rendered-label video, printed-label selection, mutation failures, supplier payment acknowledgement, purchase drafts, per-work-order output, payment redirects, customer/employee handoffs, reports, responsive layouts and password recovery.

A full transaction cycle reconciles a $60 parts receipt: three started bikes use $36 of parts; two good bikes absorb that build cost; one $18 bike sold leaves $42 of stock; its restocked return restores $60, with the related revenue, tax and COGS fully reversed. The complete additive rollout is then reapplied and checked for unchanged order counts, financial-entry counts, prices and inventory value.

## Material limits

The release remains a draft until Supabase deployment and a live Stripe acceptance check. This chat has no Supabase management connection or dashboard-control tool, so no live migration, function deployment, real order or external email was performed during the audit. Existing sender configuration remains required for automatic email delivery. Shipment tracking remains the approved in-app simulation.

Online payment retains provisional COGS until physical fulfillment; fulfillment adjusts to actual inventory cost. Historical real-sale costs that were never recorded accurately cannot be reconstructed from today's inventory cost. Historical expenses without a product/location link remain explicitly unallocated under scoped reports. Inventory turnover is labeled an estimate using the current balance, not a fabricated historical average. Weighted unit costs retain the existing two-decimal storage policy.

Returns/exchanges record ERP values; Stripe refunds and exchange balance settlement are separate. The interface says so. Provider refund automation is not claimed by these tests. Camera fixtures exercise software decoding, and the user reported successful scanning after the earlier update; printed-paper performance still needs the actual demonstration device.

The course's live demo must use the professor's chosen products and quantities. Automated fixture values are validation evidence, not a classroom script.
