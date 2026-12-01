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
