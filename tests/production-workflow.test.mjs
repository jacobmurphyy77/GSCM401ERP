import assert from 'node:assert/strict';
import test from 'node:test';
import { erpFixture } from './helpers/erp-fixture.mjs';

test('work orders require an employee start, track rework and share notes', async () => {
  const f = await erpFixture();
  try {
    const { bike, part } = await f.products();
    await f.db.query('update public.inventory set on_hand=10 where item_id=$1 and location_id=$2', [part, f.warehouse]);
    const work = (await f.one("select public.create_production_order($1,$2,2,now()+interval '4 hours') id", [bike, f.warehouse])).id;
    const released = await f.one('select status,started_at,scheduled_finish_at,rolled_up_cost from public.production_orders where id=$1', [work]);
    assert.equal(released.status, 'released'); assert.equal(released.started_at, null); assert(released.scheduled_finish_at); assert.equal(Number(released.rolled_up_cost), 20);
    await assert.rejects(f.db.query("select public.complete_production_order($1,1,0,1,'REWORK_REQUIRED','Brake adjustment')", [work]), /Start the production order/);
    const started = (await f.one('select public.start_production_order($1) started', [work])).started;
    assert(started);
    await f.db.query("select public.add_production_order_note($1,'Waiting on final brake inspection.')", [work]);

    const colleague = '91000000-0000-0000-0000-000000000003';
    await f.db.exec('reset role');
    await f.db.query("insert into auth.users(id,email) values($1,'production-colleague@example.test')", [colleague]);
    await f.db.query("update public.profiles set role='production',display_name='Production Colleague' where id=$1", [colleague]);
    await f.as('authenticated', colleague);
    const shared = await f.one('select note from public.production_order_notes where production_order_id=$1', [work]);
    assert.equal(shared.note, 'Waiting on final brake inspection.');
    await f.as();
    await f.db.query("select public.complete_production_order($1,1,0,1,'REWORK_REQUIRED','Brake adjustment')", [work]);
    const completed = await f.one('select status,quantity_good,quantity_scrapped,quantity_reworked,quality_reason_code,finished_at from public.production_orders where id=$1', [work]);
    assert.deepEqual(completed, { status: 'completed', quantity_good: 1, quantity_scrapped: 0, quantity_reworked: 1, quality_reason_code: 'REWORK_REQUIRED', finished_at: completed.finished_at });
    assert(completed.finished_at);
    assert.equal((await f.one('select on_hand from public.inventory where item_id=$1 and location_id=$2', [bike, f.warehouse])).on_hand, 1);
  } finally { await f.db.close(); }
});

test('fictional production history is labeled and varies report outcomes', async () => {
  const f = await erpFixture();
  try {
    const history = await f.one("select count(*)::int total,count(*) filter(where status='completed')::int completed,count(*) filter(where status='cancelled')::int incomplete,count(*) filter(where quantity_scrapped>0)::int with_scrap,count(*) filter(where quantity_reworked>0)::int with_rework,count(*) filter(where finished_at<=scheduled_finish_at)::int on_time,count(*) filter(where finished_at>scheduled_finish_at)::int late from public.production_orders where is_demo_history");
    assert.deepEqual(history, { total: 6, completed: 5, incomplete: 1, with_scrap: 2, with_rework: 1, on_time: 3, late: 2 });
    assert.equal((await f.one('select count(*)::int n from public.production_order_notes n join public.production_orders w on w.id=n.production_order_id where w.is_demo_history')).n, 1);
  } finally { await f.db.close(); }
});
