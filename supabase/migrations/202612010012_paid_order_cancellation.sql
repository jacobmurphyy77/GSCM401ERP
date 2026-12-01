begin;

-- Staff can cancel a paid online order only before any unit has been picked.
-- The request marker blocks fulfillment while Stripe processes the refund.
alter table public.sales_orders
  add column if not exists cancellation_requested_at timestamptz,
  add column if not exists cancellation_reason text,
  add column if not exists cancellation_requested_by uuid references auth.users(id),
  add column if not exists cancelled_at timestamptz,
  add column if not exists stripe_refund_id text;

create unique index if not exists sales_orders_stripe_refund_unique
  on public.sales_orders(stripe_refund_id) where stripe_refund_id is not null;

create or replace function public.begin_paid_order_cancellation(
  p_order_id uuid,p_reason text,p_employee_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_order public.sales_orders%rowtype; v_refunded boolean;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Server access required'; end if;
  if p_employee_id is null or not exists(
    select 1 from public.profiles where id=p_employee_id and role<>'customer'
  ) then raise exception 'Employee access required'; end if;
  if p_order_id is null or p_reason is null or length(trim(p_reason)) not between 5 and 300 then
    raise exception 'Enter a cancellation reason between 5 and 300 characters'; end if;

  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status='cancelled' and v_order.payment_status='refunded' then
    return jsonb_build_object('already_refunded',true,'order_id',v_order.id,'order_number',v_order.order_number,
      'refund_amount',v_order.total,'stripe_refund_id',v_order.stripe_refund_id);
  end if;
  if v_order.payment_status<>'paid' or v_order.status<>'confirmed' then
    raise exception 'Only paid online orders that have not started fulfillment can be cancelled here'; end if;
  if v_order.checkout_channel='pos' then raise exception 'POS sales cannot use customer-order cancellation'; end if;
  if v_order.is_demo_payment is distinct from true or v_order.stripe_payment_intent_id is null
     or v_order.stripe_payment_intent_id !~ '^pi_[A-Za-z0-9]+$' then
    raise exception 'This order is not linked to a refundable Stripe sandbox payment'; end if;
  if v_order.fulfilled_at is not null or exists(
    select 1 from public.sales_order_lines where order_id=p_order_id and fulfilled_quantity>0
  ) then raise exception 'This order has already been picked and cannot be cancelled here'; end if;
  if v_order.cancellation_requested_at is null then
    update public.sales_orders set cancellation_requested_at=now(),cancellation_reason=trim(p_reason),
      cancellation_requested_by=p_employee_id where id=p_order_id returning * into v_order;
  end if;
  return jsonb_build_object('order_id',v_order.id,'order_number',v_order.order_number,
    'stripe_payment_intent_id',v_order.stripe_payment_intent_id,
    'refund_amount_cents',round(v_order.total*100)::bigint,
    'refund_amount',v_order.total,'pending',true);
end;
$$;
revoke all on function public.begin_paid_order_cancellation(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.begin_paid_order_cancellation(uuid,text,uuid) to service_role;

create or replace function public.complete_paid_order_cancellation(
  p_order_id uuid,p_refund_id text,p_refund_amount_cents bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_order public.sales_orders%rowtype; v_line record; v_cost numeric(12,2);
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'Server access required'; end if;
  if p_refund_id is null or p_refund_id !~ '^re_[A-Za-z0-9]+$' then raise exception 'A verified Stripe refund is required'; end if;
  select * into v_order from public.sales_orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if v_order.status='cancelled' and v_order.payment_status='refunded' then
    if v_order.stripe_refund_id is distinct from p_refund_id then raise exception 'A different refund is already recorded'; end if;
    return jsonb_build_object('cancelled',true,'already_refunded',true,'order_number',v_order.order_number,'refund_amount',v_order.total);
  end if;
  if v_order.cancellation_requested_at is null then raise exception 'Start the cancellation before recording its refund'; end if;
  if v_order.status<>'confirmed' or v_order.payment_status<>'paid' or v_order.fulfilled_at is not null
     or exists(select 1 from public.sales_order_lines where order_id=p_order_id and fulfilled_quantity>0) then
    raise exception 'Order state changed; cancellation could not be completed'; end if;
  if p_refund_amount_cents is distinct from round(v_order.total*100)::bigint then
    raise exception 'Stripe refund amount does not match the order total'; end if;

  for v_line in
    select item_id,coalesce(inventory_location_id,v_order.location_id) location_id,reserved_quantity
    from public.sales_order_lines where order_id=p_order_id order by item_id for update
  loop
    if v_line.reserved_quantity>0 then
      update public.inventory set reserved=greatest(reserved-v_line.reserved_quantity,0),updated_at=now()
      where item_id=v_line.item_id and location_id=v_line.location_id;
    end if;
  end loop;
  update public.sales_order_lines set reserved_quantity=0 where order_id=p_order_id;

  select coalesce(sum(quantity*unit_cost),0) into v_cost
    from public.sales_order_lines where order_id=p_order_id;
  if v_order.subtotal-v_order.discount_amount>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id)
      values(current_date,'Revenue',v_order.subtotal-v_order.discount_amount,0,'order_cancellation_revenue',p_order_id,v_order.location_id)
      on conflict do nothing;
  end if;
  if v_order.tax_amount>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id)
      values(current_date,'Sales Tax Payable',v_order.tax_amount,0,'order_cancellation_tax',p_order_id,v_order.location_id)
      on conflict do nothing;
  end if;
  if v_cost>0 then
    insert into public.financial_entries(entry_date,account,debit,credit,reference_type,reference_id,location_id)
      values(current_date,'Cost of Goods Sold',0,v_cost,'order_cancellation_cogs',p_order_id,v_order.location_id)
      on conflict do nothing;
  end if;

  update public.sales_orders set status='cancelled',payment_status='refunded',cancelled_at=now(),
    stripe_refund_id=p_refund_id,cancellation_requested_at=coalesce(cancellation_requested_at,now())
    where id=p_order_id;
  return jsonb_build_object('cancelled',true,'order_number',v_order.order_number,'refund_amount',v_order.total,'stripe_refund_id',p_refund_id);
end;
$$;
revoke all on function public.complete_paid_order_cancellation(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.complete_paid_order_cancellation(uuid,text,bigint) to service_role;

-- A fulfillment transaction that races the refund request rolls back rather
-- than consuming inventory once cancellation has been requested.
create or replace function public.prevent_fulfillment_during_order_cancellation()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.status='fulfilled' and old.cancellation_requested_at is not null and old.status<>'cancelled' then
    raise exception 'Order cancellation is being processed; retry fulfillment after the payment review';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_fulfillment_during_order_cancellation() from public,anon,authenticated;
drop trigger if exists prevent_fulfillment_during_order_cancellation on public.sales_orders;
create trigger prevent_fulfillment_during_order_cancellation before update of status on public.sales_orders
for each row execute function public.prevent_fulfillment_during_order_cancellation();

notify pgrst,'reload schema';
commit;

select 'Paid order cancellation workflow ready' as status;
