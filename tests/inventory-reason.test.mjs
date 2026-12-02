import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/inventory-reason.ts', import.meta.url), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { inventoryReasonCode } = await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`);
const refs = {
  orders: [{ id: 'order-1', order_number: 181 }],
  purchaseOrders: [{ id: 'po-1', po_number: 1007 }],
  returns: [{ id: 'return-1', order_id: 'order-1' }],
};

test('inventory reason codes identify their operational source', () => {
  assert.equal(inventoryReasonCode({ reason_code: 'PRODUCTION_ISSUE', reference_type: 'production_order', quantity_delta: -2 }, refs), 'PRODUCTION ORDER');
  assert.equal(inventoryReasonCode({ reason_code: 'PRODUCTION_COMPLETE', reference_type: 'production_order', quantity_delta: 1 }, refs), 'PRODUCTION COMPLETION');
  assert.equal(inventoryReasonCode({ reason_code: 'MANUAL_ADJUSTMENT', reference_type: 'adjustment', quantity_delta: 2 }, refs), 'MANUAL');
  assert.equal(inventoryReasonCode({ reason_code: 'LOCATION_TRANSFER', reference_type: 'transfer', quantity_delta: -3 }, refs), 'TRANSFER');
  assert.equal(inventoryReasonCode({ reason_code: 'PURCHASE_RECEIPT', reference_type: 'purchase_order', reference_id: 'po-1', quantity_delta: 10 }, refs), 'PO #1007');
  assert.equal(inventoryReasonCode({ reason_code: 'POS_SALE', reference_type: 'sales_order', reference_id: 'order-1', quantity_delta: -1 }, refs), 'O #181');
  assert.equal(inventoryReasonCode({ reason_code: 'CUSTOMER_RETURN', reference_type: 'return', reference_id: 'return-1', quantity_delta: 1 }, refs), 'O #181 RETURN');
});

test('adjustment and migration reason codes remain explicit', () => {
  for (const [stored, shown] of [['CYCLE_COUNT','CYCLE COUNT'],['DAMAGE','DAMAGE'],['SHRINK','SHRINK'],['CORRECTION','CORRECTION'],['VARIANT_RECLASSIFICATION','CATALOG RECLASSIFICATION']]) {
    assert.equal(inventoryReasonCode({ reason_code: stored, reference_type: 'adjustment' }, refs), shown);
  }
  assert.equal(inventoryReasonCode({ reason_code: 'FOUND_STOCK' }, refs), 'FOUND STOCK');
});
