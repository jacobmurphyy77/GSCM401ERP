begin;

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
commit;
select 'Stripe POS payments ready' as status;
