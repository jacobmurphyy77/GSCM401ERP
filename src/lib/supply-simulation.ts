/** Deterministic, isolated teaching model. No database writes or payment calls. */
export type SimProduct = { id: string; name: string; dailyDemand: number; price: number; openingFactory: number; color: string };
export type SimPart = { id: string; name: string; supplier: string; cost: number; leadDays: number; opening: number };
export type SimCity = { id: string; name: string; share: number; opening: Record<string, number> };
export type SimRecipe = { productId: string; partId: string; quantity: number };
export type DisruptionKind = 'demand' | 'supplier' | 'capacity' | 'transport';
export type SimDisruption = { id: string; kind: DisruptionKind; start: number; duration: number; magnitude: number; target: string; name: string };
export type SimConfig = {
  version: 1; name: string; source: string; seed: number; horizon: number;
  demandMultiplier: number; variability: number; capacity: number; buildDays: number; defectRate: number;
  leadMultiplier: number; reliability: number; lateDays: number; safetyDays: number; coverDays: number; batchSize: number;
  transitDays: number; dispatchCapacity: number; promiseDays: number; laborCost: number; freightCost: number;
  overhead: number; holdingRate: number; openingCash: number; autoPurchase: boolean; expedite: boolean;
  products: SimProduct[]; parts: SimPart[]; cities: SimCity[]; bom: SimRecipe[]; disruptions: SimDisruption[];
  openingPurchases: { partId: string; quantity: number; due: number; unitCost: number }[];
};
export type SimBin = { quantity: number; value: number };
export type SimOrder = { id: string; day: number; due: number; productId: string; cityId: string; quantity: number; delivered: number; price: number; lastDelivery: number | null };
export type SimPurchase = { id: string; partId: string; quantity: number; unitCost: number; placed: number; due: number; received: boolean; late: boolean };
export type SimBuild = { id: string; productId: string; quantity: number; start: number; due: number; unitCost: number; good: number | null; scrap: number | null };
export type SimShipment = { id: string; productId: string; cityId: string; quantity: number; unitCost: number; sent: number; due: number; arrived: boolean };
export type SimEvent = { id: string; day: number; kind: 'demand' | 'supply' | 'production' | 'shipping' | 'delivery' | 'disruption' | 'decision'; title: string; detail: string; recordId?: string };
export type SimTotals = { demand: number; delivered: number; onTime: number; sameDay: number; revenue: number; cogs: number; purchases: number; labor: number; scrap: number; freight: number; overhead: number; holding: number; started: number; good: number; rejected: number; blocked: number; capacity: number; leadDays: number };
export type SimState = {
  day: number; parts: Record<string, SimBin>; factory: Record<string, SimBin>; stores: Record<string, SimBin>;
  orders: SimOrder[]; purchases: SimPurchase[]; builds: SimBuild[]; shipments: SimShipment[]; events: SimEvent[];
  totals: SimTotals; daily: SimTotals; cash: number; applied: string[];
  openingValue: number; openingParts: Record<string, number>; openingFinished: Record<string, number>;
  policyHistory: { day: number; policy: string }[];
};
export type MaterialProjection = { part: SimPart; gross: number; available: number; incoming: number; net: number; order: number; cost: number; lead: number; receiptDay: number; daysCover: number | null };

const round = (v: number) => { const result = Math.round((v + Number.EPSILON) * 100) / 100; return result === 0 ? 0 : result; };
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const storeKey = (city: string, product: string) => `${city}:${product}`;
const bin = (quantity = 0, cost = 0): SimBin => ({ quantity, value: round(quantity * cost) });
const emptyTotals = (): SimTotals => ({ demand: 0, delivered: 0, onTime: 0, sameDay: 0, revenue: 0, cogs: 0, purchases: 0, labor: 0, scrap: 0, freight: 0, overhead: 0, holding: 0, started: 0, good: 0, rejected: 0, blocked: 0, capacity: 0, leadDays: 0 });
// Keyed random draws keep customer demand identical when policies consume different amounts of randomness.
function random(seed: number, ...keys: (string | number)[]) {
  let n = seed | 0;
  for (const char of keys.join(':')) { n = Math.imul(n ^ char.charCodeAt(0), 16777619); n ^= n >>> 13; }
  n = Math.imul(n ^ (n >>> 16), 2246822507); n = Math.imul(n ^ (n >>> 13), 3266489909);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function event(s: SimState, kind: SimEvent['kind'], title: string, detail: string, recordId?: string) {
  s.events.push({ id: `E${s.events.length + 1}`, day: s.day, kind, title, detail, recordId });
}
function add(s: SimState, key: keyof SimTotals, value: number) { s.totals[key] = round(s.totals[key] + value); s.daily[key] = round(s.daily[key] + value); }
function put(target: SimBin, quantity: number, value: number) { target.quantity += quantity; target.value = round(target.value + value); }
function take(target: SimBin, quantity: number) {
  if (quantity < 0 || quantity > target.quantity) throw new Error('Simulation tried to consume unavailable inventory.');
  const value = quantity === target.quantity ? target.value : round(target.value / target.quantity * quantity);
  target.quantity -= quantity; target.value = round(target.value - value); return value;
}
const active = (c: SimConfig, day: number, kind: DisruptionKind, target = 'all') => c.disruptions.filter(e => e.kind === kind && day >= e.start && day < e.start + e.duration && (e.target === 'all' || e.target === target));
export const forecast = (c: SimConfig, p: SimProduct, day: number) => p.dailyDemand * c.demandMultiplier * Math.min(10, active(c, day, 'demand', p.id).reduce((v, e) => v * e.magnitude, 1));
const lead = (c: SimConfig, p: SimPart) => Math.max(1, Math.ceil(p.leadDays * c.leadMultiplier * (c.expedite ? .5 : 1)));
export function createDemoScenario(): SimConfig {
  const products: SimProduct[] = [
    ['street', 'Street Bike', 3, 899, 510, '#8bb8e8'], ['mountain', 'Mountain Bike', 3, 1299, 760, '#9ac5ac'],
    ['gravel', 'Gravel Bike', 2, 1199, 710, '#d7b780'], ['tri', 'Triathlon Bike', 1, 2499, 1580, '#bcacf1'], ['kids', 'Kids Bike', 3, 299, 165, '#e5a698'],
  ].map(([id, name, demand, price, , color]) => ({ id: String(id), name: String(name), dailyDemand: Number(demand), price: Number(price), openingFactory: 2, color: String(color) }));
  const costs = [510, 760, 710, 1580, 165];
  const families = [ ['frame', 'Frame', 1, 240, 8], ['wheel', 'Wheel', 2, 55, 5], ['tire', 'Tire', 2, 22, 4], ['brake', 'Brake set', 1, 35, 6], ['drive', 'Drivetrain', 1, 95, 10], ['seat', 'Saddle', 1, 24, 4], ['bar', 'Handlebar', 1, 41, 5] ];
  const parts: SimPart[] = [], bom: SimRecipe[] = [];
  products.forEach((product, i) => families.forEach(([id, name, quantity, cost, days]) => {
    const partId = `${product.id}-${id}`;
    parts.push({ id: partId, name: `${product.name.replace(' Bike', '')} ${String(name).toLowerCase()}`, supplier: ['frame', 'drive'].includes(String(id)) ? 'Summit Precision' : ['wheel', 'tire'].includes(String(id)) ? 'Canyon Components' : 'Alpine Cycle Supply', cost: round(Number(cost) / 589 * costs[i]), leadDays: Number(days), opening: product.dailyDemand * Number(quantity) * 7 });
    bom.push({ productId: product.id, partId, quantity: Number(quantity) });
  }));
  return { version: 1, name: 'Wasatch / balanced network', source: 'Learning scenario · editable synthetic inputs', seed: 401, horizon: 56,
    demandMultiplier: 1, variability: .25, capacity: 16, buildDays: 2, defectRate: .03, leadMultiplier: 1, reliability: .92, lateDays: 3,
    safetyDays: 3, coverDays: 7, batchSize: 5, transitDays: 2, dispatchCapacity: 16, promiseDays: 7, laborCost: 32,
    freightCost: 8, overhead: 100, holdingRate: .24, openingCash: 100000, autoPurchase: true, expedite: false,
    products, parts, bom, cities: [{ id: 'logan', name: 'Logan', share: 30, opening: Object.fromEntries(products.map(p => [p.id, 3])) }, { id: 'slc', name: 'Salt Lake City', share: 45, opening: Object.fromEntries(products.map(p => [p.id, 4])) }, { id: 'provo', name: 'Provo', share: 25, opening: Object.fromEntries(products.map(p => [p.id, 3])) }], disruptions: [], openingPurchases: [] };
}
export function createSimState(c: SimConfig): SimState {
  assertConfig(c);
  const s: SimState = { day: 0, parts: {}, factory: {}, stores: {}, orders: [], purchases: [], builds: [], shipments: [], events: [], totals: emptyTotals(), daily: emptyTotals(), cash: c.openingCash, applied: [], openingValue: 0, openingParts: {}, openingFinished: {}, policyHistory: [] };
  for (const part of c.parts) { s.parts[part.id] = bin(part.opening, part.cost); s.openingParts[part.id] = part.opening; }
  for (const p of c.products) {
    const unit = sum(c.bom.filter(b => b.productId === p.id).map(b => b.quantity * c.parts.find(part => part.id === b.partId)!.cost)) + c.laborCost;
    s.factory[p.id] = bin(p.openingFactory, unit);
    s.openingFinished[p.id] = p.openingFactory;
    for (const city of c.cities) { s.stores[storeKey(city.id, p.id)] = bin(city.opening[p.id], unit); s.openingFinished[p.id] += city.opening[p.id]; }
  }
  c.openingPurchases.forEach((p, i) => s.purchases.push({ id: `OPEN-${i + 1}`, ...p, placed: 0, received: false, late: p.due <= 0 }));
  // Imported open POs are treated as prepaid opening pipeline assets; no fabricated historical cash flow.
  s.openingValue = inventoryValue(s);
  event(s, 'decision', 'Network initialized', `${c.products.length} bike models, ${c.parts.length} components, ${c.cities.length} stores. ${c.source}.`);
  return s;
}
export function inventoryValue(s: SimState) {
  return round(sum([...Object.values(s.parts), ...Object.values(s.factory), ...Object.values(s.stores)].map(b => b.value)) + sum(s.purchases.filter(p => !p.received).map(p => p.quantity * p.unitCost)) + sum(s.builds.filter(b => b.good === null).map(b => b.quantity * b.unitCost)) + sum(s.shipments.filter(p => !p.arrived).map(p => p.quantity * p.unitCost)));
}
export function backlog(s: SimState, productId?: string, cityId?: string) { return sum(s.orders.filter(o => (!productId || o.productId === productId) && (!cityId || o.cityId === cityId)).map(o => o.quantity - o.delivered)); }
export function finishedUnits(s: SimState, productId: string) { return s.factory[productId].quantity + sum(Object.entries(s.stores).filter(([key]) => key.endsWith(`:${productId}`)).map(([, b]) => b.quantity)) + sum(s.shipments.filter(t => t.productId === productId && !t.arrived).map(t => t.quantity)); }
export function materialPlan(c: SimConfig, s: SimState): MaterialProjection[] {
  const builds = new Map<string, number[]>();
  const longest = Math.max(...c.parts.map(p => lead(c, p))) + c.safetyDays + c.coverDays;
  for (const p of c.products) {
    let pool = finishedUnits(s, p.id) + sum(s.builds.filter(b => b.productId === p.id && b.good === null).map(b => b.quantity));
    const days = [];
    for (let d = 1; d <= longest; d++) {
      let demand = forecast(c, p, s.day + d) + (d === 1 ? backlog(s, p.id) : 0);
      const served = Math.min(pool, demand); pool -= served; demand -= served; days.push(demand);
    }
    builds.set(p.id, days);
  }
  return c.parts.map(part => {
    const days = lead(c, part) + c.safetyDays + c.coverDays;
    const gross = Math.ceil(sum(c.bom.filter(b => b.partId === part.id).map(b => sum(builds.get(b.productId)!.slice(0, days)) * b.quantity)));
    const available = s.parts[part.id].quantity;
    const incoming = sum(s.purchases.filter(p => p.partId === part.id && !p.received).map(p => p.quantity));
    const net = Math.max(0, gross - available - incoming);
    const order = Math.ceil(net / c.batchSize) * c.batchSize;
    const dailyUse = sum(c.bom.filter(b => b.partId === part.id).map(b => forecast(c, c.products.find(p => p.id === b.productId)!, s.day + 1) * b.quantity));
    return { part, gross, available, incoming, net, order, cost: round(order * part.cost * (c.expedite ? 1.25 : 1)), lead: lead(c, part), receiptDay: s.day + lead(c, part), daysCover: dailyUse ? available / dailyUse : null };
  });
}
function fulfill(c: SimConfig, s: SimState) {
  for (const order of s.orders) {
    const stock = s.stores[storeKey(order.cityId, order.productId)];
    const qty = Math.min(order.quantity - order.delivered, stock.quantity);
    if (!qty) continue;
    const cost = take(stock, qty), revenue = round(qty * order.price);
    order.delivered += qty; order.lastDelivery = s.day;
    add(s, 'delivered', qty); add(s, 'revenue', revenue); add(s, 'cogs', cost); s.cash = round(s.cash + revenue);
    add(s, 'leadDays', qty * (s.day - order.day));
    if (s.day <= order.due) add(s, 'onTime', qty);
    if (s.day === order.day) add(s, 'sameDay', qty);
    event(s, 'delivery', `${qty} ${c.products.find(p => p.id === order.productId)!.name} delivered`, `${c.cities.find(city => city.id === order.cityId)!.name} · ${order.id} · ${s.day - order.day} days from order · ${s.day <= order.due ? 'on time' : 'late'}.`, order.id);
  }
}
export function advanceSimulation(c: SimConfig, previous: SimState): SimState {
  if (previous.day >= c.horizon) return previous;
  const s = structuredClone(previous); s.day++; s.daily = emptyTotals();
  const policy = JSON.stringify([c.demandMultiplier, c.variability, c.capacity, c.buildDays, c.defectRate, c.leadMultiplier, c.reliability, c.lateDays, c.safetyDays, c.coverDays, c.batchSize, c.transitDays, c.dispatchCapacity, c.promiseDays, c.laborCost, c.freightCost, c.overhead, c.holdingRate, c.autoPurchase, c.expedite, c.disruptions]);
  if (policy !== s.policyHistory.at(-1)?.policy) { s.policyHistory.push({ day: s.day, policy }); if (s.day > 1) event(s, 'decision', 'Operating policy updated', 'New settings affect this day onward. Earlier receipts, costs and customer promises stay unchanged.'); }
  for (const e of c.disruptions.filter(e => e.start === s.day && !s.applied.includes(e.id))) {
    s.applied.push(e.id); event(s, 'disruption', e.name, `${e.duration} days · ${e.kind === 'demand' ? `${e.magnitude}× demand` : e.kind === 'capacity' ? `${Math.round(e.magnitude * 100)}% production capacity` : `+${e.magnitude} days of delay`} · ${e.target === 'all' ? 'entire network' : e.target}.`);
    if (e.kind === 'supplier') for (const p of s.purchases.filter(p => !p.received && (e.target === 'all' || e.target === p.partId))) { p.due += e.magnitude; p.late = true; }
    if (e.kind === 'transport') for (const t of s.shipments.filter(t => !t.arrived && (e.target === 'all' || e.target === t.cityId))) t.due += e.magnitude;
  }
  for (const p of s.purchases.filter(p => !p.received && p.due <= s.day)) {
    put(s.parts[p.partId], p.quantity, round(p.quantity * p.unitCost)); p.received = true;
    event(s, 'supply', `${p.quantity} ${c.parts.find(part => part.id === p.partId)!.name} received`, `${p.id} · materials are now available to production.`, p.id);
  }
  for (const b of s.builds.filter(b => b.good === null && b.due <= s.day)) {
    b.scrap = Array.from({ length: b.quantity }, (_, i) => random(c.seed, 'qc', b.id, i) < c.defectRate).filter(Boolean).length; b.good = b.quantity - b.scrap;
    const scrapValue = round(b.scrap * b.unitCost);
    // Allocate the rounding remainder to good output: never create a cent when a batch is split.
    const goodValue = round(round(b.quantity * b.unitCost) - scrapValue);
    put(s.factory[b.productId], b.good, goodValue);
    add(s, 'good', b.good); add(s, 'rejected', b.scrap); add(s, 'scrap', scrapValue);
    event(s, 'production', `${b.good} bikes passed quality`, `${b.id} · ${c.products.find(p => p.id === b.productId)!.name} · ${b.scrap} scrapped; components and assembly cost written off.`, b.id);
  }
  for (const t of s.shipments.filter(t => !t.arrived && t.due <= s.day)) {
    put(s.stores[storeKey(t.cityId, t.productId)], t.quantity, round(t.quantity * t.unitCost)); t.arrived = true;
    event(s, 'shipping', `${t.quantity} bikes arrived in ${c.cities.find(city => city.id === t.cityId)!.name}`, `${t.id} · store stock replenished before customer handoff.`, t.id);
  }
  const share = sum(c.cities.map(city => city.share));
  for (const p of c.products) for (const city of c.cities) {
    const expected = forecast(c, p, s.day) * city.share / share;
    const varied = expected * (1 + (random(c.seed, 'demand', s.day, p.id, city.id) * 2 - 1) * c.variability);
    const quantity = Math.floor(varied) + (random(c.seed, 'fraction', s.day, p.id, city.id) < varied % 1 ? 1 : 0);
    if (!quantity) continue;
    const order: SimOrder = { id: `SO-${String(s.orders.length + 1).padStart(4, '0')}`, day: s.day, due: s.day + c.promiseDays, productId: p.id, cityId: city.id, quantity, delivered: 0, price: p.price, lastDelivery: null };
    s.orders.push(order); add(s, 'demand', quantity);
  }
  event(s, 'demand', `${s.daily.demand} bikes ordered`, 'Demand is seeded by day, model and city. Changing procurement or capacity never changes these random draws.');
  fulfill(c, s);
  // Factory starts are limited by both daily capacity and the scarcest BOM component.
  let capacity = Math.floor(c.capacity * active(c, s.day, 'capacity').reduce((v, e) => v * e.magnitude, 1));
  add(s, 'capacity', capacity);
  const needs = c.products.map(p => ({ product: p, need: Math.max(0, Math.ceil(backlog(s, p.id) + forecast(c, p, s.day + 1) * c.safetyDays - finishedUnits(s, p.id) - sum(s.builds.filter(b => b.productId === p.id && b.good === null).map(b => b.quantity)))) })).sort((a, b) => b.need / Math.max(1, forecast(c, b.product, s.day + 1)) - a.need / Math.max(1, forecast(c, a.product, s.day + 1)));
  for (const { product: p, need } of needs) {
    const recipe = c.bom.filter(b => b.productId === p.id);
    const possible = Math.min(...recipe.map(b => Math.floor(s.parts[b.partId].quantity / b.quantity)));
    const desired = Math.min(capacity, need), qty = Math.min(possible, desired);
    if (desired > qty) { add(s, 'blocked', desired - qty); const blockers = recipe.filter(b => s.parts[b.partId].quantity < desired * b.quantity).map(b => c.parts.find(part => part.id === b.partId)!.name); event(s, 'production', `${desired - qty} ${p.name} starts blocked`, `Missing material: ${blockers.join(', ')}.`); }
    if (!qty) continue;
    const material = sum(recipe.map(b => take(s.parts[b.partId], qty * b.quantity)));
    const labor = round(qty * c.laborCost); add(s, 'labor', labor); s.cash = round(s.cash - labor);
    // Preserve cent-level material valuation exactly across a batch.
    const unitCost = (material + labor) / qty;
    const build: SimBuild = { id: `WO-${String(s.builds.length + 1).padStart(4, '0')}`, productId: p.id, quantity: qty, start: s.day, due: s.day + c.buildDays, unitCost, good: null, scrap: null };
    s.builds.push(build); add(s, 'started', qty); capacity -= qty;
    event(s, 'production', `${qty} ${p.name} started`, `${build.id} · ${recipe.length} BOM lines issued · ready for quality on day ${build.due}.`, build.id);
  }
  if (c.autoPurchase) for (const plan of materialPlan(c, s).filter(p => p.order > 0)) {
    const late = random(c.seed, 'supplier', s.day, plan.part.id) > c.reliability;
    const extra = sum(active(c, s.day, 'supplier', plan.part.id).map(e => e.magnitude));
    const unitCost = round(plan.part.cost * (c.expedite ? 1.25 : 1));
    const po: SimPurchase = { id: `PO-${String(s.purchases.length + 1).padStart(4, '0')}`, partId: plan.part.id, quantity: plan.order, unitCost, placed: s.day, due: s.day + plan.lead + (late ? c.lateDays : 0) + extra, received: false, late: late || extra > 0 };
    s.purchases.push(po); const paid = round(po.quantity * po.unitCost); add(s, 'purchases', paid); s.cash = round(s.cash - paid);
    event(s, 'supply', `${po.quantity} ${plan.part.name} purchased`, `${po.id} · ${plan.part.supplier} · due day ${po.due}${c.expedite ? ' · expedited at 25% premium' : ''}${po.late ? ' · supplier delay' : ''}.`, po.id);
  }
  let dispatch = c.dispatchCapacity;
  const lanes = c.products.flatMap(p => c.cities.map(city => ({ p, city, waiting: backlog(s, p.id, city.id) }))).sort((a, b) => b.waiting - a.waiting);
  for (const { p, city, waiting } of lanes) {
    const moving = sum(s.shipments.filter(t => !t.arrived && t.productId === p.id && t.cityId === city.id).map(t => t.quantity));
    const target = Math.ceil(forecast(c, p, s.day + 1) * city.share / share * c.safetyDays);
    const qty = Math.min(dispatch, s.factory[p.id].quantity, Math.max(0, waiting + target - s.stores[storeKey(city.id, p.id)].quantity - moving));
    if (!qty) continue;
    const cost = take(s.factory[p.id], qty);
    const extra = sum(active(c, s.day, 'transport', city.id).map(e => e.magnitude));
    const shipment: SimShipment = { id: `TR-${String(s.shipments.length + 1).padStart(4, '0')}`, productId: p.id, cityId: city.id, quantity: qty, unitCost: cost / qty, sent: s.day, due: s.day + c.transitDays + extra, arrived: false };
    s.shipments.push(shipment); dispatch -= qty; const freight = round(qty * c.freightCost); add(s, 'freight', freight); s.cash = round(s.cash - freight);
    event(s, 'shipping', `${qty} ${p.name} dispatched to ${city.name}`, `${shipment.id} · arrives day ${shipment.due}.`, shipment.id);
  }
  add(s, 'overhead', c.overhead);
  const holding = round(inventoryValue(s) * c.holdingRate / 365); add(s, 'holding', holding);
  s.cash = round(s.cash - c.overhead - holding);
  return s;
}
export function simulationMetrics(s: SimState) {
  const t = s.totals;
  return { backlog: backlog(s), service: t.demand ? t.delivered / t.demand : null, onTime: t.delivered ? t.onTime / t.delivered : null, sameDay: t.demand ? t.sameDay / t.demand : null,
    profit: round(t.revenue - t.cogs - t.scrap - t.freight - t.overhead - t.holding), inventory: inventoryValue(s), utilization: t.capacity ? t.started / t.capacity : null,
    overdue: sum(s.orders.filter(o => o.due < s.day).map(o => o.quantity - o.delivered)), inProduction: sum(s.builds.filter(b => b.good === null).map(b => b.quantity)), inTransit: sum(s.shipments.filter(t => !t.arrived).map(t => t.quantity)),
    materialUnits: sum(Object.values(s.parts).map(b => b.quantity)), incoming: sum(s.purchases.filter(p => !p.received).map(p => p.quantity)),
    cycleDays: t.delivered ? t.leadDays / t.delivered : null };
}
/** Physical conservation plus financial balance, useful for classroom explanation and regression tests. */
export function reconciliation(c: SimConfig, s: SimState) {
  const parts = c.parts.map(p => {
    const received = sum(s.purchases.filter(po => po.partId === p.id && po.received).map(po => po.quantity));
    const issued = sum(c.bom.filter(b => b.partId === p.id).map(b => sum(s.builds.filter(w => w.productId === b.productId).map(w => w.quantity)) * b.quantity));
    return { id: p.id, difference: (s.openingParts[p.id] + received - issued) - s.parts[p.id].quantity };
  });
  const products = c.products.map(p => ({ id: p.id, difference: s.openingFinished[p.id] + sum(s.builds.filter(w => w.productId === p.id).map(w => w.good ?? 0)) - finishedUnits(s, p.id) - sum(s.orders.filter(o => o.productId === p.id).map(o => o.delivered)) }));
  const m = simulationMetrics(s);
  const financeDifference = round((s.cash + m.inventory) - (c.openingCash + s.openingValue + m.profit));
  return { parts, products, demandDifference: s.totals.demand - s.totals.delivered - m.backlog, buildDifference: s.totals.started - s.totals.good - s.totals.rejected - m.inProduction, financeDifference, balanced: parts.every(p => p.difference === 0) && products.every(p => p.difference === 0) && financeDifference === 0 && s.totals.demand === s.totals.delivered + m.backlog && s.totals.started === s.totals.good + s.totals.rejected + m.inProduction };
}
export function runSimulation(c: SimConfig, days = c.horizon): SimState[] { const states = [createSimState(c)]; for (let d = 0; d < Math.min(days, c.horizon); d++) states.push(advanceSimulation(c, states.at(-1)!)); return states; }

export function assertConfig(value: unknown): asserts value is SimConfig {
  const fail = (message: string): never => { throw new Error(`Invalid scenario: ${message}`); };
  if (!value || typeof value !== 'object') fail('expected a scenario object.');
  const c = value as SimConfig;
  if (c.version !== 1 || typeof c.name !== 'string' || c.name.length > 120 || typeof c.source !== 'string' || c.source.length > 300) fail('unsupported format or name.');
  const number = (v: unknown, min: number, max: number, integer = false) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isSafeInteger(v))) fail(`numeric input must be ${integer ? 'a whole number ' : ''}between ${min} and ${max}.`); };
  number(c.seed, 0, 2147483647, true); number(c.horizon, 7, 120, true);
  for (const key of ['demandMultiplier', 'leadMultiplier'] as const) number(c[key], .1, 5);
  for (const key of ['variability', 'defectRate', 'reliability', 'holdingRate'] as const) number(c[key], 0, 1);
  for (const key of ['capacity', 'dispatchCapacity'] as const) number(c[key], 0, 200, true);
  for (const key of ['buildDays', 'transitDays', 'promiseDays', 'coverDays', 'batchSize'] as const) number(c[key], 1, 60, true);
  number(c.safetyDays, 0, 30, true); number(c.lateDays, 0, 30, true);
  for (const key of ['laborCost', 'freightCost', 'overhead'] as const) number(c[key], 0, 10000);
  number(c.openingCash, 0, 10000000);
  if (typeof c.autoPurchase !== 'boolean' || typeof c.expedite !== 'boolean') fail('purchase policies must be true or false.');
  for (const [rows, max] of [[c.products, 10], [c.parts, 100], [c.cities, 10]] as const) {
    if (!Array.isArray(rows) || !rows.length || rows.length > max) fail('invalid network size.');
    const ids = new Set<string>();
    for (const row of rows) { if (!row || typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id) || ids.has(row.id) || ['__proto__', 'constructor', 'prototype'].includes(row.id) || typeof row.name !== 'string' || row.name.length > 120) fail('network identifiers must be unique, with valid names.'); ids.add(row.id); }
  }
  const products = new Set(c.products.map(p => p.id)), parts = new Set(c.parts.map(p => p.id)), cities = new Set(c.cities.map(p => p.id));
  for (const p of c.products) { number(p.dailyDemand, 0, 30); number(p.price, 0, 100000); number(p.openingFactory, 0, 10000, true); if (typeof p.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(p.color)) fail('product colors must be six-digit hex.'); }
  for (const p of c.parts) { number(p.cost, 0, 100000); number(p.leadDays, 1, 60, true); number(p.opening, 0, 100000, true); if (typeof p.supplier !== 'string' || p.supplier.length > 120) fail('invalid supplier name.'); }
  for (const city of c.cities) { number(city.share, 0, 100); if (!city.opening || typeof city.opening !== 'object') fail('missing store stock.'); for (const p of c.products) number(city.opening[p.id], 0, 10000, true); }
  if (!sum(c.cities.map(city => city.share))) fail('at least one city needs demand.');
  if (!Array.isArray(c.bom) || c.bom.length > 200) fail('invalid bill of materials.');
  const recipeKeys = new Set<string>();
  for (const b of c.bom) { if (!b || !products.has(b.productId) || !parts.has(b.partId) || recipeKeys.has(`${b.productId}:${b.partId}`)) fail('invalid or duplicate BOM line.'); recipeKeys.add(`${b.productId}:${b.partId}`); number(b.quantity, 1, 100, true); }
  if (c.products.some(p => !c.bom.some(b => b.productId === p.id))) fail('every bike needs a BOM.');
  if (!Array.isArray(c.disruptions) || c.disruptions.length > 30 || c.disruptions.some(e => !e || typeof e !== 'object') || new Set(c.disruptions.map(e => e.id)).size !== c.disruptions.length) fail('use at most 30 uniquely identified disruptions.');
  for (const e of c.disruptions) {
    if (!e || typeof e.id !== 'string' || e.id.length > 80 || typeof e.name !== 'string' || e.name.length > 120 || !['demand', 'supplier', 'capacity', 'transport'].includes(e.kind)) fail('invalid disruption.');
    number(e.start, 1, 120, true); number(e.duration, 1, 60, true); number(e.magnitude, e.kind === 'capacity' ? 0 : 1, e.kind === 'demand' ? 5 : e.kind === 'capacity' ? 1 : 30, e.kind === 'supplier' || e.kind === 'transport');
    const targets = e.kind === 'demand' ? products : e.kind === 'supplier' ? parts : e.kind === 'transport' ? cities : new Set<string>();
    if (e.target !== 'all' && !targets.has(e.target)) fail('unknown disruption target.');
  }
  if (!Array.isArray(c.openingPurchases) || c.openingPurchases.length > 1000) fail('invalid opening pipeline.');
  for (const p of c.openingPurchases) { if (!p || !parts.has(p.partId)) fail('opening PO refers to an unknown part.'); number(p.quantity, 1, 100000, true); number(p.due, 1, 365, true); number(p.unitCost, 0, 100000); }
}

export type SimulationSnapshot = {
  as_of: string; items: { id: string; name: string; item_type: string; standard_cost: number; lead_time_days?: number; supplier_id?: string | null }[];
  locations: { id: string; name: string; city: string; location_type: string }[];
  inventory: { item_id: string; location_id: string; on_hand: number; reserved: number }[];
  bom: { parent_item_id: string; component_item_id: string; quantity_per: number }[];
  purchase_orders: { status: string; expected_at: string | null; location_id: string; lines: { item_id: string; quantity_ordered: number; quantity_received: number }[] }[];
};
export function scenarioFromSnapshot(snapshot: SimulationSnapshot, prices: { id: string; sale_price: number }[]): SimConfig {
  const c = createDemoScenario(), bikes = snapshot.items.filter(p => p.item_type === 'bike');
  const warehouses = new Set(snapshot.locations.filter(l => l.location_type === 'warehouse').map(l => l.id));
  const stores = snapshot.locations.filter(l => l.location_type === 'storefront');
  const stock = (item: string, locationIds: Set<string>) => sum(snapshot.inventory.filter(r => r.item_id === item && locationIds.has(r.location_id)).map(r => Math.max(0, Number(r.on_hand) - Number(r.reserved))));
  c.products = bikes.map((p, i) => { const price = prices.find(row => row.id === p.id); if (!price || !Number.isFinite(Number(price.sale_price))) throw new Error(`A stored sale price is missing for ${p.name}.`); return { id: p.id, name: p.name, price: Number(price.sale_price), dailyDemand: c.products[i % c.products.length].dailyDemand, openingFactory: stock(p.id, warehouses), color: c.products[i % c.products.length].color }; });
  const recipe = snapshot.bom.filter(b => bikes.some(p => p.id === b.parent_item_id));
  c.bom = recipe.map(b => ({ productId: b.parent_item_id, partId: b.component_item_id, quantity: Number(b.quantity_per) }));
  c.parts = snapshot.items.filter(p => recipe.some(b => b.component_item_id === p.id)).map(p => ({ id: p.id, name: p.name, cost: Number(p.standard_cost), leadDays: Math.max(1, Math.round(Number(p.lead_time_days) || 1)), opening: stock(p.id, warehouses), supplier: p.supplier_id ? `ERP supplier ${p.supplier_id.slice(0, 6)}` : 'Supplier not assigned' }));
  c.cities = stores.map(l => ({ id: l.id, name: l.city, share: Math.round(100 / stores.length), opening: Object.fromEntries(c.products.map(p => [p.id, stock(p.id, new Set([l.id]))])) }));
  const captured = new Date(snapshot.as_of); if (!Number.isFinite(captured.getTime())) throw new Error('ERP snapshot timestamp is invalid.');
  c.openingPurchases = snapshot.purchase_orders.filter(p => ['sent', 'partially_received'].includes(p.status) && warehouses.has(p.location_id)).flatMap(p => p.lines.filter(line => c.parts.some(part => part.id === line.item_id) && Number(line.quantity_ordered) > Number(line.quantity_received)).map(line => ({ partId: line.item_id, quantity: Number(line.quantity_ordered) - Number(line.quantity_received), due: p.expected_at && Number.isFinite(Date.parse(p.expected_at)) ? Math.max(1, Math.ceil((Date.parse(p.expected_at) - captured.getTime()) / 86400000)) : 1, unitCost: c.parts.find(part => part.id === line.item_id)!.cost })));
  c.name = 'Wasatch / ERP stock experiment';
  c.source = `ERP snapshot ${captured.toLocaleString('en-US', { timeZone: 'America/Denver' })} MT · pooled warehouses; simulated future demand`;
  assertConfig(c); return c;
}
