begin;

-- Webhook and browser verification retries share one provider idempotency key.
create unique index if not exists email_outbox_order_confirmation_unique
  on public.email_outbox(order_id)
  where order_id is not null and template='order_confirmation';

commit;

select 'Order confirmation email delivery ready' as status;
