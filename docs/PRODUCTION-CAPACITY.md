# Production capacity and automatic posting

The **Production → Release production order** form shows the number of additional bikes that can be started at the selected warehouse. It updates with the selected bike, warehouse, requested quantity, and refreshed operating data. It does not require another demo screen or action.

For every saved BOM component:

```
available parts = warehouse on hand − reserved
bikes supported = floor(available parts ÷ quantity per bike)
buildable now = minimum bikes supported across all BOM components
missing for this request = max(0, requested bikes × quantity per bike − available parts)
```

The indicator names every tied limiting component. The parts table highlights these rows, shows on-hand and reserved quantities, and shows the number of bikes each part supports. The progress bar compares the requested build with physical component capacity. A limiting part sets the capacity; it is only a shortage if the requested build exceeds that capacity.

The indicator, shortage list, table and client release check all use the same `fulfillment_snapshot` response. Only stock at the selected warehouse counts. Open PO quantities exclude already received units and inform receiving/purchasing links, but never increase buildable capacity. Parts issued to active work orders have already left on-hand stock and are not subtracted again. Existing finished bikes and planned receipts are separate from new-build capacity.

Unknown supply, missing BOM/bin data and invalid quantities cannot enable release. A failed supply refresh removes the capacity claim until a successful refresh; zero is shown only when a valid stock check computes zero. During refresh the last confirmed values remain visible with an Updating label and release is disabled. The database rechecks and locks component stock when actually releasing production, so another employee's intervening transaction cannot bypass stock validation. Viewing capacity itself makes no inventory changes.

## Standard inventory and accounting behavior

Automatic posting is existing core behavior, independent of this indicator:

- A server-verified Stripe POS payment completes the sale, issues physical inventory, saves actual inventory cost on sale lines, and records revenue, COGS and sales tax within the database transaction. An unpaid checkout is not a completed sale.
- A paid online order records its financial entries and stock reservations. Physical fulfillment issues its stock and reconciles provisional COGS to actual inventory cost.
- A supplier receipt adds approved units, updates weighted average cost and inventory valuation, and updates the stored PO/received quantities used by supplier reporting. Supplier payments are stored against the PO balance. Buying inventory is not itself sales revenue or COGS.
- Production release issues parts into the work order. Completion adds good bikes at rolled-up material cost, accounts for scrap and prevents a second component issue. Financial reporting uses the saved costs and applicable expense entries.
- Returns reverse the original allocated revenue/tax and, when restocked, restore inventory and reverse the original issued cost. Card refunds remain a separate payment-provider operation as identified on the Returns screen.

Reports read these saved records and refresh through Realtime, focus and periodic polling. No separate manual accounting action is required. Existing reconciliation tests exercise the full purchase → receipt → build with scrap → transfer → paid POS sale → return → supplier payment cycle, including exact inventory valuation and financial reversals. New capacity tests compare the displayed result to actual SQL production release acceptance/rejection and verify that release consumes components once.

No database migration, new secret or service is needed for this change.
