-- Wasatch Cycle Works: complete additive ERP upgrade.
-- Requires the working foundation, retail parts and Stripe migrations 001-003.
-- No reset or foundation reseed. The entire upgrade commits together.

begin;

-- Source: supabase/migrations/202611170004_bike_specific_components.sql
-- Bike-specific retail components and production BOM snapshots.
-- Apply after 202611160003_stripe_demo_checkout.sql. Safe to rerun.
-- Existing orders, generic item IDs/barcodes, reservations and completed history stay intact.

alter table public.items add column if not exists component_family text;
alter table public.items add column if not exists compatible_bike_id uuid references public.items(id);
alter table public.items add column if not exists legacy_component_id uuid references public.items(id);
create index if not exists items_compatible_bike_idx on public.items(compatible_bike_id);

do $$ begin
  if not exists(select 1 from pg_constraint where conname='items_component_family_check' and conrelid='public.items'::regclass) then
    alter table public.items add constraint items_component_family_check
      check(component_family is null or component_family in ('FRAME','WHEEL','TIRE','BRAKE','DRIVE','SEAT','BAR'));
  end if;
end $$;

create table if not exists public.production_order_components (
  production_order_id uuid not null references public.production_orders(id) on delete cascade,
  component_item_id uuid not null references public.items(id),
  quantity_per integer not null check(quantity_per>0),
  quantity_required integer not null check(quantity_required>0),
  quantity_issued integer not null default 0 check(quantity_issued>=0 and quantity_issued<=quantity_required),
  unit_cost_snapshot numeric(12,2) not null default 0 check(unit_cost_snapshot>=0),
  primary key(production_order_id,component_item_id)
);
alter table public.production_order_components enable row level security;
drop policy if exists "staff read production component snapshots" on public.production_order_components;
create policy "staff read production component snapshots" on public.production_order_components
  for select using(public.is_staff());
revoke all on public.production_order_components from anon,authenticated;
grant select on public.production_order_components to authenticated;
grant all on public.production_order_components to service_role;

create table if not exists public.catalog_migrations (
  migration_key text primary key,
  applied_at timestamptz not null default now(),
  details jsonb not null default '{}'
);
alter table public.catalog_migrations enable row level security;
revoke all on public.catalog_migrations from anon,authenticated;
grant all on public.catalog_migrations to service_role;

-- Preserve the exact recipe of any work already started before changing the live BOM.
lock table public.inventory in share row exclusive mode;
lock table public.production_orders in share row exclusive mode;
insert into public.production_order_components(production_order_id,component_item_id,quantity_per,quantity_required,quantity_issued,unit_cost_snapshot)
select w.id,b.component_item_id,b.quantity_per,b.quantity_per*w.quantity_started,0,coalesce(inv.average_cost,i.standard_cost)
from public.production_orders w join public.bom_lines b on b.parent_item_id=w.item_id
join public.items i on i.id=b.component_item_id
left join public.inventory inv on inv.item_id=b.component_item_id and inv.location_id=w.location_id
where w.status in ('planned','released','in_progress')
  and not exists(select 1 from public.production_order_components saved where saved.production_order_id=w.id)
on conflict(production_order_id,component_item_id) do nothing;

-- Three additional fictional specialist suppliers bring the original three to six.
insert into public.suppliers(name,contact_name,email,phone,quoted_lead_days,payment_terms_days) values
('Summit Saddle Company','Avery Cole','orders@summitsaddle.example','801-555-0104',7,30),
('Canyon Cockpit Supply','Jordan Wells','orders@canyoncockpit.example','801-555-0105',7,30),
('Beehive Drivetrain Works','Taylor Reed','orders@beehivedrive.example','435-555-0106',7,15)
on conflict(name) do nothing;

-- Seed contact records only; these are not login accounts and receive no emails.
insert into public.customers(id,name,email)
select md5('wcw-demo-customer-'||n)::uuid,
       (array['Alex Carter','Morgan Jensen','Sam Rivera','Jamie Brooks','Casey Nguyen','Riley Park','Drew Bennett','Avery Ellis','Jordan Scott','Taylor Kim'])[n],
       'demo.customer.'||n||'@example.test'
from generate_series(1,10) n
on conflict(id) do nothing;

update public.items set component_family=substring(sku from 6)
where sku in ('PART-FRAME','PART-WHEEL','PART-TIRE','PART-BRAKE','PART-DRIVE','PART-SEAT','PART-BAR')
  and component_family is null;

with bikes(bike_sku,bike_code,bike_ordinal,bike_label) as (values
 ('BIKE-STREET','STREET',1,'Street'),('BIKE-MOUNTAIN','MOUNTAIN',2,'Mountain'),
 ('BIKE-GRAVEL','GRAVEL',3,'Gravel'),('BIKE-TRI','TRI',4,'Triathlon'),('BIKE-KIDS','KIDS',5,'Kids')
), families(family,family_ordinal,label) as (values
 ('FRAME',1,'Frame'),('WHEEL',2,'Wheel'),('TIRE',3,'Tire'),('BRAKE',4,'Brake Set'),
 ('DRIVE',5,'Drivetrain'),('SEAT',6,'Saddle'),('BAR',7,'Handlebar')
)
insert into public.items(id,sku,barcode,name,description,item_type,sale_price,standard_cost,supplier_id,lead_time_days,reorder_point,ordering_cost,annual_holding_cost,component_family,compatible_bike_id,legacy_component_id)
select md5('wcw-variant-'||b.bike_code||'-'||f.family)::uuid,
       'PART-'||f.family||'-'||b.bike_code,
       '3'||lpad(b.bike_ordinal::text,2,'0')||lpad(f.family_ordinal::text,2,'0')||'0000000',
       case when f.family='SEAT' then (array['Commuter Comfort Saddle','Trail Support Saddle','Gravel Endurance Saddle','Split-Nose Triathlon Saddle','Youth Comfort Saddle'])[b.bike_ordinal]
            when f.family='BAR' then (array['Urban Flat Handlebar','Trail Riser Handlebar','Flared Gravel Drop Handlebar','Triathlon Aero Cockpit','Narrow Youth Handlebar'])[b.bike_ordinal]
            else b.bike_label||' '||f.label end,
       'Bike-specific '||lower(f.label)||' for the Wasatch '||lower(b.bike_label)||' bike. Demo compatibility is intentionally limited to this bike model; not sold as a universal part.',
       'component',legacy.sale_price,legacy.standard_cost,
       coalesce(specialist.id,legacy.supplier_id),legacy.lead_time_days,
       greatest(1,ceil(legacy.reorder_point::numeric/5)::integer),legacy.ordering_cost,legacy.annual_holding_cost,
       f.family,parent.id,legacy.id
from bikes b cross join families f
join public.items parent on parent.sku=b.bike_sku
join public.items legacy on legacy.sku='PART-'||f.family
left join public.suppliers specialist on specialist.name=case f.family
  when 'SEAT' then 'Summit Saddle Company' when 'BAR' then 'Canyon Cockpit Supply' when 'DRIVE' then 'Beehive Drivetrain Works' end
on conflict(sku) do nothing;

-- All locations need an inventory row for transfers/receipts; zero opening quantities
-- do not create assets. Warehouse units are moved from generic bins below, not copied.
insert into public.inventory(item_id,location_id,on_hand,reserved,average_cost)
select variant.id,l.id,0,0,coalesce(original.average_cost,variant.standard_cost)
from public.items variant cross join public.locations l
left join public.inventory original on original.item_id=variant.legacy_component_id and original.location_id=l.id
where variant.compatible_bike_id is not null and variant.legacy_component_id is not null
on conflict(item_id,location_id) do nothing;

do $$
declare
  v_source record; v_variant record; v_protected integer; v_move integer; v_piece integer; v_index integer;
  v_migration_id uuid:=md5('wcw-bike-specific-components-v1')::uuid;
begin
  if not exists(select 1 from public.catalog_migrations where migration_key='bike-specific-components-v1') then
    for v_source in
      select inv.item_id,inv.location_id,inv.on_hand,inv.reserved,inv.average_cost
      from public.inventory inv join public.items i on i.id=inv.item_id
      join public.locations l on l.id=inv.location_id
      where i.sku in ('PART-FRAME','PART-WHEEL','PART-TIRE','PART-BRAKE','PART-DRIVE','PART-SEAT','PART-BAR') and l.location_type='warehouse'
      order by inv.item_id,inv.location_id for update of inv
    loop
      select coalesce(sum(c.quantity_required-c.quantity_issued),0)::integer into v_protected
      from public.production_order_components c join public.production_orders w on w.id=c.production_order_id
      where c.component_item_id=v_source.item_id and w.location_id=v_source.location_id and w.status in ('planned','released','in_progress');
      if (select count(*) from public.items where legacy_component_id=v_source.item_id and compatible_bike_id is not null)<>5 then raise exception 'Expected five bike-specific variants for each generic part'; end if;
      v_move:=greatest(v_source.on_hand-v_source.reserved-v_protected,0);
      -- If independently configured variant stock has a different cost, leave this
      -- generic bin intact rather than introduce an inventory-value rounding change.
      if exists(select 1 from public.items i join public.inventory inv on inv.item_id=i.id
        where i.legacy_component_id=v_source.item_id and inv.location_id=v_source.location_id
        and inv.on_hand>0 and inv.average_cost<>v_source.average_cost) then continue; end if;
      v_index:=0;
      for v_variant in select id from public.items where legacy_component_id=v_source.item_id and compatible_bike_id is not null order by sku loop
        v_index:=v_index+1;
        v_piece:=v_move/5+case when v_index<=v_move%5 then 1 else 0 end;
        if v_piece=0 then continue; end if;
        update public.inventory set on_hand=on_hand+v_piece,average_cost=v_source.average_cost,updated_at=now()
          where item_id=v_variant.id and location_id=v_source.location_id;
        insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost)
          values(v_variant.id,v_source.location_id,v_piece,'VARIANT_RECLASSIFICATION','catalog_migration',v_migration_id,v_source.average_cost);
      end loop;
      if v_move>0 then
        update public.inventory set on_hand=on_hand-v_move,updated_at=now()
          where item_id=v_source.item_id and location_id=v_source.location_id;
        insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost)
          values(v_source.item_id,v_source.location_id,-v_move,'VARIANT_RECLASSIFICATION','catalog_migration',v_migration_id,v_source.average_cost);
      end if;
    end loop;

    -- Existing work orders use snapshots; future builds/MRP use these specific parts.
    delete from public.bom_lines b using public.items p,public.items c
      where p.id=b.parent_item_id and c.id=b.component_item_id
      and p.sku in ('BIKE-STREET','BIKE-MOUNTAIN','BIKE-GRAVEL','BIKE-TRI','BIKE-KIDS')
      and c.sku in ('PART-FRAME','PART-WHEEL','PART-TIRE','PART-BRAKE','PART-DRIVE','PART-SEAT','PART-BAR');
    insert into public.bom_lines(parent_item_id,component_item_id,quantity_per)
      select compatible_bike_id,id,case when component_family in ('WHEEL','TIRE') then 2 else 1 end
      from public.items where compatible_bike_id is not null and legacy_component_id is not null
      on conflict(parent_item_id,component_item_id) do nothing;
    insert into public.catalog_migrations(migration_key,details)
      values('bike-specific-components-v1','{"description":"Reclassified unreserved generic warehouse stock into 35 bike-specific component SKUs; preserved reservations and legacy work-order recipes."}');
  end if;
end $$;

-- New work orders issue their components at release, as required by the course.
-- Existing active orders with unissued snapshots remain completable using old parts.
create or replace function public.create_production_order(p_item_id uuid,p_location_id uuid,p_quantity integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid:=gen_random_uuid(); v_bom record; v_cost numeric(12,2):=0;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_quantity is null or p_quantity<=0 then raise exception 'Production quantity must be positive'; end if;
  if not exists(select 1 from public.items where id=p_item_id and item_type='bike' and active) then raise exception 'Choose an active bike'; end if;
  if not exists(select 1 from public.bom_lines where parent_item_id=p_item_id) then raise exception 'Bike has no bill of materials'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and location_type='warehouse' and active) then raise exception 'Choose an active warehouse'; end if;
  insert into public.production_orders(id,item_id,location_id,quantity_started,status,started_at,created_by)
    values(v_id,p_item_id,p_location_id,p_quantity,'released',now(),auth.uid());
  insert into public.production_order_components(production_order_id,component_item_id,quantity_per,quantity_required,unit_cost_snapshot)
    select v_id,b.component_item_id,b.quantity_per,b.quantity_per*p_quantity,coalesce(inv.average_cost,i.standard_cost)
    from public.bom_lines b join public.items i on i.id=b.component_item_id
    left join public.inventory inv on inv.item_id=b.component_item_id and inv.location_id=p_location_id
    where b.parent_item_id=p_item_id;
  for v_bom in select c.component_item_id,c.quantity_required,inv.on_hand,inv.reserved,inv.average_cost
    from public.production_order_components c left join public.inventory inv on inv.item_id=c.component_item_id and inv.location_id=p_location_id
    where c.production_order_id=v_id order by c.component_item_id loop
    if v_bom.on_hand is null then raise exception 'A BOM component has no inventory record at this location'; end if;
    perform 1 from public.inventory where item_id=v_bom.component_item_id and location_id=p_location_id for update;
    if (select on_hand-reserved from public.inventory where item_id=v_bom.component_item_id and location_id=p_location_id)<v_bom.quantity_required then
      raise exception 'Insufficient component stock to release this production order';
    end if;
    select average_cost into v_bom.average_cost from public.inventory where item_id=v_bom.component_item_id and location_id=p_location_id;
    update public.inventory set on_hand=on_hand-v_bom.quantity_required,updated_at=now() where item_id=v_bom.component_item_id and location_id=p_location_id;
    update public.production_order_components set quantity_issued=quantity_required,unit_cost_snapshot=v_bom.average_cost
      where production_order_id=v_id and component_item_id=v_bom.component_item_id;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(v_bom.component_item_id,p_location_id,-v_bom.quantity_required,'PRODUCTION_ISSUE','production_order',v_id,v_bom.average_cost,auth.uid());
    v_cost:=v_cost+v_bom.quantity_required*v_bom.average_cost;
  end loop;
  update public.production_orders set rolled_up_cost=v_cost where id=v_id;
  return v_id;
end;
$$;

create or replace function public.complete_production_order(p_work_order_id uuid,p_good integer,p_scrapped integer,p_quality_reason text default null)
returns numeric(12,2) language plpgsql security definer set search_path = '' as $$
declare v_work public.production_orders%rowtype; v_bom record; v_missing integer; v_cost numeric(12,2):=0; v_unit_cost numeric(12,2); v_parent public.inventory%rowtype;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  select * into v_work from public.production_orders where id=p_work_order_id for update;
  if not found or v_work.status not in ('released','in_progress') then raise exception 'Production order is not active'; end if;
  if p_good is null or p_scrapped is null or p_good<0 or p_scrapped<0 or p_good+p_scrapped<>v_work.quantity_started then
    raise exception 'Completed good plus scrapped quantity must equal quantity started'; end if;
  if p_scrapped>0 and nullif(trim(p_quality_reason),'') is null then raise exception 'Enter a reason for scrapped quantity'; end if;
  if not exists(select 1 from public.production_order_components where production_order_id=v_work.id) then raise exception 'Production order has no saved component recipe'; end if;
  for v_bom in select c.*,inv.on_hand,inv.reserved,inv.average_cost from public.production_order_components c
    left join public.inventory inv on inv.item_id=c.component_item_id and inv.location_id=v_work.location_id
    where c.production_order_id=v_work.id order by c.component_item_id for update of c loop
    v_missing:=v_bom.quantity_required-v_bom.quantity_issued;
    if v_missing>0 then
      select average_cost into v_unit_cost from public.inventory where item_id=v_bom.component_item_id and location_id=v_work.location_id for update;
      if not found then raise exception 'A saved component has no inventory record at this location'; end if;
      if (select on_hand-reserved from public.inventory where item_id=v_bom.component_item_id and location_id=v_work.location_id)<v_missing then raise exception 'Insufficient component stock'; end if;
      update public.inventory set on_hand=on_hand-v_missing,updated_at=now() where item_id=v_bom.component_item_id and location_id=v_work.location_id;
      v_unit_cost:=round((v_bom.quantity_issued*v_bom.unit_cost_snapshot+v_missing*v_unit_cost)/v_bom.quantity_required,2);
      update public.production_order_components set quantity_issued=quantity_required,unit_cost_snapshot=v_unit_cost
        where production_order_id=v_work.id and component_item_id=v_bom.component_item_id;
      insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
        values(v_bom.component_item_id,v_work.location_id,-v_missing,'PRODUCTION_ISSUE','production_order',v_work.id,v_unit_cost,auth.uid());
    else v_unit_cost:=v_bom.unit_cost_snapshot;
    end if;
    v_cost:=v_cost+v_bom.quantity_required*v_unit_cost;
  end loop;
  if p_good>0 then
    select * into v_parent from public.inventory where item_id=v_work.item_id and location_id=v_work.location_id for update;
    if not found then raise exception 'Finished-item inventory is not configured'; end if;
    update public.inventory set on_hand=on_hand+p_good,
      average_cost=round((v_parent.on_hand*v_parent.average_cost+v_cost)/(v_parent.on_hand+p_good),2),updated_at=now()
      where item_id=v_work.item_id and location_id=v_work.location_id;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(v_work.item_id,v_work.location_id,p_good,'PRODUCTION_COMPLETE','production_order',v_work.id,round(v_cost/p_good,2),auth.uid());
  end if;
  update public.production_orders set quantity_good=p_good,quantity_scrapped=p_scrapped,status='completed',quality_reason=nullif(trim(p_quality_reason),''),
    started_at=coalesce(started_at,created_at),finished_at=now(),rolled_up_cost=v_cost where id=v_work.id;
  return v_cost;
end;
$$;

revoke all on function public.create_production_order(uuid,uuid,integer),public.complete_production_order(uuid,integer,integer,text) from public,anon;
grant execute on function public.create_production_order(uuid,uuid,integer),public.complete_production_order(uuid,integer,integer,text) to authenticated;

select (select count(*) from public.items where active) active_items,
       (select count(*) from public.items where compatible_bike_id is not null) bike_specific_components,
       (select count(*) from public.suppliers where active) active_suppliers,
       (select count(*) from public.customers) customer_records;


-- Source: supabase/migrations/202611170005_operations_workflows.sql
-- Additive operational integrity updates. Apply after migrations 001-004.
-- Existing financial entries are preserved. Missing sales-tax liabilities are
-- posted as separate, auditable entries using each stored order's original tax.

create table if not exists public.exchange_records (
  id uuid primary key default gen_random_uuid(),
  original_order_id uuid not null references public.sales_orders(id),
  return_id uuid not null unique references public.returns(id),
  replacement_order_id uuid not null unique references public.sales_orders(id),
  refund_amount numeric(12,2) not null check (refund_amount>=0),
  replacement_total numeric(12,2) not null check (replacement_total>=0),
  balance_due numeric(12,2) not null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
alter table public.exchange_records enable row level security;
drop policy if exists "exchange records staff access" on public.exchange_records;
create policy "exchange records staff access" on public.exchange_records for select using (public.is_staff());
revoke insert,update,delete on public.exchange_records from authenticated;
grant select on public.exchange_records to authenticated;

-- Supplier settlements are ERP payment records, not bank transfers. They do
-- not post operating expenses: purchased inventory reaches COGS when sold.
create table if not exists public.supplier_payments (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references public.purchase_orders(id),
  amount numeric(12,2) not null check (amount>0),
  payment_reference text not null check (length(trim(payment_reference)) between 1 and 160),
  paid_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  unique(purchase_order_id,payment_reference)
);
alter table public.supplier_payments enable row level security;
drop policy if exists "supplier payments staff access" on public.supplier_payments;
create policy "supplier payments staff access" on public.supplier_payments for select using(public.is_staff());
revoke insert,update,delete on public.supplier_payments from authenticated;
grant select on public.supplier_payments to authenticated;

create or replace function public.record_supplier_payment(p_order_id uuid,p_amount numeric,p_reference text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_po public.purchase_orders%rowtype; v_payment public.supplier_payments%rowtype;
  v_paid numeric(12,2); v_owed numeric(12,2); v_reference text:=trim(p_reference); v_id uuid; v_repeated boolean:=false;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_amount is null or p_amount<=0 or p_amount<>round(p_amount,2) then raise exception 'Enter a positive payment amount with at most two decimals'; end if;
  if v_reference is null or length(v_reference) not between 1 and 160 then raise exception 'Enter a payment reference up to 160 characters'; end if;
  select * into v_po from public.purchase_orders where id=p_order_id for update;
  if not found or v_po.status='cancelled' then raise exception 'Choose an active purchase order'; end if;
  select * into v_payment from public.supplier_payments where purchase_order_id=p_order_id and payment_reference=v_reference;
  if found then
    if v_payment.amount<>p_amount then raise exception 'This payment reference already records a different amount'; end if;
    v_id:=v_payment.id; v_repeated:=true;
  else
    if v_po.status='closed' then raise exception 'This purchase order is already closed'; end if;
    select coalesce(sum(amount),0) into v_paid from public.supplier_payments where purchase_order_id=p_order_id;
    v_owed:=greatest(v_po.amount-v_paid,0);
    if p_amount>v_owed then raise exception 'Payment exceeds the outstanding purchase order balance'; end if;
    insert into public.supplier_payments(purchase_order_id,amount,payment_reference,created_by)
      values(p_order_id,p_amount,v_reference,auth.uid()) returning id into v_id;
  end if;
  select coalesce(sum(amount),0) into v_paid from public.supplier_payments where purchase_order_id=p_order_id;
  v_owed:=greatest(v_po.amount-v_paid,0);
  if v_owed=0 and not exists(select 1 from public.purchase_order_lines where purchase_order_id=p_order_id and quantity_received<quantity_ordered)
    and exists(select 1 from public.purchase_order_lines where purchase_order_id=p_order_id) then
    update public.purchase_orders set status='closed' where id=p_order_id;
    v_po.status:='closed';
  end if;
  return jsonb_build_object('payment_id',v_id,'amount_paid',v_paid,'amount_owed',v_owed,'status',v_po.status,'repeated',v_repeated);
end;
$$;
revoke all on function public.record_supplier_payment(uuid,numeric,text) from public,anon;
grant execute on function public.record_supplier_payment(uuid,numeric,text) to authenticated;

create or replace function public.close_paid_received_purchase_order()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status='received' and new.amount>0
    and (select coalesce(sum(amount),0) from public.supplier_payments where purchase_order_id=new.id)>=new.amount
    and exists(select 1 from public.purchase_order_lines where purchase_order_id=new.id)
    and not exists(select 1 from public.purchase_order_lines where purchase_order_id=new.id and quantity_received<quantity_ordered) then
    new.status:='closed';
  end if;
  return new;
end;
$$;
revoke all on function public.close_paid_received_purchase_order() from public,anon,authenticated;
drop trigger if exists purchase_order_paid_closure on public.purchase_orders;
create trigger purchase_order_paid_closure before insert or update of status on public.purchase_orders
  for each row execute function public.close_paid_received_purchase_order();

create or replace view public.supplier_scorecard with (security_invoker = true) as
select s.id supplier_id,s.name supplier_name,s.quoted_lead_days,
  coalesce(po.completed_orders,0) completed_orders,coalesce(po.on_time_rate,0) on_time_rate,
  coalesce(po.average_actual_lead_days,0) average_actual_lead_days,coalesce(po.fill_rate,0) fill_rate,
  coalesce(po.amount_owed,0) amount_owed
from public.suppliers s
left join lateral (
  select count(*) filter(where p.status in ('received','closed')) completed_orders,
    avg(case when p.received_at<=p.expected_at then 1.0 else 0.0 end) filter(where p.received_at is not null) on_time_rate,
    avg(p.received_at-p.ordered_at) filter(where p.received_at is not null) average_actual_lead_days,
    coalesce(sum(lines.received)::numeric/nullif(sum(lines.ordered),0),0) fill_rate,
    sum(case when p.status='cancelled' or (p.status='closed' and payments.payment_count=0) then 0
      else greatest(p.amount-payments.amount_paid,0) end) amount_owed
  from public.purchase_orders p
  left join lateral(select sum(pol.quantity_ordered) ordered,sum(pol.quantity_received) received
    from public.purchase_order_lines pol where pol.purchase_order_id=p.id) lines on true
  left join lateral(select count(*) payment_count,coalesce(sum(amount),0) amount_paid
    from public.supplier_payments where purchase_order_id=p.id) payments on true
  where p.supplier_id=s.id
) po on true;

create or replace function public.post_order_sales_tax()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.payment_status='paid' and new.tax_amount>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
    values(new.requested_at::date,'Sales Tax Payable',0,new.tax_amount,'order_sales_tax',new.id)
    on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.post_order_sales_tax() from public,anon,authenticated;
drop trigger if exists sales_order_tax_posting on public.sales_orders;
create trigger sales_order_tax_posting after insert or update of payment_status on public.sales_orders
for each row execute function public.post_order_sales_tax();
insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
select requested_at::date,'Sales Tax Payable',0,tax_amount,'order_sales_tax',id
from public.sales_orders where payment_status='paid' and tax_amount>0
on conflict do nothing;

-- Correct only identifiable foundation-era tax-inclusive Revenue returns.
-- Keep their original entries. The original partial-return allocation was not
-- stored separately, so recover tax as round(stored refund * stored order tax /
-- stored order total, 2). This may differ by a cent from a new cumulative return
-- allocation; it does not invent or rewrite the historical refund paid.
with eligible as materialized (
  select r.id,f.entry_date,
    round(r.refund_amount*o.tax_amount/o.total,2) tax_refund
  from public.returns r
  join public.sales_orders o on o.id=r.order_id
  join public.financial_entries f on f.reference_id=r.id and f.reference_type='return_revenue'
    and f.account='Revenue' and f.credit=0 and f.debit=r.refund_amount
  where r.refund_amount>0 and o.tax_amount>0 and o.total>=o.tax_amount and o.total>0
    and not exists(select 1 from public.financial_entries prior where prior.reference_id=r.id
      and prior.reference_type in ('return_sales_tax','return_revenue_tax_correction'))
), corrected as (
  insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
  select entry_date,'Revenue',0,tax_refund,'return_revenue_tax_correction',id
  from eligible where tax_refund>0
  on conflict do nothing returning reference_id
)
insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
select e.entry_date,'Sales Tax Payable',e.tax_refund,0,'return_sales_tax',e.id
from eligible e join corrected c on c.reference_id=e.id
on conflict do nothing;

create or replace function public.process_return(
  p_order_id uuid,p_item_id uuid,p_location_id uuid,p_quantity integer,p_reason_code text,p_disposition text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_line public.sales_order_lines%rowtype; v_order public.sales_orders%rowtype;
  v_stock public.inventory%rowtype; v_returned integer; v_refund numeric(12,2); v_cost numeric(12,2);
  v_return_id uuid:=gen_random_uuid(); v_source uuid:=p_location_id;
  v_before numeric; v_factor numeric; v_net_base numeric; v_line_net numeric; v_line_tax numeric;
  v_net numeric(12,2); v_tax numeric(12,2);
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_quantity is null or p_quantity<=0 or nullif(trim(p_reason_code),'') is null then raise exception 'Enter quantity and a return reason'; end if;
  if p_disposition is null or p_disposition not in ('restock','quarantine','scrap','exchange') then raise exception 'Choose a valid disposition'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and active) then raise exception 'Choose an active return location'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found or v_order.status not in ('fulfilled','closed') or v_order.payment_status<>'paid' then raise exception 'Choose a paid, fulfilled order'; end if;
  select * into v_line from public.sales_order_lines where order_id=p_order_id and item_id=p_item_id for update;
  if not found or v_line.fulfilled_quantity<=0 then raise exception 'No fulfilled line matches this return'; end if;
  select coalesce(sum(quantity),0)::integer into v_returned from public.returns where order_id=p_order_id and item_id=p_item_id;
  if v_returned+p_quantity>v_line.fulfilled_quantity then raise exception 'Return quantity exceeds quantity sold'; end if;

  -- Allocate the original stored discount and tax across lines and partial returns
  -- cumulatively, so fully returning an order restores its exact original cents.
  select coalesce(sum(quantity*unit_price),0) into v_before from public.sales_order_lines
    where order_id=p_order_id and (item_id,id)<(v_line.item_id,v_line.id);
  v_net_base:=v_order.subtotal-v_order.discount_amount;
  v_factor:=case when v_order.subtotal>0 then v_net_base/v_order.subtotal else 0 end;
  v_line_net:=round((v_before+v_line.quantity*v_line.unit_price)*v_factor,2)-round(v_before*v_factor,2);
  v_line_tax:=case when v_net_base>0 then
    round((round(v_before*v_factor,2)+v_line_net)*v_order.tax_amount/v_net_base,2)
    -round(round(v_before*v_factor,2)*v_order.tax_amount/v_net_base,2) else 0 end;
  v_net:=round(v_line_net*(v_returned+p_quantity)/v_line.quantity,2)-round(v_line_net*v_returned/v_line.quantity,2);
  v_tax:=round(v_line_tax*(v_returned+p_quantity)/v_line.quantity,2)-round(v_line_tax*v_returned/v_line.quantity,2);
  v_refund:=v_net+v_tax;
  v_cost:=p_quantity*v_line.unit_cost;
  if exists(select 1 from public.items where id=p_item_id and item_type='component')
    and exists(select 1 from public.locations where id=p_location_id and location_type='storefront') then
    v_source:=public.retail_inventory_location(p_item_id,p_location_id);
    if v_source is null then raise exception 'No warehouse is configured for this component return'; end if;
  end if;
  insert into public.returns(id,order_id,item_id,location_id,quantity,reason_code,disposition,refund_amount,unit_cost,created_by)
    values(v_return_id,p_order_id,p_item_id,v_source,p_quantity,upper(trim(p_reason_code)),p_disposition,v_refund,v_line.unit_cost,auth.uid());
  if p_disposition in ('restock','exchange') then
    insert into public.inventory(item_id,location_id,on_hand,reserved,average_cost)
      values(p_item_id,v_source,0,0,v_line.unit_cost) on conflict do nothing;
    select * into v_stock from public.inventory where item_id=p_item_id and location_id=v_source for update;
    update public.inventory set
      average_cost=round((v_stock.on_hand*v_stock.average_cost+v_cost)/(v_stock.on_hand+p_quantity),2),
      on_hand=on_hand+p_quantity,updated_at=now() where item_id=p_item_id and location_id=v_source;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(p_item_id,v_source,p_quantity,'CUSTOMER_RETURN','return',v_return_id,v_line.unit_cost,auth.uid());
    if v_cost>0 then
      insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
        values(current_date,'Cost of Goods Sold',0,v_cost,'return_cogs',v_return_id);
    end if;
  end if;
  if v_net>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
      values(current_date,'Revenue',v_net,0,'return_revenue',v_return_id);
  end if;
  if v_tax>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
      values(current_date,'Sales Tax Payable',v_tax,0,'return_sales_tax',v_return_id);
  end if;
  return jsonb_build_object('return_id',v_return_id,'refund_amount',v_refund,'net_refund',v_net,'tax_refund',v_tax,
    'returned_to_stock',p_disposition in ('restock','exchange'),'inventory_location_id',v_source);
end;
$$;
revoke all on function public.process_return(uuid,uuid,uuid,integer,text,text) from public,anon;
grant execute on function public.process_return(uuid,uuid,uuid,integer,text,text) to authenticated;

create or replace function public.exchange_sales_order(
  p_order_id uuid,p_item_id uuid,p_location_id uuid,p_quantity integer,p_reason_code text,
  p_replacement_item_id uuid,p_replacement_quantity integer,p_disposition text default 'restock'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_original public.sales_orders%rowtype; v_return jsonb; v_sale jsonb; v_id uuid:=gen_random_uuid(); v_balance numeric(12,2);
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_replacement_item_id is null or p_replacement_quantity is null or p_replacement_quantity<=0 then raise exception 'Choose a replacement and positive quantity'; end if;
  if p_disposition is null or p_disposition not in ('restock','quarantine','scrap') then raise exception 'Choose how to handle the returned item'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and active and location_type='storefront') then raise exception 'Choose an active exchange storefront'; end if;
  select * into v_original from public.sales_orders where id=p_order_id for update;
  if not found then raise exception 'Original order not found'; end if;
  v_return:=public.process_return(p_order_id,p_item_id,p_location_id,p_quantity,p_reason_code,p_disposition);
  v_sale:=public.checkout_pos(p_location_id,v_original.customer_id,
    jsonb_build_array(jsonb_build_object('item_id',p_replacement_item_id,'quantity',p_replacement_quantity)),null);
  v_balance:=(v_sale->>'total')::numeric-(v_return->>'refund_amount')::numeric;
  insert into public.exchange_records(id,original_order_id,return_id,replacement_order_id,refund_amount,replacement_total,balance_due,created_by)
    values(v_id,p_order_id,(v_return->>'return_id')::uuid,(v_sale->>'order_id')::uuid,
      (v_return->>'refund_amount')::numeric,(v_sale->>'total')::numeric,v_balance,auth.uid());
  return jsonb_build_object('exchange_id',v_id,'return_id',v_return->'return_id','replacement_order_id',v_sale->'order_id',
    'replacement_order_number',v_sale->'order_number','refund_amount',v_return->'refund_amount',
    'replacement_total',v_sale->'total','balance_due',v_balance,'returned_to_stock',v_return->'returned_to_stock');
end;
$$;
revoke all on function public.exchange_sales_order(uuid,uuid,uuid,integer,text,uuid,integer,text) from public,anon;
grant execute on function public.exchange_sales_order(uuid,uuid,uuid,integer,text,uuid,integer,text) to authenticated;

create or replace function public.advance_order_fulfillment(p_order_id uuid,p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.sales_orders%rowtype; v_shipment public.shipments%rowtype; v_target public.shipment_status; v_event_id uuid;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_action is null or p_action not in ('ready_for_pickup','collected') then raise exception 'Choose ready for pickup or collected'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found or v_order.payment_status<>'paid' or v_order.status='cancelled' or not v_order.pickup then raise exception 'Choose a paid pickup order'; end if;
  select * into v_shipment from public.shipments where order_id=p_order_id for update;
  if v_order.status='closed' then
    return jsonb_build_object('order_id',p_order_id,'status','closed','shipment_id',v_shipment.id,'shipment_status',v_shipment.status);
  end if;
  if p_action='ready_for_pickup' then
    if v_order.status='confirmed' then
      perform public.fulfill_sales_order(p_order_id);
      v_order.status:='fulfilled';
    end if;
    if v_order.status<>'fulfilled' or exists(select 1 from public.sales_order_lines where order_id=p_order_id and fulfilled_quantity<quantity) then
      raise exception 'Fulfill all order lines before marking pickup ready';
    end if;
    if v_shipment.id is null then
      perform public.create_demo_shipment(p_order_id);
      select * into v_shipment from public.shipments where order_id=p_order_id for update;
    end if;
    if v_shipment.status='delivered' then
      update public.sales_orders set status='closed' where id=p_order_id;
      return jsonb_build_object('order_id',p_order_id,'status','closed','shipment_id',v_shipment.id,'shipment_status','delivered');
    end if;
    v_target:='ready_for_pickup';
  else
    if v_order.status<>'fulfilled' or v_shipment.id is null or v_shipment.status not in ('ready_for_pickup','delivered') then
      raise exception 'Mark this order ready for pickup before recording collection';
    end if;
    v_target:='delivered';
    update public.sales_orders set status='closed' where id=p_order_id;
    v_order.status:='closed';
  end if;
  if v_shipment.status is distinct from v_target then
    update public.shipments set status=v_target,updated_at=now() where id=v_shipment.id;
    insert into public.shipment_events(shipment_id,status,note) values(v_shipment.id,v_target,
      case when v_target='ready_for_pickup' then 'Order fulfilled and ready for customer pickup' else 'Customer collected the order' end) returning id into v_event_id;
  end if;
  return jsonb_build_object('order_id',p_order_id,'status',v_order.status,'shipment_id',v_shipment.id,'shipment_status',v_target,'event_id',v_event_id);
end;
$$;
revoke all on function public.advance_order_fulfillment(uuid,text) from public,anon;
grant execute on function public.advance_order_fulfillment(uuid,text) to authenticated;

-- Keep the existing tracking endpoint, but use the same inventory/order transition
-- when its selector advances a pickup to ready or collected.
create or replace function public.update_demo_shipment(p_shipment_id uuid,p_status public.shipment_status,p_note text default null)
returns public.shipment_status language plpgsql security definer set search_path = '' as $$
declare v_shipment public.shipments%rowtype; v_order public.sales_orders%rowtype; v_result jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_status is null or nullif(trim(p_note),'') is null then raise exception 'Add a shipment update note'; end if;
  select * into v_shipment from public.shipments where id=p_shipment_id;
  if not found then raise exception 'Shipment not found'; end if;
  -- Lock parent first, matching the fulfillment RPC's lock order.
  select * into v_order from public.sales_orders where id=v_shipment.order_id for update;
  select * into v_shipment from public.shipments where id=p_shipment_id for update;
  if v_order.payment_status<>'paid' or v_order.status='cancelled' then raise exception 'Choose an active paid order'; end if;
  if v_order.pickup and p_status in ('ready_for_pickup','delivered') then
    v_result:=public.advance_order_fulfillment(v_order.id,case when p_status='ready_for_pickup' then 'ready_for_pickup' else 'collected' end);
    if v_result->>'event_id' is not null then
      update public.shipment_events set note=trim(p_note) where id=(v_result->>'event_id')::uuid;
    end if;
    return (v_result->>'shipment_status')::public.shipment_status;
  end if;
  if v_order.status='closed' and p_status is distinct from v_shipment.status then raise exception 'A closed order cannot move backwards'; end if;
  if v_shipment.status is distinct from p_status then
    update public.shipments set status=p_status,updated_at=now() where id=p_shipment_id;
    insert into public.shipment_events(shipment_id,status,note) values(p_shipment_id,p_status,trim(p_note));
  end if;
  return p_status;
end;
$$;
revoke all on function public.update_demo_shipment(uuid,public.shipment_status,text) from public,anon;
grant execute on function public.update_demo_shipment(uuid,public.shipment_status,text) to authenticated;

do $$
declare v_table text;
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    foreach v_table in array array['items','profiles','purchase_orders','purchase_order_lines','production_orders','returns','financial_entries','shipments','exchange_records','supplier_payments'] loop
      if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=v_table) then
        execute format('alter publication supabase_realtime add table public.%I',v_table);
      end if;
    end loop;
  end if;
end $$;

select 'Operational returns, exchanges, and fulfillment ready' as status;


-- Source: supabase/migrations/202611170006_model_part_pricing.sql
-- Approved model-specific pricing: allocate each bike's stored standard cost
-- using its legacy BOM cost proportions, then apply a 50% retail markup.
-- Requires migrations 001-005. Changes current catalog costs/prices only.

lock table public.items in share row exclusive mode;
lock table public.bom_lines in share mode;

do $$
declare v_audit jsonb; v_count integer;
begin
  if not exists(select 1 from public.catalog_migrations where migration_key='bike-model-part-pricing-v1') then
    if exists(
      select 1 from public.items bike where bike.item_type='bike' and bike.active and (
        (select count(*) from public.bom_lines b where b.parent_item_id=bike.id)<>7
        or exists(select 1 from public.bom_lines b where b.parent_item_id=bike.id and b.quantity_per<>trunc(b.quantity_per))
        or
        (select count(*) from public.bom_lines b join public.items part on part.id=b.component_item_id
          join public.items legacy on legacy.id=part.legacy_component_id
          where b.parent_item_id=bike.id and part.active and part.compatible_bike_id=bike.id
            and part.item_type='component' and legacy.standard_cost>0)<>7
        or (select count(distinct part.component_family) from public.bom_lines b join public.items part on part.id=b.component_item_id
          where b.parent_item_id=bike.id and part.active and part.compatible_bike_id=bike.id)<>7
        or not exists(select 1 from public.bom_lines b join public.items part on part.id=b.component_item_id
          where b.parent_item_id=bike.id and part.component_family='FRAME' and b.quantity_per=1)
        or bike.standard_cost<=0
      )
    ) then raise exception 'Each active bike needs a positive stored cost, seven model-specific BOM components with positive legacy costs, and one frame. Apply the catalog upgrade first.'; end if;

    create temporary table wcw_model_part_prices on commit drop as
    with basis as (
      select part.id as item_id, part.sku, bike.id as bike_id, bike.sku as bike_sku,
        b.quantity_per, part.component_family, legacy.standard_cost as baseline_cost,
        bike.standard_cost as bike_cost, part.standard_cost as old_cost, part.sale_price as old_price,
        round(bike.standard_cost*100)::bigint as target_cents
      from public.items bike join public.bom_lines b on b.parent_item_id=bike.id
      join public.items part on part.id=b.component_item_id and part.compatible_bike_id=bike.id
      join public.items legacy on legacy.id=part.legacy_component_id
      where bike.item_type='bike' and bike.active and part.item_type='component' and part.active
    ), rounded as (
      select *, round(target_cents*baseline_cost/sum(quantity_per*baseline_cost) over(partition by bike_id))::bigint as unit_cents
      from basis
    ), balanced as (
      select *, unit_cents+case when component_family='FRAME'
        then target_cents-sum(quantity_per*unit_cents) over(partition by bike_id) else 0 end as final_cents
      from rounded
    )
    select *, final_cents/100.0 as new_cost, round(final_cents/100.0*1.5,2) as new_price from balanced;

    select count(*) into v_count from wcw_model_part_prices;
    if v_count=0 or exists(select 1 from wcw_model_part_prices where new_cost<=0 or new_price<=0)
      or exists(select 1 from wcw_model_part_prices group by bike_id having sum(quantity_per*new_cost)<>max(bike_cost))
      or exists(select 1 from public.items part where part.active and part.compatible_bike_id is not null
        and not exists(select 1 from wcw_model_part_prices p where p.item_id=part.id))
    then raise exception 'Pricing could not be balanced safely for every active bike-specific component. No prices were changed.'; end if;

    select jsonb_agg(jsonb_build_object('sku',sku,'bike',bike_sku,'quantity_per',quantity_per,
      'baseline_unit_cost',baseline_cost,'bike_cost',bike_cost,'old_cost',old_cost,'new_cost',new_cost,
      'old_price',old_price,'new_price',new_price) order by bike_sku,sku) into v_audit from wcw_model_part_prices;
    update public.items part set standard_cost=p.new_cost,sale_price=p.new_price
      from wcw_model_part_prices p where part.id=p.item_id;
    insert into public.catalog_migrations(migration_key,details) values('bike-model-part-pricing-v1',
      jsonb_build_object('method','Proportional legacy BOM costs; frame absorbs cent rounding; retail = unit cost × 1.50',
        'items_updated',v_count,'prices',v_audit));
  end if;
end $$;

select bike.name as bike, part.name as part, part.sku, b.quantity_per,
  part.standard_cost as unit_cost, part.sale_price as retail_price,
  sum(b.quantity_per*part.standard_cost) over(partition by bike.id) as complete_bom_cost,
  bike.standard_cost as bike_cost
from public.items part join public.items bike on bike.id=part.compatible_bike_id
join public.bom_lines b on b.parent_item_id=bike.id and b.component_item_id=part.id
where part.active and bike.active order by bike.name,part.component_family;


-- Source: supabase/migrations/202611170007_purchase_order_dispatch.sql
-- Add a staff-only audit for purchase orders actually sent by an employee.
-- Opening an email draft, printing or downloading never creates this record.

create table if not exists public.purchase_order_dispatches (
  id uuid primary key,
  purchase_order_id uuid not null references public.purchase_orders(id),
  method text not null check(method in ('email','document')),
  recipient text not null,
  reference text not null,
  recorded_at timestamptz not null default now(),
  recorded_by uuid not null references auth.users(id)
);
alter table public.purchase_order_dispatches enable row level security;
drop policy if exists "staff read purchase dispatches" on public.purchase_order_dispatches;
create policy "staff read purchase dispatches" on public.purchase_order_dispatches for select using(public.is_staff());
revoke all on public.purchase_order_dispatches from anon,authenticated;
grant select on public.purchase_order_dispatches to authenticated;
grant all on public.purchase_order_dispatches to service_role;

create or replace function public.record_purchase_order_dispatch(p_order_id uuid,p_method text,p_recipient text,p_reference text,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_po public.purchase_orders%rowtype; v_existing public.purchase_order_dispatches%rowtype; v_result public.purchase_order_dispatches%rowtype;
  v_to text:=trim(p_recipient); v_reference text:=trim(p_reference);
begin
  if not public.is_staff() or auth.uid() is null then raise exception 'Staff access required'; end if;
  if p_method is null or p_method not in ('email','document') or p_request_id is null then raise exception 'Choose a sending method and request ID'; end if;
  if v_to is null or length(v_to) not between 3 and 254 or v_to ~ E'[\r\n]' then raise exception 'Enter the supplier recipient'; end if;
  if p_method='email' and v_to !~ '^[^[:space:]@<>?,;]+@[^[:space:]@<>?,;]+\.[^[:space:]@<>?,;]+$' then raise exception 'Enter one valid supplier email'; end if;
  if v_reference is null or length(v_reference) not between 3 and 500 then raise exception 'Enter a sending reference of 3-500 characters'; end if;
  select * into v_po from public.purchase_orders where id=p_order_id for update;
  if not found or v_po.status='cancelled' then raise exception 'Choose a purchase order that is not cancelled'; end if;
  select * into v_existing from public.purchase_order_dispatches where id=p_request_id;
  if found then
    if v_existing.purchase_order_id<>p_order_id or v_existing.method<>p_method or v_existing.recipient<>v_to or v_existing.reference<>v_reference then
      raise exception 'This sending request was already used with different details';
    end if;
    return to_jsonb(v_existing)||jsonb_build_object('repeated',true);
  end if;
  insert into public.purchase_order_dispatches(id,purchase_order_id,method,recipient,reference,recorded_by)
    values(p_request_id,p_order_id,p_method,v_to,v_reference,auth.uid()) returning * into v_result;
  return to_jsonb(v_result)||jsonb_build_object('repeated',false);
end;
$$;
revoke all on function public.record_purchase_order_dispatch(uuid,text,text,text,uuid) from public,anon;
grant execute on function public.record_purchase_order_dispatch(uuid,text,text,text,uuid) to authenticated;
do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='purchase_order_dispatches') then
    alter publication supabase_realtime add table public.purchase_order_dispatches;
  end if;
end $$;

select 'Purchase-order sending audit ready' as status;


-- Source: supabase/migrations/202611170008_connected_operations.sql

create table if not exists public.order_work_links (
  id uuid primary key default gen_random_uuid(),
  sales_order_id uuid not null references public.sales_orders(id),
  purchase_order_id uuid references public.purchase_orders(id),
  production_order_id uuid references public.production_orders(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (num_nonnulls(purchase_order_id, production_order_id) = 1),
  unique (sales_order_id, purchase_order_id),
  unique (sales_order_id, production_order_id)
);
alter table public.order_work_links enable row level security;
drop policy if exists "staff read connected work" on public.order_work_links;
create policy "staff read connected work" on public.order_work_links
  for select to authenticated using (public.is_staff());
revoke all on public.order_work_links from anon, authenticated;
grant select on public.order_work_links to authenticated;

create or replace function public.fulfillment_snapshot()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  return jsonb_build_object(
    'as_of', statement_timestamp(),
    'items', coalesce((select jsonb_agg(to_jsonb(item)) from public.items item where item.active), '[]'::jsonb),
    'locations', coalesce((select jsonb_agg(to_jsonb(location)) from public.locations location where location.active), '[]'::jsonb),
    'inventory', coalesce((select jsonb_agg(to_jsonb(stock)) from public.inventory stock), '[]'::jsonb),
    'bom', coalesce((select jsonb_agg(to_jsonb(recipe)) from public.bom_lines recipe), '[]'::jsonb),
    'purchase_orders', coalesce((select jsonb_agg(to_jsonb(purchase) || jsonb_build_object('lines',
      coalesce((select jsonb_agg(to_jsonb(line)) from public.purchase_order_lines line where line.purchase_order_id = purchase.id), '[]'::jsonb)))
      from public.purchase_orders purchase), '[]'::jsonb),
    'production_orders', coalesce((select jsonb_agg(to_jsonb(work) || jsonb_build_object('components_issued',
      exists(select 1 from public.production_order_components component where component.production_order_id = work.id)
      and not exists(select 1 from public.production_order_components component where component.production_order_id = work.id and component.quantity_issued < component.quantity_required)))
      from public.production_orders work), '[]'::jsonb),
    'demand', coalesce((select jsonb_agg(to_jsonb(line) || jsonb_build_object('location_id', sale.location_id))
      from public.sales_order_lines line join public.sales_orders sale on sale.id = line.order_id
      where sale.payment_status = 'paid' and sale.status in ('confirmed', 'fulfilled')), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(to_jsonb(link)) from public.order_work_links link), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.fulfillment_snapshot() from public, anon;
grant execute on function public.fulfillment_snapshot() to authenticated;

create or replace function public.check_order_work_location(p_order_id uuid, p_location_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if not exists (
    select 1 from public.sales_orders sale
    join public.locations pickup on pickup.id = sale.location_id
    join public.locations warehouse on warehouse.id = p_location_id
    where sale.id = p_order_id and sale.payment_status = 'paid' and sale.status = 'confirmed'
      and warehouse.active and warehouse.location_type = 'warehouse' and warehouse.city = pickup.city
  ) then raise exception 'Choose a paid, confirmed order and its city warehouse'; end if;
end;
$$;
revoke all on function public.check_order_work_location(uuid,uuid) from public, anon, authenticated;

create or replace function public.create_order_purchase(p_order_id uuid, p_supplier_id uuid, p_location_id uuid, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare purchase_id uuid;
begin
  perform public.check_order_work_location(p_order_id, p_location_id);
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Choose the required components'; end if;
  if jsonb_array_length(p_lines) = 0 then raise exception 'Choose the required components'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) requested
    where not exists (
      select 1 from public.sales_order_lines line
      left join public.bom_lines recipe on recipe.parent_item_id = line.item_id
      where line.order_id = p_order_id and line.quantity > line.fulfilled_quantity
        and ((requested->>'item_id')::uuid = line.item_id or (requested->>'item_id')::uuid = recipe.component_item_id)
    )
  ) then raise exception 'The purchase must contain items needed by this order'; end if;
  purchase_id := public.create_purchase_order(p_supplier_id, p_location_id, p_lines);
  insert into public.order_work_links(sales_order_id, purchase_order_id, created_by)
    values(p_order_id, purchase_id, auth.uid());
  return purchase_id;
end;
$$;
revoke all on function public.create_order_purchase(uuid,uuid,uuid,jsonb) from public, anon;
grant execute on function public.create_order_purchase(uuid,uuid,uuid,jsonb) to authenticated;

create or replace function public.create_order_production(p_order_id uuid, p_item_id uuid, p_location_id uuid, p_quantity integer)
returns uuid language plpgsql security definer set search_path = '' as $$
declare work_id uuid;
begin
  perform public.check_order_work_location(p_order_id, p_location_id);
  if not exists (select 1 from public.sales_order_lines where order_id = p_order_id and item_id = p_item_id and quantity > fulfilled_quantity)
    then raise exception 'Choose a bike needed by this order'; end if;
  work_id := public.create_production_order(p_item_id, p_location_id, p_quantity);
  insert into public.order_work_links(sales_order_id, production_order_id, created_by)
    values(p_order_id, work_id, auth.uid());
  return work_id;
end;
$$;
revoke all on function public.create_order_production(uuid,uuid,uuid,integer) from public, anon;
grant execute on function public.create_order_production(uuid,uuid,uuid,integer) to authenticated;

do $$
declare relation_name text;
begin
  if exists(select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    foreach relation_name in array array['order_work_links','bom_lines','purchase_order_lines','sales_order_lines'] loop
      if not exists(select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = relation_name) then
        execute format('alter publication supabase_realtime add table public.%I', relation_name);
      end if;
    end loop;
  end if;
end;
$$;

notify pgrst, 'reload schema';

select 'Connected operations ready' as status;


-- Source: supabase/migrations/202611170009_inventory_receiving.sql

-- A receiving confirmation posts every approved PO line in one transaction.
-- Each submitted line must carry the employee's explicit quantity confirmation.
create or replace function public.confirm_purchase_order_receipt(p_order_id uuid,p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_po public.purchase_orders%rowtype;
  v_line public.purchase_order_lines%rowtype;
  v_stock public.inventory%rowtype;
  v_request record;
  v_status public.purchase_status;
  v_line_count integer:=0;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 then
    raise exception 'Enter at least one received quantity';
  end if;
  if exists(
    select 1 from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer,confirmed boolean)
    where item_id is null or quantity is null or quantity<=0 or confirmed is distinct from true
  ) then raise exception 'Confirm the received quantity for every selected item'; end if;
  if exists(
    select item_id from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer,confirmed boolean)
    group by item_id having count(*)>1
  ) then raise exception 'Each purchase order item can be received only once per confirmation'; end if;

  select * into v_po from public.purchase_orders where id=p_order_id for update;
  if not found or v_po.status in ('received','closed','cancelled') then raise exception 'Choose an open purchase order'; end if;

  for v_request in
    select * from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer,confirmed boolean) order by item_id
  loop
    select * into v_line from public.purchase_order_lines
      where purchase_order_id=p_order_id and item_id=v_request.item_id for update;
    if not found or v_line.quantity_received+v_request.quantity>v_line.quantity_ordered then
      raise exception 'Received quantity exceeds the outstanding purchase order quantity';
    end if;
    select * into v_stock from public.inventory
      where item_id=v_request.item_id and location_id=v_po.location_id for update;
    if not found then raise exception 'Inventory is not configured for a purchase order item'; end if;

    update public.inventory set
      average_cost=round((v_stock.on_hand*v_stock.average_cost+v_request.quantity*v_line.unit_cost)/(v_stock.on_hand+v_request.quantity),2),
      on_hand=on_hand+v_request.quantity,updated_at=now()
      where item_id=v_request.item_id and location_id=v_po.location_id;
    update public.purchase_order_lines set quantity_received=quantity_received+v_request.quantity where id=v_line.id;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(v_request.item_id,v_po.location_id,v_request.quantity,'PURCHASE_RECEIPT','purchase_order',p_order_id,v_line.unit_cost,auth.uid());
    v_line_count:=v_line_count+1;
  end loop;

  if not exists(select 1 from public.purchase_order_lines where purchase_order_id=p_order_id and quantity_received<quantity_ordered) then
    v_status:='received';
    update public.purchase_orders set status='received',received_at=current_date,
      due_at=coalesce(due_at,current_date+(select payment_terms_days from public.suppliers where id=v_po.supplier_id))
      where id=p_order_id;
  else
    v_status:='partially_received';
    update public.purchase_orders set status=v_status where id=p_order_id;
  end if;
  select status into v_status from public.purchase_orders where id=p_order_id;
  return jsonb_build_object('order_id',p_order_id,'status',v_status,'line_count',v_line_count,'received_by',auth.uid());
end;
$$;

-- Manual changes use a distinct reason code and cannot be posted unless the
-- employee explicitly confirms the quantity in both the UI and RPC request.
create or replace function public.confirm_manual_inventory_adjustment(
  p_item_id uuid,p_location_id uuid,p_delta integer,p_confirmed boolean
) returns integer language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_confirmed is distinct from true then raise exception 'Confirm the manual inventory quantity before posting'; end if;
  return public.adjust_inventory(p_item_id,p_location_id,p_delta,'MANUAL_ADJUSTMENT');
end;
$$;

revoke all on function public.confirm_purchase_order_receipt(uuid,jsonb) from public,anon;
revoke all on function public.confirm_manual_inventory_adjustment(uuid,uuid,integer,boolean) from public,anon;
grant execute on function public.confirm_purchase_order_receipt(uuid,jsonb),
  public.confirm_manual_inventory_adjustment(uuid,uuid,integer,boolean) to authenticated;

notify pgrst, 'reload schema';

select 'Inventory receiving confirmation ready' as status;


-- Source: supabase/migrations/202611300009_supplier_history_and_cost_trail.sql
-- 009: supplier receipt history + read access to the inventory cost trail.
-- Additive and safe to run once on the shared project (a second run does nothing).
--
-- Why: the foundation seed generated six months of sales but no purchasing history,
-- so supplier scorecards could only measure the POs created during class testing
-- (received the same day, so "0 days actual lead"). This adds eight closed, already
-- settled historical POs per supplier, spread over the last ~6 months, with actual
-- lead times that vary around each supplier's quoted lead time and a few short
-- shipments. Like the generated sales, this is demo history: it does NOT change
-- inventory balances, average costs or financial entries (opening stock already
-- reflects past receipts). Every scorecard number is still computed from these rows.

create table if not exists public.demo_history_runs (
  name text primary key,
  run_at timestamptz not null default now()
);
alter table public.demo_history_runs enable row level security;

do $$
declare
  v_inserted integer;
  v_supplier record;
  v_items uuid[];
  v_warehouses uuid[];
  v_rank integer := 0;
  v_item uuid;
  v_cost numeric(12,2);
  v_ordered date;
  v_actual integer;
  v_qty integer;
  v_received integer;
  v_po uuid;
  -- Supplier personalities by alphabetical rank (Alpine, Beehive, Cache Valley, Canyon,
  -- Summit, Wasatch Wheel): dependable, usually on time, often late, dependable,
  -- late with short shipments, usually on time.
  v_bias integer[] := array[-1, 0, 3, -1, 2, 0];
begin
  insert into public.demo_history_runs(name) values ('supplier_history_2026_11') on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then return; end if;

  select array_agg(id order by city) into v_warehouses from public.locations where location_type = 'warehouse';
  if v_warehouses is null then return; end if;

  for v_supplier in select id, quoted_lead_days, payment_terms_days from public.suppliers order by name loop
    v_rank := v_rank + 1;
    -- Prefer current bike-specific parts; fall back to any component the supplier provides.
    select array_agg(id order by sku) into v_items from public.items
      where supplier_id = v_supplier.id and item_type = 'component' and active and compatible_bike_id is not null;
    if v_items is null then
      select array_agg(id order by sku) into v_items from public.items where supplier_id = v_supplier.id and item_type = 'component';
    end if;
    continue when v_items is null;

    for k in 1..8 loop
      v_item := v_items[((k - 1) % array_length(v_items, 1)) + 1];
      select standard_cost into v_cost from public.items where id = v_item;
      v_ordered := current_date - (170 - (k - 1) * 20);
      v_actual := greatest(1, v_supplier.quoted_lead_days + v_bias[((v_rank - 1) % 6) + 1] + (((k * 7 + v_rank * 3) % 4) - 2));
      v_qty := 10 + ((k * v_rank) % 4) * 5;
      v_received := case when (k + v_rank) % 6 = 0 or (v_rank = 5 and k % 3 = 0) then v_qty - greatest(1, v_qty / 5) else v_qty end;

      insert into public.purchase_orders(supplier_id, location_id, status, ordered_at, expected_at, received_at, amount, due_at)
      values (v_supplier.id, v_warehouses[((k + v_rank) % array_length(v_warehouses, 1)) + 1], 'closed', v_ordered,
              v_ordered + v_supplier.quoted_lead_days, v_ordered + v_actual, round(v_qty * v_cost, 2),
              v_ordered + v_actual + v_supplier.payment_terms_days)
      returning id into v_po;
      insert into public.purchase_order_lines(purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost)
      values (v_po, v_item, v_qty, v_received, v_cost);
    end loop;
  end loop;
end $$;

-- Staff can read stock movements so the valuation drill-down can show each bin's cost trail.
drop policy if exists "staff read inventory movements" on public.inventory_movements;
create policy "staff read inventory movements" on public.inventory_movements for select using (public.is_staff());
grant select on public.inventory_movements to authenticated;


-- Source: supabase/migrations/202612010010_pos_stripe_payments.sql

-- Null preserves the origin of historical orders. New Stripe POS orders are explicit.
alter table public.sales_orders add column if not exists checkout_channel text
  check (checkout_channel in ('online','pos'));

create or replace function public.prepare_pos_checkout(
  p_request_id uuid,p_location_id uuid,p_customer_id uuid,p_lines jsonb,p_discount_code text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_order public.sales_orders%rowtype; v_order_id uuid:=gen_random_uuid(); v_order_number bigint;
  v_row record; v_item public.items%rowtype; v_stock public.inventory%rowtype;
  v_source uuid; v_rate numeric; v_percent numeric:=0; v_first boolean;
  v_subtotal numeric(12,2):=0; v_discount numeric(12,2):=0; v_tax numeric(12,2); v_total numeric(12,2);
  v_email text; v_code text:=nullif(upper(trim(p_discount_code)),'');
  v_requested jsonb; v_existing jsonb; v_lines jsonb:='[]'::jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_request_id is null then raise exception 'Provide a checkout request'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>100 then
    raise exception 'Add between 1 and 100 products';
  end if;
  if exists(select 1 from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer) where item_id is null or quantity is null or quantity<=0)
    or exists(select item_id from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer) group by item_id having count(*)>1) then
    raise exception 'Choose unique products and positive whole quantities';
  end if;
  select jsonb_agg(jsonb_build_object('item_id',item_id,'quantity',quantity) order by item_id) into v_requested
    from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer);
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
  if p_customer_id is not null then
    select email into v_email from public.customers where id=p_customer_id for update;
    if not found then raise exception 'Choose an existing customer or guest'; end if;
  end if;
  select * into v_order from public.sales_orders where created_by=auth.uid() and checkout_request_id=p_request_id for update;
  if found then
    select jsonb_agg(jsonb_build_object('item_id',item_id,'quantity',quantity) order by item_id) into v_existing
      from public.sales_order_lines where order_id=v_order.id;
    if v_order.checkout_channel is distinct from 'pos' or v_order.location_id is distinct from p_location_id
      or v_order.customer_id is distinct from p_customer_id or v_order.discount_code is distinct from v_code or v_existing is distinct from v_requested then
      raise exception 'This checkout request belongs to a different sale';
    end if;
    if v_order.status='cancelled' then raise exception 'This checkout was cancelled. Start a new payment'; end if;
    return jsonb_build_object('order_id',v_order.id,'order_number',v_order.order_number,'total',v_order.total,'customer_email',v_email);
  end if;
  select tax_rate into v_rate from public.locations where id=p_location_id and location_type='storefront' and active;
  if not found then raise exception 'Choose an active storefront'; end if;
  if v_code is not null then
    select percent_off,first_order_only into v_percent,v_first from public.discounts
      where upper(code)=v_code and active and starts_at<=now() and (ends_at is null or ends_at>=now());
    if not found then raise exception 'Discount code is invalid or expired'; end if;
    if v_first then
      if p_customer_id is null or exists(select 1 from public.sales_orders where customer_id=p_customer_id and payment_status='paid') then
        raise exception 'This code requires an eligible first-order customer';
      end if;
      if exists(select 1 from public.sales_orders where customer_id=p_customer_id and payment_status='unpaid' and status='placed' and upper(discount_code)=v_code) then
        raise exception 'This customer already has an unfinished checkout using this discount. Resume or cancel it first';
      end if;
    end if;
  end if;
  for v_row in select * from jsonb_to_recordset(p_lines) as x(item_id uuid,quantity integer) order by item_id loop
    select * into v_item from public.items where id=v_row.item_id and active and sale_price>0 for share;
    if not found then raise exception 'Item is unavailable'; end if;
    v_source:=public.retail_inventory_location(v_item.id,p_location_id);
    select * into v_stock from public.inventory where item_id=v_item.id and location_id=v_source for update;
    if not found or v_stock.on_hand-v_stock.reserved<v_row.quantity then raise exception 'Insufficient stock for %',v_item.name; end if;
    update public.inventory set reserved=reserved+v_row.quantity,updated_at=now() where item_id=v_item.id and location_id=v_source;
    v_subtotal:=v_subtotal+v_item.sale_price*v_row.quantity;
    v_lines:=v_lines||jsonb_build_array(jsonb_build_object('item_id',v_item.id,'quantity',v_row.quantity,'unit_price',v_item.sale_price,'unit_cost',v_stock.average_cost,'inventory_location_id',v_source));
  end loop;
  v_discount:=round(v_subtotal*v_percent/100,2); v_tax:=round((v_subtotal-v_discount)*v_rate,2); v_total:=v_subtotal-v_discount+v_tax;
  if v_total<=0 then raise exception 'Stripe payment requires a positive total'; end if;
  insert into public.sales_orders(id,customer_id,location_id,status,payment_status,subtotal,discount_amount,tax_amount,total,discount_code,pickup,created_by,checkout_request_id,checkout_channel,is_demo_payment)
    values(v_order_id,p_customer_id,p_location_id,'placed','unpaid',v_subtotal,v_discount,v_tax,v_total,v_code,true,auth.uid(),p_request_id,'pos',true)
    returning order_number into v_order_number;
  for v_row in select * from jsonb_to_recordset(v_lines) as x(item_id uuid,quantity integer,unit_price numeric,unit_cost numeric,inventory_location_id uuid) loop
    insert into public.sales_order_lines(order_id,item_id,quantity,unit_price,unit_cost,reserved_quantity,inventory_location_id)
      values(v_order_id,v_row.item_id,v_row.quantity,v_row.unit_price,v_row.unit_cost,v_row.quantity,v_row.inventory_location_id);
  end loop;
  return jsonb_build_object('order_id',v_order_id,'order_number',v_order_number,'total',v_total,'customer_email',v_email);
end;
$$;
revoke all on function public.prepare_pos_checkout(uuid,uuid,uuid,jsonb,text) from public,anon;
grant execute on function public.prepare_pos_checkout(uuid,uuid,uuid,jsonb,text) to authenticated;

-- A buyer's unfinished first-order discount also applies across employee POS
-- and the existing customer checkout, even though their created_by users differ.
create or replace function public.prepare_online_checkout(p_request_id uuid,p_location_id uuid,p_lines jsonb,p_discount_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.sales_orders%rowtype; v_result jsonb; v_customer_id uuid;
begin
  if auth.uid() is null or p_request_id is null then raise exception 'Sign in and provide a checkout request'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
  select id into v_customer_id from public.customers where user_id=auth.uid() for update;
  if not found then raise exception 'Customer profile is unavailable'; end if;
  if exists(select 1 from public.sales_orders where customer_id=v_customer_id and checkout_request_id=p_request_id and checkout_channel='pos') then
    raise exception 'This payment is managed by employee POS. Ask the cashier to resume or cancel it';
  end if;
  select * into v_order from public.sales_orders where created_by=auth.uid() and checkout_request_id=p_request_id;
  if found then
    if v_order.checkout_channel='pos' then raise exception 'Resume this payment from employee POS'; end if;
    if v_order.status='cancelled' then raise exception 'This checkout was cancelled. Open your bag and try again'; end if;
    return jsonb_build_object('order_id',v_order.id,'order_number',v_order.order_number,'total',v_order.total);
  end if;
  if nullif(trim(p_discount_code),'') is not null and exists(
    select 1 from public.discounts where upper(code)=upper(trim(p_discount_code)) and first_order_only
  ) and exists(
    select 1 from public.sales_orders where customer_id=v_customer_id and payment_status='unpaid'
      and status='placed' and upper(discount_code)=upper(trim(p_discount_code))
  ) then raise exception 'You already have an unfinished checkout using this first-order discount. Complete or cancel it first'; end if;
  v_result:=public.create_online_order(p_location_id,p_lines,p_discount_code);
  update public.sales_orders set checkout_request_id=p_request_id where id=(v_result->>'order_id')::uuid;
  return v_result;
end;
$$;
revoke all on function public.prepare_online_checkout(uuid,uuid,jsonb,text) from public,anon;
grant execute on function public.prepare_online_checkout(uuid,uuid,jsonb,text) to authenticated;

-- Called only after the outer function has verified the session binding and amount.
create or replace function public.complete_pos_payment(p_order_id uuid,p_payment_intent_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order public.sales_orders%rowtype; v_line record; v_stock public.inventory%rowtype; v_cost numeric(12,2):=0;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Server access required'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found or v_order.checkout_channel is distinct from 'pos' then raise exception 'Choose a POS payment'; end if;
  if v_order.payment_status='paid' then return; end if;
  if v_order.status<>'placed' or v_order.payment_status<>'unpaid' then raise exception 'POS order is no longer payable'; end if;
  for v_line in select * from public.sales_order_lines where order_id=p_order_id order by item_id for update loop
    select * into v_stock from public.inventory where item_id=v_line.item_id and location_id=v_line.inventory_location_id for update;
    if not found or v_stock.on_hand<v_line.quantity or v_line.reserved_quantity<>v_line.quantity or v_stock.reserved<v_line.quantity then
      raise exception 'POS stock hold needs review before fulfillment';
    end if;
    v_cost:=v_cost+v_line.quantity*v_stock.average_cost;
    update public.inventory set on_hand=on_hand-v_line.quantity,reserved=reserved-v_line.quantity,updated_at=now()
      where item_id=v_line.item_id and location_id=v_line.inventory_location_id;
    update public.sales_order_lines set reserved_quantity=0,fulfilled_quantity=quantity,unit_cost=v_stock.average_cost where id=v_line.id;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(v_line.item_id,v_line.inventory_location_id,-v_line.quantity,'POS_SALE','sales_order',p_order_id,v_stock.average_cost,v_order.created_by);
  end loop;
  update public.sales_orders set status='closed',payment_status='paid',fulfilled_at=now(),stripe_payment_intent_id=p_payment_intent_id,is_demo_payment=true where id=p_order_id;
  insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id)
    values(current_date,'Revenue',0,v_order.subtotal-v_order.discount_amount,'pos_revenue',p_order_id),
          (current_date,'Cost of Goods Sold',v_cost,0,'pos_cogs',p_order_id);
end;
$$;
revoke all on function public.complete_pos_payment(uuid,text) from public,anon,authenticated,service_role;

-- The existing Stripe webhook already calls this entry point, so POS payments
-- recover even when the employee closes the browser before the return redirect.
create or replace function public.confirm_test_checkout(p_order_id uuid,p_session_id text,p_payment_intent_id text,p_amount_total bigint,p_currency text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order public.sales_orders%rowtype;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Payment confirmation must come from the server'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found or p_session_id is null or p_session_id not like 'cs_test_%'
    or v_order.stripe_checkout_session_id is distinct from p_session_id then raise exception 'Checkout session does not match order'; end if;
  if nullif(trim(p_payment_intent_id),'') is null or p_payment_intent_id not like 'pi_%'
    or p_amount_total is distinct from round(v_order.total*100)::bigint or p_currency is distinct from 'usd' then
    raise exception 'Stripe payment does not match the order total';
  end if;
  if v_order.payment_status='paid' and v_order.stripe_payment_intent_id is distinct from p_payment_intent_id then
    raise exception 'Payment intent does not match the recorded payment';
  end if;
  if v_order.checkout_channel='pos' then perform public.complete_pos_payment(p_order_id,p_payment_intent_id);
  else perform public.complete_online_payment(p_order_id,p_session_id,p_payment_intent_id); end if;
  update public.sales_orders set is_demo_payment=true where id=p_order_id;
end;
$$;
revoke all on function public.confirm_test_checkout(uuid,text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.confirm_test_checkout(uuid,text,text,bigint,text) to service_role;

-- Keep the legacy helper for internal exchanges; browsers can no longer skip payment.
revoke all on function public.checkout_pos(uuid,uuid,jsonb,text) from public,anon,authenticated;
notify pgrst, 'reload schema';

select 'Stripe POS payments ready' as status;


-- Source: supabase/migrations/202612010011_erp_reconciliation.sql

-- Attribute new operating costs to their actual product and physical location.
-- Historical unlinked entries remain unchanged and explicitly unallocated.
alter table public.financial_entries add column if not exists location_id uuid references public.locations(id);
alter table public.financial_entries add column if not exists item_id uuid references public.items(id);
alter table public.sales_orders add column if not exists paid_at timestamptz;

create or replace function public.stamp_order_payment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_status='paid' and new.paid_at is null then new.paid_at:=now(); end if;
  return new;
end; $$;
revoke all on function public.stamp_order_payment() from public,anon,authenticated;
drop trigger if exists order_payment_timestamp on public.sales_orders;
create trigger order_payment_timestamp before insert or update of payment_status on public.sales_orders
for each row execute function public.stamp_order_payment();
create or replace function public.post_order_sales_tax() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.payment_status='paid' and new.tax_amount>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id)
      values(coalesce(new.paid_at,now())::date,'Sales Tax Payable',0,new.tax_amount,'order_sales_tax',new.id,new.location_id)
      on conflict do nothing;
  end if;
  return new;
end; $$;

-- Foundation-generated sales already have their original revenue and COGS.
-- Correct only those deterministic demo rows whose default payment status was
-- left unpaid; preserve real customer orders and all stored sale amounts.
update public.sales_orders o set payment_status='paid',is_demo_payment=true,paid_at=coalesce(o.fulfilled_at,o.requested_at)
where o.created_by is null and o.status='closed' and o.payment_status='unpaid'
  and o.stripe_checkout_session_id is null and o.stripe_payment_intent_id is null
  and exists(select 1 from generate_series(1,180) n where o.id=md5('wasatch-demo-order-'||n)::uuid)
  and exists(select 1 from public.financial_entries f where f.reference_id=o.id and f.reference_type='demo_sale');

create or replace function public.create_purchase_order(p_supplier_id uuid,p_location_id uuid,p_lines jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid:=gen_random_uuid();v_lead integer;v_amount numeric(12,2);v_line record;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Add at least one PO line'; end if;
  if jsonb_array_length(p_lines)=0 or jsonb_array_length(p_lines)>100 then raise exception 'Add between 1 and 100 PO lines'; end if;
  if exists(select 1 from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer,unit_cost numeric)
    where item_id is null or quantity is null or quantity<=0 or unit_cost is null or unit_cost<0 or unit_cost<>round(unit_cost,2)) then
    raise exception 'Use positive whole quantities and nonnegative unit costs with at most two decimal places';
  end if;
  if exists(select item_id from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer) group by item_id having count(*)>1) then
    raise exception 'Each item can appear only once on a purchase order';
  end if;
  select quoted_lead_days into v_lead from public.suppliers where id=p_supplier_id and active;
  if not found then raise exception 'Choose an active supplier'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and active) then raise exception 'Choose an active location'; end if;
  if exists(select 1 from jsonb_to_recordset(p_lines) x(item_id uuid) join public.items i on i.id=x.item_id where i.item_type='component')
    and not exists(select 1 from public.locations where id=p_location_id and location_type='warehouse') then
    raise exception 'Receive bike parts into a warehouse';
  end if;
  select sum(quantity*unit_cost) into v_amount from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer,unit_cost numeric);
  if v_amount<=0 then raise exception 'PO total must be greater than zero'; end if;
  insert into public.purchase_orders(id,supplier_id,location_id,status,ordered_at,expected_at,amount,created_by)
    values(v_id,p_supplier_id,p_location_id,'sent',current_date,current_date+v_lead,v_amount,auth.uid());
  for v_line in select * from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer,unit_cost numeric) loop
    if not exists(select 1 from public.items where id=v_line.item_id and active) then raise exception 'PO item is unavailable'; end if;
    if not exists(select 1 from public.inventory where item_id=v_line.item_id and location_id=p_location_id) then
      raise exception 'Configure this item at the receiving location before ordering';
    end if;
    insert into public.purchase_order_lines(purchase_order_id,item_id,quantity_ordered,unit_cost)
      values(v_id,v_line.item_id,v_line.quantity,v_line.unit_cost);
  end loop;
  return v_id;
end; $$;

alter table public.purchase_orders add column if not exists client_request_id uuid;
create unique index if not exists purchase_orders_client_request on public.purchase_orders(created_by,client_request_id) where client_request_id is not null;
create or replace function public.create_purchase_order(p_supplier_id uuid,p_location_id uuid,p_lines jsonb,p_request_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_po public.purchase_orders%rowtype;v_id uuid;v_requested jsonb;v_existing jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_request_id is null or jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Provide a purchase request and line items'; end if;
  perform pg_advisory_xact_lock(hashtextextended('purchase:'||auth.uid()::text,0));
  select * into v_po from public.purchase_orders where created_by=auth.uid() and client_request_id=p_request_id for update;
  if found then
    select jsonb_agg(jsonb_build_object('item_id',item_id,'quantity',quantity,'unit_cost',unit_cost) order by item_id) into v_requested
      from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer,unit_cost numeric);
    select jsonb_agg(jsonb_build_object('item_id',item_id,'quantity',quantity_ordered,'unit_cost',unit_cost) order by item_id) into v_existing
      from public.purchase_order_lines where purchase_order_id=v_po.id;
    if v_po.supplier_id<>p_supplier_id or v_po.location_id<>p_location_id or v_requested is distinct from v_existing then
      raise exception 'This purchase request belongs to different items or a supplier';
    end if;
    return v_po.id;
  end if;
  v_id:=public.create_purchase_order(p_supplier_id,p_location_id,p_lines);
  update public.purchase_orders set client_request_id=p_request_id where id=v_id;
  return v_id;
end; $$;
revoke all on function public.create_purchase_order(uuid,uuid,jsonb,uuid) from public,anon;
grant execute on function public.create_purchase_order(uuid,uuid,jsonb,uuid) to authenticated;

create or replace function public.create_order_purchase(p_order_id uuid,p_supplier_id uuid,p_location_id uuid,p_lines jsonb,p_request_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  select id into v_id from public.purchase_orders where created_by=auth.uid() and client_request_id=p_request_id;
  if found then
    if not exists(select 1 from public.order_work_links where sales_order_id=p_order_id and purchase_order_id=v_id) then
      raise exception 'This purchase request belongs to a different customer order';
    end if;
    return public.create_purchase_order(p_supplier_id,p_location_id,p_lines,p_request_id);
  end if;
  perform public.check_order_work_location(p_order_id,p_location_id);
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Choose the required components'; end if;
  if exists(select 1 from jsonb_array_elements(p_lines) requested where not exists(
    select 1 from public.sales_order_lines line left join public.bom_lines b on b.parent_item_id=line.item_id
    where line.order_id=p_order_id and line.quantity>line.fulfilled_quantity
      and ((requested->>'item_id')::uuid=line.item_id or (requested->>'item_id')::uuid=b.component_item_id)
  )) then raise exception 'The purchase must contain items needed by this order'; end if;
  v_id:=public.create_purchase_order(p_supplier_id,p_location_id,p_lines,p_request_id);
  insert into public.order_work_links(sales_order_id,purchase_order_id,created_by)
    select p_order_id,v_id,auth.uid() where not exists(select 1 from public.order_work_links where sales_order_id=p_order_id and purchase_order_id=v_id);
  return v_id;
end; $$;
revoke all on function public.create_order_purchase(uuid,uuid,uuid,jsonb,uuid) from public,anon;
grant execute on function public.create_order_purchase(uuid,uuid,uuid,jsonb,uuid) to authenticated;

create table if not exists public.purchase_receipt_batches(
  request_id uuid primary key,purchase_order_id uuid not null references public.purchase_orders(id),
  posted_by uuid not null references auth.users(id),lines jsonb not null,result jsonb not null,posted_at timestamptz not null default now()
);
alter table public.purchase_receipt_batches enable row level security;
drop policy if exists "receipt batches staff read" on public.purchase_receipt_batches;
create policy "receipt batches staff read" on public.purchase_receipt_batches for select using(public.is_staff());
revoke all on public.purchase_receipt_batches from anon,authenticated;
grant select on public.purchase_receipt_batches to authenticated;
create or replace function public.confirm_purchase_order_receipt(p_order_id uuid,p_lines jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_saved public.purchase_receipt_batches%rowtype;v_lines jsonb;v_result jsonb;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_request_id is null then raise exception 'Provide a receipt request ID'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'Enter the received quantities'; end if;
  select jsonb_agg(jsonb_build_object('item_id',item_id,'quantity',quantity,'confirmed',confirmed) order by item_id)
    into v_lines from jsonb_to_recordset(p_lines) x(item_id uuid,quantity integer,confirmed boolean);
  perform pg_advisory_xact_lock(hashtextextended('receipt:'||p_request_id::text,0));
  select * into v_saved from public.purchase_receipt_batches where request_id=p_request_id;
  if found then
    if v_saved.purchase_order_id<>p_order_id or v_saved.posted_by<>auth.uid() or v_saved.lines is distinct from v_lines then
      raise exception 'This receipt request belongs to different quantities, an order, or an employee';
    end if;
    return v_saved.result;
  end if;
  v_result:=public.confirm_purchase_order_receipt(p_order_id,p_lines)||jsonb_build_object('receipt_id',p_request_id);
  insert into public.purchase_receipt_batches(request_id,purchase_order_id,posted_by,lines,result)
    values(p_request_id,p_order_id,auth.uid(),v_lines,v_result);
  return v_result;
end; $$;
revoke all on function public.confirm_purchase_order_receipt(uuid,jsonb) from public,anon,authenticated;
revoke all on function public.confirm_purchase_order_receipt(uuid,jsonb,uuid) from public,anon;
grant execute on function public.confirm_purchase_order_receipt(uuid,jsonb,uuid) to authenticated;

-- Online payment retains its existing provisional COGS. At physical fulfillment
-- use the actual inventory cost and post only the difference, preserving history.
create or replace function public.fulfill_sales_order(p_order_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare v_order public.sales_orders%rowtype;v_line record;v_stock public.inventory%rowtype;
  v_more integer;v_actual numeric(12,2):=0;v_booked numeric(12,2);v_difference numeric(12,2);
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found or v_order.status<>'confirmed' or v_order.payment_status<>'paid' then raise exception 'Only paid, confirmed orders can be fulfilled'; end if;
  for v_line in select * from public.sales_order_lines where order_id=p_order_id order by item_id for update loop
    select * into v_stock from public.inventory where item_id=v_line.item_id and location_id=coalesce(v_line.inventory_location_id,v_order.location_id) for update;
    if not found then raise exception 'Inventory is not configured for this order'; end if;
    v_more:=greatest(v_line.quantity-v_line.reserved_quantity,0);
    if v_stock.on_hand-v_stock.reserved<v_more then raise exception 'This order has a backorder; receive or transfer stock before fulfillment'; end if;
    update public.inventory set on_hand=on_hand-v_line.quantity,reserved=reserved-v_line.reserved_quantity,updated_at=now()
      where item_id=v_line.item_id and location_id=v_stock.location_id;
    update public.sales_order_lines set reserved_quantity=0,fulfilled_quantity=quantity,unit_cost=v_stock.average_cost where id=v_line.id;
    insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
      values(v_line.item_id,v_stock.location_id,-v_line.quantity,'CUSTOMER_ORDER_FULFILLMENT','sales_order',p_order_id,v_stock.average_cost,auth.uid());
    v_actual:=v_actual+v_line.quantity*v_stock.average_cost;
  end loop;
  select coalesce(sum(debit-credit),0) into v_booked from public.financial_entries where reference_id=p_order_id and account='Cost of Goods Sold';
  v_difference:=v_actual-v_booked;
  if v_difference<>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id)
      values(current_date,'Cost of Goods Sold',greatest(v_difference,0),greatest(-v_difference,0),'fulfillment_cost_adjustment',p_order_id,v_order.location_id);
  end if;
  update public.sales_orders set status='fulfilled',fulfilled_at=now() where id=p_order_id;
end; $$;

create or replace function public.post_production_scrap_loss() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='completed' and new.quantity_good=0 and new.quantity_scrapped>0 and new.rolled_up_cost>0
    and not exists(select 1 from public.financial_entries where reference_id=new.id and account like '%Expense%' and debit>credit) then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id,item_id)
      values(coalesce(new.finished_at,now())::date,'Production Scrap Expense',new.rolled_up_cost,0,'production_scrap_loss',new.id,new.location_id,new.item_id)
      on conflict do nothing;
  end if;
  return new;
end; $$;
revoke all on function public.post_production_scrap_loss() from public,anon,authenticated;
drop trigger if exists production_scrap_loss on public.production_orders;
create trigger production_scrap_loss after update of status on public.production_orders
for each row execute function public.post_production_scrap_loss();
insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id,item_id)
  select coalesce(w.finished_at,w.created_at)::date,'Production Scrap Expense',w.rolled_up_cost,0,'production_scrap_loss',w.id,w.location_id,w.item_id
  from public.production_orders w where w.status='completed' and w.quantity_good=0 and w.quantity_scrapped>0 and w.rolled_up_cost>0
    and not exists(select 1 from public.financial_entries f where f.reference_id=w.id and f.account like '%Expense%' and f.debit>f.credit)
  on conflict do nothing;

create or replace function public.adjust_inventory(p_item_id uuid,p_location_id uuid,p_delta integer,p_reason text)
returns integer language plpgsql security definer set search_path='' as $$
declare v_stock public.inventory%rowtype;v_id uuid;v_new integer;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_delta is null or p_delta=0 or nullif(trim(p_reason),'') is null then raise exception 'Enter a non-zero adjustment and reason'; end if;
  if upper(trim(p_reason)) in('DAMAGE','SHRINK') and p_delta>0 then raise exception 'Damage and shrinkage must reduce stock; enter a negative change'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and active) then raise exception 'Choose an active location'; end if;
  select * into v_stock from public.inventory where item_id=p_item_id and location_id=p_location_id for update;
  if not found then raise exception 'Inventory record not found'; end if;
  if v_stock.on_hand+p_delta<v_stock.reserved then raise exception 'Adjustment cannot reduce stock below reserved quantity'; end if;
  update public.inventory set on_hand=on_hand+p_delta,updated_at=now() where item_id=p_item_id and location_id=p_location_id returning on_hand into v_new;
  insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,unit_cost,actor_id)
    values(p_item_id,p_location_id,p_delta,upper(trim(p_reason)),'adjustment',v_stock.average_cost,auth.uid()) returning id into v_id;
  if p_delta<0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id,item_id)
      values(current_date,'Inventory Adjustment Expense',-p_delta*v_stock.average_cost,0,'inventory_adjustment',v_id,p_location_id,p_item_id);
  end if;
  return v_new;
end; $$;

create or replace function public.transfer_inventory(p_item_id uuid,p_from uuid,p_to uuid,p_quantity integer)
returns void language plpgsql security definer set search_path='' as $$
declare v_source public.inventory%rowtype;v_target public.inventory%rowtype;v_transfer uuid:=gen_random_uuid();
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_quantity is null or p_quantity<=0 or p_from is null or p_to is null or p_from=p_to then raise exception 'Choose two locations and a positive whole quantity'; end if;
  if (select count(*) from public.locations where id in(p_from,p_to) and active)<>2 then raise exception 'Choose active source and destination locations'; end if;
  perform 1 from public.inventory where item_id=p_item_id and location_id in(p_from,p_to) order by location_id for update;
  select * into v_source from public.inventory where item_id=p_item_id and location_id=p_from;
  if not found or v_source.on_hand-v_source.reserved<p_quantity then raise exception 'Insufficient available inventory'; end if;
  select * into v_target from public.inventory where item_id=p_item_id and location_id=p_to;
  if not found then raise exception 'Destination inventory record not found'; end if;
  update public.inventory set on_hand=on_hand-p_quantity,updated_at=now() where item_id=p_item_id and location_id=p_from;
  update public.inventory set on_hand=on_hand+p_quantity,
    average_cost=round((v_target.on_hand*v_target.average_cost+p_quantity*v_source.average_cost)/(v_target.on_hand+p_quantity),2),updated_at=now()
    where item_id=p_item_id and location_id=p_to;
  insert into public.inventory_movements(item_id,location_id,quantity_delta,reason_code,reference_type,reference_id,unit_cost,actor_id)
    values(p_item_id,p_from,-p_quantity,'LOCATION_TRANSFER','transfer',v_transfer,v_source.average_cost,auth.uid()),
          (p_item_id,p_to,p_quantity,'LOCATION_TRANSFER','transfer',v_transfer,v_source.average_cost,auth.uid());
end; $$;

create or replace view public.supplier_scorecard with(security_invoker=true) as
select s.id supplier_id,s.name supplier_name,s.quoted_lead_days,coalesce(p.completed_orders,0) completed_orders,
  p.on_time_rate,p.average_actual_lead_days,p.fill_rate,coalesce(p.amount_owed,0) amount_owed
from public.suppliers s left join lateral(
  select count(*) filter(where o.status in('received','closed')) completed_orders,
    avg(case when o.received_at<=o.expected_at then 1.0 else 0.0 end) filter(where o.received_at is not null) on_time_rate,
    avg(o.received_at-o.ordered_at) filter(where o.received_at is not null) average_actual_lead_days,
    sum(lines.received) filter(where o.received_at is not null or o.status in('received','closed') or o.expected_at<current_date)::numeric
      /nullif(sum(lines.ordered) filter(where o.received_at is not null or o.status in('received','closed') or o.expected_at<current_date),0) fill_rate,
    sum(case when o.status='closed' and payments.n=0 then 0 else greatest(o.amount-payments.paid,0) end) amount_owed
  from public.purchase_orders o
  left join lateral(select sum(quantity_ordered) ordered,sum(quantity_received) received from public.purchase_order_lines where purchase_order_id=o.id) lines on true
  left join lateral(select count(*) n,coalesce(sum(amount),0) paid from public.supplier_payments where purchase_order_id=o.id) payments on true
  where o.supplier_id=s.id and o.status<>'cancelled'
) p on true;

-- Weekly MRP: net finished supply before BOM explosion, then carry projected
-- component balances and planned receipts through each week, including gaps.
create or replace view public.mrp_four_weeks with(security_invoker=true) as
with recursive calendar as (
  select (date_trunc('week',now())+n*interval '7 days')::date week_start,n from generate_series(0,3) n
), orders as (
  select o.id order_id,s.id line_id,o.location_id,s.item_id,i.item_type,w.id warehouse_id,
    greatest(date_trunc('week',o.requested_at)::date,(select min(week_start) from calendar)) week_start,
    greatest(s.quantity-s.fulfilled_quantity-s.reserved_quantity,0)::integer needed
  from public.sales_orders o join public.sales_order_lines s on s.order_id=o.id join public.items i on i.id=s.item_id
  join public.locations p on p.id=o.location_id
  join lateral(select id from public.locations where active and location_type='warehouse' and city=p.city order by name,id limit 1) w on true
  where o.status='confirmed' and o.payment_status='paid' and o.requested_at<(select max(week_start)+7 from calendar)
), parent_demand as (
  select d.*,sum(needed) over(partition by warehouse_id,item_id order by week_start,order_id,line_id) cumulative,
    coalesce((select sum(greatest(inv.on_hand-inv.reserved,0)) from public.inventory inv join public.locations l on l.id=inv.location_id
      where inv.item_id=d.item_id and l.active and l.city=(select city from public.locations where id=d.warehouse_id)),0)
    +coalesce((select sum(greatest(quantity_started-quantity_good-quantity_scrapped,0)) from public.production_orders
      where item_id=d.item_id and location_id=d.warehouse_id and status in('released','in_progress')),0) finished_supply
  from orders d where item_type='bike'
), exploded as (
  select d.warehouse_id location_id,d.week_start,b.component_item_id,i.name parent_item,
    ((greatest(d.cumulative-d.finished_supply,0)-greatest(d.cumulative-d.needed-d.finished_supply,0))*b.quantity_per)::integer gross
  from parent_demand d join public.bom_lines b on b.parent_item_id=d.item_id join public.items i on i.id=d.item_id
  union all select warehouse_id,week_start,item_id,'Direct part sales',needed from orders where item_type='component'
  union all select w.location_id,(select min(week_start) from calendar),c.component_item_id,'Released production',greatest(c.quantity_required-c.quantity_issued,0)
    from public.production_orders w join public.production_order_components c on c.production_order_id=w.id where w.status in('released','in_progress')
), gross as (
  select location_id,week_start,component_item_id,string_agg(distinct parent_item,', ' order by parent_item) parent_item,sum(gross)::integer gross_requirement
  from exploded where gross>0 group by location_id,week_start,component_item_id
), keys as (select distinct location_id,component_item_id from gross), buckets as (
  select k.*,c.week_start,c.n,coalesce(g.gross_requirement,0) gross_requirement,coalesce(g.parent_item,'Scheduled receipts') parent_item,
    greatest(coalesce(inv.on_hand,0)-coalesce(inv.reserved,0),0)::integer initial_available,
    coalesce((select sum(l.quantity_ordered-l.quantity_received) from public.purchase_orders p join public.purchase_order_lines l on l.purchase_order_id=p.id
      where p.location_id=k.location_id and l.item_id=k.component_item_id and p.status in('sent','partially_received') and p.expected_at<=c.week_start+6
      and (c.n=0 or p.expected_at>=c.week_start)),0)::integer scheduled,
    coalesce((select sum(l.quantity_ordered-l.quantity_received) from public.purchase_orders p join public.purchase_order_lines l on l.purchase_order_id=p.id
      where p.location_id=k.location_id and l.item_id=k.component_item_id and p.status in('sent','partially_received') and p.expected_at<current_date
      and c.n=0),0)::integer overdue
  from keys k cross join calendar c left join gross g on g.location_id=k.location_id and g.component_item_id=k.component_item_id and g.week_start=c.week_start
  left join public.inventory inv on inv.item_id=k.component_item_id and inv.location_id=k.location_id
), net as (
  select b.*,initial_available opening,greatest(gross_requirement-initial_available-scheduled,0)::integer net_need,
    greatest(initial_available+scheduled-gross_requirement,0)::integer closing from buckets b where n=0
  union all select b.*,p.closing opening,greatest(b.gross_requirement-p.closing-b.scheduled,0)::integer net_need,
    greatest(p.closing+b.scheduled-b.gross_requirement,0)::integer closing
    from net p join buckets b on b.location_id=p.location_id and b.component_item_id=p.component_item_id and b.n=p.n+1
)
select n.location_id,l.name location_name,n.week_start requirement_date,n.parent_item,n.component_item_id,i.name component_item,i.sku,
  n.gross_requirement,i.lead_time_days,n.opening on_hand,n.scheduled open_purchase_quantity,n.net_need suggested_order_quantity,
  n.week_start-i.lead_time_days order_by_date,n.closing projected_available,n.overdue overdue_purchase_quantity
from net n join public.locations l on l.id=n.location_id join public.items i on i.id=n.component_item_id
where n.gross_requirement>0 or n.scheduled>0;

notify pgrst,'reload schema';

select 'ERP reconciliation ready' as status;


notify pgrst, 'reload schema';
commit;
select 'ERP release ready' as status;
