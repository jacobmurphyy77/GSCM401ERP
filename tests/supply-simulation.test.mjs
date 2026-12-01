import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../src/lib/supply-simulation.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { createDemoScenario, assertConfig, createSimState, advanceSimulation, runSimulation, simulationMetrics, reconciliation, materialPlan, scenarioFromSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);
function simple() {
  const c = createDemoScenario();
  Object.assign(c, { horizon: 14, variability: 0, capacity: 2, buildDays: 1, defectRate: 0, reliability: 1, safetyDays: 0, coverDays: 1, batchSize: 1, transitDays: 1, dispatchCapacity: 2, laborCost: 10, freightCost: 5, overhead: 0, holdingRate: 0, autoPurchase: false,
    products: [{ id: 'bike', name: 'Test Bike', dailyDemand: 1, price: 100, openingFactory: 0, color: '#abcdef' }],
    parts: [{ id: 'wheel', name: 'Wheel', supplier: 'Test Supplier', cost: 25, leadDays: 1, opening: 20 }],
    cities: [{ id: 'city', name: 'Test Store', share: 100, opening: { bike: 0 } }],
    bom: [{ productId: 'bike', partId: 'wheel', quantity: 2 }],
  }); return c;
}
test('the detailed demo is valid and replay is deterministic without mutating inputs or previous days', () => {
  const c = createDemoScenario(), copy = structuredClone(c); assertConfig(c);
  const first = createSimState(c), firstCopy = structuredClone(first);
  advanceSimulation(c, first); assert.deepEqual(first, firstCopy); assert.deepEqual(c, copy);
  assert.deepEqual(runSimulation(c, 10), runSimulation(c, 10));
});
test('receipt, assembly, transfer and handoff obey separate day boundaries and exact BOM quantities', () => {
  const c = simple(), states = runSimulation(c, 3), s = states.at(-1);
  assert.equal(states[1].parts.wheel.quantity, 18); assert.equal(states[1].totals.good, 0); assert.equal(states[1].totals.delivered, 0);
  assert.equal(states[2].totals.good, 1); assert.equal(states[2].shipments[0].due, 3); assert.equal(states[2].totals.delivered, 0);
  assert.equal(s.totals.delivered, 1); assert.equal(s.totals.revenue, 100); assert.equal(s.totals.cogs, 60); assert.equal(s.totals.freight, 10);
  assert.equal(s.orders[0].lastDelivery, 3); assert.equal(s.orders[0].delivered, 1);
});
test('a missing single BOM component blocks starts and no inventory is invented or made negative', () => {
  const c = simple(); c.parts[0].opening = 1;
  const s = runSimulation(c, 7).at(-1);
  assert.equal(s.totals.started, 0); assert.equal(s.parts.wheel.quantity, 1); assert.equal(s.totals.delivered, 0); assert(s.totals.blocked > 0);
  assert(reconciliation(c, s).balanced);
});
test('capacity and dispatch are independent constraints including zero capacity', () => {
  const c = simple(); c.capacity = 0;
  assert.equal(runSimulation(c, 5).at(-1).totals.started, 0);
  c.capacity = 2; c.dispatchCapacity = 0;
  const s = runSimulation(c, 7).at(-1); assert(s.totals.good > 0); assert.equal(s.totals.delivered, 0); assert.equal(s.shipments.length, 0);
});
test('material planning nets finished goods, work in process and all open POs; pack rounding is explicit', () => {
  const c = simple(); c.parts[0].opening = 0; c.autoPurchase = true; c.batchSize = 5; c.coverDays = 2;
  const first = createSimState(c), plan = materialPlan(c, first)[0];
  assert.equal(plan.gross, 6); assert.equal(plan.order, 10);
  const next = advanceSimulation(c, first); assert.equal(next.purchases.length, 1); assert.equal(next.purchases[0].quantity, 10);
  assert.equal(materialPlan(c, next)[0].order, 0);
  const finished = structuredClone(c); finished.products[0].openingFactory = 20;
  assert.equal(materialPlan(finished, createSimState(finished))[0].order, 0);
});
test('supplier receipts become stock only on arrival, and new prepayments reconcile to pipeline assets', () => {
  const c = simple(); c.autoPurchase = true; c.parts[0].opening = 0; c.parts[0].leadDays = 3;
  const states = runSimulation(c, 4);
  assert.equal(states[1].parts.wheel.quantity, 0); assert.equal(states[1].totals.started, 0);
  assert.equal(states[3].purchases.filter(p => p.received).length, 0);
  assert(states[4].purchases.some(p => p.received)); assert(states[4].totals.started > 0);
  for (const s of states) assert(reconciliation(c, s).balanced, JSON.stringify(reconciliation(c, s)));
});
test('supplier disruption delays existing inbound once and new purchases during the active event', () => {
  const c = simple(); c.autoPurchase = true; c.parts[0].opening = 0; c.parts[0].leadDays = 3;
  let s = advanceSimulation(c, createSimState(c)); const due = s.purchases[0].due;
  c.disruptions = [{ id: 'delay', kind: 'supplier', start: 2, duration: 3, magnitude: 5, target: 'wheel', name: 'Targeted delay' }];
  s = advanceSimulation(c, s); assert.equal(s.purchases[0].due, due + 5);
  s = advanceSimulation(c, s); assert.equal(s.purchases[0].due, due + 5);
  assert.equal(s.events.filter(e => e.kind === 'disruption').length, 1);
});
test('keyed demand stays identical under different sourcing/capacity policies with the same seed', () => {
  const a = createDemoScenario(), b = structuredClone(a); a.horizon = b.horizon = 14;
  b.capacity = 2; b.expedite = true; b.reliability = .1; b.dispatchCapacity = 0;
  const x = runSimulation(a).at(-1), y = runSimulation(b).at(-1);
  assert.deepEqual(x.orders.map(o => [o.day, o.cityId, o.productId, o.quantity]), y.orders.map(o => [o.day, o.cityId, o.productId, o.quantity]));
  assert(x.totals.delivered > y.totals.delivered);
});
test('100% quality rejection consumes parts, produces no sellable output and expenses full build cost', () => {
  const c = simple(); c.defectRate = 1;
  const s = runSimulation(c, 5).at(-1);
  assert.equal(s.totals.good, 0); assert.equal(s.totals.delivered, 0); assert.equal(s.totals.scrap, s.totals.rejected * 60);
  assert(reconciliation(c, s).balanced);
});
test('shared component demand is summed across parent bikes and cannot be issued twice', () => {
  const c = simple(); c.products.push({ ...c.products[0], id: 'other', name: 'Other Bike' }); c.cities[0].opening.other = 0;
  c.bom.push({ productId: 'other', partId: 'wheel', quantity: 2 }); c.parts[0].opening = 2;
  const s = runSimulation(c, 2).at(-1); assert.equal(s.totals.started, 1); assert.equal(s.parts.wheel.quantity, 0);
  assert.equal(materialPlan(c, createSimState(c))[0].gross, 8); assert(reconciliation(c, s).balanced);
});
test('changing operating policy preserves previous purchase costs and customer promises', () => {
  const c = simple(); c.autoPurchase = true; c.parts[0].opening = 0;
  const first = advanceSimulation(c, createSimState(c)), price = first.purchases[0].unitCost, due = first.orders[0].due;
  const changed = { ...c, promiseDays: 1, expedite: true, laborCost: 99 };
  const next = advanceSimulation(changed, first);
  assert.equal(next.purchases[0].unitCost, price); assert.equal(next.orders[0].due, due); assert.equal(next.orders[1].due, 3);
  assert.equal(next.policyHistory.length, 2);
});
test('the model balances physical and financial ledgers for 120 days with delays and defects', () => {
  const c = createDemoScenario(); c.horizon = 120; c.defectRate = .17; c.expedite = true; c.reliability = .4;
  c.disruptions = [{ id: 'surge', kind: 'demand', start: 8, duration: 5, magnitude: 2, target: 'all', name: 'Rush' }, { id: 'road', kind: 'transport', start: 15, duration: 5, magnitude: 3, target: 'logan', name: 'Storm' }, { id: 'factory', kind: 'capacity', start: 25, duration: 4, magnitude: 0, target: 'all', name: 'Shutdown' }];
  for (const s of runSimulation(c)) {
    const r = reconciliation(c, s); assert(r.balanced, `day ${s.day}: ${JSON.stringify(r)}`);
    for (const b of [...Object.values(s.parts), ...Object.values(s.factory), ...Object.values(s.stores)]) assert(b.quantity >= 0 && b.value >= -.01);
  }
});
test('negative cash is reported as financing need without manufacturing free inputs', () => {
  const c = simple(); c.openingCash = 0; c.autoPurchase = true; c.parts[0].opening = 0;
  const s = advanceSimulation(c, createSimState(c)); assert(s.cash < 0); assert(s.totals.purchases > 0); assert(reconciliation(c, s).balanced);
});
test('scenario import validates network references, bounds, duplicate BOMs and unsafe identifiers', () => {
  for (const mutate of [c => { c.capacity = NaN; }, c => { c.cities[0].id = '__proto__'; }, c => { c.bom.push(c.bom[0]); }, c => { c.bom[0].partId = 'absent'; }, c => { c.disruptions = [{ id: 'bad', kind: 'supplier', start: 1, duration: 2, magnitude: -5, target: 'all', name: 'bad' }]; }, c => { c.products[0].dailyDemand = 99999; }, c => { c.version = 2; }]) {
    const c = createDemoScenario(); mutate(c); assert.throws(() => assertConfig(c), /Invalid scenario/);
  }
});
test('ERP import subtracts reservations, pools warehouses, keeps stores separate and excludes real demand/work', () => {
  const snapshot = { as_of: '2026-12-01T18:00:00Z', items: [{ id: 'bike', name: 'Live Bike', item_type: 'bike', standard_cost: 70 }, { id: 'wheel', name: 'Live Wheel', item_type: 'component', standard_cost: 25, lead_time_days: 3, supplier_id: 'supplier' }], locations: [{ id: 'wh', name: 'Warehouse', city: 'Logan', location_type: 'warehouse' }, { id: 'st', name: 'Store', city: 'Logan', location_type: 'storefront' }], inventory: [{ item_id: 'wheel', location_id: 'wh', on_hand: 12, reserved: 4 }, { item_id: 'bike', location_id: 'st', on_hand: 4, reserved: 1 }], bom: [{ parent_item_id: 'bike', component_item_id: 'wheel', quantity_per: 2 }], purchase_orders: [{ location_id: 'wh', status: 'partially_received', expected_at: null, lines: [{ item_id: 'wheel', quantity_ordered: 10, quantity_received: 3 }] }] };
  const before = structuredClone(snapshot), c = scenarioFromSnapshot(snapshot, [{ id: 'bike', sale_price: 123 }]);
  assert.equal(c.parts[0].opening, 8); assert.equal(c.cities[0].opening.bike, 3); assert.equal(c.products[0].price, 123); assert.equal(c.openingPurchases[0].quantity, 7); assert.equal(c.openingPurchases[0].due, 1);
  assert.deepEqual(snapshot, before); const first = createSimState(c); assert.equal(first.orders.length, 0); assert.equal(first.builds.length, 0);
  assert(reconciliation(c, first).balanced); assert.throws(() => scenarioFromSnapshot(snapshot, []), /stored sale price/);
});
test('the horizon caps stepping and derived KPIs handle an empty day-zero ledger', () => {
  const c = simple(), first = createSimState(c), m = simulationMetrics(first);
  assert.equal(m.service, null); assert.equal(m.onTime, null); assert.equal(m.cycleDays, null);
  const final = runSimulation(c, 100).at(-1); assert.equal(final.day, 14); assert.equal(advanceSimulation(c, final), final);
});


test('quality splits preserve every cent even with fractional-cent weighted batch costs', () => {
  const c = simple(); c.products[0].dailyDemand = 2; c.parts[0].cost = .005; c.parts[0].opening = 1000; c.bom[0].quantity = 1; c.laborCost = 0; c.defectRate = .5;
  const states = runSimulation(c);
  assert(states.at(-1).builds.some(b => b.good === 1 && b.scrap === 1));
  for (const s of states) assert.equal(reconciliation(c, s).financeDifference, 0, `day ${s.day}`);
});
