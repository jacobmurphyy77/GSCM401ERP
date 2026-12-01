begin;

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
commit;

select 'Inventory receiving confirmation ready' as status;
