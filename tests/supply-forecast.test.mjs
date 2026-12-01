import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/lib/supply-forecast.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {forecastHistory,expectedBikeQuantity,forecastWeeks}=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);
const order=(at,qty=2,extra={})=>({requested_at:at,location_id:'logan',payment_status:'paid',status:'closed',sales_order_lines:[{item_id:'street',quantity:qty}],...extra});
test('eight complete Utah weeks include zero-sales weeks and exclude the current partial week',()=>{
 const history=forecastHistory([order('2026-10-05T18:00:00Z',3),order('2026-11-29T18:00:00Z',5),order('2026-11-30T18:00:00Z',99),order('2026-10-04T18:00:00Z',99)],'street','logan','2026-12-01T18:00:00Z');
 assert.equal(history.weeks.length,8);assert.equal(history.windowStart,'2026-10-05');assert.equal(history.windowEnd,'2026-11-29');assert.equal(history.total,8);assert.equal(history.weeklyAverage,1);assert.equal(history.forecastStart,'2026-12-01');assert.equal(history.weeks[0].quantity,3);assert.equal(history.weeks[7].quantity,5);
});
test('historical demand is scoped to the selected product/store and excludes unpaid/cancelled orders',()=>{
 const orders=[order('2026-11-20T18:00:00Z',4),order('2026-11-20T18:00:00Z',99,{location_id:'provo'}),order('2026-11-20T18:00:00Z',99,{payment_status:'unpaid'}),order('2026-11-20T18:00:00Z',99,{status:'cancelled'}),order('invalid',99),order(null,99),order('2026-11-20T18:00:00Z',99,{sales_order_lines:[{item_id:'kids',quantity:99}]})];
 assert.equal(forecastHistory(orders,'street','logan','2026-12-01T18:00:00Z').total,4);
});
test('Utah midnight and daylight-saving boundaries use local business dates',()=>{
 const result=forecastHistory([order('2026-11-30T06:59:59Z',2),order('2026-11-30T07:00:00Z',50)],'street','logan','2026-12-01T18:00:00Z');
 assert.equal(result.total,2);
 const spring=forecastHistory([order('2026-03-09T05:59:59Z',3),order('2026-03-09T06:00:00Z',90)],'street','logan','2026-03-10T18:00:00Z');assert.equal(spring.total,3);
});
test('demand forecasts round up once and weekly bars preserve exactly the complete target',()=>{
 assert.equal(expectedBikeQuantity(2.125,4),9);
 const weeks=forecastWeeks('2026-12-01',9,4);assert.deepEqual(weeks.map(w=>w.quantity),[3,2,2,2]);assert.equal(weeks[3].start,'2026-12-22');
 for(const count of [0,1,13,10000])for(const horizon of [2,4,8])assert.equal(forecastWeeks('2026-12-01',count,horizon).reduce((sum,w)=>sum+w.quantity,0),count);
});
test('empty history yields zero without inventing demand, and invalid forecast inputs are rejected',()=>{
 assert.equal(forecastHistory([],'street','logan','2026-12-01T18:00:00Z').weeklyAverage,0);
 for(const quantity of [-1,1.5,NaN,Infinity,10001])assert.throws(()=>forecastWeeks('2026-12-01',quantity,4));
 assert.throws(()=>forecastHistory([],'street','logan','bad-date'));assert.throws(()=>expectedBikeQuantity(-1,4));assert.throws(()=>forecastWeeks('bad-date',3,4));
});
