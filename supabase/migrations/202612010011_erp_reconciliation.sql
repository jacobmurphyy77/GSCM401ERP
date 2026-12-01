begin;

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
commit;
select 'ERP reconciliation ready' as status;
