import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { erpFixture } from './helpers/erp-fixture.mjs';
const code = ts.transpileModule(readFileSync(new URL('../src/lib/production-capacity.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { productionCapacity } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const base = () => ({
  as_of: '2026-12-01T20:00:00Z',
  items: [{ id: 'bike', name: 'Mountain Bike', item_type: 'bike' }, { id: 'wheel', name: 'Mountain Wheel', item_type: 'component' }, { id: 'frame', name: 'Mountain Frame', item_type: 'component' }],
  locations: [{ id: 'logan', location_type: 'warehouse' }, { id: 'provo', location_type: 'warehouse' }, { id: 'store', location_type: 'storefront' }],
  bom: [{ parent_item_id: 'bike', component_item_id: 'wheel', quantity_per: 2 }, { parent_item_id: 'bike', component_item_id: 'frame', quantity_per: 1 }],
  inventory: [{ item_id: 'wheel', location_id: 'logan', on_hand: 11, reserved: 3 }, { item_id: 'frame', location_id: 'logan', on_hand: 6, reserved: 0 }, { item_id: 'wheel', location_id: 'provo', on_hand: 100, reserved: 0 }, { item_id: 'frame', location_id: 'provo', on_hand: 9, reserved: 0 }],
  purchase_orders: [], production_orders: [], demand: [], links: [],
});
test('capacity floors every BOM part after reservations, stays in one warehouse and leaves input unchanged', () => {
  const snapshot = base(), before = structuredClone(snapshot), result = productionCapacity(snapshot, 'bike', 'logan', 5);
  assert.deepEqual(snapshot, before); assert.equal(result.maxBuildable, 4); assert.equal(result.canRelease, false);
  assert.deepEqual(result.materials.map(p => [p.available, p.required, p.missing, p.bikesPossible, p.limiting]), [[8, 10, 2, 4, true], [6, 5, 0, 6, false]]);
  assert.equal(productionCapacity(snapshot, 'bike', 'logan', 4).canRelease, true);
  assert.equal(productionCapacity(snapshot, 'bike', 'provo', 5).maxBuildable, 9);
});
test('only outstanding open PO quantities inform next steps; incoming stock never raises buildable capacity', () => {
  const snapshot = base();
  snapshot.purchase_orders = [
    { location_id: 'logan', status: 'partially_received', lines: [{ item_id: 'wheel', quantity_ordered: 10, quantity_received: 3 }] },
    ...['draft', 'cancelled', 'received', 'closed'].map(status => ({ location_id: 'logan', status, lines: [{ item_id: 'wheel', quantity_ordered: 100, quantity_received: 0 }] })),
    { location_id: 'provo', status: 'sent', lines: [{ item_id: 'wheel', quantity_ordered: 100, quantity_received: 0 }] },
  ];
  const result = productionCapacity(snapshot, 'bike', 'logan', 9);
  assert.equal(result.maxBuildable, 4); assert.equal(result.canRelease, false);
  assert.deepEqual([result.materials[0].incoming, result.materials[0].missing, result.materials[0].buy], [7, 10, 3]);
});
test('all tied limiting parts are visible, including zero stock, and invalid requested quantities cannot release', () => {
  const snapshot = base(); snapshot.inventory[0].on_hand = 3; snapshot.inventory[1].on_hand = 0;
  const result = productionCapacity(snapshot, 'bike', 'logan', 1);
  assert.equal(result.maxBuildable, 0); assert(result.materials.every(p => p.limiting)); assert.equal(result.canRelease, false);
  for (const quantity of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
    const invalid = productionCapacity(base(), 'bike', 'logan', quantity);
    assert.equal(invalid.requested, null); assert.equal(invalid.canRelease, false); assert.equal(invalid.materials[0].required, null);
  }
});
test('missing inventory, BOM or valid warehouse is unconfirmed rather than a misleading zero or ready build', () => {
  for (const change of [s => { s.bom = []; }, s => { s.inventory = []; }, s => { s.inventory[0].reserved = 12; }, s => { s.inventory[0].on_hand = NaN; }, s => { s.bom[0].quantity_per = 0; }, s => { s.bom.push(s.bom[0]); }]) {
    const snapshot = base(); change(snapshot); const result = productionCapacity(snapshot, 'bike', 'logan', 1);
    assert.equal(result.maxBuildable, null); assert.equal(result.canRelease, false); assert(result.issue);
  }
  for (const result of [productionCapacity(null, 'bike', 'logan', 1), productionCapacity(base(), 'bike', 'store', 1), productionCapacity(base(), 'missing', 'logan', 1)]) assert.equal(result.maxBuildable, null);
});
test('Postgres numeric strings and already-issued work use actual remaining physical stock', () => {
  const snapshot = base(); snapshot.bom[0].quantity_per = '2'; snapshot.inventory[0].on_hand = '11'; snapshot.inventory[0].reserved = '3';
  snapshot.production_orders = [{ item_id: 'bike', location_id: 'logan', quantity_started: 99, components_issued: true, status: 'released' }];
  assert.equal(productionCapacity(snapshot, 'bike', 'logan', 1).maxBuildable, 4);
});
test('displayed capacity agrees with actual SQL release validation and drops after components are issued once', async () => {
  const f = await erpFixture();
  try {
    const { bike, part } = await f.products(), second = await f.products();
    await f.db.query('insert into public.bom_lines(parent_item_id,component_item_id,quantity_per) values($1,$2,1)', [bike, second.part]);
    await f.db.query('update public.inventory set on_hand=11,reserved=1 where item_id=$1 and location_id=$2', [part, f.warehouse]);
    await f.db.query('update public.inventory set on_hand=3,reserved=1 where item_id=$1 and location_id=$2', [second.part, f.warehouse]);
    await f.db.query('select public.create_purchase_order($1,$2,$3::jsonb)', [f.supplier, f.warehouse, JSON.stringify([{ item_id: second.part, quantity: 10, unit_cost: 5 }])]);
    const read = async () => (await f.one('select public.fulfillment_snapshot() snapshot')).snapshot;
    const result = productionCapacity(await read(), bike, f.warehouse, 3);
    assert.equal(result.maxBuildable, 2); assert.equal(result.canRelease, false);
    const before = await f.one('select sum(on_hand) units from public.inventory where location_id=$1', [f.warehouse]);
    await assert.rejects(f.db.query('select public.create_production_order($1,$2,3)', [bike, f.warehouse]), /Insufficient/);
    assert.deepEqual(await f.one('select sum(on_hand) units from public.inventory where location_id=$1', [f.warehouse]), before);
    const work = (await f.one('select public.create_production_order($1,$2,2) id', [bike, f.warehouse])).id;
    assert.equal(productionCapacity(await read(), bike, f.warehouse, 1).maxBuildable, 0);
    assert.equal(Number((await f.one('select rolled_up_cost from public.production_orders where id=$1', [work])).rolled_up_cost), 30);
    const afterIssue = await f.one('select on_hand,reserved from public.inventory where item_id=$1 and location_id=$2', [part, f.warehouse]);
    assert.deepEqual(afterIssue, { on_hand: 7, reserved: 1 });
    await f.db.query('select public.complete_production_order($1,2,0,null)', [work]);
    assert.deepEqual(await f.one('select on_hand,reserved from public.inventory where item_id=$1 and location_id=$2', [part, f.warehouse]), afterIssue);
    assert.equal((await f.one('select on_hand from public.inventory where item_id=$1 and location_id=$2', [bike, f.warehouse])).on_hand, 2);
  } finally { await f.db.close(); }
});
