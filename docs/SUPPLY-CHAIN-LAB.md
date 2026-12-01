# Supply-chain lab

The lab is an optional simulation experiment, separate from operating transactions. Open `/supply-chain/` for the synthetic learning scenario, or Employee workspace → Supply-chain lab to explicitly copy an ERP stock snapshot. It does not create sales, purchase orders, production orders, inventory movements, payments or emails in Supabase.

## What you can explore

- Five bike models, 35 model-specific component SKUs, three suppliers and three separate city stores in the editable learning scenario.
- A connected supplier → materials → assembly/QC → distribution → store/customer network. Click a stage to inspect its work.
- Play/pause, single-day and seven-day steps, speed, seed, a 14–120 day horizon, and read-only replay of every recorded day.
- Demand scale/variability, assembly capacity/time/defects, supplier lead/reliability/delay, safety stock/order cover/pack rounding, procurement pause/expediting, dispatch limits/transit time, customer promises, labor, freight, overhead and holding cost.
- Edit per-bike demand, prices, factory/store opening inventory; per-part costs, lead times, opening inventory and BOM quantities; city demand weights.
- Schedule targeted or network-wide demand surges, supplier delays, factory slowdowns and transit disruptions. Existing inbound commitments are delayed once at disruption start; new commitments made during the event also incur the delay.
- Pin a deterministic comparison policy and compare demand fulfillment, backlog, revenue, operating result, cash and charts. The comparison runs that saved policy from day zero; changes to an active run affect future days only.
- Filter customer orders, open handoff journeys, inspect material netting and PO/work/transfer details, and trace daily decisions in the event journal.
- Save/load a scenario on the current device, import/export validated JSON scenarios, export the daily ledger CSV and the complete run JSON. Full exports include the event journal, policy history and conservation audit.

## Daily sequence

1. Apply new disruptions to outstanding inbound commitments.
2. Receive supplier orders due today into component inventory.
3. Complete assembly batches due today and run seeded quality inspection; expense scrap and add only good bikes to factory stock.
4. Receive due transfers into the destination store.
5. Generate independent demand by model/city/day using keyed random draws. Demand variability is independent of how many purchases, builds or transfers the policy creates.
6. Fulfill oldest orders from local store stock, collecting revenue and recognizing COGS at handoff.
7. Start assembly within daily capacity and complete BOM sets. Issue components and pay/capitalize labor into WIP.
8. Net material requirements and automatically place/prepay rounded purchase quantities if enabled.
9. Dispatch within the shared lane capacity, prioritizing the largest waiting quantity, then local safety targets. Pay freight as an expense.
10. Expense/pay overhead and daily inventory holding cost.

Assembly and transport require at least one simulated day. A simulation day is an operating day; weekends are not separately modeled. Customer demand is never lost or cancelled. Store arrival with waiting demand assumes immediate pickup. Overlapping demand events multiply up to a combined 10× surge. The model has one BOM level and supports shared component SKUs.

## Material planning

For each bike, pool finished factory/store/in-transit quantities and active builds to net against backlog plus forecast. Explode the remaining bike need using saved BOM quantities. For each part, protect a rolling window of effective supplier lead time + safety days + order-cover days:

```
net need = max(0, gross component need - available components - all open PO units)
purchase quantity = net need rounded up to the configured pack size
```

All outstanding POs reduce total buying recommendations, even if delayed. They do not become usable stock before arrival; this deliberately permits a late supplier to cause a shortage inside the coverage window. Earliest receipt shown by the planner excludes stochastic and scheduled extra delays. This teaching planner is separate from the ERP's four-week time-phased MRP report.

## Physical and financial reconciliation

Every step can be checked from Finance or the full-run JSON:

- Component opening + receipts − BOM issues = component on hand.
- Opening finished bikes + good output − customer deliveries = factory + stores + transfers in transit.
- Production starts = good output + scrap + active WIP.
- Customer demand = delivered + waiting.
- Closing cash + all inventory/pipeline = opening cash + opening inventory/pipeline + operating result.

Inventory includes material on hand, prepaid inbound materials, WIP, finished factory/store bikes, and transfers. Receipt and issue costs use weighted average valuation. Labor is paid/capitalized at start; good output keeps its share of cost and scrap is expensed. Revenue/COGS occur only on handoff; freight, overhead and holding cost are expensed. Negative cash is a financing warning and does not manufacture free inputs or silently stop the model. Prices exclude sales tax. Returns, supplier credit, interest, income tax and payment processing are outside this experiment.

## ERP snapshot import

Import is explicit and only exposed in the authenticated employee workspace when its fulfillment snapshot is healthy. It copies:

- Active bikes and their stored sale prices, single-level BOM and component standard costs/lead times.
- Available inventory (on hand minus reservations). Warehouses are pooled into one factory/material hub; each storefront stays separate.
- Outstanding quantities on sent/partially received warehouse POs. Past/unknown due dates arrive no earlier than day 1. Opening POs are valued at standard cost and treated as prepaid opening pipeline assets, not historical cash expenses.

It excludes real customers, sales demand, active production orders, payments and financial history. Future demand, quality, capacity, labor and starting cash remain clearly labeled simulation assumptions. The imported opening finished-bike valuation is BOM cost plus the simulation labor assumption. This is a teaching copy, not an accounting forecast or a synchronized operational dashboard.

## Storage and access

All run state is held in browser memory. Navigating away resets an unsaved run; save/export first. A named scenario is saved only when the user chooses Save on device; it is not uploaded to Supabase. Use Export scenario to share inputs, and Full run JSON to retain detailed results. The public standalone route contains synthetic defaults only. The employee import reuses employee-authorized reads; no new RLS policy, migration, edge function, secret or external dependency is required.

## Validation

`npm test` includes deterministic replay, exact BOM consumption, missing-part/capacity/dispatch constraints, netting/open-PO protection, supplier timing, disruptions, 100% scrap, shared components, preserved commitments after policy changes, negative cash, malformed import rejection and a 120-day physical/financial reconciliation stress test. Playwright covers public no-network simulation, comparison, events, playback/replay, filter/journey views, save/load/import/export, narrow layouts and authenticated snapshot import without ERP mutations.
