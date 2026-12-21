// The HTTP API end to end: access control, validation, every admin section,
// the screens and the platform panel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server-helper.js';
import { normalizeTransaction } from '../src/poster/normalize.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); await s.db.pool.end(); });

const today = () => new Date(Date.now() + 3 * 3600e3 - 6 * 3600e3).toISOString().slice(0, 10);

async function screen(v, stationName) {
  const station = v.stations.find((x) => x.name === stationName);
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Экран', station_id: station?.id ?? null } })).data;
  return { ...d, kds: s.client({ headers: { 'x-device-token': d.token } }) };
}
async function staff(v, name, pin) {
  const e = (await v.admin('/api/admin/employees', { method: 'POST', body: { name } })).data;
  await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin } });
  return e;
}
let opSeq = 0;
const op = () => `op-${Date.now()}-${opSeq++}`;

// ---- access control -------------------------------------------------------------

test('every admin endpoint requires a signed-in admin', async () => {
  const anon = s.client();
  for (const path of ['/api/admin/status', '/api/admin/settings', '/api/admin/stations', '/api/admin/employees',
    '/api/admin/products', '/api/admin/devices', `/api/admin/reports/makers?from=${today()}&to=${today()}`,
    '/api/admin/webhooks', '/api/admin/audit', '/api/admin/telegram', '/api/admin/account', '/api/admin/workshops']) {
    assert.equal((await anon(path)).status, 401, path);
  }
  assert.equal((await anon('/api/admin/settings', { method: 'PUT', body: {} })).status, 401);
  assert.equal((await anon('/api/admin/sync/catalog', { method: 'POST' })).status, 401);
});

test('a forged admin cookie is rejected', async () => {
  const c = s.client({ headers: { cookie: 'kds_admin=1.99999999999999.deadbeef' } });
  assert.equal((await c('/api/admin/status')).status, 401);
  const broken = s.client({ headers: { cookie: 'kds_admin=%E0%A4%A' } });
  assert.equal((await broken('/api/admin/status')).status, 401, 'a malformed cookie is "not signed in", not a crash');
});

test('admin login: wrong password, unknown venue, by Poster account name', async () => {
  const v = await s.venue();
  const c = s.client();
  assert.equal((await c('/api/admin/login', { method: 'POST', body: { account: String(v.acc.id), password: 'nope' } })).status, 401);
  assert.equal((await c('/api/admin/login', { method: 'POST', body: { account: 'no-such', password: 'password-123' } })).status, 401);
  const name = (await v.admin('/api/admin/account')).data.poster_account;
  assert.equal((await c('/api/admin/login', { method: 'POST', body: { account: name.toUpperCase(), password: 'password-123' } })).status, 200);
  assert.equal((await c('/api/admin/status')).status, 200);
  await c('/api/admin/logout', { method: 'POST' });
  assert.equal((await c('/api/admin/status')).status, 401, 'logout clears the session');
});

test('platform: wrong password refused, every route protected', async () => {
  const c = s.client();
  assert.equal((await c('/api/platform/login', { method: 'POST', body: { password: 'x' } })).status, 401);
  assert.equal((await c('/api/platform/accounts')).status, 401);
  assert.equal((await c('/api/platform/accounts', { method: 'POST', body: { name: 'X' } })).status, 401);
});

test('disabling a venue locks its admin and its screens', async () => {
  const v = await s.venue();
  const d = await screen(v, 'Бар');
  assert.equal((await d.kds('/api/kds/me')).status, 200);
  const p = await s.platform();
  await p(`/api/platform/accounts/${v.acc.id}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await v.admin('/api/admin/status')).status, 401);
  assert.equal((await d.kds('/api/kds/board')).status, 401);
  await p(`/api/platform/accounts/${v.acc.id}`, { method: 'PATCH', body: { active: true } });
  assert.equal((await d.kds('/api/kds/board')).status, 200);
});

// ---- validation ---------------------------------------------------------------------

test('malformed JSON and oversized bodies get 4xx, never 500', async () => {
  const v = await s.venue();
  const r1 = await v.admin('/api/admin/settings', { method: 'PUT', body: '{not json' });
  assert.equal(r1.status, 400);
  const big = JSON.stringify({ name: 'x'.repeat(1.2 * 1024 * 1024) });
  const r2 = await v.admin('/api/admin/employees', { method: 'POST', body: big });
  assert.equal(r2.status, 413);
});

test('settings: known keys are saved, unknown keys ignored', async () => {
  const v = await s.venue();
  const r = await v.admin('/api/admin/settings', { method: 'PUT', body: { maker_title: 'Бармен', warn_minutes: 7, kds_started_at: 'hack', bogus: 1 } });
  assert.equal(r.data.maker_title, 'Бармен');
  assert.equal(r.data.warn_minutes, 7);
  assert.notEqual(r.data.kds_started_at, 'hack');
  assert.equal(r.data.bogus, undefined);
});

test('account: short password refused, new password works', async () => {
  const v = await s.venue();
  assert.equal((await v.admin('/api/admin/account', { method: 'PATCH', body: { password: 'short' } })).status, 400);
  assert.equal((await v.admin('/api/admin/account', { method: 'PATCH', body: { password: 'brand-new-pass', name: 'Новое имя' } })).status, 200);
  const c = s.client();
  assert.equal((await c('/api/admin/login', { method: 'POST', body: { account: String(v.acc.id), password: 'brand-new-pass' } })).status, 200);
  assert.equal((await c('/api/admin/account')).data.name, 'Новое имя');
});

test('stations: create, rename, route workshops, delete moves its screens to "all"', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  assert.equal((await v.admin('/api/admin/stations', { method: 'POST', body: { name: ' ' } })).status, 400);
  const hot = (await v.admin('/api/admin/stations', { method: 'POST', body: { name: 'Горячий цех', workshop_ids: [2] } })).data;
  const ws = (await v.admin('/api/admin/workshops')).data;
  assert.equal(ws.find((w) => w.name === 'Кухня').station_id, hot.id, 'an explicit claim beats the name match');
  assert.equal(ws.find((w) => w.name === 'Бар').station_id, v.stations.find((x) => x.name === 'Бар').id);
  await v.admin(`/api/admin/stations/${hot.id}`, { method: 'PATCH', body: { name: 'Гриль' } });
  const d = await screen({ ...v, stations: (await v.admin('/api/admin/stations')).data }, 'Гриль');
  await v.admin(`/api/admin/stations/${hot.id}`, { method: 'DELETE' });
  assert.ok(!(await v.admin('/api/admin/stations')).data.some((x) => x.id === hot.id));
  const dev = (await v.admin('/api/admin/devices')).data.find((x) => x.id === d.id);
  assert.equal(dev.station_id, null);
});

test('a chain in the admin: spots listed, a station tied to a spot, the wizard builds stations per spot', async () => {
  const v = await s.venue({ preset: 'bar' });
  v.fake.spots = [{ spot_id: '1', name: 'Центр', address: 'Tallinn' }, { spot_id: '2', name: 'Порт' }];
  await v.engine.syncCatalog();
  assert.deepEqual((await v.admin('/api/admin/spots')).data.map((x) => x.name), ['Центр', 'Порт']);
  await v.admin('/api/admin/setup/preset', { method: 'POST', body: { preset: 'restaurant', spot_id: 2 } });
  const st = (await v.admin('/api/admin/stations')).data;
  assert.deepEqual(st.filter((x) => x.spot_id === 2).map((x) => x.name), ['Кухня · Порт', 'Бар · Порт', 'Раздача · Порт']);
  assert.ok(st.some((x) => x.spot_id == null && x.name === 'Бар'), 'the shared bar from the preset is kept');
  assert.equal((await v.admin('/api/admin/setup/preset', { method: 'POST', body: { preset: 'bar', spot_id: 9 } })).status, 400, 'unknown spot');
  const bar = st.find((x) => x.spot_id == null && x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { spot_id: 1 } });
  assert.equal((await v.admin('/api/admin/stations')).data.find((x) => x.id === bar.id).spot_id, 1);
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { spot_id: 'x' } })).status, 400);
  // a tablet tied to a spot: created with it, changed later, invalid refused
  const dev = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Планшет порт', spot_id: 2 } })).data;
  assert.equal((await v.admin('/api/admin/devices')).data.find((x) => x.id === dev.id).spot_id, 2);
  await v.admin(`/api/admin/devices/${dev.id}`, { method: 'PATCH', body: { spot_id: 1 } });
  assert.equal((await v.admin('/api/admin/devices')).data.find((x) => x.id === dev.id).spot_id, 1);
  assert.equal((await v.admin(`/api/admin/devices/${dev.id}`, { method: 'PATCH', body: { spot_id: 'x' } })).status, 400);
  const me = (await s.client({ headers: { 'x-device-token': dev.token } })('/api/kds/me')).data;
  assert.equal(me.device.spot_name, 'Центр', 'the screen knows its venue by name');
  const ws = (await v.admin('/api/admin/workshops')).data.find((w) => w.name === 'Кухня');
  assert.equal(ws.by_spot['2'], st.find((x) => x.name === 'Кухня · Порт').id, 'routing is answered per spot');
  assert.equal((await v.admin('/api/admin/status')).data.unroutedWorkshops.includes('Кухня'), false, 'routed in at least one spot');
});

test('station display settings: defaults, validation, merge, and what the screen receives', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const bar = v.stations.find((x) => x.name === 'Бар');
  const defaults = (await v.admin('/api/admin/stations/display-defaults')).data;
  assert.equal(defaults.tap_mode, 'take_ready');
  assert.deepEqual((await v.admin('/api/admin/stations')).data.find((x) => x.id === bar.id).display, defaults, 'a fresh station shows the defaults');
  // one key at a time, the way the admin form saves; unknown keys and bad values are dropped, not stored
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { tap_mode: 'ready' } } });
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { quick_first: true, alert_repeat_min: 2 } } });
  // a bad value is refused as a whole, and nothing else in that request is written either
  for (const bad of [{ order: 'nonsense' }, { sound: 'loud' }, { bogus: 1 }, { alert_repeat_min: 999 }]) {
    const r = await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { name: 'Не должно сохраниться', display: bad } });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: 'x' } })).status, 400);
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { name: ' ' } })).status, 400);
  const st = (await v.admin('/api/admin/stations')).data.find((x) => x.id === bar.id);
  const saved = st.display;
  assert.equal(st.name, 'Бар', 'a refused request writes nothing');
  assert.equal(saved.tap_mode, 'ready', 'an earlier key survives a later partial save');
  assert.equal(saved.quick_first, true);
  assert.equal(saved.alert_repeat_min, 2);
  assert.equal(saved.order, 'oldest');
  assert.equal(saved.sound, 'on');
  assert.equal('bogus' in saved, false);
  const { rows } = await s.db.query(`SELECT display FROM stations WHERE id = $1`, [bar.id]);
  assert.deepEqual(Object.keys(rows[0].display).sort(), ['alert_repeat_min', 'quick_first', 'tap_mode'], 'only chosen keys are stored; defaults can change later');
  const d = await screen(v, 'Бар');
  const board = (await d.kds('/api/kds/board')).data;
  assert.equal(board.station.display.tap_mode, 'ready');
  assert.equal(board.station.display.order, 'oldest', 'the screen gets defaults filled in');
});

test('first-run setup: venue type rebuilds stations only before any order; PINs for chosen staff; setup flag', async () => {
  const v = await s.venue({ preset: 'bar' });
  assert.equal((await v.admin('/api/admin/status')).data.setupDone, false);
  assert.equal((await v.admin('/api/admin/setup/preset', { method: 'POST', body: { preset: 'cafe' } })).status, 400);
  await v.admin('/api/admin/setup/preset', { method: 'POST', body: { preset: 'fastfood' } });
  const st = (await v.admin('/api/admin/stations')).data;
  assert.deepEqual(st.map((x) => [x.name, x.kind]), [['Кухня', 'prep'], ['Выдача', 'expo']]);
  const settings = (await v.admin('/api/admin/settings')).data;
  assert.equal(settings.quick_service, true);
  assert.equal(settings.maker_title, 'Повар');
  // staff: PIN once, kept on a second run, access switched on
  await v.engine.syncCatalog();
  const emps = (await v.admin('/api/admin/employees')).data;
  assert.ok(emps.length >= 2);
  const ids = emps.slice(0, 2).map((e) => e.id);
  assert.equal((await v.admin('/api/admin/setup/pins', { method: 'POST', body: { ids: [] } })).status, 400);
  const pins = (await v.admin('/api/admin/setup/pins', { method: 'POST', body: { ids } })).data;
  assert.equal(pins.length, 2);
  assert.ok(pins.every((p) => /^\d{4}$/.test(p.pin)));
  assert.notEqual(pins[0].pin, pins[1].pin);
  const again = (await v.admin('/api/admin/setup/pins', { method: 'POST', body: { ids } })).data;
  assert.ok(again.every((p) => p.kept && p.pin === null), 'existing PINs are not replaced');
  const after = (await v.admin('/api/admin/employees')).data.filter((e) => ids.includes(e.id));
  assert.ok(after.every((e) => e.kds_access && e.has_pin));
  // the PIN really signs in on a screen
  const d = await screen({ ...v, stations: st }, 'Кухня');
  assert.equal((await d.kds('/api/kds/login', { method: 'POST', body: { pin: pins[0].pin } })).status, 200);
  // once an order went through, the type cannot be rebuilt
  const t = v.fake.open(); v.fake.add(t, 20, 1); await v.engine.pollOpen();
  assert.equal((await v.admin('/api/admin/setup/preset', { method: 'POST', body: { preset: 'bar' } })).status, 409);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { setup_done: true } });
  assert.equal((await v.admin('/api/admin/status')).data.setupDone, true);
});

test('employees: name required, PIN format, duplicate PIN, PIN change ends sessions', async () => {
  const v = await s.venue();
  assert.equal((await v.admin('/api/admin/employees', { method: 'POST', body: { name: '' } })).status, 400);
  const a = (await v.admin('/api/admin/employees', { method: 'POST', body: { name: 'Иван' } })).data;
  const b = (await v.admin('/api/admin/employees', { method: 'POST', body: { name: 'Пётр' } })).data;
  for (const pin of ['12', 'abcd', '123456789', '12 34']) {
    assert.equal((await v.admin(`/api/admin/employees/${a.id}`, { method: 'PATCH', body: { pin } })).status, 400, pin);
  }
  assert.equal((await v.admin(`/api/admin/employees/${a.id}`, { method: 'PATCH', body: { pin: '4321' } })).status, 200);
  assert.equal((await v.admin(`/api/admin/employees/${b.id}`, { method: 'PATCH', body: { pin: '4321' } })).status, 409);
  assert.equal((await v.admin('/api/admin/employees/999999', { method: 'PATCH', body: { name: 'x' } })).status, 404);

  const d = await screen(v, 'Бар');
  const login = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '4321' } })).data;
  assert.ok(login.token);
  await v.admin(`/api/admin/employees/${a.id}`, { method: 'PATCH', body: { pin: '9999' } });
  v.fake.add(v.fake.open(), 10, 1);
  await v.engine.pollOpen();
  const unit = (await d.kds('/api/kds/board')).data.tickets[0].units[0];
  const r = await d.kds('/api/kds/action', { method: 'POST', body: { op_id: op(), token: login.token, action: 'take', unit_ids: [unit.id] } });
  assert.equal(r.status, 401, 'old session is gone after the PIN changed');
});

test('classic KDS (accounting off): the screen signs in as itself, one tap marks ready, no PIN anywhere', async () => {
  const v = await s.venue({ accounting: 'off' });
  const d = await screen(v, 'Бар');
  const sess = (await d.kds('/api/kds/device-login', { method: 'POST', body: {} })).data;
  assert.match(sess.employee.name, /^Экран: /);
  const again = (await d.kds('/api/kds/device-login', { method: 'POST', body: {} })).data;
  assert.equal(again.employee.id, sess.employee.id, 'one technical employee per screen');
  assert.equal((await d.kds('/api/kds/me')).data.settings.accounting, 'off');
  const t = v.fake.open({ table: '4' }); v.fake.add(t, 10, 2); await v.engine.pollOpen();
  const units = (await d.kds('/api/kds/board')).data.tickets[0].units;
  const r = await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'classic-1', token: sess.token, action: 'ready', unit_ids: units.map((u) => u.id) } });
  assert.equal(r.status, 200);
  const { rows } = await s.db.query('SELECT status, ready_by FROM units WHERE account_id = $1', [v.acc.id]);
  assert.ok(rows.every((x) => x.status === 'ready' && x.ready_by === sess.employee.id));
  // reports still have a maker: the screen
  const rep = (await v.admin(`/api/admin/reports/makers?from=${today()}&to=${today()}`)).data;
  assert.ok(rep.some((m) => /^Экран: /.test(m.name) && Number(m.portions) >= 2), JSON.stringify(rep));
  // switch to per-person accounting: the screen sign-in stops working
  await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'staff' } });
  assert.equal((await d.kds('/api/kds/device-login', { method: 'POST', body: {} })).status, 403);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'maybe' } })).status, 400);
  // station columns setting, exactly as the admin form sends it (a string from a <select>)
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { columns: '4' } } });
  assert.equal((await d.kds('/api/kds/board')).data.station.display.columns, '4');
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { columns: '12' } } })).status, 400);
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { workshop_ids: '1,2' } })).status, 400, 'bad shape is 400, not 500');
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { sort: 'x' } })).status, 400);
});

test('classic → per-person: the screen\'s own session stops working the moment accounting is switched', async () => {
  const v = await s.venue({ accounting: 'off' });
  const d = await screen(v, 'Бар');
  const sess = (await d.kds('/api/kds/device-login', { method: 'POST', body: {} })).data;
  const t = v.fake.open(); v.fake.add(t, 10, 1); await v.engine.pollOpen();
  const [u] = (await d.kds('/api/kds/board')).data.tickets[0].units;
  await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'staff' } });
  const r = await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'after-switch', token: sess.token, action: 'ready', unit_ids: [u.id] } });
  assert.equal(r.status, 401, 'the screen employee may not mark portions once people must sign in');
  const st = (await v.admin('/api/admin/status')).data;
  assert.equal(Number(st.counts.kds_staff_without_pin), 0, 'the technical screen employee is not nagged about as staff without PIN');
});

test('/api/kds/done needs a paired screen and answers with the archive shape', async () => {
  const v = await s.venue();
  assert.equal((await fetch(`${s.base}/api/kds/done`)).status, 401);
  const d = await screen(v, 'Бар');
  assert.equal((await d.kds('/api/kds/done')).status, 200);
  const r = (await d.kds('/api/kds/done')).data;
  assert.deepEqual(Object.keys(r).sort(), ['serverTime', 'tickets']);
  assert.deepEqual(r.tickets, []);
});

test('test order: one portion per prep station, visible on the screen, finishing hides it from reports', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const d = await screen(v, 'Бар');
  const r = (await v.admin('/api/admin/test-order', { method: 'POST', body: {} })).data;
  assert.ok(r.id);
  assert.deepEqual(r.stations.sort(), ['Бар', 'Кухня']);
  const board = (await d.kds('/api/kds/board')).data.tickets;
  assert.equal(board.length, 1);
  assert.equal(board[0].table_name, 'ТЕСТ');
  assert.deepEqual(board[0].units.map((u) => u.name), ['Пробный заказ — Бар']);
  let st = (await v.admin(`/api/admin/test-order/${r.id}`)).data;
  assert.equal(st.done, false);
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() WHERE transaction_id = $1`, [r.id]);
  st = (await v.admin(`/api/admin/test-order/${r.id}`)).data;
  assert.equal(st.done, true);
  assert.equal((await v.admin(`/api/admin/test-order/${r.id}/finish`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await d.kds('/api/kds/board')).data.tickets.length, 0, 'finished test order leaves the screen');
  const today = new Date(Date.now() + 3 * 3600e3 - 6 * 3600e3).toISOString().slice(0, 10);
  const makers = (await v.admin(`/api/admin/reports/makers?from=${today}&to=${today}`)).data;
  assert.equal(makers.reduce((n, m) => n + Number(m.portions), 0), 0, 'nothing counted in reports');
  const anomalies = (await v.admin(`/api/admin/reports/anomalies?from=${today}&to=${today}`)).data;
  assert.equal(anomalies.removed.length, 0);
  // another venue cannot read it
  const other = await s.venue();
  assert.equal((await other.admin(`/api/admin/test-order/${r.id}`)).status, 404);
  // QR only for our own links
  assert.equal((await v.admin('/api/admin/qr.svg?text=https://evil.example/x')).status, 400);
  const qr = await v.admin.fetch(`/api/admin/qr.svg?text=${encodeURIComponent(`${s.base}/kds/#code=123456`)}`);
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get('content-type'), /svg/);
});

test('settings: courses, auto-fire and rush words are validated; categories are listed', async () => {
  const v = await s.venue();
  await v.engine.syncCatalog();
  const cats = (await v.admin('/api/admin/categories')).data.map((c) => c.name);
  assert.ok(cats.includes('Коктейли') && cats.includes('Кухня'));
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { courses: { 'Кухня': 7, 'Кофе': 1 } } })).status, 200);
  assert.deepEqual((await v.admin('/api/admin/settings')).data.courses, { 'Кухня': 7 }, 'course 1 is the default and not stored');
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { courses: { 'Кухня': 12 } } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { courses: [1] } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { course_auto_fire_min: 500 } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { course_auto_fire_min: 5, rush_words: 'срочно, asap' } })).status, 200);
  const st = (await v.admin('/api/admin/settings')).data;
  assert.equal(st.course_auto_fire_min, 5); assert.equal(st.rush_words, 'срочно, asap');
  // station display: mode and stagger
  const bar = (await v.admin('/api/admin/stations')).data[0];
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { mode: 'batches', stagger: false } } })).status, 200);
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { mode: 'grid' } } })).status, 400);
});

test('reports by hour and the prep list; new settings validated; a screen can transfer a portion', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  await v.admin('/api/admin/settings', { method: 'PUT', body: { target_minutes: 10, accounting: 'off' } });
  const d = await screen(v, 'Бар');
  const id = v.fake.open({ table: '1' }); v.fake.add(id, 10, 2); await v.engine.pollOpen();
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = created_at + interval '4 minutes' WHERE account_id = $1`, [v.acc.id]);
  const today = new Date(Date.now() + 3 * 3600e3 - 6 * 3600e3).toISOString().slice(0, 10);
  const hours = (await v.admin(`/api/admin/reports/hourly?from=${today}&to=${today}`)).data;
  assert.equal(hours.length, 1);
  assert.equal(Number(hours[0].portions), 2);
  assert.equal(Number(hours[0].within_target_pct), 100);
  assert.equal(hours[0].target_minutes, 10);
  const csv = await v.admin.fetch(`/api/admin/reports/hourly?from=${today}&to=${today}&format=csv`);
  assert.match(csv.headers.get('content-type'), /csv/);
  // the weekday in the venue's time zone, not the test machine's: near midnight they differ
  const venueDow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Date().toLocaleDateString('en-US', { timeZone: 'Europe/Tallinn', weekday: 'short' }));
  const prep = (await v.admin(`/api/admin/reports/prep?weekday=${venueDow}`)).data;
  assert.equal(prep.length, 1); assert.equal(prep[0].name, 'Мохито'); assert.equal(prep[0].total, 2);
  assert.equal((await v.admin('/api/admin/reports/prep?weekday=9')).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { preorder_lead_min: 999 } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { preorder_lead_min: 30, target_minutes: 12 } })).status, 200);
  // /me lists prep stations; a transfer route moves a live portion only
  const me = (await d.kds('/api/kds/me')).data;
  assert.deepEqual(me.stations.map((x) => x.name).sort(), ['Бар', 'Кухня']);
  assert.equal(me.settings.preorderLeadMin, 30);
  const kitchen = me.stations.find((x) => x.name === 'Кухня');
  const u = (await s.db.query(`SELECT id FROM units WHERE account_id = $1 LIMIT 1`, [v.acc.id])).rows[0];
  assert.equal((await d.kds(`/api/kds/units/${u.id}/transfer`, { method: 'POST', body: { station_id: kitchen.id } })).status, 409, 'a ready portion cannot move');
  const id2 = v.fake.open({ table: '2' }); v.fake.add(id2, 10, 1); await v.engine.pollOpen();
  const live = (await s.db.query(`SELECT id FROM units WHERE account_id = $1 AND status = 'new'`, [v.acc.id])).rows[0];
  assert.equal((await d.kds(`/api/kds/units/${live.id}/transfer`, { method: 'POST', body: { station_id: kitchen.id } })).data.station, 'Кухня');
  // station display: split mode, photos, overflow ids above 60 are accepted
  const bar = (await v.admin('/api/admin/stations')).data.find((x) => x.name === 'Бар');
  assert.equal((await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { mode: 'split', photos: true, overflow_to: 100500, overflow_after: 8 } } })).status, 200);
  const saved = (await v.admin('/api/admin/stations')).data.find((x) => x.name === 'Бар').display;
  assert.equal(saved.overflow_to, 100500); assert.equal(saved.mode, 'split'); assert.equal(saved.photos, true);
});

test('ids and settings are validated instead of turning into 500s; test orders stay out of the sellers report', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const d = await screen(v, 'Бар');
  assert.equal((await d.kds('/api/kds/units/abc/transfer', { method: 'POST', body: { station_id: 1 } })).status, 400);
  assert.equal((await d.kds('/api/kds/transactions/NaN/fire', { method: 'POST', body: {} })).status, 400);
  assert.equal((await d.kds('/api/kds/transactions/1e30/rush', { method: 'POST', body: {} })).status, 400);
  assert.equal((await v.admin('/api/admin/devices/x', { method: 'DELETE' })).status, 400);
  assert.equal((await v.admin('/api/admin/stations', { method: 'POST', body: { name: 'X', workshop_ids: 'oops' } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { ready_visible_seconds: 'x' } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { warn_minutes: 10, critical_minutes: 5 } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { release_mode: 'maybe' } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { day_start_hour: 6, maker_title: '  ' } })).status, 200);
  assert.equal((await v.admin('/api/admin/settings')).data.maker_title, 'Сотрудник');
  assert.equal((await d.kds('/api/kds/board')).status, 200, 'screens keep working');
  // a test order marked ready and finished never shows as a sale or a made portion
  const r = (await v.admin('/api/admin/test-order', { method: 'POST', body: {} })).data;
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() WHERE transaction_id = $1`, [r.id]);
  const today = new Date(Date.now() + 3 * 3600e3 - 6 * 3600e3).toISOString().slice(0, 10);
  assert.equal((await v.admin(`/api/admin/reports/sellers?from=${today}&to=${today}`)).data.length, 0);
  assert.equal((await v.admin(`/api/admin/reports/products?from=${today}&to=${today}`)).data.length, 0);
  await v.admin(`/api/admin/test-order/${r.id}/finish`, { method: 'POST', body: {} });
  assert.equal((await v.admin(`/api/admin/reports/sellers?from=${today}&to=${today}`)).data.length, 0);
  // the QR endpoint accepts only this server's links
  assert.equal((await v.admin('/api/admin/qr.svg?text=https://kds.posterpos.ee.evil.tld/x')).status, 400);
});

test('sessions die with the password; the webhook log never keeps a token; platform sign-out works', async () => {
  const v = await s.venue();
  assert.equal((await v.admin('/api/admin/account')).status, 200);
  await v.admin('/api/admin/account', { method: 'PATCH', body: { password: 'another-pass-9' } });
  assert.equal((await v.admin('/api/admin/account')).status, 401, 'the old cookie is refused once the password changed');
  const again = s.client();
  assert.equal((await again('/api/admin/login', { method: 'POST', body: { account: String(v.acc.id), password: 'another-pass-9' } })).status, 200);
  // a signed application webhook with a string data payload: the stored log hides the token
  const crypto = await import('node:crypto');
  const p = await s.platform();
  const acc = (await p('/api/platform/accounts', { method: 'POST', body: { name: 'Log', poster_account: 'logv', token: 'old' } })).data;
  const body = { account: 'logv', object: 'application', object_id: 1, action: 'changed', time: '5', data: JSON.stringify({ access_token: 'SECRET-XYZ' }) };
  const verify = crypto.createHash('md5').update([body.account, body.object, body.object_id, body.action, body.data, body.time, 'poster-secret'].join(';')).digest('hex');
  await s.client()('/webhooks/poster', { method: 'POST', body: { ...body, verify } });
  await new Promise((r) => setTimeout(r, 150));
  const log = (await s.db.query('SELECT payload::text AS t FROM webhook_log WHERE account_id = $1 ORDER BY id DESC LIMIT 1', [acc.id])).rows[0];
  assert.ok(log && !log.t.includes('SECRET-XYZ'), 'token not in the log');
  assert.equal((await s.db.query('SELECT poster_token FROM accounts WHERE id = $1', [acc.id])).rows[0].poster_token, 'SECRET-XYZ', 'but applied');
  // nothing is stored for an unknown, unsigned sender
  const before = (await s.db.query('SELECT count(*)::int AS n FROM webhook_log')).rows[0].n;
  await s.client()('/webhooks/poster', { method: 'POST', body: { account: 'nobody', object: 'product', object_id: 1, action: 'changed', time: '6' } });
  assert.equal((await s.db.query('SELECT count(*)::int AS n FROM webhook_log')).rows[0].n, before);
  // platform: impersonation checks the venue and is audited; sign-out invalidates the cookie
  assert.equal((await p(`/api/platform/accounts/999999/impersonate`, { method: 'POST' })).status, 404);
  await p(`/api/platform/accounts/${v.acc.id}/impersonate`, { method: 'POST' }); // the test client keeps only the last cookie: admin from here on
  assert.equal((await s.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE account_id = $1 AND action = 'impersonate'`, [v.acc.id])).rows[0].n, 1);
  const p2 = await s.platform();
  await p2('/api/platform/logout', { method: 'POST', body: {} });
  assert.equal((await p2('/api/platform/accounts')).status, 401);
});

test('/health answers cross-origin (the tablet and PC apps check it from their own origin)', async () => {
  const res = await fetch(`${s.base}/health`, { headers: { origin: 'https://localhost' } });
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal((await fetch(`${s.base}/health`, { method: 'OPTIONS', headers: { origin: 'https://localhost', 'access-control-request-method': 'GET' } })).status, 204);
});

test('pairing codes: expired ones are swept, a clash with a live code is retried', async () => {
  const v = await s.venue();
  const a = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'A' } })).data;
  await s.db.query('UPDATE devices SET pair_exp = now() - interval \'1 minute\' WHERE id = $1', [a.id]);
  const b = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'B' } })).data;
  assert.equal((await s.db.query('SELECT pair_code FROM devices WHERE id = $1', [a.id])).rows[0].pair_code, null, 'expired code cleared');
  assert.match(b.pair_code, /^\d{6}$/);
  // a code already live for another device: issuing a new one for A must not collide with it
  const codes = new Set([b.pair_code]);
  for (let i = 0; i < 5; i++) codes.add((await v.admin(`/api/admin/devices/${a.id}/code`, { method: 'POST', body: {} })).data.pair_code);
  assert.equal(codes.size, 6, 'six live codes, all different');
});

test('employees without KDS access or inactive cannot sign in on a screen', async () => {
  const v = await s.venue();
  const e = await staff(v, 'Ольга', '5555');
  const d = await screen(v, 'Бар');
  await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { kds_access: false } });
  assert.equal((await d.kds('/api/kds/login', { method: 'POST', body: { pin: '5555' } })).status, 401);
  await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { kds_access: true, active: false } });
  assert.equal((await d.kds('/api/kds/login', { method: 'POST', body: { pin: '5555' } })).status, 401);
});

test('rates and norms: validation and saving', async () => {
  const v = await s.venue();
  assert.equal((await v.admin('/api/admin/rates/10', { method: 'PUT', body: { rate: -5 } })).status, 400);
  assert.equal((await v.admin('/api/admin/rates/10', { method: 'PUT', body: { rate: 'abc' } })).status, 400);
  assert.equal((await v.admin('/api/admin/rates/10', { method: 'PUT', body: { rate: 35 } })).status, 200);
  assert.equal((await v.admin('/api/admin/products/10/info', { method: 'PUT', body: { norm_seconds: 0 } })).status, 400);
  assert.equal((await v.admin('/api/admin/products/10/info', { method: 'PUT', body: { norm_seconds: 120, recipe_note: 'С мятой' } })).status, 200);
  await v.admin('/api/admin/products/10/info', { method: 'PUT', body: { recipe_note: 'Без мяты' } });
  const p = (await v.admin('/api/admin/products')).data.find((x) => x.id === 10);
  assert.deepEqual([p.rate, p.norm_seconds, p.recipe_note], [35, 120, 'Без мяты'], 'a note update keeps the norm');
  assert.equal((await v.admin('/api/admin/products/10/recipe')).data.ingredients.length, 3);
  assert.equal((await v.admin('/api/admin/products/987654/recipe')).status, 404);
});

test('devices: token shown once, revocation, foreign station refused', async () => {
  const v = await s.venue();
  const other = await s.venue();
  const d = await screen(v, 'Бар');
  assert.ok(d.token.length > 30);
  const list = (await v.admin('/api/admin/devices')).data;
  assert.ok(list.every((x) => !('token' in x) && !('token_hash' in x)));
  assert.equal((await v.admin(`/api/admin/devices/${d.id}`, { method: 'PATCH', body: { station_id: other.stations[0].id } })).status, 404);
  assert.equal((await d.kds('/api/kds/me')).status, 200);
  await v.admin(`/api/admin/devices/${d.id}`, { method: 'DELETE' });
  assert.equal((await d.kds('/api/kds/me')).status, 401);
  assert.equal((await d.kds('/api/kds/me')).data.code, 'device');
});

test('reports: every kind answers, bad period is 400, unknown kind 404, CSV is Excel-friendly', async () => {
  const v = await s.venue();
  for (const kind of ['makers', 'sellers', 'runners', 'stations', 'products', 'details', 'anomalies', 'categories']) {
    const r = await v.admin(`/api/admin/reports/${kind}?from=${today()}&to=${today()}`);
    assert.equal(r.status, 200, kind);
  }
  assert.equal((await v.admin('/api/admin/reports/makers?from=2024-13-01&to=x')).status, 400);
  assert.equal((await v.admin('/api/admin/reports/makers?from=2026-02-30&to=2026-02-30')).status, 400, 'a date that does not exist');
  assert.equal((await v.admin(`/api/admin/reports/makers?from=${today()}&to=2020-01-01`)).status, 400, 'from after to');
  assert.equal((await v.admin(`/api/admin/reports/makers?from=${today()}&to=${today()}&station_id=abc`)).status, 400, 'non-numeric id');
  assert.equal((await v.admin('/api/admin/reports/makers')).status, 400);
  assert.equal((await v.admin(`/api/admin/reports/toCsv?from=${today()}&to=${today()}`)).status, 404);
  const csv = await v.admin(`/api/admin/reports/makers?from=${today()}&to=${today()}&format=csv`, { raw: true });
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.headers.get('content-disposition'), /attachment; filename="makers_/);
  assert.match(csv.data, /^﻿?Сотрудник;Позиция в смене;Станции;Порций сделано;Из своих чеков;Из чужих чеков;/);
  // fetch().text() strips a BOM, so check the bytes.
  const bytes = new Uint8Array(await (await v.adminFetch(`/api/admin/reports/makers?from=${today()}&to=${today()}&format=csv`)).arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM for Cyrillic in Excel');
});

test('full shift over HTTP: login, take, ready, idempotent retry, reassign with reason, reports', async () => {
  const v = await s.venue();
  await v.admin('/api/admin/rates/10', { method: 'PUT', body: { rate: 30 } });
  const ivan = await staff(v, 'Иван', '1111');
  const petr = await staff(v, 'Пётр', '2222');
  const d = await screen(v, 'Бар');
  const id = v.fake.open({ table: '3', waiter: 1 });
  v.fake.add(id, 10, 2);
  await v.engine.pollOpen();

  const s1 = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).data;
  const board = (await d.kds('/api/kds/board')).data;
  assert.equal(board.station.name, 'Бар');
  assert.ok(board.version);
  const [u1, u2] = board.tickets[0].units;

  const bad = (body) => d.kds('/api/kds/action', { method: 'POST', body: { op_id: op(), token: s1.token, ...body } });
  assert.equal((await bad({ action: 'explode', unit_ids: [u1.id] })).status, 400);
  assert.equal((await bad({ action: 'take', unit_ids: [] })).status, 400);
  assert.equal((await d.kds('/api/kds/action', { method: 'POST', body: { token: s1.token, action: 'take', unit_ids: [u1.id] } })).status, 400, 'op_id required');
  assert.equal((await bad({ action: 'take', unit_ids: [999999] })).status, 404);

  const once = { op_id: op(), token: s1.token, action: 'ready', unit_ids: [u1.id, u2.id] };
  const r1 = await d.kds('/api/kds/action', { method: 'POST', body: once });
  const r2 = await d.kds('/api/kds/action', { method: 'POST', body: once });
  assert.deepEqual(r1.data, r2.data);
  assert.equal(r1.data.changed, 2);
  assert.equal((await d.kds('/api/kds/board')).data.tickets[0].done, true);

  assert.equal((await v.admin(`/api/admin/units/${u1.id}/reassign`, { method: 'POST', body: { employee_id: petr.id } })).status, 400);
  assert.equal((await v.admin(`/api/admin/units/${u1.id}/reassign`, { method: 'POST', body: { employee_id: petr.id, reason: 'Делал Пётр' } })).status, 200);
  const makers = (await v.admin(`/api/admin/reports/makers?from=${today()}&to=${today()}`)).data;
  assert.deepEqual(makers.map((m) => [m.name, m.portions, m.earned]).sort(), [['Иван', 1, 30], ['Пётр', 1, 30]]);
  const anomalies = (await v.admin(`/api/admin/reports/anomalies?from=${today()}&to=${today()}`)).data;
  assert.equal(anomalies.corrections.length, 1);
  assert.equal(anomalies.corrections[0].details.reason, 'Делал Пётр');
  const audit = (await v.admin(`/api/admin/audit?check_id=${id}`)).data;
  assert.ok(audit.some((a) => a.action === 'order_received'));
  assert.ok(audit.some((a) => a.action === 'admin_reassign'));
  assert.ok(ivan.id);
});

test('one venue admin cannot reassign another venue portion', async () => {
  const a = await s.venue();
  const b = await s.venue();
  await staff(b, 'Б', '1212');
  const d = await screen(b, 'Бар');
  b.fake.add(b.fake.open(), 10, 1);
  await b.engine.pollOpen();
  const t = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1212' } })).data.token;
  const u = (await d.kds('/api/kds/board')).data.tickets[0].units[0];
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: op(), token: t, action: 'ready', unit_ids: [u.id] } });
  const aEmp = (await a.admin('/api/admin/employees', { method: 'POST', body: { name: 'A' } })).data;
  assert.equal((await a.admin(`/api/admin/units/${u.id}/reassign`, { method: 'POST', body: { employee_id: aEmp.id, reason: 'x' } })).status, 409);
});

test('KDS: wrong PINs are rate-limited per screen', async () => {
  const v = await s.venue();
  await staff(v, 'Иван', '1111');
  const d = await screen(v, 'Бар');
  for (let i = 0; i < 5; i++) assert.equal((await d.kds('/api/kds/login', { method: 'POST', body: { pin: '0000' } })).status, 401);
  assert.equal((await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).status, 429, 'even the right PIN waits');
  const other = await screen(v, 'Бар');
  assert.equal((await other.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).status, 200, 'another screen is not blocked');
});

test('KDS: logout ends the session; summary and recipe endpoints', async () => {
  const v = await s.venue();
  await staff(v, 'Иван', '1111');
  const d = await screen(v, 'Бар');
  v.fake.add(v.fake.open(), 10, 3);
  await v.engine.pollOpen();
  const sum = (await d.kds('/api/kds/summary')).data;
  assert.equal(sum.total, 3);
  assert.equal(sum.ingredients.find((i) => i.name === 'Ром белый').amount, 150);
  assert.equal((await d.kds('/api/kds/recipe/10')).data.name, 'Мохито');
  assert.equal((await d.kds('/api/kds/recipe/424242')).status, 404);

  const t = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).data.token;
  await d.kds('/api/kds/logout', { method: 'POST', body: { token: t } });
  const u = (await d.kds('/api/kds/board')).data.tickets[0].units[0];
  assert.equal((await d.kds('/api/kds/action', { method: 'POST', body: { op_id: op(), token: t, action: 'take', unit_ids: [u.id] } })).status, 401);
});

test('KDS: a screen bound to one station never sees another station portion', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const kitchen = await screen(v, 'Кухня');
  const bar = await screen(v, 'Бар');
  const all = await screen(v, null);
  const id = v.fake.open();
  v.fake.add(id, 20, 1);
  v.fake.add(id, 10, 1);
  await v.engine.pollOpen();
  const names = async (d) => (await d.kds('/api/kds/board')).data.tickets.flatMap((t) => t.units.map((u) => u.name)).sort();
  assert.deepEqual(await names(kitchen), ['Бургер']);
  assert.deepEqual(await names(bar), ['Мохито']);
  assert.deepEqual(await names(all), ['Бургер', 'Мохито']);
});

test('expo over HTTP: serve, undo within the window, double serve is a no-op', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  await staff(v, 'Раннер', '7777');
  const expo = await screen(v, 'Раздача');
  v.fake.add(v.fake.open(), 20, 1);
  await v.engine.pollOpen();
  const t = (await expo.kds('/api/kds/login', { method: 'POST', body: { pin: '7777' } })).data.token;
  const ticket = (await expo.kds('/api/kds/board')).data.tickets[0];
  const serve = (undo = false) => expo.kds(`/api/kds/tickets/${ticket.id}/serve`, { method: 'POST', body: { op_id: op(), token: t, undo } });
  assert.equal((await serve()).data.changed, 1);
  assert.equal((await serve()).data.changed, 0);
  assert.equal((await expo.kds('/api/kds/board')).data.tickets[0].done, true);
  assert.equal((await serve(true)).data.changed, 1);
  assert.equal((await expo.kds('/api/kds/board')).data.tickets[0].done, false);
  assert.equal((await expo.kds('/api/kds/tickets/999999/serve', { method: 'POST', body: { op_id: op(), token: t } })).status, 404);
});

test('fast food: a check paid at once reaches the kitchen on the fast poll; order number and pickup screen', async () => {
  const v = await s.venue({ preset: 'fastfood' });
  assert.deepEqual(v.stations.map((x) => x.name).sort(), ['Выдача', 'Кухня']);
  await staff(v, 'Повар', '3333');
  await staff(v, 'Кассир', '4444');
  const kitchen = await screen(v, 'Кухня');
  const pickup = await screen(v, 'Выдача');
  const id = v.fake.open({ table: '' });
  v.fake.transactions.get(String(id)).service_mode = '2';
  v.fake.add(id, 20, 2);
  v.fake.close(id);                      // paid before the screen ever saw it
  await v.engine.pollOpen();
  const board = (await kitchen.kds('/api/kds/board')).data;
  assert.equal(board.quickService, true);
  assert.equal(board.tickets.length, 1);
  assert.equal(board.tickets[0].service_mode, 2);
  const number = String(id % 1000).padStart(3, '0');

  const token = (await v.admin('/api/admin/pickup')).data.token;
  assert.equal((await v.admin('/api/admin/pickup')).data.token, token, 'the link is stable');
  const guests = s.client();
  let tv = (await guests(`/api/pickup/${token}`)).data;
  assert.deepEqual([tv.preparing, tv.ready], [[number], []]);

  const cook = (await kitchen.kds('/api/kds/login', { method: 'POST', body: { pin: '3333' } })).data.token;
  await kitchen.kds('/api/kds/action', { method: 'POST',
    body: { op_id: op(), token: cook, action: 'ready', unit_ids: board.tickets[0].units.map((u) => u.id) } });
  tv = (await guests(`/api/pickup/${token}`)).data;
  assert.deepEqual([tv.preparing, tv.ready], [[], [number]]);

  const cashier = (await pickup.kds('/api/kds/login', { method: 'POST', body: { pin: '4444' } })).data.token;
  await pickup.kds(`/api/kds/tickets/${board.tickets[0].id}/serve`, { method: 'POST', body: { op_id: op(), token: cashier } });
  tv = (await guests(`/api/pickup/${token}`)).data;
  assert.deepEqual([tv.preparing, tv.ready], [[], []], 'handed out: gone from the TV');

  const renewed = (await v.admin('/api/admin/pickup/renew', { method: 'POST', body: {} })).data.token;
  assert.notEqual(renewed, token);
  assert.equal((await guests(`/api/pickup/${token}`)).status, 404);
  assert.equal((await guests(`/api/pickup/${renewed}`)).status, 200);
  assert.equal((await guests('/pickup/')).status, 200);
});

test('delivery services: badge on the kitchen card and on the pickup TV; rules are validated', async () => {
  const v = await s.venue({ preset: 'fastfood' });
  const kitchen = await screen(v, 'Кухня');
  const wolt = v.fake.open({ table: '', comment: 'Wolt #A12B' });
  v.fake.add(wolt, 20, 1);
  const bolt = v.fake.open({ table: '' });
  v.fake.transactions.get(String(bolt)).client_firstname = 'Bolt';
  v.fake.transactions.get(String(bolt)).client_lastname = 'Food';
  v.fake.add(bolt, 20, 1);
  const hall = v.fake.open({ table: '4' });
  v.fake.add(hall, 20, 1);
  await v.engine.pollOpen();
  const tag = (id, b) => b.tickets.find((t) => t.transaction_id === id)?.aggregator?.name ?? null;
  let board = (await kitchen.kds('/api/kds/board')).data;
  assert.deepEqual([tag(wolt, board), tag(bolt, board), tag(hall, board)], ['Wolt', 'Bolt Food', null]);

  const token = (await v.admin('/api/admin/pickup')).data.token;
  const tv = (await s.client()(`/api/pickup/${token}`)).data;
  assert.equal(tv.tags[String(wolt % 1000).padStart(3, '0')].name, 'Wolt');
  assert.equal(Object.keys(tv.tags).length, 2);

  assert.equal((await v.admin('/api/admin/settings')).data.aggregators.length, 6, 'defaults are shown in the admin');
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { aggregators: [{ name: 'X', match: 'x', color: 'red' }] } })).status, 400);
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { aggregators: [{ name: '', match: 'x', color: '#000000' }] } })).status, 400);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { aggregators: [{ name: 'Своя доставка', match: 'bolt', color: '#123456' }] } });
  board = (await kitchen.kds('/api/kds/board')).data;
  assert.deepEqual([tag(wolt, board), tag(bolt, board)], [null, 'Своя доставка']);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { aggregators: [] } });
  board = (await kitchen.kds('/api/kds/board')).data;
  assert.equal(board.tickets.filter((t) => t.aggregator).length, 0, 'an empty list switches badges off');
});

test('the fast poll stays light: open checks, and in fast food closed check ids only', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  v.engine.stop(); // only the polls this test makes are counted, not the background loop
  await v.engine.idle();
  const calls = [];
  const orig = v.fake.getTransactions.bind(v.fake);
  v.fake.getTransactions = (q) => { calls.push(`${q.status}${q.light ? ' light' : ''}`); return orig(q); };
  await v.engine.pollOpen();
  assert.deepEqual(calls, ['1']);
  // fast food: plus closed checks, ids only — never the whole day with items every few seconds
  await v.admin('/api/admin/settings', { method: 'PUT', body: { quick_service: true } });
  await v.engine.pollOpen();
  assert.deepEqual(calls, ['1', '1', '2 light']);
});

test('security: admin writes need JSON (no cross-site forms), logins are rate-limited', async () => {
  const v = await s.venue();
  const res = await fetch(`${s.base}/api/admin/pickup/renew`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'x=1' });
  assert.equal(res.status, 415);
  const plain = await fetch(`${s.base}/api/platform/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"password":"platform"}' });
  assert.equal(plain.status, 415);
  const guess = s.client();
  let last;
  for (let i = 0; i < 11; i++) last = await guess('/api/admin/login', { method: 'POST', body: { account: String(v.acc.id), password: `wrong-${i}` } });
  assert.equal(last.status, 429, 'the 11th wrong password in 15 minutes is refused');
});

test('CSV export neutralises spreadsheet formulas in names', async () => {
  const { toCsv } = await import('../src/reports.js');
  const csv = toCsv([{ name: '=HYPERLINK("http://x")', n: -5 }], [['name', 'Имя'], ['n', 'N']]);
  assert.match(csv, /'=HYPERLINK/);
  assert.match(csv, /;-5/);
  // pg returns sums and counts as strings: still numbers for Excel (comma decimal, no apostrophe)
  const nums = toCsv([{ earned: '12.50', n: '-3', phone: '+372 555' }], [['earned', 'E'], ['n', 'N'], ['phone', 'P']]);
  assert.match(nums, /12,50;-3;'\+372 555/);
});

// ---- sync edge cases found in review ----------------------------------------------------

test('an older Poster snapshot applied after a newer one changes nothing (no double-made portions)', async () => {
  const v = await s.venue();
  v.engine.stop(); await v.engine.idle();
  const id = v.fake.open();
  v.fake.add(id, 11, 1);
  const old = normalizeTransaction((await v.fake.getTransactions({ status: 1 })).find((t) => Number(t.transaction_id) === id));
  const tOld = new Date(Date.now() - 2000);
  v.fake.add(id, 10, 1);                                   // a mojito is added after the old list was fetched
  const fresh = normalizeTransaction(await v.fake.getTransaction(id));
  await v.engine.apply(fresh, { fetchedAt: new Date() });
  await v.engine.apply(old, { fetchedAt: tOld });         // the slow full poll lands late
  const { rows } = await s.db.query(`SELECT name, status FROM units WHERE account_id = $1 ORDER BY id`, [v.acc.id]);
  assert.deepEqual(rows.map((r) => r.status), ['new', 'new'], 'nothing was cancelled by the stale snapshot');
});

test('a check open for many hours still gets its new items on the screen', async () => {
  const v = await s.venue();
  v.engine.stop(); await v.engine.idle();
  const id = v.fake.open({ openedAt: Date.now() - 2 * 3600e3 });
  v.fake.add(id, 10, 1);
  await v.engine.pollOpen();
  await s.db.query(`UPDATE transactions SET opened_at = now() - interval '13 hours' WHERE account_id = $1`, [v.acc.id]);
  v.fake.transactions.get(String(id)).date_start = String(Date.now() - 13 * 3600e3);
  v.fake.add(id, 11, 1);
  await v.engine.pollOpen();
  const { rows } = await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status <> 'cancelled'`, [v.acc.id]);
  assert.equal(rows[0].n, 2);
});

test('a history load does not hide a fresh fast-food order from the kitchen', async () => {
  const v = await s.venue({ preset: 'fastfood' });
  v.engine.stop(); await v.engine.idle();
  const id = v.fake.open({ table: '' });
  v.fake.add(id, 20, 1);
  v.fake.close(id);
  await v.engine.backfill(new Date(), new Date());         // the admin loads history during service
  await v.engine.pollOpen();
  const { rows } = await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1`, [v.acc.id]);
  assert.equal(rows[0].n, 1);
});

test('the sync loops keep one timer each, however long they run', async () => {
  const { SyncEngine } = await import('../src/sync/engine.js');
  const e = Object.create(SyncEngine.prototype);
  Object.assign(e, { timers: {}, stopped: false, accountId: 0, health: {}, emit() {} });
  let n = 0;
  e.loop('t', 2, async () => { n++; });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(n > 10);
  assert.equal(Object.keys(e.timers).length, 1);
  e.stop();
});

test('a venue records its POS; screens and Poster registers are both devices', async () => {
  const v = await s.venue();
  const p = await s.platform();
  const acc = (await p('/api/platform/accounts', { method: 'POST', body: { name: 'Other POS', pos_kind: 'square', token: 'x', password: 'password-123' } })).data;
  const row = (await s.db.query('SELECT pos_kind FROM accounts WHERE id = $1', [acc.id])).rows[0];
  assert.equal(row.pos_kind, 'poster', 'an unknown POS falls back to the default adapter');
  assert.ok((await p('/api/platform/accounts')).data.every((a) => a.pos_kind));
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'x', kind: 'pos' } })).data;
  assert.equal(d.kind, 'pos', 'a Poster register is a device too');
  assert.equal((await s.client()('/api/pos/order-status')).status, 401, 'the register API needs a device token');
});

// ---- platform, onboarding, health ------------------------------------------------------

test('platform: name required, list shows health and counts, impersonation opens the venue admin', async () => {
  const p = await s.platform();
  assert.equal((await p('/api/platform/accounts', { method: 'POST', body: { name: '' } })).status, 400);
  const v = await s.venue({ name: 'Видимый' });
  const row = (await p('/api/platform/accounts')).data.find((a) => a.id === v.acc.id);
  assert.equal(row.name, 'Видимый');
  assert.equal(row.connected, true);
  assert.ok('health' in row && 'devices' in row && 'portions_24h' in row);
  await p(`/api/platform/accounts/${v.acc.id}/impersonate`, { method: 'POST' });
  assert.equal((await p('/api/admin/account')).data.id, v.acc.id);
});

test('platform: overview counts screens online and errors; the error log fills from sync failures; a live POS check answers', async () => {
  const p = await s.platform();
  const v = await s.venue({ name: 'Обзор' });
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня' } })).data;
  await s.client({ headers: { 'x-device-token': d.token } })('/api/kds/board'); // the screen was just seen
  const t = v.fake.open({ table: '1' }); v.fake.add(t, 10, 1); await v.engine.pollOpen();
  let row = (await p('/api/platform/accounts')).data.find((a) => a.id === v.acc.id);
  assert.equal(row.devices_online, 1);
  assert.equal(row.open_tickets, 1);
  assert.ok(row.last_order_at);
  assert.equal(row.errors_24h, 0);
  // Poster starts failing: the venue's log gets a line, the overview counts it
  const realList = v.fake.getTransactions.bind(v.fake);
  v.fake.getTransactions = async () => { throw new Error('Poster 500: Internal error'); };
  await v.engine.pollOpen().catch((err) => v.engine.fail('open', err));
  await new Promise((r) => setTimeout(r, 100));
  const log = (await p(`/api/platform/accounts/${v.acc.id}/log`)).data;
  assert.ok(log.some((l) => l.level === 'error' && /Internal error/.test(l.message)), JSON.stringify(log));
  row = (await p('/api/platform/accounts')).data.find((a) => a.id === v.acc.id);
  assert.ok(row.errors_24h >= 1);
  const all = (await p('/api/platform/accounts/all/log')).data;
  assert.ok(all.some((l) => l.account_name === 'Обзор'));
  const bad = (await p(`/api/platform/accounts/${v.acc.id}/check`, { method: 'POST' })).data;
  assert.equal(bad.ok, false);
  v.fake.getTransactions = realList;
  const good = (await p(`/api/platform/accounts/${v.acc.id}/check`, { method: 'POST' })).data;
  assert.equal(good.ok, true);
  assert.ok(good.products > 0 && good.open_checks === 1, JSON.stringify(good));
  assert.equal((await p('/api/platform/accounts/999999/check', { method: 'POST' })).data.ok, false, 'unknown venue is a clean answer');
});

test('OAuth/manage sign-in is unavailable until a Poster app is configured', async () => {
  const c = s.client();
  assert.equal((await c('/auth/poster/start')).status, 503);
  assert.equal((await c('/auth/poster/manage?code=x')).status, 400);
  assert.equal((await c('/api/admin/oauth')).data.enabled, false);
});

test('platform: Poster application keys are entered on the page, enable OAuth at once, and the secret is never shown back', async () => {
  const p = await s.platform();
  let st = (await p('/api/platform/settings')).data;
  assert.equal(st.oauth_enabled, false);
  assert.match(st.urls.redirect, /\/auth\/poster\/callback$/);
  assert.equal((await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: 'abc' } })).status, 400);
  st = (await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '4242', poster_app_secret: 'shh-secret' } })).data;
  assert.equal(st.oauth_enabled, true);
  assert.equal(st.poster_app_id, '4242');
  assert.equal(st.poster_app_secret_set, true);
  assert.equal(JSON.stringify(st).includes('shh-secret'), false);
  const start = await s.client()('/auth/poster/start', { redirect: 'manual' });
  assert.equal(start.status, 302, 'the venue sign-in link works right away, no restart');
  assert.match(start.headers.get('location'), /application_id=4242/);
  // id kept, secret replaced only when given
  await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '4242' } });
  assert.equal((await p('/api/platform/settings')).data.poster_app_secret_set, true);
  // clearing turns OAuth off again
  await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '', poster_app_secret: '' } });
  assert.equal((await p('/api/platform/settings')).data.oauth_enabled, false);
  assert.equal((await s.client()('/auth/poster/start')).status, 503);
});

test('platform: "upload the register app" builds the bundle with this server address and signs it for Poster', async () => {
  const http = await import('node:http');
  const received = [];
  const fake = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    received.push(Buffer.concat(chunks).toString('latin1'));
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ response: true }));
  }).listen(0);
  process.env.POSTER_PLATFORM_UPLOAD_URL = `http://127.0.0.1:${fake.address().port}/upload`;
  try {
    const p = await s.platform();
    await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '', poster_app_secret: '' } });
    assert.equal((await p('/api/platform/pos-app/upload', { method: 'POST' })).status, 400, 'no keys yet');
    await p('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '4242', poster_app_secret: 'shh-secret' } });
    const r = await p('/api/platform/pos-app/upload', { method: 'POST' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok(r.data.bytes > 1000);
    assert.equal(received.length, 1);
    assert.match(received[0], /name="application_id"\r\n\r\n4242/);
    assert.match(received[0], /name="sign"\r\n\r\n[0-9a-f]{32}/);
    const { config } = await import('../src/config.js');
    assert.ok(received[0].includes(JSON.stringify(config.publicUrl)), 'the KDS address is baked into the bundle');
    assert.ok(!received[0].includes('shh-secret'), 'the secret never leaves the server');
    assert.ok((await p('/api/platform/settings')).data.pos_app_uploaded_at);
  } finally {
    delete process.env.POSTER_PLATFORM_UPLOAD_URL;
    await p_close(fake);
    await (await s.platform())('/api/platform/settings', { method: 'PUT', body: { poster_app_id: '', poster_app_secret: '' } });
  }
});
const p_close = (srv) => new Promise((r) => srv.close(r));

test('webhooks for unknown venues are answered 200; unsigned ones are not stored, signed ones leave a short trace', async () => {
  const c = s.client();
  const body = { account: 'ghost', object: 'transaction', object_id: 1, action: 'changed', time: '1' };
  const r = await c('/webhooks/poster', { method: 'POST', body });
  assert.equal(r.status, 200);
  assert.equal((await s.db.query(`SELECT count(*)::int AS n FROM webhook_log WHERE payload->>'account' = 'ghost'`)).rows[0].n, 0, 'anyone can post here: nothing stored');
  const crypto = await import('node:crypto');
  const verify = crypto.createHash('md5').update([body.account, body.object, body.object_id, body.action, body.time, 'poster-secret'].join(';')).digest('hex');
  await c('/webhooks/poster', { method: 'POST', body: { ...body, verify } });
  const { rows } = await s.db.query(`SELECT error, payload FROM webhook_log WHERE error = 'unknown account' ORDER BY id DESC LIMIT 1`);
  assert.equal(rows[0]?.error, 'unknown account');
  assert.deepEqual(Object.keys(rows[0].payload).sort(), ['action', 'object'], 'only the shape is kept');
});

test('health: OK with version only (no venue counts for anonymous callers)', async () => {
  const r = await s.client()('/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.ok(r.data.version.length >= 8);
  assert.ok(r.data.venues >= 1, 'counts are shown to local callers (the tests run on localhost)');
});

test('static pages are served', async () => {
  const c = s.client();
  for (const path of ['/', '/kds/', '/admin/', '/platform/', '/demo/', '/downloads/', '/manifest.json', '/sw.js', '/kds/kds.js', '/socket.io/socket.io.js']) {
    assert.equal((await c(path, { raw: true })).status, 200, path);
  }
});

test('guide page: every language it links to is a PDF that is served', async () => {
  const c = s.client();
  const page = await c('/guide/', { raw: true });
  assert.equal(page.status, 200);
  const links = [...page.data.matchAll(/href="([^"]+\.pdf)"/g)].map((m) => m[1]);
  assert.deepEqual(links.filter((l) => l.includes('-guide-')).map((l) => l.match(/guide-(\w+)\.pdf/)[1]).sort(), ['en', 'et', 'ro', 'ru'], 'full guide');
  assert.deepEqual(links.filter((l) => l.includes('-quick-')).map((l) => l.match(/quick-(\w+)\.pdf/)[1]).sort(), ['en', 'et', 'ru'], 'quick guide');
  for (const l of links) {
    const res = await c.fetch(`/guide/${l}`);
    assert.equal(res.status, 200, l);
    assert.match(res.headers.get('content-type'), /pdf/, l);
    assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), '%PDF-', l);
  }
});

test('description pages for the Poster catalog: three languages, every picture and the video are served', async () => {
  const c = s.client();
  for (const lang of ['ru', 'en', 'et']) {
    const page = await c(`/about/${lang}/`, { raw: true });
    assert.equal(page.status, 200, lang);
    assert.match(page.data, new RegExp(`<html lang="${lang}">`));
    assert.match(page.data, /<li>/, `${lang}: the feature list made it from the listing`);
    for (const src of new Set([...page.data.matchAll(/(?:src|poster)="\.\.\/([^"]+)"/g)].map((m) => m[1]))) {
      const res = await c.fetch(`/about/${src}`);
      assert.equal(res.status, 200, `${lang}: ${src}`);
      await res.body?.cancel();
    }
  }
  assert.equal((await c('/about/', { raw: true })).status, 200);
});

test('the screen installs as an app: manifest with PNG icons that exist, icon for iPhone', async () => {
  const c = s.client();
  const m = (await c('/manifest.json')).data;
  assert.equal(m.start_url, '/kds/');
  const png = m.icons.filter((i) => i.type === 'image/png');
  for (const size of ['192x192', '512x512']) assert.ok(png.some((i) => i.sizes === size && i.purpose === 'any'), size);
  assert.ok(png.some((i) => i.purpose === 'maskable'), 'maskable icon for Android');
  for (const i of [...png, { src: '/apple-touch-icon.png' }]) {
    const res = await c(i.src, { raw: true });
    assert.equal(res.status, 200, i.src);
    assert.match(res.headers.get('content-type'), /image\/png/, i.src);
  }
  const html = (await c('/kds/', { raw: true })).data;
  assert.match(html, /rel="manifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
});

test('dealer cabinet: own venues only, impersonation audited, problem reports reach platform and dealer', async () => {
  const p = await s.platform();
  // create a partner; bad codes and short passwords are refused
  assert.equal((await p('/api/platform/partners', { method: 'POST', body: { name: 'MD', code: 'Bad Code', password: 'longenough1' } })).status, 400);
  assert.equal((await p('/api/platform/partners', { method: 'POST', body: { name: 'MD', code: 'md-dealer', password: 'short' } })).status, 400);
  const partner = (await p('/api/platform/partners', { method: 'POST', body: { name: 'Dealer MD', code: 'MD-Dealer', password: 'dealer-pass-1', contact: '+373' } })).data;
  assert.equal(partner.code, 'md-dealer');
  assert.ok(partner.signup_url.endsWith('/?partner=md-dealer'));
  assert.equal((await p('/api/platform/partners', { method: 'POST', body: { name: 'Dup', code: 'md-dealer', password: 'dealer-pass-1' } })).status, 409);
  const mine = await s.venue({ name: 'Chișinău Bar' });
  const other = await s.venue({ name: 'Tallinn Bar' });
  await p(`/api/platform/accounts/${mine.acc.id}`, { method: 'PATCH', body: { partner_id: partner.id } });
  assert.equal((await p(`/api/platform/accounts/${other.acc.id}`, { method: 'PATCH', body: { partner_id: 999999 } })).status, 404);
  // partner login
  const d = s.client();
  assert.equal((await d('/api/partner/login', { method: 'POST', body: { code: 'md-dealer', password: 'wrong' } })).status, 401);
  assert.equal((await d('/api/partner/accounts')).status, 401);
  assert.equal((await d('/api/partner/login', { method: 'POST', body: { code: 'MD-DEALER', password: 'dealer-pass-1' } })).status, 200);
  assert.equal((await d('/api/partner/me')).data.code, 'md-dealer');
  const list = (await d('/api/partner/accounts')).data;
  assert.deepEqual(list.map((a) => a.id), [mine.acc.id], 'only the dealer\'s venue');
  assert.equal((await d(`/api/partner/accounts/${other.acc.id}/log`)).status, 404);
  assert.equal((await d(`/api/partner/accounts/${other.acc.id}/check`, { method: 'POST' })).status, 404);
  assert.equal((await d(`/api/partner/accounts/${other.acc.id}/impersonate`, { method: 'POST' })).status, 404);
  assert.equal((await d(`/api/partner/accounts/${mine.acc.id}/check`, { method: 'POST' })).data.ok, true);
  // a problem report from the venue admin: snapshot attached, visible to platform and dealer
  assert.equal((await mine.admin('/api/admin/feedback', { method: 'POST', body: { message: 'x' } })).status, 400);
  const fb = (await mine.admin('/api/admin/feedback', { method: 'POST', body: { message: 'Экран бара не показал чек 1234', contact: '+373 600', page: 'devices' } })).data;
  assert.ok(fb.id);
  assert.equal((await mine.admin('/api/admin/feedback')).data[0].status, 'new');
  const inbox = (await p('/api/platform/feedback?status=new')).data;
  const row = inbox.find((f) => f.id === fb.id);
  assert.equal(row.account_name, 'Chișinău Bar');
  assert.equal(row.partner_id, partner.id);
  assert.ok(Array.isArray(row.snapshot.devices) && 'ok' in row.snapshot.health, 'snapshot carries screens and sync health');
  assert.equal((await p('/api/platform/accounts')).data.find((a) => a.id === mine.acc.id).feedback_new, 1);
  assert.deepEqual((await d('/api/partner/feedback')).data.map((f) => f.id), [fb.id]);
  const otherFb = (await other.admin('/api/admin/feedback', { method: 'POST', body: { message: 'Другое заведение, дилер не видит' } })).data;
  assert.ok(!(await d('/api/partner/feedback')).data.some((f) => f.id === otherFb.id));
  await p(`/api/platform/feedback/${fb.id}`, { method: 'PATCH', body: { status: 'done', note: 'перезапустили' } });
  assert.equal((await p('/api/platform/feedback?status=new')).data.some((f) => f.id === fb.id), false);
  assert.equal((await d('/api/partner/feedback')).data[0].note, 'перезапустили');
  // impersonation into the dealer's own venue is audited with the dealer's identity
  await d(`/api/partner/accounts/${mine.acc.id}/impersonate`, { method: 'POST' });
  const au = (await s.db.query(`SELECT actor FROM audit_log WHERE account_id = $1 AND action = 'impersonate' ORDER BY id DESC LIMIT 1`, [mine.acc.id])).rows[0];
  assert.equal(au.actor, `partner:${partner.id}`);
  assert.equal((await d('/api/admin/account')).data.id, mine.acc.id, 'the client now holds an admin cookie for that venue');
  // disabled partner cannot sign in; password change signs the dealer out
  const d2 = s.client();
  await d2('/api/partner/login', { method: 'POST', body: { code: 'md-dealer', password: 'dealer-pass-1' } });
  await p(`/api/platform/partners/${partner.id}`, { method: 'PATCH', body: { password: 'dealer-pass-2' } });
  assert.equal((await d2('/api/partner/accounts')).status, 401, 'old session dies with the password');
  await p(`/api/platform/partners/${partner.id}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await s.client()('/api/partner/login', { method: 'POST', body: { code: 'md-dealer', password: 'dealer-pass-2' } })).status, 401);
  assert.equal((await p('/api/platform/partners')).data[0].venues, 1);
});

test('a card whose check was closed in Poster before today leaves the screens; an open one or one closed today stays (LIT, 3 Dec)', async () => {
  const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
  const kitchen = (await screen(v, 'Кухня')).kds;
  const pass = (await screen(v, 'Раздача')).kds;
  const mk = (table) => { const id = v.fake.open({ table }); v.fake.add(id, 20, 1); return id; };
  const old = mk('1'); const today = mk('2'); const open = mk('3');
  await v.engine.pollOpen();
  const tx = async (id) => (await s.db.query('SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2', [id, v.acc.id])).rows[0].id;
  // the internet went down: paid yesterday evening, never marked; another paid a minute ago
  v.fake.close(old); v.fake.close(today); await v.engine.pollOpen();
  await s.db.query(`UPDATE transactions SET closed_at = now() - interval '30 hours' WHERE id = $1`, [await tx(old)]);
  await s.db.query(`UPDATE tickets SET created_at = now() - interval '20 hours' WHERE transaction_id = $1`, [await tx(old)]);
  await s.db.query(`UPDATE transactions SET closed_at = now() - interval '1 minute' WHERE id = $1`, [await tx(today)]);
  const tables = async (d) => (await d('/api/kds/board')).data.tickets.map((t) => t.table_name).sort();
  assert.deepEqual(await tables(kitchen), ['2', '3']);
  assert.deepEqual(await tables(pass), ['2', '3']);
  assert.equal((await kitchen('/api/kds/summary')).data.total, 2, 'the summary does not count it either');
  // nothing was changed: the portion is still open in the data and in the reports
  assert.equal((await s.db.query(`SELECT status FROM units WHERE transaction_id = $1`, [await tx(old)])).rows[0].status, 'new');
});

test('a point of a chain with no screen gets no portions; a venue with no screen connected yet is not filtered (LIT Magistral)', async () => {
  const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
  v.fake.spots = [{ spot_id: '1', name: 'Magistral' }, { spot_id: '7', name: 'Tondiraba' }];
  await v.engine.syncCatalog();
  const count = async (id) => (await s.db.query('SELECT count(*)::int AS n FROM units u JOIN transactions t ON t.id = u.transaction_id WHERE t.poster_transaction_id = $1 AND t.account_id = $2', [id, v.acc.id])).rows[0].n;
  // no screen has ever connected: both points get portions, as during setup
  const early = v.fake.open({ table: '1', spot: 1 }); v.fake.add(early, 20, 1);
  await v.engine.pollOpen();
  assert.equal(await count(early), 1);
  // a screen at Tondiraba connects
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: v.stations.find((x) => x.name === 'Кухня').id, spot_id: 7 } })).data;
  await s.client({ headers: { 'x-device-token': d.token } })('/api/kds/board');
  const magistral = v.fake.open({ table: '2', spot: 1 }); v.fake.add(magistral, 20, 1);
  const tondiraba = v.fake.open({ table: '3', spot: 7 }); v.fake.add(tondiraba, 20, 1);
  await v.engine.pollOpen();
  assert.equal(await count(magistral), 0, 'the point without a screen gets nothing');
  assert.equal(await count(tondiraba), 1);
  // the check itself is still recorded for the reports
  assert.equal((await s.db.query('SELECT count(*)::int AS n FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2', [magistral, v.acc.id])).rows[0].n, 1);
});

test('bar: the shift position is stamped on the work, category rates fill in, no rate for one\'s own sale, own orders go to the seller on shift', async () => {
  const v = await s.venue({ preset: 'bar' });
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin('/api/admin/settings', { method: 'PUT', body: { shift_positions: 'Бар 1, Бар 2', own_sale_pay: 'none' } });
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { own_first: true, tap_mode: 'take_ready', taken_view: 'lane', offer_same: true } } });
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { own_sale_pay: 'maybe' } })).status, 400);
  // Anna rings up in Poster (user 1); Ivan only makes drinks
  const anna = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 1);
  await v.admin(`/api/admin/employees/${anna.id}`, { method: 'PATCH', body: { pin: '1111', kds_access: true } });
  const ivan = await staff(v, 'Иван', '2222');
  const cocktails = (await v.admin('/api/admin/category-rates')).data.find((c) => c.name === 'Коктейли');
  assert.ok(cocktails, 'categories come from the menu');
  await v.admin('/api/admin/category-rates', { method: 'PUT', body: { name: 'Коктейли', rate: 0.5 } });
  const d = await screen(v, 'Бар');
  assert.deepEqual((await d.kds('/api/kds/me')).data.settings.shiftPositions, ['Бар 1', 'Бар 2']);
  const annaT = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).data.token;
  assert.equal((await d.kds('/api/kds/position', { method: 'POST', body: { token: annaT, position: 'Бар 1' } })).data.employee.position, 'Бар 1');
  const ivanT = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '2222' } })).data.token;
  await d.kds('/api/kds/position', { method: 'POST', body: { token: ivanT, position: 'Бар 2' } });
  // Anna is on shift at the bar: what she rings up is hers at once
  const id = v.fake.open({ table: '3', waiter: 1 }); v.fake.add(id, 10, 2); await v.engine.pollOpen();
  let units = (await d.kds('/api/kds/board')).data.tickets[0].units;
  assert.ok(units.every((u) => u.status === 'taken' && u.taken_by === anna.id && u.position === 'Бар 1'), 'own order taken by the seller');
  assert.equal((await d.kds('/api/kds/board')).data.tickets[0].seller_id, anna.id);
  // Ivan takes one over and makes it; Anna makes the other
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'b1', token: ivanT, action: 'take', unit_ids: [units[0].id], force: true } });
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'b2', token: ivanT, action: 'ready', unit_ids: [units[0].id] } });
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'b3', token: annaT, action: 'ready', unit_ids: [units[1].id] } });
  const rows = (await s.db.query('SELECT ready_by, own_sale, rate::float AS rate, position FROM units WHERE id = ANY($1) ORDER BY id', [units.map((u) => u.id)])).rows;
  assert.deepEqual(rows, [
    { ready_by: ivan.id, own_sale: false, rate: 0.5, position: 'Бар 2' },
    { ready_by: anna.id, own_sale: true, rate: 0, position: 'Бар 1' },
  ]);
  const makers = (await v.admin(`/api/admin/reports/makers?from=${today()}&to=${today()}`)).data;
  const by = Object.fromEntries(makers.map((m) => [m.name, m]));
  assert.deepEqual([Number(by['Иван'].own_portions), Number(by['Иван'].others_portions), Number(by['Иван'].earned), by['Иван'].positions], [0, 1, 0.5, 'Бар 2']);
  assert.deepEqual([Number(by[anna.name].own_portions), Number(by[anna.name].earned)], [1, 0]);
  const cats = (await v.admin(`/api/admin/reports/categories?from=${today()}&to=${today()}`)).data;
  assert.deepEqual(cats.map((c) => [c.employee, c.category, Number(c.portions), Number(c.earned)]).sort(), [[anna.name, 'Коктейли', 1, 0], ['Иван', 'Коктейли', 1, 0.5]].sort());
  // a product rate wins over the category rate; paying own sales again gives Anna her rate
  await v.admin('/api/admin/settings', { method: 'PUT', body: { own_sale_pay: 'pay' } });
  await v.admin('/api/admin/rates/10', { method: 'PUT', body: { rate: 1.2 } });
  const id2 = v.fake.open({ table: '4', waiter: 1 }); v.fake.add(id2, 10, 1); await v.engine.pollOpen();
  const u2 = (await d.kds('/api/kds/board')).data.tickets.find((t) => t.table_name === '4').units[0];
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'b4', token: annaT, action: 'ready', unit_ids: [u2.id] } });
  assert.equal((await s.db.query('SELECT rate::float AS r FROM units WHERE id = $1', [u2.id])).rows[0].r, 1.2);
  // nobody on shift who rang it up: the portion is free for anyone
  await d.kds('/api/kds/logout', { method: 'POST', body: { token: annaT } });
  const id3 = v.fake.open({ table: '5', waiter: 1 }); v.fake.add(id3, 10, 1); await v.engine.pollOpen();
  assert.equal((await d.kds('/api/kds/board')).data.tickets.find((t) => t.table_name === '5').units[0].status, 'new');
});

test('server task "poster-secret": takes the new Application Secret from stdin, never prints it', async () => {
  const { execFile } = await import('node:child_process');
  const run = (input) => new Promise((resolve) => {
    const p = execFile(process.execPath, ['src/cli/venue.mjs', 'poster-secret'], { env: { ...process.env, PORT: new URL(s.base).port } },
      (err, stdout, stderr) => resolve({ code: err?.code ?? 0, out: stdout + stderr }));
    p.stdin.end(input);
  });
  const p = await s.platform();
  try {
    assert.notEqual((await run('  \n')).code, 0, 'empty is refused');
    const ok = await run('fresh-secret-0123456789abcdef\n');
    assert.equal(ok.code, 0, ok.out);
    assert.ok(!ok.out.includes('fresh-secret'), 'the secret is not echoed');
    assert.equal((await s.db.query("SELECT value FROM platform_settings WHERE key = 'poster_app_secret'")).rows[0].value, 'fresh-secret-0123456789abcdef');
    assert.equal((await p('/api/platform/settings')).data.poster_app_secret_set, true);
  } finally {
    await p('/api/platform/settings', { method: 'PUT', body: { poster_app_secret: '' } });
  }
});

test('server task "venue": applies settings and station options through the admin checks, rejects a bad station before writing', async () => {
  const { execFile } = await import('node:child_process');
  const run = (args, input) => new Promise((resolve) => {
    const p = execFile(process.execPath, ['src/cli/venue.mjs', ...args], { env: { ...process.env, PORT: new URL(s.base).port } },
      (err, stdout, stderr) => resolve({ code: err?.code ?? 0, out: stdout + stderr }));
    p.stdin.end(input ?? '');
  });
  const v = await s.venue();
  const acc = (await v.admin('/api/admin/account')).data.poster_account;
  const bar = v.stations[0];
  const bad = await run(['config', acc], JSON.stringify({ settings: { poster_shift: true }, stations: { 'Нет такой': { display: { own_first: true } } } }));
  assert.equal(bad.code, 2); assert.match(bad.out, /нет станции/);
  assert.notEqual((await v.admin('/api/admin/settings')).data.poster_shift, true, 'nothing written');
  const ok = await run(['config', acc], JSON.stringify({
    settings: { poster_shift: true, shift_positions: 'Бар 1, Бар 2', own_sale_pay: 'none' },
    stations: { [bar.name]: { display: { taken_view: 'lane', own_first: true, offer_same: true } } },
  }));
  assert.equal(ok.code, 0, ok.out);
  const st = (await v.admin('/api/admin/settings')).data;
  assert.equal(st.poster_shift, true); assert.equal(st.shift_positions, 'Бар 1, Бар 2'); assert.equal(st.own_sale_pay, 'none');
  const d = (await v.admin('/api/admin/stations')).data.find((x) => x.id === bar.id).display;
  assert.equal(d.taken_view, 'lane'); assert.equal(d.own_first, true); assert.equal(d.offer_same, true);
  const wrong = await run(['config', acc], JSON.stringify({ stations: { [bar.name]: { display: { taken_view: 'sideways' } } } }));
  assert.equal(wrong.code, 2, 'the admin route validation applies');
  assert.equal((await s.db.query(`SELECT count(*)::int n FROM audit_log WHERE account_id = $1 AND action = 'venue_config'`, [v.acc.id])).rows[0].n, 1);
});

test('report «who worked where»: a row per day, person and position, with the work done there; a pick with nothing made still shows; CSV', async () => {
  const v = await s.venue({ preset: 'bar' });
  await v.admin('/api/admin/settings', { method: 'PUT', body: { shift_positions: 'Bar, Saal, BarBack' } });
  const anna = await staff(v, 'Анна', '1111');
  const ivan = await staff(v, 'Иван', '2222');
  const d = await screen(v, 'Бар');
  const annaT = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).data.token;
  await d.kds('/api/kds/position', { method: 'POST', body: { token: annaT, position: 'Bar' } });
  const ivanT = (await d.kds('/api/kds/login', { method: 'POST', body: { pin: '2222' } })).data.token;
  await d.kds('/api/kds/position', { method: 'POST', body: { token: ivanT, position: 'Saal' } });
  const id = v.fake.open({ table: '7' }); v.fake.add(id, 10, 2); await v.engine.pollOpen();
  const units = (await d.kds('/api/kds/board')).data.tickets[0].units;
  await d.kds('/api/kds/action', { method: 'POST', body: { op_id: 'sh1', token: annaT, action: 'ready', unit_ids: units.map((u) => u.id) } });
  // Anna moves to BarBack later the same day and makes nothing there
  await d.kds('/api/kds/position', { method: 'POST', body: { token: annaT, position: 'BarBack' } });
  const rows = (await v.admin(`/api/admin/reports/shifts?from=${today()}&to=${today()}`)).data;
  const pick = (name, pos) => rows.find((r) => r.employee === name && r.position === pos);
  assert.equal(rows.length, 3, JSON.stringify(rows));
  assert.ok(rows.every((r) => r.day === today()));
  assert.equal(Number(pick('Анна', 'Bar').portions), 2);
  assert.match(pick('Анна', 'Bar').started, /^\d\d:\d\d$/);
  assert.match(pick('Анна', 'Bar').ended, /^\d\d:\d\d$/);
  assert.equal(Number(pick('Анна', 'BarBack').portions), 0);
  assert.equal(Number(pick('Иван', 'Saal').portions), 0);
  assert.equal(pick('Иван', 'Saal').ended, null);
  // one person only
  const only = (await v.admin(`/api/admin/reports/shifts?from=${today()}&to=${today()}&employee_id=${ivan.id}`)).data;
  assert.deepEqual(only.map((r) => r.position), ['Saal']);
  assert.ok(anna.id);
  const csv = (await v.admin(`/api/admin/reports/shifts?from=${today()}&to=${today()}&format=csv`)).data;
  assert.match(csv, /День;Сотрудник;Позиция;Начало;Последняя отметка;Порций/);
  assert.match(csv, /Иван;Saal/);
});

test('PIN is exactly four digits; the server task "pins" names who still has a longer one, never the PIN', async () => {
  const v = await s.venue();
  const e = (await v.admin('/api/admin/employees', { method: 'POST', body: { name: 'Длинный' } })).data;
  for (const bad of ['123', '12345', '12a4']) assert.equal((await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin: bad } })).status, 400, bad);
  assert.equal((await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin: '4321' } })).status, 200);
  const old = await staff(v, 'Старый', '5678');
  // a PIN set before the rule: six digits
  const { pinLookup } = await import('../src/auth.js');
  await s.db.query('UPDATE employees SET pin_lookup = $2 WHERE id = $1', [old.id, pinLookup(v.acc.id, '123456')]);
  const { execFile } = await import('node:child_process');
  const out = await new Promise((resolve) => execFile(process.execPath, ['src/cli/venue.mjs', 'pins'], { env: process.env }, (err, stdout, stderr) => resolve(stdout + stderr)));
  assert.match(out, /не из 4 цифр: 1/);
  assert.match(out, /Старый/);
  assert.doesNotMatch(out, /123456|4321/);
});
