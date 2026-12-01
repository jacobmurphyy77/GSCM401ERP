# Supply forecast

Open **Employee workspace → Supply forecast**. The old `/supply-chain/` bookmark opens this employee workspace and prompts for sign-in when needed.

Choose a bike, pickup store and a look-ahead period of 2, 4 or 8 weeks. Expected sales starts with the store's paid orders for that bike over the last eight complete Monday–Sunday weeks, including zero-sales weeks. The current partial week is excluded. The average is multiplied by the selected horizon and rounded up to whole bikes. You can enter a different whole quantity from 0 to 10,000 or return to the historical estimate.

The screen has three visuals:

1. Historical weekly orders and projected weekly sales. Forecast buckets begin on the supply-check business date and last seven days each. Integer weekly quantities always add to the displayed total.
2. Forecast coverage from finished bikes, existing production and new builds.
3. Per-component coverage from available stock, incoming supplier orders and quantities still to buy.

Supply uses the existing `planFulfillment` calculation: paid, confirmed demand and reservations are considered first; remaining finished bikes, active builds, BOM components and open supplier quantities cover the forecast next. Parts use the pickup city's warehouse. Costs use stored component standard costs. Incoming orders and active work are kept separate from usable inventory.

**Review purchase**, **Review production** and **Review warehouse transfer** open existing ERP drafts with the calculated quantities. They do not post work automatically. Stale/failed workspace data disables these actions until refreshed. POS, Stripe customer payments, Purchasing and Receiving retain their existing behavior.

This is a simple demand estimate, not a capacity or shipping schedule. It uses paid, confirmed/fulfilled/closed order quantities; returns are not subtracted. It excludes seasonality, quality-loss predictions, production-capacity constraints and carrier arrival promises. Utah business dates define historical week boundaries. The chart's data table exposes every plotted quantity.

Changing the forecast updates the page immediately. There is no simulation clock, Play button, disruption scheduler, financial simulation, comparison-run setup or synthetic public dataset. The forecast reads the employee workspace's existing data; no migration, function deployment, secret or additional API is needed.

Validation covers historical window boundaries, zero-sales weeks, store/model scope, payment/status filtering, Utah midnight and DST, exact weekly totals, invalid quantities, visual updates, purchase-draft handoff, narrow layouts, no automatic writes and the old link's sign-in flow.
