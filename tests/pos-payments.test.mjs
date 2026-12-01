import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const migration="202612010010_pos_stripe_payments.sql";
const source=readFileSync(new URL('../supabase/functions/_shared/pos-payment.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
const {posSessionParameters}=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputText).toString('base64')}`);

test('POS Stripe parameters use stored cents, employee return routes and customer or guest email',()=>{
  const order={order_id:'a',order_number:201,total:'136.81'};
  const guest=posSessionParameters(order,'https://example.test/GSCM401ERP/employee/');
  assert.equal(guest.get('line_items[0][price_data][unit_amount]'),'13681');
  assert.equal(guest.get('customer_email'),null);
  assert.equal(guest.get('metadata[channel]'),'pos');
  assert.match(guest.get('success_url'),/employee\/\?pos_checkout=success&session_id=\{CHECKOUT_SESSION_ID\}$/);
  assert.match(guest.get('cancel_url'),/employee\/\?pos_checkout=cancelled/);
  assert.equal([...guest.keys()].some(key=>key.startsWith('payment_method_types')),false);
  assert.equal(posSessionParameters({...order,customer_email:'buyer@example.test'},'https://example.test/employee/').get('customer_email'),'buyer@example.test');
  for(const total of ['NaN',0,-1])assert.throws(()=>posSessionParameters({...order,total},'https://example.test/employee/'));
});

test('POS server verifies ownership and Stripe state before requesting database posting',async()=>{
  let handler;
  const actor='61000000-0000-0000-0000-000000000001',orderId='63000000-0000-0000-0000-000000000001';
  let role='manager',owned=true,confirmed=0,provider={id:'cs_test_server',status:'open',payment_status:'unpaid',metadata:{order_id:orderId}};
  const rpcCalls=[];
  const customer={from:table=>{
    const query={select(){return query;},eq(field,value){if(table==='sales_orders'&&field==='created_by')assert.equal(value,actor);return query;},async single(){return{data:table==='profiles'?{role}:owned?{id:orderId,order_number:10,total:100,checkout_request_id:'request'}:null};}};
    return query;
  }};
  const admin={async rpc(name,params){rpcCalls.push([name,params]);return{data:true,error:null};}};
  const input=readFileSync(new URL('../supabase/functions/pos-checkout/index.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
  const javascript=ts.transpileModule(input,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/export \{\};?\s*$/,'');
  const build=new Function('Deno','confirmPayment','corsHeaders','customerContext','json','stripeRequest','posSessionParameters',javascript);
  build({serve(value){handler=value;},env:{get(){return'https://example.test/GSCM401ERP/';}}},
    async()=>{confirmed++;},{},async()=>({customer,admin,user:{id:actor},stripeSecret:'sk_test_fixture'}),
    (body,status=200)=>Response.json(body,{status}),async()=>provider,posSessionParameters);
  const call=async(action='verify')=>handler(new Request('https://example.test/pos-checkout',{method:'POST',body:JSON.stringify({action,session_id:'cs_test_server'})}));
  role='customer';assert.equal((await call()).status,403);assert.equal(confirmed,0);
  role='manager';owned=false;assert.equal((await call()).status,403);assert.equal(confirmed,0);
  owned=true;assert.equal((await (await call()).json()).paid,false);assert.equal(confirmed,0);
  provider={...provider,status:'complete',payment_status:'paid',metadata:{order_id:'wrong'}};
  assert.equal((await call()).status,409);assert.equal(confirmed,0);
  provider={...provider,metadata:{order_id:orderId}};
  assert.equal((await (await call()).json()).paid,true);assert.equal(confirmed,1);
  provider={...provider,status:'expired',payment_status:'unpaid'};
  assert.equal((await (await call('cancel')).json()).cancelled,true);
  assert.deepEqual(rpcCalls,[['cancel_unpaid_order',{p_order_id:orderId}]]);assert.equal(confirmed,1);
});

test('POS stock holds become one fulfilled sale only after server-verified payment',async()=>{
  const db=new PGlite();
  const staff='61000000-0000-0000-0000-000000000001',buyer='61000000-0000-0000-0000-000000000002';
  try{
    await db.exec(`
      create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
      create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.role() returns text language sql stable as $$select nullif(current_setting('request.jwt.claim.role',true),'')$$;
      grant usage on schema public,auth to anon,authenticated,service_role;grant select on auth.users to authenticated;
      alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;
      alter default privileges in schema public grant usage,select on sequences to anon,authenticated,service_role;
    `);
    const names=['202611160001_erp_foundation.sql','202611160002_retail_parts.sql','202611160003_stripe_demo_checkout.sql','202611170004_bike_specific_components.sql','202611170005_operations_workflows.sql',migration,migration];
    for(const name of names)await db.exec(readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8').replace('create extension if not exists pgcrypto;',''));
    await db.query("insert into auth.users(id,email) values($1,'operator@example.test'),($2,'buyer@example.test')",[staff,buyer]);
    await db.query("update public.profiles set role='manager' where id=$1",[staff]);
    const one=async(sql,params=[])=> (await db.query(sql,params)).rows[0];
    const store=(await one("select id from public.locations where name='Logan Storefront'")).id;
    const warehouse=(await one("select id from public.locations where name='Logan Warehouse'")).id;
    const customer=(await one('select id from public.customers where user_id=$1',[buyer])).id;
    const bike=(await one("insert into public.items(sku,barcode,name,item_type,sale_price,standard_cost) values('TEST-STRIPE-BIKE','TEST610001','Stripe test bike','bike',100,60) returning id")).id;
    const part=(await one("insert into public.items(sku,barcode,name,item_type,sale_price,standard_cost) values('TEST-STRIPE-PART','TEST610002','Stripe test part','component',25,10) returning id")).id;
    await db.query('insert into public.inventory(item_id,location_id,on_hand,reserved,average_cost) values($1,$3,40,0,60),($2,$4,60,0,10)',[bike,part,store,warehouse]);
    const as=async(role,uid=staff)=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.role',$1,false),set_config('request.jwt.claim.sub',$2,false)",[role,uid]);await db.exec(`set role ${role}`);};
    const stock=async(id=bike,loc=store)=>one('select on_hand,reserved,average_cost from public.inventory where item_id=$1 and location_id=$2',[id,loc]);
    const request='62000000-0000-0000-0000-000000000001';
    const lines=[{item_id:bike,quantity:1},{item_id:part,quantity:2}];
    const prepare=async(id=request,cust=customer,code='WRIGHTISCOOL',cart=lines)=>(await one('select public.prepare_pos_checkout($1,$2,$3,$4::jsonb,$5) result',[id,store,cust,JSON.stringify(cart),code])).result;
    const ledger=async(id)=>Number((await one('select count(*) n from public.financial_entries where reference_id=$1',[id])).n);
    await as('authenticated',buyer);
    await assert.rejects(prepare(),/Staff access/);
    await as('authenticated');
    await assert.rejects(db.query('select public.checkout_pos($1,null,$2::jsonb,null)',[store,JSON.stringify(lines)]),/permission denied/);
    await assert.rejects(prepare(request,null),/eligible first-order customer/);
    const order=await prepare();
    assert.equal(order.total,136.81);assert.equal(order.customer_email,'buyer@example.test');
    const held=await stock();assert.deepEqual([held.on_hand,held.reserved],[40,1]);
    assert.equal((await stock(part,warehouse)).reserved,2);assert.equal(await ledger(order.order_id),0);
    assert.deepEqual(await one('select status,payment_status,checkout_channel from public.sales_orders where id=$1',[order.order_id]),{status:'placed',payment_status:'unpaid',checkout_channel:'pos'});
    assert.equal((await prepare()).order_id,order.order_id);assert.equal((await stock()).reserved,1);
    await assert.rejects(prepare(request,customer,'WRIGHTISCOOL',[{item_id:bike,quantity:2}]),/different sale/);
    await assert.rejects(prepare('62000000-0000-0000-0000-000000000002'),/unfinished checkout/);
    await as('authenticated',buyer);
    await assert.rejects(db.query("select public.prepare_online_checkout($1,$2,$3::jsonb,null)",[request,store,JSON.stringify(lines)]),/employee POS/);
    await assert.rejects(db.query("select public.prepare_online_checkout($1,$2,$3::jsonb,'WRIGHTISCOOL')",['62000000-0000-0000-0000-000000000007',store,JSON.stringify(lines)]),/unfinished checkout/);
    await as('authenticated');
    await assert.rejects(db.query("select public.confirm_test_checkout($1,'cs_test_pos','pi_pos',13681,'usd')",[order.order_id]),/permission denied/);
    await as('service_role');
    await db.query("select public.set_checkout_session($1,'cs_test_pos')",[order.order_id]);
    for(const args of [['cs_test_other','pi_pos',13681,'usd'],['cs_test_pos','pi_pos',1,'usd'],['cs_test_pos','pi_pos',13681,'eur']])
      await assert.rejects(db.query('select public.confirm_test_checkout($1,$2,$3,$4,$5)',[order.order_id,...args]),/does not match/);
    assert.equal(await ledger(order.order_id),0);assert.equal((await stock()).on_hand,40);
    await db.query('update public.inventory set average_cost=65 where item_id=$1 and location_id=$2',[bike,store]);
    await db.query('update public.inventory set average_cost=12 where item_id=$1 and location_id=$2',[part,warehouse]);
    await db.query("select public.confirm_test_checkout($1,'cs_test_pos','pi_pos',13681,'usd')",[order.order_id]);
    assert.deepEqual(await one('select status,payment_status,is_demo_payment from public.sales_orders where id=$1',[order.order_id]),{status:'closed',payment_status:'paid',is_demo_payment:true});
    assert.equal((await stock()).on_hand,39);assert.equal((await stock()).reserved,0);
    assert.equal((await stock(part,warehouse)).on_hand,58);assert.equal((await stock(part,warehouse)).reserved,0);
    assert.equal(await ledger(order.order_id),3);
    assert.equal(Number((await one("select debit from public.financial_entries where reference_id=$1 and account='Cost of Goods Sold'",[order.order_id])).debit),89);
    assert.equal(Number((await one("select credit from public.financial_entries where reference_id=$1 and account='Revenue'",[order.order_id])).credit),127.5);
    assert.equal(Number((await one("select credit from public.financial_entries where reference_id=$1 and account='Sales Tax Payable'",[order.order_id])).credit),9.31);
    assert.equal((await one("select count(*)::int n from public.inventory_movements where reference_id=$1 and actor_id=$2 and reason_code='POS_SALE'",[order.order_id,staff])).n,2);
    await db.query("select public.confirm_test_checkout($1,'cs_test_pos','pi_pos',13681,'usd')",[order.order_id]);
    assert.equal(await ledger(order.order_id),3);assert.equal((await stock()).on_hand,39);
    await assert.rejects(db.query("select public.confirm_test_checkout($1,'cs_test_pos','pi_different',13681,'usd')",[order.order_id]),/Payment intent/);
    await db.query('select public.cancel_unpaid_order($1)',[order.order_id]);assert.equal((await stock()).on_hand,39);
    await as('authenticated');
    await assert.rejects(prepare('62000000-0000-0000-0000-000000000003'),/eligible first-order customer/);
    const guest=await prepare('62000000-0000-0000-0000-000000000004',null,null);
    assert.equal(guest.customer_email,null);assert.equal((await stock()).reserved,1);
    await as('service_role');await db.query('select public.cancel_unpaid_order($1)',[guest.order_id]);
    await db.query('select public.cancel_unpaid_order($1)',[guest.order_id]);
    assert.equal((await stock()).on_hand,39);assert.equal((await stock()).reserved,0);assert.equal(await ledger(guest.order_id),0);
    await db.query("select public.set_checkout_session($1,'cs_test_cancelled')",[guest.order_id]);
    await assert.rejects(db.query("select public.confirm_test_checkout($1,'cs_test_cancelled','pi_cancelled',$2,'usd')",[guest.order_id,Math.round(guest.total*100)]),/session does not match/);
    await as('authenticated');await assert.rejects(prepare('62000000-0000-0000-0000-000000000004',null,null),/checkout was cancelled/);
    const before=await stock();
    await assert.rejects(prepare('62000000-0000-0000-0000-000000000005',null,null,[{item_id:bike,quantity:1},{item_id:part,quantity:9999}]),/Insufficient stock/);
    assert.deepEqual(await stock(),before);
    // Internal exchanges retain their existing helper while direct POS RPC is revoked.
    const exchange=(await one("select public.exchange_sales_order($1,$2,$3,1,'TEST',$2,1,'restock') result",[order.order_id,bike,store])).result;
    assert.ok(exchange.replacement_order_id);
    // Existing customer online payments still use the unchanged online path.
    await as('authenticated',buyer);
    const online=(await one('select public.prepare_online_checkout($1,$2,$3::jsonb,null) result',['62000000-0000-0000-0000-000000000006',store,JSON.stringify([{item_id:bike,quantity:1}])])).result;
    await as('service_role');await db.query("select public.set_checkout_session($1,'cs_test_online')",[online.order_id]);
    await db.query("select public.confirm_test_checkout($1,'cs_test_online','pi_online',$2,'usd')",[online.order_id,Math.round(online.total*100)]);
    assert.equal((await one('select status from public.sales_orders where id=$1',[online.order_id])).status,'confirmed');
  }finally{await db.close();}
});
