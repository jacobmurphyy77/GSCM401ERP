import {readFileSync,readdirSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

export async function erpFixture(){
  const db=new PGlite();
  await db.exec(`create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
    create schema auth;create table auth.users(id uuid primary key default gen_random_uuid(),email text,raw_user_meta_data jsonb not null default '{}');
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select nullif(current_setting('request.jwt.claim.role',true),'')$$;
    grant usage on schema public,auth to anon,authenticated,service_role;grant select on auth.users to authenticated;
    alter default privileges in schema public grant select,insert,update,delete on tables to anon,authenticated,service_role;
    alter default privileges in schema public grant usage,select on sequences to anon,authenticated,service_role;`);
  const directory=new URL('../../supabase/migrations/',import.meta.url);
  for(const name of readdirSync(directory).filter(name=>name.endsWith('.sql')).sort())await db.exec(readFileSync(new URL(name,directory),'utf8').replace('create extension if not exists pgcrypto;',''));
  const one=async(sql,params=[])=> (await db.query(sql,params)).rows[0];
  const staff='91000000-0000-0000-0000-000000000001',buyer='91000000-0000-0000-0000-000000000002';
  await db.query("insert into auth.users(id,email) values($1,'audit-manager@example.test'),($2,'audit-buyer@example.test')",[staff,buyer]);
  await db.query("update public.profiles set role='manager' where id=$1",[staff]);
  const store=(await one("select id from public.locations where name='Logan Storefront'")).id;
  const warehouse=(await one("select id from public.locations where name='Logan Warehouse'")).id;
  const supplier=(await one('select id from public.suppliers where active order by name limit 1')).id;
  const as=async(role='authenticated',uid=staff)=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.role',$1,false),set_config('request.jwt.claim.sub',$2,false)",[role,uid]);await db.exec(`set role ${role}`);};
  let serial=0;
  const products=async()=>{
    await as();serial++;
    const bike=(await one("insert into public.items(sku,barcode,name,item_type,sale_price,standard_cost) values($1,$1,$1,'bike',100,60) returning id",[`AUDIT-BIKE-${serial}`])).id;
    const part=(await one("insert into public.items(sku,barcode,name,item_type,sale_price,standard_cost,supplier_id,lead_time_days) values($1,$1,$1,'component',10,5,$2,3) returning id",[`AUDIT-PART-${serial}`,supplier])).id;
    await db.query('insert into public.bom_lines(parent_item_id,component_item_id,quantity_per) values($1,$2,2)',[bike,part]);
    await db.query("insert into public.inventory(item_id,location_id,on_hand,reserved,average_cost) select i.id,l.id,0,0,i.standard_cost from public.items i cross join public.locations l where i.id in($1,$2)",[bike,part]);
    return{bike,part};
  };
  const paidOrder=async(item,quantity,week=0)=>{
    await as('authenticated',buyer);
    const result=(await one('select public.prepare_online_checkout(gen_random_uuid(),$1,$2::jsonb,null) result',[store,JSON.stringify([{item_id:item,quantity}])])).result;
    await as('service_role');
    const session='cs_test_audit'+result.order_number;
    await db.query('select public.set_checkout_session($1,$2)',[result.order_id,session]);
    await db.query("select public.confirm_test_checkout($1,$2,$3,$4,'usd')",[result.order_id,session,'pi_audit'+result.order_number,Math.round(result.total*100)]);
    await db.query("update public.sales_orders set requested_at=date_trunc('week',now())+($2*interval '7 days')+interval '1 day' where id=$1",[result.order_id,week]);
    await as();return result.order_id;
  };
  await as();
  return{db,one,as,products,paidOrder,staff,buyer,store,warehouse,supplier};
}
