begin;

alter table public.exchange_records
  add column if not exists balance_payment_status text,
  add column if not exists stripe_checkout_session_id text unique,
  add column if not exists stripe_payment_intent_id text,
  add column if not exists balance_paid_at timestamptz,
  add column if not exists balance_checkout_attempt integer not null default 0;

update public.exchange_records
set balance_payment_status = case
  when balance_due > 0 then 'unpaid'
  when balance_due < 0 then 'refund_due'
  else 'not_due'
end
where balance_payment_status is null;

alter table public.exchange_records
  alter column balance_payment_status set default 'unpaid',
  alter column balance_payment_status set not null;
alter table public.exchange_records
  drop constraint if exists exchange_records_balance_payment_status_check;
alter table public.exchange_records
  add constraint exchange_records_balance_payment_status_check
  check (balance_payment_status in ('unpaid','paid','not_due','refund_due'));
alter table public.exchange_records
  add constraint exchange_records_balance_checkout_attempt_check check (balance_checkout_attempt >= 0);

create or replace function public.initialize_exchange_balance_payment_status()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.balance_payment_status := case
    when new.balance_due > 0 then 'unpaid'
    when new.balance_due < 0 then 'refund_due'
    else 'not_due'
  end;
  return new;
end;
$$;
revoke all on function public.initialize_exchange_balance_payment_status() from public,anon,authenticated;
drop trigger if exists initialize_exchange_balance_payment_status on public.exchange_records;
create trigger initialize_exchange_balance_payment_status
before insert on public.exchange_records
for each row execute function public.initialize_exchange_balance_payment_status();

create or replace function public.set_exchange_balance_checkout_session(
  p_exchange_id uuid, p_session_id text, p_attempt integer
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  if coalesce(p_session_id,'') !~ '^cs_test_[A-Za-z0-9]+$' then raise exception 'Sandbox checkout session required'; end if;
  update public.exchange_records
  set stripe_checkout_session_id=p_session_id
  where id=p_exchange_id and balance_due>0 and balance_payment_status='unpaid'
    and balance_checkout_attempt=p_attempt
    and (stripe_checkout_session_id is null or stripe_checkout_session_id=p_session_id);
  get diagnostics v_updated = row_count;
  return v_updated=1;
end;
$$;
revoke all on function public.set_exchange_balance_checkout_session(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.set_exchange_balance_checkout_session(uuid,text,integer) to service_role;

create or replace function public.clear_expired_exchange_balance_session(
  p_exchange_id uuid, p_session_id text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  update public.exchange_records
  set stripe_checkout_session_id=null,balance_checkout_attempt=balance_checkout_attempt+1
  where id=p_exchange_id and balance_payment_status='unpaid'
    and stripe_checkout_session_id=p_session_id;
  get diagnostics v_updated = row_count;
  return v_updated=1;
end;
$$;
revoke all on function public.clear_expired_exchange_balance_session(uuid,text) from public,anon,authenticated;
grant execute on function public.clear_expired_exchange_balance_session(uuid,text) to service_role;

create or replace function public.complete_exchange_balance_payment(
  p_exchange_id uuid, p_session_id text, p_payment_intent_id text, p_amount_cents bigint, p_currency text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_exchange public.exchange_records%rowtype; v_updated integer;
begin
  select * into v_exchange from public.exchange_records where id=p_exchange_id for update;
  if not found or v_exchange.balance_due<=0 or lower(coalesce(p_currency,''))<>'usd'
    or p_amount_cents is distinct from round(v_exchange.balance_due*100)::bigint
    or coalesce(p_session_id,'') !~ '^cs_test_[A-Za-z0-9]+$'
    or nullif(p_payment_intent_id,'') is null then
    raise exception 'Exchange payment does not match the amount due';
  end if;
  if v_exchange.balance_payment_status='paid' then
    return v_exchange.stripe_checkout_session_id=p_session_id
      and v_exchange.stripe_payment_intent_id=p_payment_intent_id;
  end if;
  if v_exchange.balance_payment_status<>'unpaid'
    or v_exchange.stripe_checkout_session_id is distinct from p_session_id then
    raise exception 'Exchange payment session is not current';
  end if;
  update public.exchange_records
  set balance_payment_status='paid',stripe_payment_intent_id=p_payment_intent_id,balance_paid_at=now()
  where id=p_exchange_id;
  get diagnostics v_updated = row_count;
  return v_updated=1;
end;
$$;
revoke all on function public.complete_exchange_balance_payment(uuid,text,text,bigint,text) from public,anon,authenticated;
grant execute on function public.complete_exchange_balance_payment(uuid,text,text,bigint,text) to service_role;

commit;
