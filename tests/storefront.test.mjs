import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/storefront.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { availableStock, calculateCart, isEmployeeRole, parseSavedCart, retailStockLocation, pickupStock, pickupLocationsFor, componentFamily, compatibleBikeName, productPresentation, retailParts, partCollections, partPriceLabel } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString("base64")}`);

const id = "12345678-1234-1234-1234-123456789abc";
const secondId = "87654321-4321-4321-4321-cba987654321";
const items = [{ id, sku: "BIKE-STREET", name: "Street Bike", description: "", sale_price: 899, lead_time_days: 14, item_type: "bike" },
  { id: secondId, sku: "BIKE-KIDS", name: "Kids Bike", description: "", sale_price: 299, lead_time_days: 10, item_type: "bike" }];

test("a multi-item cart discounts the stored subtotal before pickup-store tax", () => {
  const result = calculateCart(items, { [id]: 2, [secondId]: 1 }, 15, 0.073);
  assert.equal(result.units, 3);
  assert.equal(result.subtotal, 2097);
  assert.equal(result.discount, 314.55);
  assert.equal(result.tax, 130.12);
  assert.equal(result.total, 1912.57);
});

test("changing quantities or pickup tax changes the computed total", () => {
  assert.equal(calculateCart(items, { [id]: 1 }, 0, 0.0845).total, 974.97);
  assert.equal(calculateCart(items, { [id]: 1 }, 0, 0.0745).total, 965.98);
  assert.equal(calculateCart(items, { [id]: 2 }, 0, 0.0745).subtotal, 1798);
});

test("unknown catalog IDs and malformed quantities cannot add to totals", () => {
  const result = calculateCart(items, { [id]: -2, [secondId]: 1.5, unknown: 7 }, 0, 0.073);
  assert.equal(result.total, 0);
  assert.equal(result.units, 0);
  assert.deepEqual(result.rows, []);
});

test("saved bags survive reload and discard invalid or corrupted storage", () => {
  assert.deepEqual(parseSavedCart(JSON.stringify({ [id]: 2, [secondId]: -1, unknown: 4 })), { [id]: 2 });
  for (const input of [null, "not json", "[]", "null", JSON.stringify({ [id]: "3" })]) assert.deepEqual(parseSavedCart(input), {});
});

test("availability uses only the selected store and subtracts reservations", () => {
  const stock = [{ item_id: id, location_id: "logan", on_hand: 10, reserved: 4 }, { item_id: id, location_id: "provo", on_hand: 7, reserved: 1 }];
  assert.equal(availableStock(stock, id, "logan"), 6);
  assert.equal(availableStock(stock, id, "provo"), 6);
  assert.equal(availableStock(stock, id, "missing"), 0);
  assert.equal(availableStock([{ item_id: id, location_id: "logan", on_hand: 1, reserved: 3 }], id, "logan"), 0);
});

test("only stored employee roles qualify for the operations workspace", () => {
  for (const role of ["customer", "admin", "", undefined, null, { role: "manager" }]) assert.equal(isEmployeeRole(role), false);
  for (const role of ["sales", "warehouse", "production", "finance", "manager"]) assert.equal(isEmployeeRole(role), true);
});


test("parts use the pickup city's production warehouse while bikes use the storefront", () => {
  const locations = [
    { id: "store", city: "Logan", location_type: "storefront" },
    { id: "warehouse", city: "Logan", location_type: "warehouse" },
    { id: "provo-warehouse", city: "Provo", location_type: "warehouse" },
  ];
  assert.equal(retailStockLocation(items[0], locations[0], locations), "store");
  assert.equal(retailStockLocation({ ...items[0], item_type: "component" }, locations[0], locations), "warehouse");
  assert.equal(retailStockLocation({ ...items[0], item_type: "component" }, { id: "slc", city: "Salt Lake City" }, locations), null);
});

test('pickup availability distinguishes confirmed zero stock from missing inventory data',()=>{
  const location={id:'store',city:'Logan',location_type:'storefront'};
  assert.equal(pickupStock(items[0],location,[location],[]),null);
  assert.equal(pickupStock(items[0],location,[location],[{item_id:id,location_id:'store',on_hand:0,reserved:0}]),0);
  assert.equal(pickupStock(items[0],location,[location],[{item_id:id,location_id:'store',on_hand:4,reserved:1}]),3);
});

test('alternative pickup stores use warehouse part stock rather than storefront part bins',()=>{
  const locations=[{id:'logan',city:'Logan',location_type:'storefront'},{id:'lw',city:'Logan',location_type:'warehouse'},{id:'provo',city:'Provo',location_type:'storefront'},{id:'pw',city:'Provo',location_type:'warehouse'}];
  const part={...items[1],item_type:'component'};
  const stock=[{item_id:part.id,location_id:'logan',on_hand:100,reserved:0},{item_id:part.id,location_id:'lw',on_hand:0,reserved:0},{item_id:part.id,location_id:'pw',on_hand:5,reserved:1}];
  assert.deepEqual(pickupLocationsFor([{item:part,quantity:4}],locations,stock).map(row=>row.id),['provo']);
  assert.deepEqual(pickupLocationsFor([{item:part,quantity:5}],locations,stock),[]);
});

test('a bag pickup alternative must cover every item and requested quantity',()=>{
  const locations=[{id:'store',city:'Logan',location_type:'storefront'}];
  const stock=[{item_id:id,location_id:'store',on_hand:3,reserved:1},{item_id:secondId,location_id:'store',on_hand:1,reserved:0}];
  assert.equal(pickupLocationsFor([{item:items[0],quantity:2},{item:items[1],quantity:1}],locations,stock).length,1);
  assert.equal(pickupLocationsFor([{item:items[0],quantity:3},{item:items[1],quantity:1}],locations,stock).length,0);
  assert.equal(pickupLocationsFor([{item:items[0],quantity:2},{item:items[1],quantity:2}],locations,stock).length,0);
  assert.deepEqual(pickupLocationsFor([],locations,stock),[]);
});

test("a mixed bike-and-parts bag applies the first-order discount and tax to retail prices", () => {
  const wheel = { ...items[0], id: secondId, item_type: "component", sale_price: 82.50 };
  const result = calculateCart([items[0], wheel], { [id]: 1, [secondId]: 2 }, 15, 0.073);
  assert.equal(result.subtotal, 1064);
  assert.equal(result.discount, 159.6);
  assert.equal(result.tax, 66.02);
  assert.equal(result.total, 970.42);
});

test("unpriced components are not treated as free products", () => {
  const result = calculateCart([{ ...items[0], item_type: "component", sale_price: 0 }], { [id]: 4 }, 0, 0.073);
  assert.equal(result.units, 0);
  assert.deepEqual(result.rows, []);
});

const genericSaddle = { ...items[0], id: "generic-seat", sku: "PART-SEAT", item_type: "component", name: "General Saddle", sale_price: 36 };
const streetSaddle = { ...genericSaddle, id: "street-seat", sku: "PART-SEAT-STREET", compatible_bike_id: id, component_family: "SEAT" };
const kidsSaddle = { ...genericSaddle, id: "kids-seat", sku: "PART-SEAT-KIDS", compatible_bike_id: secondId, component_family: "SEAT" };
const streetBars = { ...streetSaddle, id: "street-bar", sku: "PART-BAR-STREET", component_family: "BAR", sale_price: 61.5 };

test("bike-specific parts use their family imagery and stored bike compatibility", () => {
  assert.equal(productPresentation(streetSaddle).image, "part-seat.webp");
  assert.equal(productPresentation(streetBars).image, "part-bar.webp");
  assert.equal(componentFamily(streetSaddle), "SEAT");
  assert.equal(compatibleBikeName(kidsSaddle, items), "Kids Bike");
  assert.equal(compatibleBikeName({ ...streetSaddle, compatible_bike_id: "missing" }, items), null);
});

test("retail hides superseded generic families and preserves legacy-only catalogs", () => {
  const original = [genericSaddle, { ...genericSaddle, id: "tire", sku: "PART-TIRE" }];
  assert.deepEqual(retailParts(original), original);
  const catalog = retailParts([...original, streetSaddle, kidsSaddle, streetBars]);
  assert.equal(catalog.some((item) => item.id === "generic-seat"), false);
  assert.equal(catalog.some((item) => item.id === "tire"), true);
  assert.deepEqual(catalog.filter((item) => componentFamily(item) === "SEAT").map((item) => item.id), ["street-seat", "kids-seat"]);
});

test("customers browse one card per part family before choosing a bike-specific SKU", () => {
  const groups = partCollections([genericSaddle, streetSaddle, kidsSaddle, streetBars]);
  assert.deepEqual(groups.map((group) => group.name), ["Saddle", "Handlebar"]);
  assert.deepEqual(groups[0].variants.map((part) => part.id), ["street-seat", "kids-seat"]);
  assert.deepEqual(partCollections([streetSaddle, kidsSaddle, streetBars], "BAR")[0].variants, [streetBars]);
  assert.deepEqual(partCollections([genericSaddle])[0].variants, [genericSaddle]);
  assert.equal(partPriceLabel([{ ...streetSaddle, sale_price: 31.17 }, { ...kidsSaddle, sale_price: 10.08 }]), "$10.08 – $31.17");
  assert.equal(partPriceLabel([streetSaddle, kidsSaddle]), "$36.00");
});

test("different bike fits remain separate stored cart lines with their own item IDs", () => {
  const result = calculateCart([streetSaddle, kidsSaddle], { "street-seat": 1, "kids-seat": 2 }, 15, 0.073);
  assert.deepEqual(result.rows.map((item) => item.id), ["street-seat", "kids-seat"]);
  assert.equal(result.subtotal, 108);
  assert.equal(result.discount, 16.2);
  assert.equal(result.tax, 6.7);
  assert.equal(result.total, 98.5);
});
