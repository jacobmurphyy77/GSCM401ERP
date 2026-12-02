import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
async function load(file) { const js=ts.transpileModule(readFileSync(new URL(`../src/lib/${file}.ts`,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`); }
const {counterSaleEvidence,completedCounterSale,operationTasks,posStock}=await load('operations');
const {operationsSummary}=await load('fulfillment-plan');
const {deriveOrderTracking}=await load('order-tracking');
const empty={items:[],locations:[],inventory:[],purchaseOrders:[],workOrders:[],mrp:[],shipments:[]};
const sale=()=>({id:'pos',order_number:216,status:'fulfilled',payment_status:'paid',checkout_channel:'pos',pos_inventory_confirmed:true,sales_order_lines:[{item_id:'bike',quantity:1,fulfilled_quantity:1,reserved_quantity:0}]});
test('fulfilled paid counter sales never create preparation, handoff or shipment work; online pickups remain actionable',()=>{
 const counter=sale(),online={...sale(),id:'online',checkout_channel:'online'};
 const orders=counterSaleEvidence([counter,online],[{reference_type:'sales_order',reference_id:'pos',item_id:'bike',reason_code:'POS_SALE',quantity_delta:-1}]),before=structuredClone(orders);
 assert.equal(completedCounterSale(orders[0]),true);assert.equal(orders[0].status,'fulfilled');
 const tasks=operationTasks({...empty,orders,shipments:[{id:'wrong-pos-shipment',order_id:'pos',status:'packed'}]});
 assert.equal(tasks.length,1);assert.equal(tasks[0].recordId,'online');
 assert.deepEqual(operationsSummary(orders,[]),{preparing:0,handoff:1,ready:0,building:0});assert.deepEqual(orders,before);
 const view=deriveOrderTracking(orders[0]);assert.equal(view.phase,'complete');assert.equal(view.title,'Counter sale complete');assert.equal(view.milestones.length,2);
 assert.equal(deriveOrderTracking(online).phase,'fulfilled');
});
test('legacy POS identity comes from its own saved POS movement, never from who created the order',()=>{
 const legacy={...sale(),checkout_channel:null,created_by:'cashier'},other={...sale(),id:'another',checkout_channel:null,created_by:'cashier'},online={...sale(),id:'online',checkout_channel:'online'};
 const result=counterSaleEvidence([legacy,other,online],[{reference_type:'sales_order',reference_id:'pos',item_id:'bike',reason_code:'POS_SALE',quantity_delta:-1},{reference_type:'sales_order',reference_id:'online',reason_code:'POS_SALE',quantity_delta:-1}]);
 assert.equal(result[0].counter_sale_completed,true);assert.equal(result[1].counter_sale_completed,false);assert.equal(result[2].pos_issue_recorded,false);assert.equal(legacy.counter_sale_completed,undefined);
});
test('a paid POS order without fulfilled quantities stays visible as a POS review, rather than being hidden or sent to pickup',()=>{
 const order={...sale(),status:'confirmed',sales_order_lines:[{item_id:'bike',quantity:1,fulfilled_quantity:0}]};
 const [enriched]=counterSaleEvidence([order],[]);assert.equal(completedCounterSale(enriched),false);
 const tasks=operationTasks({...empty,orders:[enriched]});assert.equal(tasks.length,1);assert.equal(tasks[0].module,'inventory');assert.match(tasks[0].title,/Review POS/);
 assert.equal(completedCounterSale({...sale(),payment_status:'unpaid'}),false);assert.equal(completedCounterSale({...sale(),status:'cancelled'}),false);
});
const locations=[{id:'store',name:'Logan Storefront',city:'Logan',location_type:'storefront'},{id:'wh',name:'Logan Warehouse',city:'Logan',location_type:'warehouse'},{id:'other',name:'Provo Storefront',city:'Provo',location_type:'storefront'}];
test('paid and fulfilled labels cannot hide a missing, partial or wrong-location stock deduction',()=>{
 const order={...sale(),status:'closed',sales_order_lines:[{item_id:'bike',quantity:2,fulfilled_quantity:2,inventory_location_id:'store'}]};
 const movement={reference_type:'sales_order',reference_id:'pos',item_id:'bike',reason_code:'POS_SALE',quantity_delta:-1,location_id:'store'};
 for(const movements of [[],[movement],[{...movement,quantity_delta:-2,location_id:'other'}]]){
   const [checked]=counterSaleEvidence([order],movements);assert.equal(checked.counter_sale_completed,false);
   const tasks=operationTasks({...empty,orders:[checked]});assert.equal(tasks.length,1);assert.equal(tasks[0].module,'inventory');
 }
 assert.equal(counterSaleEvidence([order],[{...movement,quantity_delta:-2}])[0].counter_sale_completed,true);
 const [unknown]=counterSaleEvidence([order],[],false);assert.equal(unknown.pos_inventory_confirmed,null);
});
test('POS offers only unreserved finished bikes in the storefront and explains warehouse transfers before payment',()=>{
 const bike={id:'bike',name:'Street Bike',item_type:'bike'};
 const inventory=[{item_id:'bike',location_id:'store',on_hand:3,reserved:2},{item_id:'bike',location_id:'wh',on_hand:8,reserved:1}];
 assert.equal(posStock(bike,'store',locations,inventory,1).ready,true);
 const missing=posStock(bike,'store',locations,inventory,2);assert.equal(missing.ready,false);assert.equal(missing.available,1);assert.match(missing.reason,/Transfer stock/);
 inventory[1].on_hand=1;assert.match(posStock(bike,'store',locations,inventory,2).reason,/build or restock/);
});
test('POS spare parts share the city warehouse stock with production and never borrow another location',()=>{
 const part={id:'tire',name:'Street Tire',item_type:'component'},inventory=[{item_id:'tire',location_id:'wh',on_hand:'5',reserved:'3'},{item_id:'tire',location_id:'store',on_hand:999,reserved:0}];
 const enough=posStock(part,'store',locations,inventory,2);assert.equal(enough.ready,true);assert.equal(enough.sourceId,'wh');
 assert.equal(posStock(part,'store',locations,inventory,3).ready,false);assert.equal(posStock(part,'other',locations,inventory).ready,false);
});
test('unknown inventory and invalid quantities cannot start a counter sale',()=>{
 const bike={id:'bike',name:'Bike',item_type:'bike'},inventory=[{item_id:'bike',location_id:'store',on_hand:3,reserved:0}];
 assert.equal(posStock(bike,'store',locations,[]).available,null);
 for(const quantity of [0,-1,1.5,NaN,Infinity])assert.equal(posStock(bike,'store',locations,inventory,quantity).ready,false);
});
