begin;

alter table public.production_orders
  add column if not exists quantity_reworked integer not null default 0 check (quantity_reworked >= 0),
  add column if not exists quality_reason_code text,
  add column if not exists scheduled_finish_at timestamptz,
  add column if not exists is_demo_history boolean not null default false;

alter table public.production_orders drop constraint if exists production_orders_quality_reason_code_check;
alter table public.production_orders add constraint production_orders_quality_reason_code_check check (
  quality_reason_code is null or quality_reason_code in
    ('COSMETIC_DAMAGE','COMPONENT_DEFECT','ASSEMBLY_ERROR','FAILED_INSPECTION','REWORK_REQUIRED','OTHER')
);

create table if not exists public.production_order_notes (
  id uuid primary key default gen_random_uuid(),
  production_order_id uuid not null references public.production_orders(id) on delete cascade,
  note text not null check (length(trim(note)) between 1 and 1000),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists production_order_notes_order_time on public.production_order_notes(production_order_id,created_at);
alter table public.production_order_notes enable row level security;
drop policy if exists "staff read production notes" on public.production_order_notes;
create policy "staff read production notes" on public.production_order_notes for select using (public.is_staff());
revoke all on public.production_order_notes from anon,authenticated;
grant select on public.production_order_notes to authenticated;
grant all on public.production_order_notes to service_role;

create or replace function public.add_production_order_note(p_work_order_id uuid,p_note text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if not exists(select 1 from public.production_orders where id=p_work_order_id) then raise exception 'Production order not found'; end if;
  if nullif(trim(p_note),'') is null or length(trim(p_note))>1000 then raise exception 'Enter a note between 1 and 1000 characters'; end if;
  insert into public.production_order_notes(production_order_id,note,created_by)
    values(p_work_order_id,trim(p_note),auth.uid()) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.start_production_order(p_work_order_id uuid)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare v_started timestamptz;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  update public.production_orders set status='in_progress',started_at=now()
    where id=p_work_order_id and status='released' and started_at is null
    returning started_at into v_started;
  if v_started is null then raise exception 'Only a released work order can be started'; end if;
  return v_started;
end;
$$;

drop function if exists public.create_production_order(uuid,uuid,integer);
drop function if exists public.create_production_order(uuid,uuid,integer,timestamptz);
create function public.create_production_order(p_item_id uuid,p_location_id uuid,p_quantity integer,p_scheduled_finish_at timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid:=gen_random_uuid(); v_bom record; v_cost numeric(12,2):=0;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_quantity is null or p_quantity<=0 then raise exception 'Production quantity must be positive'; end if;
  if p_scheduled_finish_at is not null and p_scheduled_finish_at<=now() then raise exception 'Choose a future target finish time'; end if;
  if not exists(select 1 from public.items where id=p_item_id and item_type='bike' and active) then raise exception 'Choose an active bike'; end if;
  if not exists(select 1 from public.bom_lines where parent_item_id=p_item_id) then raise exception 'Bike has no bill of materials'; end if;
  if not exists(select 1 from public.locations where id=p_location_id and location_type='warehouse' and active) then raise exception 'Choose an active warehouse'; end if;
  insert into public.production_orders(id,item_id,location_id,quantity_started,status,started_at,scheduled_finish_at,created_by)
    values(v_id,p_item_id,p_location_id,p_quantity,'released',null,coalesce(p_scheduled_finish_at,now()+interval '1 day'),auth.uid());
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

create function public.create_production_order(p_item_id uuid,p_location_id uuid,p_quantity integer)
returns uuid language sql security definer set search_path='' as $$
  select public.create_production_order(p_item_id,p_location_id,p_quantity,now()+interval '1 day')
$$;

drop function if exists public.create_order_production(uuid,uuid,uuid,integer);
drop function if exists public.create_order_production(uuid,uuid,uuid,integer,timestamptz);
create function public.create_order_production(p_order_id uuid,p_item_id uuid,p_location_id uuid,p_quantity integer,p_scheduled_finish_at timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare work_id uuid;
begin
  perform public.check_order_work_location(p_order_id,p_location_id);
  if not exists(select 1 from public.sales_order_lines where order_id=p_order_id and item_id=p_item_id and quantity>fulfilled_quantity)
    then raise exception 'Choose a bike needed by this order'; end if;
  work_id:=public.create_production_order(p_item_id,p_location_id,p_quantity,p_scheduled_finish_at);
  insert into public.order_work_links(sales_order_id,production_order_id,created_by) values(p_order_id,work_id,auth.uid());
  return work_id;
end;
$$;

create function public.create_order_production(p_order_id uuid,p_item_id uuid,p_location_id uuid,p_quantity integer)
returns uuid language sql security definer set search_path='' as $$
  select public.create_order_production(p_order_id,p_item_id,p_location_id,p_quantity,now()+interval '1 day')
$$;

create or replace function public.complete_production_order(
  p_work_order_id uuid,p_good integer,p_scrapped integer,p_reworked integer,
  p_quality_reason_code text default null,p_quality_reason text default null
)
returns numeric(12,2) language plpgsql security definer set search_path = '' as $$
declare v_work public.production_orders%rowtype; v_bom record; v_missing integer; v_cost numeric(12,2):=0; v_unit_cost numeric(12,2); v_parent public.inventory%rowtype;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  select * into v_work from public.production_orders where id=p_work_order_id for update;
  if not found or v_work.status<>'in_progress' or v_work.started_at is null then raise exception 'Start the production order before recording its result'; end if;
  if p_good is null or p_scrapped is null or p_reworked is null or p_good<0 or p_scrapped<0 or p_reworked<0 or p_good+p_scrapped+p_reworked<>v_work.quantity_started then
    raise exception 'Good, scrapped, and reworked quantities must equal quantity started'; end if;
  if p_scrapped+p_reworked>0 and p_quality_reason_code not in ('COSMETIC_DAMAGE','COMPONENT_DEFECT','ASSEMBLY_ERROR','FAILED_INSPECTION','REWORK_REQUIRED','OTHER') then
    raise exception 'Choose a quality reason code for scrap or rework'; end if;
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
      update public.production_order_components set quantity_issued=quantity_required,unit_cost_snapshot=v_unit_cost where production_order_id=v_work.id and component_item_id=v_bom.component_item_id;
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
  update public.production_orders set quantity_good=p_good,quantity_scrapped=p_scrapped,quantity_reworked=p_reworked,status='completed',
    quality_reason_code=case when p_scrapped+p_reworked>0 then p_quality_reason_code else null end,
    quality_reason=nullif(trim(p_quality_reason),''),finished_at=now(),rolled_up_cost=v_cost where id=v_work.id;
  return v_cost;
end;
$$;

-- Keep the old RPC shape available for older clients, but require an explicit start.
create or replace function public.complete_production_order(p_work_order_id uuid,p_good integer,p_scrapped integer,p_quality_reason text default null)
returns numeric(12,2) language plpgsql security definer set search_path='' as $$
declare v_result numeric(12,2);
begin
  update public.production_orders set status='in_progress',started_at=coalesce(started_at,now()) where id=p_work_order_id and status='released';
  select public.complete_production_order(p_work_order_id,p_good,p_scrapped,0,
    case when p_scrapped>0 then 'OTHER' else null end,p_quality_reason) into v_result;
  return v_result;
end
$$;

revoke all on function public.add_production_order_note(uuid,text),public.start_production_order(uuid),
  public.create_production_order(uuid,uuid,integer,timestamptz),public.create_production_order(uuid,uuid,integer),
  public.create_order_production(uuid,uuid,uuid,integer,timestamptz),public.create_order_production(uuid,uuid,uuid,integer),
  public.complete_production_order(uuid,integer,integer,integer,text,text),public.complete_production_order(uuid,integer,integer,text) from public,anon;
grant execute on function public.add_production_order_note(uuid,text),public.start_production_order(uuid),
  public.create_production_order(uuid,uuid,integer,timestamptz),public.create_production_order(uuid,uuid,integer),
  public.create_order_production(uuid,uuid,uuid,integer,timestamptz),public.create_order_production(uuid,uuid,uuid,integer),
  public.complete_production_order(uuid,integer,integer,integer,text,text),public.complete_production_order(uuid,integer,integer,text) to authenticated;

-- Clearly marked fictional history provides meaningful report examples without changing current inventory.
do $$
declare v_bike uuid; v_warehouse uuid; v_order uuid;
begin
  if not exists(select 1 from public.production_orders where is_demo_history) then
    select i.id into v_bike from public.items i where i.item_type='bike' and i.active order by i.sku limit 1;
    select l.id into v_warehouse from public.locations l where l.location_type='warehouse' and l.active order by l.name limit 1;
    if v_bike is not null and v_warehouse is not null then
      insert into public.production_orders(item_id,location_id,quantity_started,quantity_good,quantity_scrapped,quantity_reworked,status,quality_reason_code,quality_reason,started_at,finished_at,scheduled_finish_at,rolled_up_cost,is_demo_history,created_at)
      values
        (v_bike,v_warehouse,4,4,0,0,'completed',null,null,'2026-07-08 14:00Z','2026-07-08 18:10Z','2026-07-08 19:00Z',2356,true,'2026-07-07 16:00Z'),
        (v_bike,v_warehouse,5,4,1,0,'completed','COMPONENT_DEFECT','Rear derailleur failed final inspection.','2026-08-12 13:30Z','2026-08-12 20:45Z','2026-08-12 19:30Z',2945,true,'2026-08-11 17:00Z'),
        (v_bike,v_warehouse,3,2,0,1,'completed','REWORK_REQUIRED','Brake routing corrected before resale.','2026-09-09 15:00Z','2026-09-09 19:20Z','2026-09-09 20:00Z',1767,true,'2026-09-08 17:00Z'),
        (v_bike,v_warehouse,6,5,1,0,'completed','COSMETIC_DAMAGE','One frame scratched during assembly.','2026-10-14 14:15Z','2026-10-14 21:40Z','2026-10-14 22:00Z',3534,true,'2026-10-13 16:00Z'),
        (v_bike,v_warehouse,2,2,0,0,'completed',null,null,'2026-11-06 16:00Z','2026-11-06 18:05Z','2026-11-06 18:00Z',1178,true,'2026-11-05 18:00Z'),
        (v_bike,v_warehouse,3,0,0,0,'cancelled','OTHER','Training build cancelled before production started.',null,null,'2026-11-20 20:00Z',0,true,'2026-11-19 18:00Z');
      select id into v_order from public.production_orders where is_demo_history order by created_at limit 1;
      insert into public.production_order_notes(production_order_id,note,created_by)
        values(v_order,'Fictional historical example used to demonstrate shared production notes and reporting.',null);
    end if;
  end if;
end $$;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables)
    and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='production_order_notes') then
    alter publication supabase_realtime add table public.production_order_notes;
  end if;
end $$;

commit;
select 'Production work-order controls and history ready' as status;
