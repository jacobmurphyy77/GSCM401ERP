begin;
create table public.manual_invoice_receipts (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null,
  recorded_by uuid not null references auth.users(id)
);
create unique index manual_invoice_number_unique on public.manual_invoice_receipts(lower(invoice_number));
alter table public.manual_invoice_receipts enable row level security;
revoke all on public.manual_invoice_receipts from public, anon, authenticated;

create function public.record_manual_invoice(p_invoice text, p_date date, p_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare receipt_id uuid;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role in ('sales','warehouse','production','finance','manager')) then
    raise exception 'Employee access is required to add transactions.';
  end if;
  if p_invoice is null or length(trim(p_invoice)) not between 1 and 100 or p_date is null
     or p_amount is null or not (p_amount > 0 and p_amount <= 9999999999.99 and round(p_amount,2) = p_amount) then
    raise exception 'Enter an invoice number, payment date and positive amount in dollars and cents.';
  end if;
  insert into public.manual_invoice_receipts(invoice_number, recorded_by)
  values (trim(p_invoice), auth.uid()) on conflict do nothing returning id into receipt_id;
  if receipt_id is null then raise exception 'This invoice has already been recorded.'; end if;
  insert into public.financial_entries(entry_date,account,credit,reference_type,reference_id)
  values (p_date,'Revenue',p_amount,'Stripe invoice ' || trim(p_invoice),receipt_id);
end;
$$;
revoke all on function public.record_manual_invoice(text,date,numeric) from public,anon;
grant execute on function public.record_manual_invoice(text,date,numeric) to authenticated;
notify pgrst,'reload schema';
commit;
