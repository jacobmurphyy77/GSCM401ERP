import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const load=async name=>{
  const source=readFileSync(new URL(`../src/lib/${name}.ts`,import.meta.url),'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  return import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);
};
const{purchaseLines}=await load('purchasing');
const{receiptQuantity}=await load('receiving');
const{calculateCart}=await load('storefront');
test('purchase drafts total entered supplier costs exactly and refuse ambiguous or fractional units',()=>{
  const draft=[{itemId:'a',quantity:'3',unitCost:'6.25'},{itemId:'b',quantity:'2',unitCost:'1.10'}];
  assert.equal(purchaseLines(draft).total,20.95);
  for(const change of[{quantity:'1.5'},{quantity:'-1'},{quantity:''},{unitCost:'0.335'},{unitCost:''},{unitCost:'NaN'}])assert.throws(()=>purchaseLines([{...draft[0],...change}]));
  assert.throws(()=>purchaseLines([draft[0],draft[0]]),/once/);
});
test('receiving never silently clips or truncates the quantity entered by an employee',()=>{
  assert.deepEqual(receiptQuantity('3',5),{quantity:3,error:''});
  assert.match(receiptQuantity('6',5).error,/5 units/);
  assert.match(receiptQuantity('1.5',5).error,/whole/);
  assert.match(receiptQuantity('-1',5).error,/whole/);
  assert.deepEqual(receiptQuantity('',5),{quantity:0,error:''});
});
test('POS previews round discount then tax in cents, matching database receipt arithmetic',()=>{
  const result=calculateCart([{id:'bike',sale_price:899},{id:'bar',sale_price:79.35}],{bike:1,bar:1},15,.073);
  assert.deepEqual([result.subtotal,result.discount,result.tax,result.total],[978.35,146.75,60.71,892.31]);
});
