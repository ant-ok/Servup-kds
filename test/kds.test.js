import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, units, resetDb, venue, staff, act, serve, unitsOf, board } from './helpers.js';
import * as reports from '../src/reports.js';
import { stationResolver } from '../src/sync/reconcile.js';

let v;
beforeEach(async () => { await resetDb(); v = await venue(); });
after(() => db.pool.end());

const today = () => new Date(Date.now() + 3 * 3600e3 - 6 * 3600e3).toISOString().slice(0, 10); // business day: the test venue is in Europe/Moscow (UTC+3) with a 06:00 day start
const range = (extra = {}) => ({ accountId: v.accountId, from: today(), to: today(), ...extra });
const poll = (x = v) => x.engine.pollOpen();
const setSetting = (key, value) => db.query(
  `INSERT INTO settings (account_id, key, value) VALUES ($1, $2, $3)
   ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value`, [v.accountId, key, JSON.stringify(value)]);

test('order reaches the bar screen with table, waiter, only bar items', async () => {
  const id = v.fake.open({ table: '7', waiter: 1, comment: 'без льда' });
  v.fake.add(id, 10, 2);
  v.fake.add(id, 20, 1); // kitchen workshop: no kitchen station in the bar preset
  v.fake.add(id, 12, 1, '1');
  await poll();

  const us = await unitsOf(v, id);
  assert.deepEqual(us.map((u) => u.name), ['Мохито', 'Мохито', 'Латте']);
  assert.equal(us[2].modifiers, 'Овсяное молоко');
  const [ticket] = await board(v.device);
  assert.equal(ticket.table_name, '7');
  assert.equal(ticket.waiter_name, 'Анна (официант)');
  assert.equal(ticket.comment, 'без льда');
  assert.equal(ticket.round, 1);
});

test('the done archive lists what this station finished this shift, newest first, and leaves open cards out', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const a = v.fake.open({ table: '1' }); v.fake.add(a, 10, 1);
  const b = v.fake.open({ table: '2' }); v.fake.add(b, 10, 1); v.fake.add(b, 12, 1);
  await poll();
  const ua = await unitsOf(v, a);
  const ub = await unitsOf(v, b);
  await act(ivan, 'ready', [ua[0].id]);
  await act(ivan, 'ready', [ub[0].id]); // second card: one of two made — still open
  assert.deepEqual((await units.getDoneList(v.device)).tickets.map((t) => t.table_name), ['1']);
  await act(ivan, 'ready', [ub[1].id]);
  const list = (await units.getDoneList(v.device)).tickets;
  assert.deepEqual(list.map((t) => t.table_name), ['2', '1'], 'newest first');
  assert.ok(list[0].done_at && new Date(list[0].done_at) >= new Date(list[0].created_at));
  assert.deepEqual(list[0].units.map((u) => [u.name, u.ready_by_name]), [['Мохито', 'Иван'], ['Латте', 'Иван']]);
  // a card that is undone goes back to the board and leaves the archive
  await act(ivan, 'undo', [ua[0].id]);
  assert.deepEqual((await units.getDoneList(v.device)).tickets.map((t) => t.table_name), ['2']);
  // the archive is still there long after the strip has let the card go (ready_visible_seconds)
  await db.query(`UPDATE units SET ready_at = ready_at - interval '10 minutes' WHERE id = $1`, [ub[0].id]);
  await db.query(`UPDATE units SET ready_at = ready_at - interval '10 minutes' WHERE id = $1`, [ub[1].id]);
  assert.deepEqual((await board(v.device)).map((t) => t.table_name), ['1'], 'the strip shows only the last minute');
  assert.deepEqual((await units.getDoneList(v.device)).tickets.map((t) => t.table_name), ['2'], 'the archive keeps the shift');
});

test('webhook + poll + full poll for the same check never duplicate portions', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  v.engine.enqueue(id);
  await v.engine.idle();
  await v.engine.pollFull();
  await poll();
  assert.equal((await unitsOf(v, id)).length, 1);
});

test('items punched one by one within the merge window land on the same card', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  v.fake.add(id, 10, 1);
  await poll();
  v.fake.add(id, 11, 1);
  await poll();
  assert.deepEqual((await board(v.device)).map((t) => [t.round, t.units.length]), [[1, 3]]);
  // the card's clock keeps counting from the first item, not from the last one
  const [tk] = await board(v.device);
  assert.ok(new Date(tk.created_at) <= new Date((await unitsOf(v, id))[0].created_at));
});

test('additional order after the window creates a second ticket ("дозаказ")', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  await db.query(`UPDATE tickets SET created_at = created_at - interval '5 minutes' WHERE transaction_id = (SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2)`, [id, v.accountId]);
  v.fake.add(id, 10, 1);
  v.fake.add(id, 11, 1);
  await poll();
  assert.deepEqual((await board(v.device)).map((t) => [t.round, t.units.length]), [[1, 1], [2, 2]]);
});

test('merge window 0: every poll with new items is its own card', async () => {
  await setSetting('round_merge_sec', 0);
  try {
    const id = v.fake.open();
    v.fake.add(id, 10, 1);
    await poll();
    v.fake.add(id, 10, 1);
    await poll();
    assert.deepEqual((await board(v.device)).map((t) => [t.round, t.units.length]), [[1, 1], [2, 1]]);
  } finally { await setSetting('round_merge_sec', 90); }
});

test('courses by category: the main course waits for fire, the starter starts; fire from a screen, then auto-fire', async () => {
  await setSetting('courses', { 'Кухня': 2 });
  try {
    // the bar preset has no kitchen station: add one so the burger has somewhere to go
    await db.query(`INSERT INTO stations (account_id, name, kind) VALUES ($1, 'Кухня', 'prep')`, [v.accountId]);
    await v.engine.loadStations();
    const id = v.fake.open({ table: '4' });
    v.fake.add(id, 10, 1); // Мохито: course 1
    v.fake.add(id, 20, 1); // Бургер: category Кухня -> course 2, held
    await poll();
    const us = await unitsOf(v, id);
    const byName = Object.fromEntries(us.map((u) => [u.name, u]));
    assert.equal(byName['Мохито'].course, 1); assert.ok(byName['Мохито'].fired_at, 'course 1 fires at once');
    assert.equal(byName['Бургер'].course, 2); assert.equal(byName['Бургер'].fired_at, null, 'course 2 is held');
    // the summary does not count a held portion as "to make"
    const sum = await (await import('../src/kitchen.js')).getSummary(v.device, null);
    assert.deepEqual(sum.items.map((i) => i.name), ['Мохито']);
    // fire course 2 explicitly
    const r = await units.fireCourse({ accountId: v.accountId, transactionId: byName['Бургер'].transaction_id, course: 2 });
    assert.deepEqual(r, { fired: 1, course: 2 });
    assert.ok((await unitsOf(v, id)).find((u) => u.name === 'Бургер').fired_at);
    // a check with mains only starts at once
    const id2 = v.fake.open({ table: '6' }); v.fake.add(id2, 20, 1); await poll();
    assert.ok((await unitsOf(v, id2))[0].fired_at, 'the lowest course present fires');
    // auto-fire: course 2 starts by itself 1 minute after course 1 is ready
    await setSetting('course_auto_fire_min', 1);
    const id3 = v.fake.open({ table: '8' }); v.fake.add(id3, 10, 1); v.fake.add(id3, 20, 1); await poll();
    const u3 = await unitsOf(v, id3);
    const starter = u3.find((u) => u.name === 'Мохито');
    await db.query(`UPDATE units SET status = 'ready', ready_at = now() - interval '30 seconds' WHERE id = $1`, [starter.id]);
    assert.deepEqual(await units.autoFireCourses(), [], 'too early');
    await db.query(`UPDATE units SET ready_at = now() - interval '2 minutes' WHERE id = $1`, [starter.id]);
    assert.deepEqual(await units.autoFireCourses(), [v.accountId]);
    assert.ok((await unitsOf(v, id3)).find((u) => u.name === 'Бургер').fired_at, 'auto-fired');
  } finally { await setSetting('courses', {}); await setSetting('course_auto_fire_min', 0); await db.query(`UPDATE stations SET active = false WHERE account_id = $1 AND name = 'Кухня'`, [v.accountId]); await v.engine.loadStations(); }
});

test('courses: a main rung up seconds after the starter still waits; a started preorder takes additions at once', async () => {
  await setSetting('courses', { 'Кухня': 2 });
  await db.query(`INSERT INTO stations (account_id, name, kind) VALUES ($1, 'Кухня', 'prep')`, [v.accountId]);
  await v.engine.loadStations();
  try {
    const id = v.fake.open({ table: '51' });
    v.fake.add(id, 10, 1); await poll();           // starter first
    v.fake.add(id, 20, 1); await poll();           // the main a poll later
    const byName = Object.fromEntries((await unitsOf(v, id)).map((u) => [u.name, u]));
    assert.equal(byName['Бургер'].fired_at, null, 'the main waits even though it came in its own batch');
    // starter made → the main still waits for fire (no auto-fire configured)
    await db.query(`UPDATE units SET status = 'ready', ready_at = now() WHERE id = $1`, [byName['Мохито'].id]);
    v.fake.add(id, 20, 1); await poll();
    let mains = (await unitsOf(v, id)).filter((u) => u.name === 'Бургер');
    assert.ok(mains.every((u) => !u.fired_at), 'course 2 is still waiting for fire: the new main waits with the first one');
    const tx1 = (await db.query('SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2', [id, v.accountId])).rows[0].id;
    assert.deepEqual(await units.fireCourse({ accountId: v.accountId, transactionId: tx1 }), { fired: 2, course: 2 });
    v.fake.add(id, 20, 1); await poll();
    mains = (await unitsOf(v, id)).filter((u) => u.name === 'Бургер');
    assert.ok(mains.every((u) => u.fired_at), 'once course 2 is fired, a third main joins it at once');
    // a preorder started by hand: a later addition is not held again
    const pre = v.fake.open({ table: '52' }); v.fake.add(pre, 10, 1);
    const raw = v.fake.transactions.get(String(pre)); raw.service_mode = '3';
    raw.history.push({ history_id: '7', type_history: 'changedeliveryinfo', spot_tablet_id: '1', time: String(Date.now() + 10000), value_text: { deliveryTime: String(Date.now() + 120 * 60000) } });
    await poll();
    const txId = (await db.query('SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2', [pre, v.accountId])).rows[0].id;
    assert.equal((await unitsOf(v, pre))[0].fired_at, null);
    await units.fireCourse({ accountId: v.accountId, transactionId: txId });
    v.fake.add(pre, 11, 1); await poll();
    assert.ok((await unitsOf(v, pre)).every((u) => u.fired_at), 'additions to a started preorder start too');
  } finally {
    await setSetting('courses', {});
    await db.query(`UPDATE stations SET active = false WHERE account_id = $1 AND name = 'Кухня'`, [v.accountId]);
    await v.engine.loadStations();
  }
});

test('rush words match whole words only', async () => {
  const { isRushComment } = await import('../src/sync/reconcile.js');
  assert.equal(isRushComment('crushed ice please', {}), false);
  assert.equal(isRushComment('RUSH: table waiting', {}), true);
  assert.equal(isRushComment('vip-зал', {}), true);
  assert.equal(isRushComment('срочно!', {}), true);
  assert.equal(isRushComment('несрочно', {}), false);
});

test('rush: a word in the check comment flags the order; the register can clear it; a new comment flags it again', async () => {
  const id = v.fake.open({ table: '9', comment: 'СРОЧНО, гость спешит' });
  v.fake.add(id, 10, 1);
  await poll();
  const tx = async () => (await db.query('SELECT id, rush, rush_by FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2', [v.accountId, id])).rows[0];
  assert.deepEqual([(await tx()).rush, (await tx()).rush_by], [true, 'comment']);
  assert.equal((await board(v.device))[0].rush, true, 'the board carries the flag');
  await units.setRush({ accountId: v.accountId, transactionId: (await tx()).id, rush: false, by: 'Анна' });
  await poll();
  assert.equal((await tx()).rush, false, 'cleared, and an unchanged comment does not re-flag');
  v.fake.transactions.get(String(id)).transaction_comment = 'срочно!!';
  await poll();
  assert.equal((await tx()).rush, true, 'a changed comment with the word flags again');
  const plain = v.fake.open({ table: '10', comment: 'без лука' }); v.fake.add(plain, 10, 1); await poll();
  assert.equal((await board(v.device)).find((t) => t.table_name === '10').rush, false);
});

test('due time: a delivery check carries its delivery time onto the board', async () => {
  const id = v.fake.open({ table: '12' }); v.fake.add(id, 10, 1);
  const raw = v.fake.transactions.get(String(id));
  raw.service_mode = '3';
  const due = Date.now() + 25 * 60000;
  raw.history.push({ history_id: '7', type_history: 'changedeliveryinfo', spot_tablet_id: '1', time: String(Date.now() + 10000), value_text: { deliveryTime: String(due) } });
  await poll();
  const tk = (await board(v.device)).find((t) => t.table_name === '12');
  assert.ok(Math.abs(new Date(tk.due_at) - due) < 1000, 'due_at on the board');
  const dine = v.fake.open({ table: '13' }); v.fake.add(dine, 10, 1); await poll();
  assert.equal((await board(v.device)).find((t) => t.table_name === '13').due_at, null);
});

test('preorders: a delivery due far ahead waits in the lane and starts by itself at due − lead; «start now» fires it', async () => {
  const mk = async (table, minutesAhead) => {
    const id = v.fake.open({ table }); v.fake.add(id, 10, 1);
    const raw = v.fake.transactions.get(String(id)); raw.service_mode = '3';
    raw.history.push({ history_id: '7', type_history: 'changedeliveryinfo', spot_tablet_id: '1', time: String(Date.now() + 10000), value_text: { deliveryTime: String(Date.now() + minutesAhead * 60000) } });
    await poll();
    return id;
  };
  const far = await mk('21', 120);  // 2 h ahead: waits (a preorder is anything further than preorder_min_ahead = 90)
  const near = await mk('22', 10);  // 10 min ahead: starts at once
  const soon = await mk('24', 60);  // a website or courier order due in an hour: cooked now, never parked
  assert.equal((await unitsOf(v, far))[0].fired_at, null, 'held in the preorders lane');
  assert.ok((await unitsOf(v, near))[0].fired_at, 'inside the lead: starts');
  assert.ok((await unitsOf(v, soon))[0].fired_at, 'due in an hour: starts at once');
  // a venue that wants everything beyond half an hour parked lowers the threshold
  await setSetting('preorder_min_ahead', 30);
  const parked = await mk('25', 60);
  assert.equal((await unitsOf(v, parked))[0].fired_at, null, 'threshold 30: an hour ahead waits');
  await setSetting('preorder_min_ahead', 90);
  // the course auto-fire never touches a waiting preorder, even with a timer set
  await setSetting('course_auto_fire_min', 1);
  await db.query(`UPDATE units SET created_at = now() - interval '5 minutes' WHERE transaction_id = (SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2)`, [far, v.accountId]);
  await units.autoFireCourses();
  assert.equal((await unitsOf(v, far))[0].fired_at, null, 'still waiting');
  await setSetting('course_auto_fire_min', 0);
  // the start moment arrives: due − 20 min is now in the past
  await db.query(`UPDATE transactions SET due_at = now() + interval '19 minutes' WHERE poster_transaction_id = $1 AND account_id = $2`, [far, v.accountId]);
  assert.deepEqual(await units.autoFireCourses(), [v.accountId]);
  assert.ok((await unitsOf(v, far))[0].fired_at, 'started by itself');
  // "start now" from a screen
  const later = await mk('23', 120);
  const txId = (await db.query('SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2', [later, v.accountId])).rows[0].id;
  assert.deepEqual(await units.fireCourse({ accountId: v.accountId, transactionId: txId }), { fired: 1, course: 1 });
});

test('overflow: a swamped station hands new portions to its backup; transfer moves a portion by hand', async () => {
  const backup = (await db.query(`INSERT INTO stations (account_id, name, kind, workshop_ids) VALUES ($1, 'Бар 2', 'prep', '{-1}') RETURNING id`, [v.accountId])).rows[0].id;
  const bar = v.stations['Бар'];
  await db.query(`UPDATE stations SET display = display || $2::jsonb WHERE id = $1`, [bar, JSON.stringify({ overflow_to: backup, overflow_after: 3 })]);
  await v.engine.loadStations();
  try {
    const a = v.fake.open({ table: '31' }); v.fake.add(a, 10, 3); await poll();
    assert.deepEqual((await unitsOf(v, a)).map((u) => u.station_id), [bar, bar, bar], 'first three stay');
    const b = v.fake.open({ table: '32' }); v.fake.add(b, 11, 2); await poll();
    assert.deepEqual((await unitsOf(v, b)).map((u) => u.station_id), [backup, backup], 'the bar has 3 open: the next ones overflow');
    // transfer by hand, back to the bar
    const u = (await unitsOf(v, b))[0];
    const r = await units.transferUnit({ accountId: v.accountId, unitId: u.id, stationId: bar });
    assert.equal(r.station, 'Бар');
    assert.equal((await unitsOf(v, b)).find((x) => x.id === u.id).station_id, bar);
    await assert.rejects(units.transferUnit({ accountId: v.accountId, unitId: u.id, stationId: 999999 }), /не найдена/);
  } finally {
    await db.query(`UPDATE stations SET display = display - 'overflow_to' - 'overflow_after' WHERE id = $1`, [bar]);
    await db.query(`UPDATE stations SET active = false WHERE id = $1`, [backup]);
    await v.engine.loadStations();
  }
});

test('ready events for the register: an order whose every fired portion is ready, once, addressed to the waiter', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const since = new Date();
  const id = v.fake.open({ table: '11', waiter: 1 }); v.fake.add(id, 10, 2); await poll();
  const us = await unitsOf(v, id);
  await act(ivan, 'ready', [us[0].id]);
  assert.deepEqual(await units.readyEvents(v.accountId, { since }), [], 'half ready: nothing yet');
  await act(ivan, 'ready', [us[1].id]);
  const ev = await units.readyEvents(v.accountId, { since });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].table_name, '11');
  assert.equal(ev[0].waiter_poster_id, 1);
  assert.deepEqual(await units.readyEvents(v.accountId, { since: new Date() }), [], 'not repeated after the moment passes');
});

test('a fully made card is not reopened by a late item: it gets a new card', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  await db.query(`UPDATE units SET status = 'ready', ready_at = now() WHERE id = $1`, [u.id]);
  v.fake.add(id, 11, 1);
  await poll();
  assert.deepEqual((await board(v.device)).map((t) => [t.round, t.units.length]), [[1, 1], [2, 1]]);
});

test('removing from check cancels untouched portions first, made ones are flagged', async () => {
  const a = await staff(v, 'Иван', '1111');
  const id = v.fake.open();
  v.fake.add(id, 10, 3);
  await poll();
  const [u1, u2] = await unitsOf(v, id);
  await act(a, 'ready', [u1.id]);
  await act(a, 'take', [u2.id]);

  v.fake.remove(id, 10, 1);
  await poll();
  assert.deepEqual((await unitsOf(v, id)).map((u) => u.status), ['ready', 'taken', 'cancelled']);

  v.fake.remove(id, 10, 2);
  await poll();
  const us = await unitsOf(v, id);
  assert.deepEqual(us.map((u) => u.status), ['cancelled', 'cancelled', 'cancelled']);
  assert.equal(us[0].made_then_removed, true);
  assert.equal(us[0].ready_by, a.id, 'who made it is preserved');
});

test('a check Poster no longer knows is closed as removed on the second miss, and is not re-fetched forever', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 2);
  await poll();
  v.fake.transactions.delete(String(id)); // gone from Poster entirely: no status 3, "not found" on fetch
  await poll(); // first miss: nothing changes yet (could be a race with Poster's own storage)
  assert.ok((await unitsOf(v, id)).every((u) => u.status === 'new'));
  await poll(); // second miss in a row: removed
  assert.ok((await unitsOf(v, id)).every((u) => u.status === 'cancelled' && u.cancel_reason === 'check_removed'));
  assert.equal((await db.query('SELECT status FROM transactions WHERE poster_transaction_id = $1', [id])).rows[0].status, 3);
  const before = v.fake.transactionCalls ?? 0;
  await poll();
  assert.equal(v.fake.transactionCalls ?? 0, before, 'a removed check is not asked for again');
});

test('two copies of the same tap arriving together: one result, no error, no double credit', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  const call = () => units.applyAction({ opId: 'twin', token: ivan.token, action: 'ready', unitIds: [u.id], device: v.device });
  const [r1, r2] = await Promise.all([call(), call()]);
  assert.deepEqual(r1, r2);
  assert.equal((await unitsOf(v, id))[0].status, 'ready');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_log WHERE action = $1', ['ready'])).rows[0].n, 1);
});

test('an op_id is tied to its venue: another venue cannot replay it to read the result', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  await units.applyAction({ opId: 'mine', token: ivan.token, action: 'ready', unitIds: [u.id], device: v.device });
  const other = await venue();
  const olga = await staff(other, 'Ольга', '3333');
  const oid = other.fake.open(); other.fake.add(oid, 10, 1); await poll(other);
  const [ou] = await unitsOf(other, oid);
  await assert.rejects(units.applyAction({ opId: 'mine', token: olga.token, action: 'ready', unitIds: [ou.id], device: other.device }), /op_id/);
});

test('deleted check stays on screen as cancelled until dismissed', async () => {
  const id = v.fake.open();
  v.fake.add(id, 10, 2);
  await poll();
  v.fake.delete(id);
  await v.engine.pollFull();
  assert.ok((await unitsOf(v, id)).every((u) => u.status === 'cancelled'));
  const [ticket] = await board(v.device);
  assert.equal(ticket.done, false);
  await units.dismissTicket(ticket.id, v.device);
  assert.equal((await board(v.device)).length, 0);
});

test('anyone can make it; credit goes to who marks ready; interception is audited', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const petr = await staff(v, 'Пётр', '2222');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);

  await act(ivan, 'take', [u.id]);
  await assert.rejects(act(petr, 'take', [u.id]), /Уже взято/);
  await act(petr, 'ready', [u.id]);

  const [after1] = await unitsOf(v, id);
  assert.equal(after1.ready_by, petr.id);
  assert.equal(after1.taken_by, ivan.id);
  const { rows } = await db.query(`SELECT details FROM audit_log WHERE action='ready' AND unit_id=$1`, [u.id]);
  assert.equal(rows[0].details.prevTakenBy, ivan.id);
});

test('a retried tap with the same op_id is applied once', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  const call = (action) => units.applyAction({ opId: 'same', token: ivan.token, action, unitIds: [u.id], device: v.device });
  const r1 = await call('ready');
  await call('undo').catch(() => {});
  const r2 = await call('ready');
  assert.deepEqual(r1, r2);
  assert.equal((await unitsOf(v, id))[0].status, 'ready');
});

test('simultaneous taps by two people credit exactly one', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const petr = await staff(v, 'Пётр', '2222');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  const res = await Promise.all([act(ivan, 'ready', [u.id]), act(petr, 'ready', [u.id])]);
  assert.equal(res.reduce((s, r) => s + r.changed, 0), 1);
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='ready'`);
  assert.equal(rows[0].n, 1);
});

test('undo only by the same person; ticket returns to the board', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const petr = await staff(v, 'Пётр', '2222');
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const [u] = await unitsOf(v, id);
  await act(ivan, 'ready', [u.id]);
  assert.equal((await board(v.device))[0].done, true);
  await assert.rejects(act(petr, 'undo', [u.id]), /только тот/);
  await act(ivan, 'undo', [u.id]);
  assert.equal((await unitsOf(v, id))[0].status, 'taken');
  assert.equal((await board(v.device))[0].done, false);
});

test('reports: piece rates are snapshotted, sellers get closed-check sums', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  const petr = await staff(v, 'Пётр', '2222');
  await db.query(`INSERT INTO product_rates (account_id, poster_product_id, rate) VALUES ($1, 10, 30), ($1, 11, 50)`, [v.accountId]);

  const id = v.fake.open({ waiter: 1 });
  v.fake.add(id, 10, 2);
  v.fake.add(id, 11, 1);
  await poll();
  const [m1, m2, n1] = await unitsOf(v, id);
  await act(ivan, 'ready', [m1.id, n1.id]);
  await act(petr, 'ready', [m2.id]);
  await db.query(`UPDATE product_rates SET rate = 999`);

  v.fake.close(id);
  await poll();

  const b = await reports.makers(range());
  assert.deepEqual(b.map((r) => [r.name, r.portions, r.earned]), [['Иван', 2, 80], ['Пётр', 1, 30]]);

  const s = await reports.sellers(range());
  assert.equal(s.length, 1);
  assert.equal(s[0].name, 'Анна (официант)');
  assert.equal(s[0].checks, 1);
  assert.equal(s[0].payed, 1500); // 3 × 500 ₽, Poster sends kopecks
  assert.equal(s[0].kds_portions, 3);

  const d = await reports.details(range());
  assert.deepEqual(d.map((r) => r.made_by), ['Иван', 'Пётр', 'Иван']);
  assert.ok(d.every((r) => r.sold_by === 'Анна (официант)'));
});

test('made-then-removed is credited by default and listed as anomaly', async () => {
  const ivan = await staff(v, 'Иван', '1111');
  await db.query(`INSERT INTO product_rates (account_id, poster_product_id, rate) VALUES ($1, 10, 30)`, [v.accountId]);
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  await act(ivan, 'ready', [(await unitsOf(v, id))[0].id]);
  v.fake.remove(id, 10, 1);
  await poll();

  assert.equal((await reports.makers(range()))[0].earned, 30);
  assert.equal((await reports.anomalies(range())).removed.length, 1);

  await db.query(`UPDATE settings SET value = 'false' WHERE key = 'credit_made_then_removed'`);
  assert.equal((await reports.makers(range()))[0].earned, 0);
});

test('old checks never flood the screen but are kept for reports', async () => {
  const id = v.fake.open({ openedAt: Date.now() - 2 * 24 * 3600e3 });
  v.fake.add(id, 10, 2);
  await v.engine.pollFull();
  assert.equal((await unitsOf(v, id)).length, 0);
  const { rows } = await db.query('SELECT 1 FROM transactions WHERE poster_transaction_id = $1', [id]);
  assert.equal(rows.length, 1);
});

test('a product created after catalog sync is resolved by refreshing the catalog', async () => {
  v.fake.products.push({ product_id: '30', product_name: 'Апероль шприц', workshop: '1', modifications: [] });
  const id = v.fake.open();
  v.fake.add(id, 30, 1);
  await poll();
  assert.deepEqual((await unitsOf(v, id)).map((u) => u.name), ['Апероль шприц']);
});

test('quick-service: check paid and closed before the poll still reaches the screen', async () => {
  const id = v.fake.open();
  v.fake.add(id, 13, 2);
  v.fake.close(id);
  await v.engine.pollFull();
  assert.equal((await unitsOf(v, id)).length, 2);
});

test('a check closed in Poster is picked up by the next fast poll', async () => {
  const id = v.fake.open({ waiter: 2 });
  v.fake.add(id, 10, 1);
  await poll();
  v.fake.close(id);
  await poll();
  const { rows } = await db.query('SELECT status, payed_sum FROM transactions WHERE poster_transaction_id = $1', [id]);
  assert.deepEqual(rows[0], { status: 2, payed_sum: 500 });
});

// ---- restaurants: several stations and the pass ----------------------------

test('restaurant: kitchen and bar items split to their screens by workshop', async () => {
  const r = await venue({ preset: 'restaurant' });
  const kitchen = await r.screen('Кухня');
  const bar = await r.screen('Бар');
  const id = r.fake.open({ table: '12' });
  r.fake.add(id, 20, 2); // burger, workshop "Кухня"
  r.fake.add(id, 10, 1); // mojito, workshop "Бар"
  await poll(r);

  const k = await board(kitchen);
  const b = await board(bar);
  assert.deepEqual(k[0].units.map((u) => u.name), ['Бургер', 'Бургер']);
  assert.deepEqual(b[0].units.map((u) => u.name), ['Мохито']);
  assert.equal(k[0].id, b[0].id, 'same order, one ticket');
});

test('restaurant: kitchen finishing does not hide the order from the bar', async () => {
  const r = await venue({ preset: 'restaurant' });
  const kitchen = await r.screen('Кухня');
  const bar = await r.screen('Бар');
  const cook = await staff({ ...r, device: kitchen }, 'Повар', '3333');
  const id = r.fake.open();
  r.fake.add(id, 20, 1);
  r.fake.add(id, 10, 1);
  await poll(r);
  const burger = (await unitsOf(r, id)).find((u) => u.name === 'Бургер');
  await act(cook, 'ready', [burger.id]);
  assert.equal((await board(kitchen))[0].done, true);
  assert.equal((await board(bar))[0].done, false);
});

test('restaurant: expo sees the whole order and records who served it', async () => {
  const r = await venue({ preset: 'restaurant' });
  const expo = await r.screen('Раздача');
  const cook = await staff({ ...r, device: expo }, 'Повар', '3333');
  const runner = await staff({ ...r, device: expo }, 'Официант', '4444');
  const id = r.fake.open();
  r.fake.add(id, 20, 1);
  r.fake.add(id, 10, 1);
  await poll(r);
  await act(cook, 'ready', (await unitsOf(r, id)).map((u) => u.id));

  const [ticket] = await board(expo);
  assert.deepEqual(ticket.units.map((u) => u.station_name).sort(), ['Бар', 'Кухня']);
  assert.ok(ticket.units.every((u) => u.status === 'ready'));
  await serve(runner, ticket.id);
  assert.equal((await board(expo))[0].done, true);

  const rr = await reports.runners({ accountId: r.accountId, from: today(), to: today() });
  assert.deepEqual(rr.map((x) => [x.name, x.tickets]), [['Официант', 1]]);
  const st = await reports.stations({ accountId: r.accountId, from: today(), to: today() });
  assert.deepEqual(st.map((x) => [x.name, x.portions]), [['Бар', 1], ['Кухня', 1]]);
});

test('station routing: explicit workshops win, then name match, then catch-all', () => {
  const ws = new Map([[1, 'Бар'], [2, 'Кухня горячая'], [3, 'Кухня холодная'], [4, 'Пицца']]);
  const st = (id, name, workshop_ids = [], kind = 'prep') => ({ id, name, kind, workshop_ids, active: true, sort: id });
  const r1 = stationResolver([st(1, 'Кухня'), st(2, 'Бар')], ws);
  assert.deepEqual([1, 2, 3, 4].map(r1), [2, 1, 1, null], 'Пицца has no screen');
  const r2 = stationResolver([st(1, 'Кухня'), st(2, 'Бар'), st(3, 'Остальное')], ws);
  assert.equal(r2(4), 3, 'catch-all takes the rest');
  const r3 = stationResolver([st(1, 'Холодный цех', [3]), st(2, 'Кухня')], ws);
  assert.deepEqual([2, 3].map(r3), [2, 1]);
  // a chain: stations of a spot take that spot's checks; shared stations take the rest
  const sp = (id, name, spot_id, workshop_ids = []) => ({ ...st(id, name, workshop_ids), spot_id });
  const r4 = stationResolver([sp(1, 'Кухня', 7), sp(2, 'Бар', 7), sp(3, 'Кухня', 8), sp(4, 'Бар', null)], ws);
  assert.equal(r4(2, 7), 1, 'kitchen of spot 7');
  assert.equal(r4(2, 8), 3, 'kitchen of spot 8');
  assert.equal(r4(1, 8), 4, 'spot 8 has no bar: the shared bar takes it');
  assert.equal(r4(1, 9), 4, 'unknown spot: shared stations only');
  assert.equal(r4(2, 9), null, 'nothing shared for the kitchen');
});

test('a chain: checks of each spot land on that spot\'s stations, and the admin sees the spots', async () => {
  v.fake.spots = [{ spot_id: '1', name: 'Центр' }, { spot_id: '2', name: 'Порт' }];
  await v.engine.syncCatalog();
  const spots = (await db.query('SELECT poster_spot_id AS id, name FROM spots WHERE account_id = $1 ORDER BY 1', [v.accountId])).rows;
  assert.deepEqual(spots.map((x) => [x.id, x.name]), [[1, 'Центр'], [2, 'Порт']]);
  // one bar per spot, the preset bar becomes the shared fallback
  const bar2 = (await db.query(`INSERT INTO stations (account_id, name, kind, spot_id) VALUES ($1, 'Бар · Порт', 'prep', 2) RETURNING id`, [v.accountId])).rows[0];
  await v.engine.loadStations();
  const a = v.fake.open({ table: '5', spot: 1 }); v.fake.add(a, 10, 1);
  const b = v.fake.open({ table: '5', spot: 2 }); v.fake.add(b, 10, 1);
  await poll();
  const ua = await unitsOf(v, a); const ub = await unitsOf(v, b);
  assert.equal(ua[0].station_id, v.stations['Бар'], 'spot 1 has no own bar: the shared one');
  assert.equal(ub[0].station_id, bar2.id, 'spot 2 goes to its own bar');
  // a screen of the spot-2 bar sees only spot 2
  const scr = (await db.query(`INSERT INTO devices (account_id, name, station_id, token_hash) VALUES ($1, 'Бар · Порт', $2, 'x-port') RETURNING id, account_id, station_id, spot_id`, [v.accountId, bar2.id])).rows[0];
  const boardB = await board(scr);
  assert.deepEqual(boardB.map((t) => t.transaction_id), [b]);
  // a screen "all stations" of spot 1 sees spot 1 only
  await db.query('UPDATE devices SET spot_id = 1 WHERE id = $1', [v.device.id]);
  const all = (await db.query(`INSERT INTO devices (account_id, name, token_hash, spot_id) VALUES ($1, 'все · Центр', 'x-all', 1) RETURNING id, account_id, station_id, spot_id`, [v.accountId])).rows[0];
  assert.deepEqual((await board(all)).map((t) => t.transaction_id), [a]);
});

// ---- many venues on one installation ----------------------------------------

test('venues are isolated: data, PINs and actions never cross', async () => {
  const other = await venue({ name: 'Другой бар' });
  const ivan = await staff(v, 'Иван', '1111');
  const stranger = await staff(other, 'Чужой', '1111'); // same PIN, other venue
  assert.notEqual(ivan.id, stranger.id);

  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  const otherId = other.fake.open();
  other.fake.add(otherId, 11, 1);
  await poll(other);
  assert.equal(id, otherId, 'both Poster accounts use the same check number');

  assert.deepEqual((await board(v.device)).flatMap((t) => t.units.map((u) => u.name)), ['Мохито']);
  assert.deepEqual((await board(other.device)).flatMap((t) => t.units.map((u) => u.name)), ['Негрони']);

  const [mine] = await unitsOf(v, id);
  await assert.rejects(act(stranger, 'ready', [mine.id]), /не найдена/);
  await assert.rejects(units.applyAction({ opId: 'x1', token: ivan.token, action: 'ready', unitIds: [mine.id], device: other.device }), /Смена не найдена/);
  assert.equal((await reports.makers({ accountId: other.accountId, from: today(), to: today() })).length, 0);
});

test('a history re-read keeps the hash of checks already on the screens, so the fast poll does not re-fetch them all', async () => {
  await setSetting('quick_service', true);
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  v.fake.close(id);
  await poll(); // closed, seen through the screens
  const hashBefore = (await db.query('SELECT products_hash FROM transactions WHERE poster_transaction_id = $1', [id])).rows[0].products_hash;
  assert.ok(hashBefore);
  await v.engine.backfill(new Date(Date.now() - 2 * 24 * 3600e3), new Date());
  const hashAfter = (await db.query('SELECT products_hash FROM transactions WHERE poster_transaction_id = $1', [id])).rows[0].products_hash;
  assert.equal(hashAfter, hashBefore);
  const before = v.fake.transactionCalls ?? 0;
  await poll();
  assert.equal(v.fake.transactionCalls ?? 0, before, 'known closed checks are not fetched one by one');
});

test('nightly resync runs once at the start of the business day and fixes drift', async () => {
  const id = v.fake.open({ waiter: 1 });
  v.fake.add(id, 10, 2);
  await poll();
  v.fake.close(id);
  // Pretend the close was missed: the check is still open on our side.
  await db.query('UPDATE transactions SET status = 1, products_hash = NULL WHERE poster_transaction_id = $1', [id]);

  const at = (h) => { const d = new Date(); d.setUTCHours(h - 3, 5, 0, 0); return d; }; // Europe/Moscow = UTC+3
  assert.equal(await v.engine.maybeNightlyResync(at(14)), false, 'not at 14:00');
  assert.equal(await v.engine.maybeNightlyResync(at(6)), true);
  const { rows } = await db.query('SELECT status, payed_sum FROM transactions WHERE poster_transaction_id = $1', [id]);
  assert.deepEqual(rows[0], { status: 2, payed_sum: 1000 });
  assert.equal(await v.engine.maybeNightlyResync(at(6)), false, 'only once a day');
});

// ---- details from the Poster API typings -----------------------------------


test('"send to workshop" mode: portions appear only after the waiter sends them (or pays)', async () => {
  await setSetting('release_mode', 'on_send');
  const id = v.fake.open();
  v.fake.add(id, 10, 2);
  await poll();
  assert.equal((await unitsOf(v, id)).length, 0, 'on the check but not sent yet');

  v.fake.sendToKitchen(id);
  await poll();
  assert.equal((await unitsOf(v, id)).length, 2);

  v.fake.add(id, 11, 1);
  await poll();
  assert.equal((await unitsOf(v, id)).length, 2, 'the addition waits for the next send');
  v.fake.sendToKitchen(id);
  await poll();
  assert.equal((await unitsOf(v, id)).length, 3);

  const q = v.fake.open();
  v.fake.add(q, 13, 1);
  v.fake.close(q); // quick service: paid, never "sent"
  await v.engine.pollFull();
  assert.equal((await unitsOf(v, q)).length, 1);
});

test('"send to workshop" mode works when the list comes without history', async () => {
  await setSetting('release_mode', 'on_send');
  v.fake.listHistory = false;
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  await v.engine.idle();
  assert.equal((await unitsOf(v, id)).length, 0);
  v.fake.sendToKitchen(id);
  await poll();
  await v.engine.idle();
  assert.equal((await unitsOf(v, id)).length, 1, 'fetched alone, with history');
});

test('the cash register comes from the check history', async () => {
  const id = v.fake.open({ tablet: 2 });
  v.fake.add(id, 10, 1);
  await poll();
  assert.equal((await board(v.device))[0].tablet_id, 2);
});

test('dish modifiers sent as [{m, a}] get their names', async () => {
  v.fake.products.push({ product_id: '40', product_name: 'Паста', workshop: '1',
    group_modifications: [{ dish_modification_group_id: 1, name: 'Добавки', modifications: [
      { dish_modification_id: 5, name: 'Пармезан' }, { dish_modification_id: 6, name: 'Бекон' }] }] });
  await v.engine.syncCatalog();
  const id = v.fake.open();
  v.fake.add(id, 40, 1, '[{"m":5,"a":2},{"m":6,"a":1}]');
  await poll();
  assert.equal((await unitsOf(v, id))[0].modifiers, 'Пармезан ×2, Бекон');
});

test('a note on one line of the check reaches the card and keeps that line apart from the same dish without it', async () => {
  const id = v.fake.open();
  const t = v.fake.transactions.get(String(id));
  t.products.push({ product_id: '10', modification_id: '0', num: '1', product_comment: 'без мяты' });
  t.products.push({ product_id: '10', modification_id: '0', num: '1' });
  await poll();
  const us = await unitsOf(v, id);
  assert.deepEqual(us.map((u) => u.modifiers).sort(), [null, 'без мяты'].sort());
  assert.notEqual(us[0].item_key, us[1].item_key, 'different keys: a later change cancels the right one');
});

test('Poster cooking time is the default norm; the venue time zone is stored', async () => {
  v.fake.products.find((p) => p.product_id === '10').cooking_time = '3'; // minutes
  v.fake.settings.timezones = 'Asia/Yekaterinburg';
  await v.engine.syncCatalog();
  const id = v.fake.open();
  v.fake.add(id, 10, 1);
  await poll();
  assert.equal((await board(v.device))[0].units[0].norm_seconds, 180);
  const { rows } = await db.query(`SELECT value FROM settings WHERE account_id = $1 AND key = 'timezone'`, [v.accountId]);
  assert.equal(rows[0].value, 'Asia/Yekaterinburg');
});

test('venue currency comes from Poster, whatever shape its settings use', async () => {
  v.fake.settings.currency = { currency_id: '2', currency_symbol: '€', currency_code_iso: 'eur' };
  await v.engine.syncCatalog();
  const get = async () => (await db.query(`SELECT value FROM settings WHERE account_id = $1 AND key = 'currency'`, [v.accountId])).rows[0]?.value;
  assert.equal(await get(), 'EUR');
  v.fake.settings.currency = 'UAH';
  await v.engine.syncCatalog();
  assert.equal(await get(), 'UAH');
  v.fake.settings.currency = { currency_symbol: '₴' }; // no code: keep what we had
  await v.engine.syncCatalog();
  assert.equal(await get(), 'UAH');
});

test('courses from Poster: the feedPriority on the runner beats the category map; a later runner moves a held portion', async () => {
  await setSetting('courses', { 'Кухня': 2 });
  await db.query(`INSERT INTO stations (account_id, name, kind) VALUES ($1, 'Кухня', 'prep')`, [v.accountId]);
  await v.engine.loadStations();
  try {
    // the waiter sends the burger as course 1 and the mojito as course 2: Poster's choice wins over the category map
    const id = v.fake.open({ table: '61' }); v.fake.add(id, 10, 1); v.fake.add(id, 20, 1);
    v.fake.sendToKitchen(id, { courses: { 20: 1, 10: 2 } });
    await poll();
    let byName = Object.fromEntries((await unitsOf(v, id)).map((u) => [u.name, u]));
    assert.deepEqual([byName['Бургер'].course, !!byName['Бургер'].fired_at], [1, true], 'burger: course 1 from Poster, fired');
    assert.deepEqual([byName['Мохито'].course, byName['Мохито'].fired_at], [2, null], 'mojito: course 2 from Poster, held');
    // punched first (category says course 2, held), then the waiter sends it as course 3: the held portion follows
    const id2 = v.fake.open({ table: '62' }); v.fake.add(id2, 10, 1); v.fake.add(id2, 20, 1); await poll();
    byName = Object.fromEntries((await unitsOf(v, id2)).map((u) => [u.name, u]));
    assert.equal(byName['Бургер'].course, 2, 'category map until the runner says otherwise');
    v.fake.sendToKitchen(id2, { courses: { 20: 3 } }); await poll();
    byName = Object.fromEntries((await unitsOf(v, id2)).map((u) => [u.name, u]));
    assert.deepEqual([byName['Бургер'].course, byName['Бургер'].fired_at], [3, null], 'moved to course 3, still held');
    assert.ok(byName['Мохито'].fired_at, 'the starter was never touched');
    // a runner without courses changes nothing
    v.fake.sendToKitchen(id2); await poll();
    assert.equal((await unitsOf(v, id2)).find((u) => u.name === 'Бургер').course, 3);
  } finally { await setSetting('courses', {}); await db.query(`UPDATE stations SET active = false WHERE account_id = $1 AND name = 'Кухня'`, [v.accountId]); await v.engine.loadStations(); }
});

test('a Bolt dish keeps its add-ons and the line note (from the history); a note that arrives later updates the open portion', async () => {
  await db.query(`INSERT INTO stations (account_id, name, kind) VALUES ($1, 'Кухня', 'prep')`, [v.accountId]);
  await v.engine.loadStations();
  try {
    const id = v.fake.open({ table: '', comment: '21:35 Bolt / Kristina K. Bolt integration / (Бургер: без помидоров)' });
    v.fake.add(id, 21, 1, '9326', { mods: [{ a: 1, m: 313 }, { a: 1, m: 421 }] });
    v.fake.add(id, 20, 1, '0', { comment: '(Бургер: без помидоров)' });
    await poll();
    let byName = Object.fromEntries((await unitsOf(v, id)).map((u) => [u.name, u]));
    assert.equal(byName['Комбо Red Bull'].modifiers, 'Red Bull Sugar free 0,25, Cheddar juustukaste', 'add-ons named from the catalog');
    assert.equal(byName['Бургер'].modifiers, 'без помидоров', 'the note on the line, without the "(Dish: " wrapper');
    assert.deepEqual(byName['Комбо Red Bull'].addons, ['Red Bull Sugar free 0,25', 'Cheddar juustukaste'], 'add-ons kept one by one for the chips');
    assert.deepEqual([byName['Бургер'].addons, byName['Бургер'].note], [[], 'без помидоров'], 'the note kept apart from the add-ons');
    assert.equal(byName['Бургер'].item_key, '20:0', 'the note is not in the key');
    // the note comes a poll later: the same portion is updated, nothing cancelled or recreated
    const id2 = v.fake.open({ table: '' }); v.fake.add(id2, 20, 1); await poll();
    const before = (await unitsOf(v, id2))[0];
    assert.equal(before.modifiers, null);
    v.fake.add(id2, 20, 0, '0', { comment: 'без лука' }); await poll();
    const after = await unitsOf(v, id2);
    assert.equal(after.length, 1, 'still one portion');
    assert.deepEqual([after[0].id, after[0].modifiers, after[0].note, after[0].status], [before.id, 'без лука', 'без лука', 'new']);
  } finally { await db.query(`UPDATE stations SET active = false WHERE account_id = $1 AND name = 'Кухня'`, [v.accountId]); await v.engine.loadStations(); }
});
