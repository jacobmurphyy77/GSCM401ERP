import assert from 'node:assert/strict';
import test from 'node:test';
import {erpFixture} from './helpers/erp-fixture.mjs';
import {readFileSync} from 'node:fs';

test('cross-module reconciliation and planning invariants',async(t)=>{
  const f=await erpFixture();const{db,one,as,store,warehouse,supplier}=f;
  try{
    await t.test('generated closed demo history has a coherent paid status',async()=>{
      const result=await one("select count(*)::int total,count(*) filter(where payment_status='paid')::int paid from public.sales_orders where created_by is null and exists(select 1 from public.financial_entries f where f.reference_id=sales_orders.id and f.reference_type='demo_sale')");
      assert.equal(result.total,180);assert.equal(result.paid,result.total);
    });
    await t.test('PO totals cannot disagree with rounded line costs',async()=>{
      const{part}=await f.products();
      await assert.rejects(db.query('select public.create_purchase_order($1,$2,$3::jsonb)',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:3,unit_cost:0.335}])]),/decimal|cents/i);
      await assert.rejects(db.query('select public.create_purchase_order($1,$2,$3::jsonb)',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:1,unit_cost:5},{item_id:part,quantity:2,unit_cost:5}])]),/once|unique|duplicate/i);
    });
    await t.test('a retried purchase request creates one PO and refuses changed quantities',async()=>{
      const{part}=await f.products();const request='92000000-0000-0000-0000-000000000002';
      const lines=JSON.stringify([{item_id:part,quantity:3,unit_cost:6.25}]);
      const first=(await one('select public.create_purchase_order($1,$2,$3::jsonb,$4) id',[supplier,warehouse,lines,request])).id;
      const second=(await one('select public.create_purchase_order($1,$2,$3::jsonb,$4) id',[supplier,warehouse,lines,request])).id;
      assert.equal(first,second);
      await assert.rejects(db.query('select public.create_purchase_order($1,$2,$3::jsonb,$4)',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:4,unit_cost:6.25}]),request]),/different/);
    });
    await t.test('fulfillment and a later return use actual issued inventory cost',async()=>{
      const{bike}=await f.products();await db.query('update public.inventory set on_hand=2 where item_id=$1 and location_id=$2',[bike,store]);
      const order=await f.paidOrder(bike,1);
      await db.query('update public.inventory set average_cost=90 where item_id=$1 and location_id=$2',[bike,store]);
      await db.query('select public.fulfill_sales_order($1)',[order]);
      assert.equal(Number((await one('select unit_cost from public.sales_order_lines where order_id=$1',[order])).unit_cost),90);
      assert.equal(Number((await one("select sum(debit-credit) cost from public.financial_entries where reference_id=$1 and account='Cost of Goods Sold'",[order])).cost),90);
      await db.query("select public.process_return($1,$2,$3,1,'AUDIT','restock')",[order,bike,store]);
      assert.equal(Number((await one("select sum(debit-credit) cost from public.financial_entries where account='Cost of Goods Sold' and (reference_id=$1 or reference_id in(select id from public.returns where order_id=$1))",[order])).cost),0);
    });
    await t.test('a fully scrapped build records its consumed material cost as an expense',async()=>{
      const{bike,part}=await f.products();await db.query('update public.inventory set on_hand=10 where item_id=$1 and location_id=$2',[part,warehouse]);
      const work=(await one('select public.create_production_order($1,$2,2) id',[bike,warehouse])).id;
      await db.query("select public.complete_production_order($1,0,2,'ALL_DAMAGED')",[work]);
      assert.equal(Number((await one("select coalesce(sum(debit-credit),0) expense from public.financial_entries where reference_id=$1 and account like '%Expense%'",[work])).expense),20);
    });
    await t.test('damage cannot increase inventory, and its cost keeps product/location attribution',async()=>{
      const{part}=await f.products();await db.query('update public.inventory set on_hand=10 where item_id=$1 and location_id=$2',[part,warehouse]);
      await assert.rejects(db.query("select public.adjust_inventory($1,$2,2,'DAMAGE')",[part,warehouse]),/negative/);
      await db.query("select public.adjust_inventory($1,$2,-2,'DAMAGE')",[part,warehouse]);
      const entry=await one("select debit,location_id,item_id from public.financial_entries where reference_id in(select id from public.inventory_movements where item_id=$1 and reason_code='DAMAGE')",[part]);
      assert.equal(Number(entry.debit),10);assert.equal(entry.item_id,part);assert.equal(entry.location_id,warehouse);
    });
    await t.test('MRP does not explode parts for already reserved finished bikes',async()=>{
      const{bike,part}=await f.products();await db.query('update public.inventory set on_hand=2 where item_id=$1 and location_id=$2',[bike,store]);
      await f.paidOrder(bike,2);
      assert.equal(Number((await one('select coalesce(sum(gross_requirement),0) need from public.mrp_four_weeks where component_item_id=$1',[part])).need),0);
    });
    await t.test('MRP counts existing builds and finished warehouse bikes before another build',async()=>{
      const{bike,part}=await f.products();await f.paidOrder(bike,3);
      await db.query('update public.inventory set on_hand=6 where item_id=$1 and location_id=$2',[part,warehouse]);
      const work=(await one('select public.create_production_order($1,$2,3) id',[bike,warehouse])).id;
      assert.equal(Number((await one('select coalesce(sum(gross_requirement),0) need from public.mrp_four_weeks where component_item_id=$1',[part])).need),0);
      await db.query("select public.complete_production_order($1,2,1,'ONE_SCRAPPED')",[work]);
      assert.equal(Number((await one('select coalesce(sum(gross_requirement),0) need from public.mrp_four_weeks where component_item_id=$1',[part])).need),2);
    });
    await t.test('weekly MRP carries planned receipts forward rather than buying the same shortage again',async()=>{
      const{bike,part}=await f.products();
      for(const[week,qty]of[[0,5],[1,1],[2,5]])await f.paidOrder(bike,qty,week);
      const po=(await one('select public.create_purchase_order($1,$2,$3::jsonb) id',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:10,unit_cost:5}])])).id;
      await db.query("update public.purchase_orders set expected_at=(date_trunc('week',now())+interval '10 days')::date where id=$1",[po]);
      const rows=(await db.query('select suggested_order_quantity from public.mrp_four_weeks where component_item_id=$1 order by requirement_date',[part])).rows;
      assert.deepEqual(rows.map(row=>row.suggested_order_quantity),[10,0,2]);
    });
    await t.test('receipt retries cannot add the same physical delivery twice',async()=>{
      const{part}=await f.products();const po=(await one('select public.create_purchase_order($1,$2,$3::jsonb) id',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:10,unit_cost:5}])])).id;
      const request='92000000-0000-0000-0000-000000000001',lines=JSON.stringify([{item_id:part,quantity:2,confirmed:true}]);
      await db.query('select public.confirm_purchase_order_receipt($1,$2::jsonb,$3)',[po,lines,request]);
      await db.query('select public.confirm_purchase_order_receipt($1,$2::jsonb,$3)',[po,lines,request]);
      assert.equal((await one('select on_hand from public.inventory where item_id=$1 and location_id=$2',[part,warehouse])).on_hand,2);
      await assert.rejects(db.query('select public.confirm_purchase_order_receipt($1,$2::jsonb,$3)',[po,JSON.stringify([{item_id:part,quantity:3,confirmed:true}]),request]),/different|match/i);
    });
    await t.test('buy, receive, build with scrap, transfer, sell and return reconcile in money and units',async()=>{
      const{bike,part}=await f.products();
      const po=(await one('select public.create_purchase_order($1,$2,$3::jsonb) id',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:10,unit_cost:6}])])).id;
      await db.query('select public.confirm_purchase_order_receipt($1,$2::jsonb,gen_random_uuid())',[po,JSON.stringify([{item_id:part,quantity:10,confirmed:true}])]);
      const work=(await one('select public.create_production_order($1,$2,3) id',[bike,warehouse])).id;
      assert.equal(Number((await one('select rolled_up_cost from public.production_orders where id=$1',[work])).rolled_up_cost),36);
      await db.query("select public.complete_production_order($1,2,1,'DAMAGED_FRAME')",[work]);
      await db.query('select public.transfer_inventory($1,$2,$3,2)',[bike,warehouse,store]);
      const prepared=(await one('select public.prepare_pos_checkout(gen_random_uuid(),$1,null,$2::jsonb,null) result',[store,JSON.stringify([{item_id:bike,quantity:1}])])).result;
      await assert.rejects(db.query('select public.transfer_inventory($1,$2,$3,2)',[bike,store,warehouse]),/Insufficient/);
      await as('service_role');await db.query("select public.set_checkout_session($1,'cs_test_cycle')",[prepared.order_id]);
      await db.query("select public.confirm_test_checkout($1,'cs_test_cycle','pi_cycle',$2,'usd')",[prepared.order_id,Math.round(prepared.total*100)]);
      const value=async()=>Number((await one('select sum(on_hand*average_cost) value from public.inventory where item_id in($1,$2)',[bike,part])).value);
      assert.equal(await value(),42);
      assert.equal(Number((await one("select debit from public.financial_entries where reference_id=$1 and account='Cost of Goods Sold'",[prepared.order_id])).debit),18);
      await as();await db.query("select public.process_return($1,$2,$3,1,'WRONG_FIT','restock')",[prepared.order_id,bike,store]);
      assert.equal(await value(),60);
      const net=Number((await one("select sum(credit-debit) amount from public.financial_entries where account in('Revenue','Cost of Goods Sold','Sales Tax Payable') and (reference_id=$1 or reference_id in(select id from public.returns where order_id=$1))",[prepared.order_id])).amount);
      assert.equal(net,0);
      await db.query("select public.record_supplier_payment($1,60,'AUDIT-PAYMENT')",[po]);
      await db.query("select public.record_supplier_payment($1,60,'AUDIT-PAYMENT')",[po]);
      assert.equal((await one('select count(*)::int n from public.supplier_payments where purchase_order_id=$1',[po])).n,1);
      assert.equal((await one('select status from public.purchase_orders where id=$1',[po])).status,'closed');
    });
    await t.test('direct part backorders and overdue bike demand remain in MRP',async()=>{
      const{bike,part}=await f.products();const order=await f.paidOrder(bike,1,-2);await f.paidOrder(part,3);
      const need=Number((await one('select sum(gross_requirement) need from public.mrp_four_weeks where component_item_id=$1',[part])).need);
      assert.equal(need,5);assert.ok(order);
    });
    await t.test('MRP shows overdue receipts carried into future demand rather than hiding their origin',async()=>{
      const{bike,part}=await f.products();await f.paidOrder(bike,1,2);
      const po=(await one('select public.create_purchase_order($1,$2,$3::jsonb) id',[supplier,warehouse,JSON.stringify([{item_id:part,quantity:2,unit_cost:5}])])).id;
      await db.query("update public.purchase_orders set expected_at=current_date-3 where id=$1",[po]);
      const rows=(await db.query('select gross_requirement,open_purchase_quantity,overdue_purchase_quantity,suggested_order_quantity from public.mrp_four_weeks where component_item_id=$1 order by requirement_date',[part])).rows;
      assert.equal(rows[0].gross_requirement,0);assert.equal(rows[0].open_purchase_quantity,2);assert.equal(rows[0].overdue_purchase_quantity,2);assert.equal(rows.at(-1).suggested_order_quantity,0);
    });
    await t.test('the complete dashboard upgrade can be reapplied without changing business balances',async()=>{
      const summary=()=>one(`select (select count(*) from public.sales_orders)::int orders,(select count(*) from public.financial_entries)::int entries,
        (select sum(on_hand*average_cost) from public.inventory) inventory_value,(select sum(sale_price) from public.items) prices`);
      const before=await summary();await db.exec('reset role');
      const bundle=readFileSync(new URL('../supabase/rollout/20261201_erp_upgrade.sql',import.meta.url),'utf8');
      assert.equal(bundle.match(/^begin;/gim)?.length,1);assert.equal(bundle.match(/^commit;/gim)?.length,1);
      await db.exec(bundle);assert.deepEqual(await summary(),before);await as();
    });
    await as('anon');
    await assert.rejects(db.query('select public.create_production_order(gen_random_uuid(),gen_random_uuid(),1)'),/permission denied/);
  }finally{await db.close();}
});
