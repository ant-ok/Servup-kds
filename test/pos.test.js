// The Poster register app and its server side: pairing by code, order status,
// instant events, CORS and frame headers, and the bundle itself running in a
// browser against a fake Poster terminal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { startServer, pollUntil } from './server-helper.js';
import { buildBundle } from '../pos-app/build.mjs';
import { uploadForm, uploadBundle } from '../pos-app/upload.mjs';
import { cookieAttrs } from '../src/auth.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); await s.db.pool.end(); });

const posDevice = async (v, body = {}) => (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Касса', kind: 'pos', ...body } })).data;
const pair = (code, extra = {}) => s.client()('/api/pair', { method: 'POST', body: { code, ...extra } });
const as = (token) => s.client({ headers: { 'x-device-token': token } });

// ---- pairing ----------------------------------------------------------------------

test('pairing: a code connects once, returns a working token, stores the register number', async () => {
  const v = await s.venue();
  const d = await posDevice(v);
  assert.match(d.pair_code, /^\d{6}$/);
  const r = await pair(d.pair_code, { tablet: 3 });
  assert.equal(r.status, 200);
  assert.equal(r.data.device.kind, 'pos');
  assert.equal((await as(r.data.token)('/api/kds/me')).status, 200);
  assert.equal((await pair(d.pair_code)).status, 404, 'a code works once');
  const row = (await v.admin('/api/admin/devices')).data.find((x) => x.id === d.id);
  assert.equal(row.poster_tablet_id, 3);
  assert.equal(row.kind, 'pos');
});

test('pairing: expired code refused; a new code disconnects the old tablet', async () => {
  const v = await s.venue();
  const d = await posDevice(v);
  await s.db.query(`UPDATE devices SET pair_exp = now() - interval '1 minute' WHERE id = $1`, [d.id]);
  assert.equal((await pair(d.pair_code)).status, 404);

  const fresh = (await v.admin(`/api/admin/devices/${d.id}/code`, { method: 'POST', body: {} })).data.pair_code;
  const first = (await pair(fresh)).data.token;
  const again = (await v.admin(`/api/admin/devices/${d.id}/code`, { method: 'POST', body: {} })).data.pair_code;
  const second = (await pair(again)).data.token;
  assert.equal((await as(first)('/api/kds/me')).status, 401, 'the replaced tablet lost access');
  assert.equal((await as(second)('/api/kds/me')).status, 200);
  assert.equal((await v.admin('/api/admin/devices/999999/code', { method: 'POST', body: {} })).status, 404);
});

test('pairing: code for a disabled venue does not work; guessing is rate-limited', async () => {
  const v = await s.venue();
  const d = await posDevice(v);
  const p = await s.platform();
  await p(`/api/platform/accounts/${v.acc.id}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await pair(d.pair_code)).status, 404);
  await p(`/api/platform/accounts/${v.acc.id}`, { method: 'PATCH', body: { active: true } });

  const c = s.client({ headers: { 'x-forwarded-for': '203.0.113.7' } });
  let last;
  for (let i = 0; i < 11; i++) last = await c('/api/pair', { method: 'POST', body: { code: String(100000 + i) } });
  assert.equal(last.status, 429);
});

test('a screen can be paired by code too', async () => {
  const v = await s.venue();
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Экран бара' } })).data;
  assert.ok(d.token && d.pair_code, 'both a link and a code');
  const r = await pair(d.pair_code);
  assert.equal(r.data.device.kind, 'screen');
  assert.equal((await as(d.token)('/api/kds/me')).status, 401, 'pairing by code replaces the link token');
});

// ---- order status and events -------------------------------------------------------------

async function pairedRegister(v, extra = {}) {
  const d = await posDevice(v);
  return as((await pair(d.pair_code, { tablet: 1, ...extra })).data.token);
}

test('a chain: the register remembers its spot and finds "table 5" only in that spot', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  v.fake.spots = [{ spot_id: '1', name: 'Центр' }, { spot_id: '2', name: 'Порт' }];
  await v.engine.syncCatalog();
  const port = await pairedRegister(v, { spot: 2 });
  const dev = (await v.admin('/api/admin/devices')).data.find((x) => x.kind === 'pos');
  assert.equal(dev.spot_id, 2, 'the spot came with the pairing');
  const centre = v.fake.open({ table: '5', spot: 1, tablet: 1 }); v.fake.add(centre, 10, 1);
  await v.engine.pollOpen();
  assert.equal((await port('/api/pos/order-status?ids=local-1&table=5&tablet=1')).data.found, false, 'the other venue\'s table 5 is invisible');
  assert.equal((await port(`/api/pos/order-status?ids=${centre}`)).data.found, false, 'even by id');
  const own = v.fake.open({ table: '5', spot: 2, tablet: 1 }); v.fake.add(own, 10, 1);
  await v.engine.pollOpen();
  assert.equal((await port('/api/pos/order-status?ids=local-1&table=5&tablet=1')).data.check.id, own);
});

test('order status: by check id, by table as a fallback, not found', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const pos = await pairedRegister(v);
  const id = v.fake.open({ table: '14', tablet: 1 });
  v.fake.add(id, 20, 2);
  v.fake.add(id, 10, 1);
  await v.engine.pollOpen();

  const byId = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.equal(byId.found, true);
  assert.equal(byId.check.table, '14');
  assert.equal(byId.total, 3);
  assert.equal(byId.ready, 0);
  assert.deepEqual(byId.stations.map((x) => [x.name, x.total, x.waiting]), [['Кухня', 2, 2], ['Бар', 1, 1]]);

  const byTable = (await pos('/api/pos/order-status?ids=local-77&table=14&tablet=1')).data;
  assert.equal(byTable.check.id, id, 'local ids that mean nothing to the server fall back to the table');
  assert.equal((await pos('/api/pos/order-status?ids=424242')).data.found, false);
  assert.equal((await pos('/api/pos/order-status')).data.found, false);
});

test('order status follows the kitchen: taken, ready, served', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const pos = await pairedRegister(v);
  const e = (await v.admin('/api/admin/employees', { method: 'POST', body: { name: 'Повар' } })).data;
  await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin: '3131' } });
  const screen = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'k' } })).data.token);
  const id = v.fake.open({ table: '2' });
  v.fake.add(id, 20, 1);
  await v.engine.pollOpen();
  const t = (await screen('/api/kds/login', { method: 'POST', body: { pin: '3131' } })).data.token;
  const board = (await screen('/api/kds/board')).data.tickets[0];
  await screen('/api/kds/action', { method: 'POST', body: { op_id: 'p1', token: t, action: 'take', unit_ids: [board.units[0].id] } });
  let st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.deepEqual([st.units[0].status, st.units[0].takenBy], ['taken', 'Повар']);
  await screen('/api/kds/action', { method: 'POST', body: { op_id: 'p2', token: t, action: 'ready', unit_ids: [board.units[0].id] } });
  st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.equal(st.allReady, true);
  await screen(`/api/kds/tickets/${board.id}/serve`, { method: 'POST', body: { op_id: 'p3', token: t } });
  st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.deepEqual([st.served, st.servedBy], [true, 'Повар']);
});

test('event from the register: the check is fetched right away', async () => {
  const v = await s.venue();
  const pos = await pairedRegister(v);
  const id = v.fake.open();
  v.fake.add(id, 13, 2);
  v.fake.close(id);
  const r = await pos('/api/pos/event', { method: 'POST', body: { type: 'closed', ids: [id, 'local-1'] } });
  assert.deepEqual(r.data, { ok: true, queued: 1 });
  await pollUntil(async () => (await s.db.query(
    'SELECT count(*)::int AS n FROM units u JOIN transactions t ON t.id = u.transaction_id WHERE t.account_id = $1 AND t.poster_transaction_id = $2',
    [v.acc.id, id])).rows[0].n === 2);
  assert.equal((await pos('/api/pos/event', { method: 'POST', body: { type: 'closed' } })).data.queued, 0, 'no ids: a poll instead');
  // an open order changed on the register: only its local millisecond id is known yet → the open checks are re-read
  const id2 = v.fake.open({ table: '7' }); v.fake.add(id2, 13, 1);
  assert.equal((await pos('/api/pos/event', { method: 'POST', body: { type: 'changed', ids: [1764600000000], table: '7' } })).data.queued, 0, 'a local id is not fetched by id');
  await pollUntil(async () => (await s.db.query(
    'SELECT count(*)::int AS n FROM units u JOIN transactions t ON t.id = u.transaction_id WHERE t.account_id = $1 AND t.poster_transaction_id = $2',
    [v.acc.id, id2])).rows[0].n === 1);
});

test('screens from the register: switches per workshop move workshops between tablets, mirror on equal sets', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const pos = await pairedRegister(v);
  await v.engine.syncCatalog();
  const mk = async (name) => (await v.admin('/api/admin/devices', { method: 'POST', body: { name } })).data;
  const t1 = await mk('Планшет 1');
  const t2 = await mk('Планшет 2');
  const wsOf = (list, id) => list.find((d) => d.id === id).workshops.filter((w) => w.on).map((w) => w.name).sort();
  let list = (await pos('/api/pos/screens')).data.screens;
  assert.deepEqual(list.map((d) => d.name), ['Планшет 1', 'Планшет 2']);
  assert.deepEqual(wsOf(list, t1.id), ['Бар', 'Кухня'], 'a tablet without a station shows everything');
  assert.equal(list[0].online, false);
  // 1: Бар only; 2: Кухня only
  const bar = list[0].workshops.find((w) => w.name === 'Бар').id;
  const kitchen = list[0].workshops.find((w) => w.name === 'Кухня').id;
  list = (await pos(`/api/pos/screens/${t1.id}/workshops`, { method: 'PUT', body: { workshop_ids: [bar] } })).data.screens;
  list = (await pos(`/api/pos/screens/${t2.id}/workshops`, { method: 'PUT', body: { workshop_ids: [kitchen] } })).data.screens;
  assert.deepEqual([wsOf(list, t1.id), wsOf(list, t2.id)], [['Бар'], ['Кухня']]);
  // the routing really changed: a bar drink lands on tablet 1 only
  const id = v.fake.open(); v.fake.add(id, 10, 1); await v.engine.pollOpen();
  const boardOf = async (d) => (await as(d.token)('/api/kds/board')).data.tickets;
  assert.equal((await boardOf(t1)).length, 1); assert.equal((await boardOf(t2)).length, 0);
  // 2 takes Бар as well: it leaves 1, which now shows nothing (not "everything else")
  list = (await pos(`/api/pos/screens/${t2.id}/workshops`, { method: 'PUT', body: { workshop_ids: [bar, kitchen] } })).data.screens;
  assert.deepEqual([wsOf(list, t1.id), wsOf(list, t2.id)], [[], ['Бар', 'Кухня']]);
  const st1 = (await s.db.query('SELECT workshop_ids FROM stations WHERE id = (SELECT station_id FROM devices WHERE id = $1)', [t1.id])).rows[0];
  assert.deepEqual(st1.workshop_ids, [-1], 'an emptied station claims nothing');
  // identical switches: both tablets share one station and mirror each other
  list = (await pos(`/api/pos/screens/${t1.id}/workshops`, { method: 'PUT', body: { workshop_ids: [kitchen, bar] } })).data.screens;
  assert.deepEqual([wsOf(list, t1.id), wsOf(list, t2.id)], [['Бар', 'Кухня'], ['Бар', 'Кухня']]);
  const sts = (await s.db.query('SELECT station_id FROM devices WHERE id = ANY($1)', [[t1.id, t2.id]])).rows.map((r) => r.station_id);
  assert.equal(sts[0], sts[1]);
  // bad input, foreign screen
  assert.equal((await pos(`/api/pos/screens/${t1.id}/workshops`, { method: 'PUT', body: { workshop_ids: 'x' } })).status, 400);
  const other = await s.venue();
  const otherPos = await pairedRegister(other);
  assert.equal((await otherPos(`/api/pos/screens/${t1.id}/workshops`, { method: 'PUT', body: { workshop_ids: [] } })).status, 404);
});

test('screens from the register: a link check without a live screen says so; a test card lands on that tablet only', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  const pos = await pairedRegister(v);
  const t1 = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Бар — планшет', station_id: v.stations.find((x) => x.name === 'Бар').id } })).data;
  const ping = (await pos(`/api/pos/screens/${t1.id}/ping`, { method: 'POST', body: {} })).data;
  assert.equal(ping.answered, false);
  const r = (await pos(`/api/pos/screens/${t1.id}/test`, { method: 'POST', body: {} })).data;
  assert.deepEqual(r.stations, ['Бар']);
  const board = (await as(t1.token)('/api/kds/board')).data.tickets;
  assert.equal(board.length, 1);
  assert.equal(board[0].units[0].name, 'Пробный заказ — Бар');
  assert.equal((await pos(`/api/pos/test-order/${r.id}`)).data.done, false);
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() WHERE transaction_id = $1`, [r.id]);
  assert.equal((await pos(`/api/pos/test-order/${r.id}`)).data.done, true);
  assert.equal((await pos(`/api/pos/test-order/${r.id}/finish`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await as(t1.token)('/api/kds/board')).data.tickets.length, 0);
});

test('register: rush and fire by check id; order status shows courses, rush and due time', async () => {
  const v = await s.venue({ preset: 'restaurant' });
  await v.admin('/api/admin/settings', { method: 'PUT', body: { courses: { 'Кухня': 2 } } });
  const pos = await pairedRegister(v);
  const id = v.fake.open({ table: '3' }); v.fake.add(id, 10, 1); v.fake.add(id, 20, 1); await v.engine.pollOpen();
  let st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.deepEqual(st.courses.map((c) => [c.course, c.fired]), [[1, true], [2, false]]);
  assert.equal(st.check.rush, false);
  assert.equal((await pos('/api/pos/rush', { method: 'POST', body: { ids: [id], rush: true, by: 'Анна' } })).data.rush, true);
  st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.equal(st.check.rush, true); assert.equal(st.check.rushBy, 'Анна');
  assert.deepEqual((await pos('/api/pos/fire', { method: 'POST', body: { ids: [id], course: 2 } })).data, { fired: 1, course: 2 });
  st = (await pos(`/api/pos/order-status?ids=${id}`)).data;
  assert.deepEqual(st.courses.map((c) => c.fired), [true, true]);
  assert.equal((await pos('/api/pos/rush', { method: 'POST', body: { ids: [999999] } })).status, 404);
  // the screen can do the same by our transaction id
  const scr = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня' } })).data;
  const txId = st.check.txId;
  assert.equal((await as(scr.token)(`/api/kds/transactions/${txId}/rush`, { method: 'POST', body: { rush: false } })).data.rush, false);
  assert.equal((await as(scr.token)(`/api/kds/transactions/${txId}/fire`, { method: 'POST', body: {} })).data.fired, 0, 'nothing left to fire');
  // ready events endpoint shape
  const ev = (await pos(`/api/pos/ready-events?since=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`)).data;
  assert.ok(Array.isArray(ev.events) && ev.now);
});

test('CORS preflight allows PUT (workshop switches from the Poster webview); the bundle is ES5', async () => {
  const res = await fetch(`${s.base}/api/pos/screens/1/workshops`, { method: 'OPTIONS', headers: { origin: 'https://joinposter.com', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type, x-device-token' } });
  assert.match(res.headers.get('access-control-allow-methods') ?? '', /PUT/);
  const bundle = buildBundle('https://kds.example.com');
  const code = bundle.replace(/\/\/[^\n]*/g, ''); // comments aside
  assert.doesNotMatch(code, /=>|\bconst |\blet |`|\?\.|\.finally\(|Object\.assign/, 'old Poster webviews run ES5 only');
});

test('the cashier at a paired register signs in without a PIN; a plain screen cannot', async () => {
  const v = await s.venue();
  const d = await posDevice(v);
  const reg = as((await pair(d.pair_code, { tablet: 3 })).data.token);
  // Poster user 1 exists after the catalog sync (Анна); user 77 is unknown and gets created
  await v.engine.syncCatalog();
  const anna = (await reg('/api/kds/pos-login', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data;
  assert.ok(anna.token && anna.employee.name.startsWith('Анна'));
  const fresh = (await reg('/api/kds/pos-login', { method: 'POST', body: { poster_user_id: 77, name: 'Новый кассир' } })).data;
  assert.equal(fresh.employee.name, 'Новый кассир');
  const emps = (await v.admin('/api/admin/employees')).data;
  assert.ok(emps.find((e) => e.poster_user_id === 77)?.kds_access, 'created with screen access, no PIN');
  // the session works for real actions
  const t = v.fake.open({ table: '2' }); v.fake.add(t, 10, 1); await v.engine.pollOpen();
  const u = (await reg('/api/kds/board')).data.tickets[0].units[0];
  const r = await reg('/api/kds/action', { method: 'POST', body: { op_id: 'pos-nopin', token: fresh.token, action: 'ready', unit_ids: [u.id] } });
  assert.equal(r.status, 200);
  assert.equal((await reg('/api/kds/pos-login', { method: 'POST', body: { poster_user_id: 'x' } })).status, 400);
  // a kitchen tablet is not a register: PIN only
  const scr = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня' } })).data;
  assert.equal((await as(scr.token)('/api/kds/pos-login', { method: 'POST', body: { poster_user_id: 1 } })).status, 403);
});

test('register endpoints need a device token', async () => {
  const anon = s.client();
  assert.equal((await anon('/api/pos/order-status?ids=1')).status, 401);
  assert.equal((await anon('/api/pos/event', { method: 'POST', body: {} })).status, 401);
});

// ---- headers ------------------------------------------------------------------------------

test('CORS: register calls from Poster origins are allowed, preflight answered', async () => {
  const res = await fetch(`${s.base}/api/pos/order-status`, { method: 'OPTIONS',
    headers: { origin: 'https://pos.ps', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-device-token' } });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('access-control-allow-headers'), /x-device-token/);
  const admin = await fetch(`${s.base}/api/admin/status`, { headers: { origin: 'https://evil.example' } });
  assert.equal(admin.headers.get('access-control-allow-origin'), null, 'the cookie-based admin API is not opened up');
});

test('pages may be framed by Poster only; cookies work inside Poster over HTTPS', async () => {
  const res = await fetch(`${s.base}/admin/`);
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'self' .*https:\/\/\*\.joinposter\.com/);
  assert.match(csp, /pos\.ps/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(cookieAttrs('https://kds.example.com'), 'SameSite=None; Secure; Partitioned');
  assert.equal(cookieAttrs('http://192.168.1.10'), 'SameSite=Lax', 'plain HTTP keeps Lax (None needs Secure)');
});

// ---- the bundle ----------------------------------------------------------------------------

test('build bakes the KDS address in; upload is signed like Poster expects', async () => {
  const b = buildBundle('https://kds.example.com/');
  assert.ok(b.includes('"https://kds.example.com"'));
  assert.ok(!b.includes("'__KDS_URL__'"));
  assert.throws(() => buildBundle('kds.example.com'), /http/);
  assert.ok(buildBundle('').includes('"__KDS_URL__"'), 'no address: asked for at pairing');

  const form = uploadForm({ appId: 123, appSecret: 'sec', bundle: b });
  const md5 = (x) => crypto.createHash('md5').update(x).digest('hex');
  assert.equal(form.get('application_id'), '123');
  assert.equal(form.get('sign'), md5(`123:${md5(b)}:sec`));
  assert.equal(await form.get('bundle').text(), b);
});

test('upload: a bare failure on the first Poster host falls through to the second; a real refusal does not', async () => {
  const http = await import('node:http');
  const hits = [];
  const fake = (status, body) => http.createServer(async (req, res) => {
    for await (const c of req) void c;
    hits.push(status);
    res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(body);
  }).listen(0);
  const bare = fake(500, '[]');
  const ok = fake(200, JSON.stringify({ response: true }));
  const refuse = fake(200, JSON.stringify({ error: { code: 14, message: 'Application not found' } }));
  const at = (s) => `http://127.0.0.1:${s.address().port}/up`;
  const args = { appId: 1, appSecret: 'sec', kdsUrl: 'https://kds.example.com' };
  try {
    process.env.POSTER_PLATFORM_UPLOAD_URL = `${at(bare)},${at(ok)}`;
    assert.ok((await uploadBundle(args)).bytes > 1000);
    assert.deepEqual(hits, [500, 200]);

    hits.length = 0;
    process.env.POSTER_PLATFORM_UPLOAD_URL = `${at(refuse)},${at(ok)}`;
    await assert.rejects(uploadBundle(args), /Application not found \(HTTP 200/);
    assert.deepEqual(hits, [200], 'a structured refusal is final');

    hits.length = 0;
    process.env.POSTER_PLATFORM_UPLOAD_URL = `${at(bare)},${at(bare)}`;
    await assert.rejects(uploadBundle(args), /\[\] \(HTTP 500, 127\.0\.0\.1:\d+\); \[\] \(HTTP 500/);
  } finally {
    delete process.env.POSTER_PLATFORM_UPLOAD_URL;
    for (const s of [bare, ok, refuse]) await new Promise((r) => s.close(r));
  }
});

// A fake Poster terminal: records icons and popups, fires events on demand.
const harness = (bundle, { order, tablet = 1, pollMs = null, presenceMs = null, lang = 'ru' } = {}) => `<!doctype html><html><head></head><body>
<div id="app-container"></div>
<script>${pollMs ? `window.__kdsPollMs = ${pollMs};` : ''}${presenceMs ? `window.__kdsPresenceMs = ${presenceMs};` : ''}
  window.__calls = { icons: null, popups: [], closed: 0 };
  const handlers = {};
  window.Poster = {
    settings: { accountUrl: 'testbar', spotTabletId: ${tablet}${lang ? `, lang: '${lang}'` : ''} },
    interface: {
      showApplicationIconAt: (o) => { window.__calls.icons = o; },
      popup: (o) => { window.__calls.popups.push(o); },
      closePopup: () => { window.__calls.closed++; (handlers.afterPopupClosed || []).forEach((f) => f()); },
      showNotification: (o) => { (window.__calls.notes = window.__calls.notes || []).push(o); },
    },
    orders: { getActive: async () => ({ order: ${JSON.stringify(order ?? null)} }) },
    users: { getActiveUser: async () => window.__activeUser === undefined ? { id: 4, name: 'Даниель' } : window.__activeUser },
    on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); },
  };
  window.__fire = (ev, data) => (handlers[ev] || []).forEach((f) => f(data));
</script>
<script>${bundle}</script></body></html>`;

let browser;
const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }

test('the bundle in a fake Poster terminal: pairing, readiness, close event, the board', { skip: !chromium }, async () => {
  // Both sides are on localhost here; Chrome's Local Network Access check would
  // ask the user. In production the register talks to a public HTTPS server.
  browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights'] });
  try {
    const v = await s.venue();
    const e = (await v.admin('/api/admin/employees', { method: 'POST', body: { name: 'Бармен' } })).data;
    await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin: '4545' } });
    const id = v.fake.open({ table: '6', tablet: 1 });
    v.fake.add(id, 10, 2);
    await v.engine.pollOpen();
    const d = await posDevice(v);

    // Served from another origin, as inside Poster: exercises CORS for real.
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const foreign = s.base.replace('localhost', '127.0.0.1');
    await page.route(`${foreign}/pos-harness`, (route) => route.fulfill({
      contentType: 'text/html', body: harness(buildBundle(s.base), { order: { id: 9001, tableName: '6' } }) }));
    await page.goto(`${foreign}/pos-harness`);

    const icons = await page.evaluate(() => window.__calls.icons);
    assert.deepEqual(icons, { order: 'Готовность', functions: 'KDS' });

    // Not connected yet: the button asks for the code.
    await page.evaluate(() => window.__fire('applicationIconClicked', { place: 'order' }));
    await page.waitForSelector('#kdsp-code');
    assert.equal(await page.inputValue('#kdsp-url'), s.base);
    await page.fill('#kdsp-code', '000000');
    await page.click('#kdsp-pair button');
    await page.waitForFunction(() => /не подошёл/.test(document.querySelector('#kdsp-err').textContent), null, { timeout: 8000 })
      .catch(async (err) => { console.log('ERRTEXT:', await page.textContent('#kdsp-err'), errors); throw err; });
    await page.fill('#kdsp-code', d.pair_code);
    await page.click('#kdsp-pair button');

    // Paired: shows readiness (the local id 9001 is unknown, the table finds it).
    await page.waitForFunction(() => /Готово 0 из 2/.test(document.body.textContent), null, { timeout: 8000 })
      .catch(async (err) => { console.log('BODY:', await page.textContent('body'), errors); throw err; });
    assert.match(await page.textContent('#app-container'), /Стол 6/);
    const token = await page.evaluate(() => window.__kdsPos.connection().token);
    assert.ok(token);

    // The bar finishes; the open window updates by itself.
    const screen = as(token);
    const t = (await screen('/api/kds/login', { method: 'POST', body: { pin: '4545' } })).data.token;
    const units = (await screen('/api/kds/board')).data.tickets[0].units.map((u) => u.id);
    await screen('/api/kds/action', { method: 'POST', body: { op_id: 'pos-e2e', token: t, action: 'ready', unit_ids: units } });
    await page.waitForFunction(() => /Всё готово/.test(document.body.textContent), null, { timeout: 8000 });
    await page.evaluate(() => window.Poster.interface.closePopup());

    // Closing a check in the register syncs it at once.
    const quick = v.fake.open({ table: '1' });
    v.fake.add(quick, 13, 1);
    v.fake.close(quick);
    await page.evaluate((qid) => window.__fire('afterOrderClose', { order: { id: qid } }), quick);
    await pollUntil(async () => (await s.db.query(
      'SELECT count(*)::int AS n FROM units u JOIN transactions t ON t.id = u.transaction_id WHERE t.poster_transaction_id = $1 AND t.account_id = $2',
      [quick, v.acc.id])).rows[0].n === 1, { timeout: 5000 });

    // "Функции" → the station screen in a frame. It survives a page reload (token kept).
    await page.reload();
    await page.evaluate(() => window.__fire('applicationIconClicked', { place: 'functions' }));
    await page.waitForSelector('#kdsp-frame');
    const src = await page.getAttribute('#kdsp-frame', 'src');
    assert.ok(src.startsWith(`${s.base}/kds/?embed=1#pair=`));
    assert.match(src, /&uid=4&uname=/, 'the register tells the board who is at it');
    const popups = await page.evaluate(() => window.__calls.popups);
    assert.equal(popups.at(-1).title, 'KDS');
    assert.deepEqual(errors, []);
    await page.close();

    // Same-origin host so frame-ancestors 'self' lets the board render inside.
    const local = await browser.newPage();
    await local.route(`${s.base}/pos-harness`, (route) => route.fulfill({
      contentType: 'text/html', body: harness(buildBundle(s.base)) }));
    await local.goto(`${s.base}/pos-harness`);
    await local.evaluate((tok) => localStorage.setItem('kds_pos:testbar', JSON.stringify({ url: location.origin, token: tok })), token);
    await local.reload();
    await local.evaluate(() => window.__fire('applicationIconClicked', { place: 'functions' }));
    const frame = await (await local.waitForSelector('#kdsp-frame')).contentFrame();
    await frame.waitForSelector('.ticket, #empty:not(.hidden)', { timeout: 8000 })
      .catch(async (err) => { console.log('FRAME:', frame.url(), await frame.content().catch((e) => e.message)); throw err; });
    assert.equal(await frame.locator('#start.hidden').count(), 1, 'embedded screen starts by itself');
    await local.close();
  } finally {
    await browser.close();
  }
});

test('register notices: none lost to a late commit, an order finished again is announced again (Danket, 2 Dec)', { skip: !chromium }, async () => {
  const br = await chromium.launch();
  try {
    const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
    const d = await posDevice(v);
    const token = (await pair(d.pair_code, { tablet: 1 })).data.token;
    const screen = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: v.stations.find((x) => x.name === 'Кухня').id } })).data.token);
    const cook = (await screen('/api/kds/device-login', { method: 'POST', body: {} })).data.token;
    const page = await br.newPage();
    await page.route(`${s.base}/pos-harness`, (route) => route.fulfill({ contentType: 'text/html', body: harness(buildBundle(s.base), { pollMs: 400 }) }));
    await page.goto(`${s.base}/pos-harness`);
    await page.evaluate((tok) => localStorage.setItem('kds_pos:testbar', JSON.stringify({ url: location.origin, token: tok })), token);
    await page.reload();
    const notes = () => page.evaluate(() => (window.__calls.notes || []).map((n) => n.title));
    const id = v.fake.open({ table: '6', waiter: 1 }); v.fake.add(id, 20, 1); await v.engine.pollOpen();
    const u = (await screen('/api/kds/board')).data.tickets[0].units[0];
    await screen('/api/kds/action', { method: 'POST', body: { op_id: 'n1', token: cook, action: 'ready', unit_ids: [u.id] } });
    await pollUntil(async () => (await notes()).length === 1, { timeout: 5000 });
    // the cook takes it back and finishes it again: the waiter hears about it again
    await screen('/api/kds/action', { method: 'POST', body: { op_id: 'n2', token: cook, action: 'undo', unit_ids: [u.id] } });
    await new Promise((r) => setTimeout(r, 900));
    await screen('/api/kds/action', { method: 'POST', body: { op_id: 'n3', token: cook, action: 'ready', unit_ids: [u.id] } });
    await pollUntil(async () => (await notes()).length === 2, { timeout: 5000 });
    // a portion whose ready time is earlier than the register's last poll (a transaction that
    // committed late) is still announced
    const id2 = v.fake.open({ table: '7', waiter: 1 }); v.fake.add(id2, 20, 1); await v.engine.pollOpen();
    const u2 = (await screen('/api/kds/board')).data.tickets.find((x) => x.table_name === '7').units[0];
    await new Promise((r) => setTimeout(r, 1200));
    await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() - interval '5 seconds', fired_at = COALESCE(fired_at, now()) WHERE id = $1`, [u2.id]);
    await pollUntil(async () => (await notes()).length === 3, { timeout: 5000 });
    // and nothing is announced twice
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(await notes(), ['Стол 6 готов', 'Стол 6 готов', 'Стол 7 готов']);
    // the register told the server which notices it showed
    const acked = (await s.db.query(`SELECT t.table_name, tk.notified_at IS NOT NULL AS shown, tk.notified_device FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id WHERE tk.account_id = $1 ORDER BY t.table_name`, [v.acc.id])).rows;
    assert.deepEqual(acked.map((r) => [r.table_name, r.shown, r.notified_device]), [['6', true, d.id], ['7', true, d.id]]);
    await page.close();
  } finally { await br.close(); }
});

test('pairing from «Функции» opens the board in a full-size window, not inside the small pairing one (estoniademo, 7 Dec)', { skip: !chromium }, async () => {
  const br = await chromium.launch();
  try {
    const v = await s.venue();
    const d = await posDevice(v);
    const page = await br.newPage({ viewport: { width: 1366, height: 768 } });
    await page.route(`${s.base}/pos-harness`, (route) => route.fulfill({ contentType: 'text/html', body: harness(buildBundle(s.base)) }));
    await page.goto(`${s.base}/pos-harness`);
    await page.evaluate(() => window.__fire('applicationIconClicked', { place: 'functions' }));
    await page.waitForSelector('#kdsp-code');
    assert.equal((await page.evaluate(() => window.__calls.popups.at(-1))).width, 420);
    await page.fill('#kdsp-code', d.pair_code);
    await page.click('#kdsp-pair button');
    await page.waitForSelector('#kdsp-frame', { timeout: 8000 });
    const calls = await page.evaluate(() => window.__calls);
    assert.equal(calls.closed, 1, 'the small window was closed first');
    assert.ok(calls.popups.at(-1).width >= 700, `the board window is wide: ${calls.popups.at(-1).width}`);
    await page.close();
  } finally { await br.close(); }
});

test('the bundle asks to pair again when its device was disconnected', { skip: !chromium }, async () => {
  const b = await chromium.launch();
  try {
    const v = await s.venue();
    const d = await posDevice(v);
    const token = (await pair(d.pair_code)).data.token;
    await v.admin(`/api/admin/devices/${d.id}`, { method: 'DELETE' });
    const page = await b.newPage();
    await page.route(`${s.base}/pos-harness`, (route) => route.fulfill({ contentType: 'text/html', body: harness(buildBundle(s.base), { order: { id: 1 } }) }));
    await page.goto(`${s.base}/pos-harness`);
    await page.evaluate((tok) => localStorage.setItem('kds_pos:testbar', JSON.stringify({ url: location.origin, token: tok })), token);
    await page.reload();
    await page.evaluate(() => window.__fire('applicationIconClicked', { place: 'order' }));
    await page.waitForSelector('#kdsp-code', { timeout: 5000 });
  } finally {
    await b.close();
  }
});

test('kitchen answers the waiter: delay, out-of (stop list), ask; a ready order left on the pass is flagged', async () => {
  const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
  const pos = await pairedRegister(v);
  const screen = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: v.stations.find((x) => x.name === 'Кухня').id } })).data.token);
  const id = v.fake.open({ table: '4', waiter: 1 }); v.fake.add(id, 20, 1); await v.engine.pollOpen();
  const tk = (await screen('/api/kds/board')).data.tickets[0];
  const since = encodeURIComponent(new Date(Date.now() - 60000).toISOString());
  // +10 min
  assert.equal((await screen(`/api/kds/tickets/${tk.id}/message`, { method: 'POST', body: { kind: 'delay', minutes: 10, by: 'Повар' } })).data.minutes, 10);
  assert.equal((await screen(`/api/kds/tickets/${tk.id}/message`, { method: 'POST', body: { kind: 'nope' } })).status, 400);
  assert.equal((await screen(`/api/kds/tickets/999999/message`, { method: 'POST', body: { kind: 'ask' } })).status, 404);
  // out of the burger: the stop list grows; the message names the product
  const out = (await screen(`/api/kds/tickets/${tk.id}/message`, { method: 'POST', body: { kind: 'out', unit_id: tk.units[0].id } })).data;
  assert.equal(out.product, 'Бургер');
  await screen(`/api/kds/tickets/${tk.id}/message`, { method: 'POST', body: { kind: 'ask' } });
  const feed = (await pos(`/api/pos/ready-events?since=${since}`)).data;
  assert.deepEqual(feed.messages.map((m) => m.kind), ['delay', 'out', 'ask']);
  assert.deepEqual([feed.messages[0].table_name, feed.messages[0].minutes, feed.messages[0].by_name, feed.messages[1].product_name], ['4', 10, 'Повар', 'Бургер']);
  assert.deepEqual(feed.stop.map((i) => i.name), ['Бургер']);
  assert.equal(feed.passAlertMin, 5);
  // the board carries the stop list and the card's last answer
  const b = (await screen('/api/kds/board')).data;
  assert.deepEqual(b.stop.map((i) => i.name), ['Бургер']);
  assert.equal(b.tickets[0].last_message.kind, 'ask');
  // the register puts the burger back on sale
  await pos(`/api/pos/stop/20/clear`, { method: 'POST', body: {} });
  assert.deepEqual((await screen('/api/kds/stop')).data.stop, []);
  // dying on the pass: ready for 6 minutes and not served
  assert.deepEqual(feed.stale, [], 'nothing ready yet');
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() - interval '6 minutes' WHERE ticket_id = $1`, [tk.id]);
  const feed2 = (await pos(`/api/pos/ready-events?since=${since}`)).data;
  assert.deepEqual(feed2.stale.map((x) => [x.table_name, x.waiting_min]), [['4', 6]]);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { pass_alert_min: 10 } });
  assert.deepEqual((await pos(`/api/pos/ready-events?since=${since}`)).data.stale, [], 'threshold 10: six minutes is fine');
  assert.equal((await v.admin('/api/admin/settings', { method: 'PUT', body: { pass_alert_min: 99 } })).status, 400);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { pass_alert_min: 0 } });
  assert.deepEqual((await pos(`/api/pos/ready-events?since=${since}`)).data.stale, [], 'off');
  // served: gone from the stale list even with the alert on
  await v.admin('/api/admin/settings', { method: 'PUT', body: { pass_alert_min: 5 } });
  await s.db.query(`UPDATE tickets SET served_at = now() WHERE id = $1`, [tk.id]);
  assert.deepEqual((await pos(`/api/pos/ready-events?since=${since}`)).data.stale, []);
});

test('screen telemetry: a problem is logged when it starts and when it ends; idle counts per station, not per mirror screen', async () => {
  const v = await s.venue();
  const st = v.stations[0].id;
  const one = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня-1', station_id: st } })).data.token);
  const two = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня-2', station_id: st } })).data.token);
  const logs = async () => (await s.db.query(`SELECT level, source, message FROM sync_log WHERE account_id = $1 AND (source LIKE 'screen:%' OR source LIKE 'station:%') ORDER BY id`, [v.acc.id])).rows;
  assert.deepEqual((await one('/api/kds/telemetry', { method: 'POST', body: { cards: 3, hidden: 0 } })).data, { ok: true, noted: 0 });
  const bad = { cards: 9, hidden: 3, hiddenSec: 120, scale: 150, viewport: '1280x800', errors: ['TypeError: x is undefined @ kds.js:10'] };
  assert.equal((await one('/api/kds/telemetry', { method: 'POST', body: bad })).data.noted, 2);
  await pollUntil(async () => (await logs()).length === 2);
  // the same problems a minute later: nothing new in the log
  await one('/api/kds/telemetry', { method: 'POST', body: { ...bad, hiddenSec: 180 } });
  await new Promise((r) => setTimeout(r, 200));
  let l = await logs();
  assert.equal(l.length, 2);
  assert.ok(l.every((x) => x.level === 'warn' && x.source === 'screen:Кухня-1' && /^началось/.test(x.message)));
  assert.match(l.map((x) => x.message).join(' '), /не помещаются на экран \(шрифт 150%, экран 1280x800\)/);
  // they go away: one line each
  await one('/api/kds/telemetry', { method: 'POST', body: { cards: 3 } });
  await pollUntil(async () => (await logs()).length === 4);
  l = await logs();
  assert.ok(l.slice(2).every((x) => x.level === 'info' && /^прошло через/.test(x.message)));
  // overdue orders: the mirror screen nobody touches is not idle while the first one is used
  await two('/api/kds/telemetry', { method: 'POST', body: { overdue: 4, idleSec: 3600 } });
  await one('/api/kds/telemetry', { method: 'POST', body: { overdue: 4, idleSec: 20 } });
  await two('/api/kds/telemetry', { method: 'POST', body: { overdue: 4, idleSec: 3660 } });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await logs()).filter((x) => x.source.startsWith('station:')).length, 0, 'the station is being worked');
  assert.equal((await s.client()('/api/kds/telemetry', { method: 'POST', body: {} })).status, 401, 'devices only');
});

test('Poster sign-in = on the KDS shift: the register says who is in, every screen gets them without a PIN, own orders go to them; off by default', async () => {
  const v = await s.venue({ preset: 'bar' });
  const bar = v.stations.find((x) => x.name === 'Бар');
  const reg = await pairedRegister(v);
  const scr = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Бар', station_id: bar.id } })).data.token);
  // off: nothing happens
  assert.deepEqual((await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data, { on: false });
  assert.deepEqual((await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data, { staff: [], gone: [] });
  await v.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true } });
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { own_first: true } } });
  assert.equal((await scr('/api/kds/me')).data.settings.posterShift, true);
  // only people marked «works on KDS» (the setup wizard or the staff page) come on shift this way
  assert.deepEqual((await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data, { on: false }, 'a waiter synced from Poster has no KDS access yet');
  const anna = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 1);
  await v.admin(`/api/admin/employees/${anna.id}`, { method: 'PATCH', body: { kds_access: true } });
  // Анна signs in to Poster at the register
  const p = (await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data;
  assert.equal(p.on, true);
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } }); // the 30-second repeat changes nothing
  assert.equal((await s.db.query(`SELECT count(*)::int AS n FROM kds_sessions WHERE source = 'poster' AND employee_id = $1`, [p.employee.id])).rows[0].n, 1);
  const st = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data;
  assert.equal(st.staff.length, 1);
  assert.equal(st.staff[0].id, p.employee.id);
  assert.ok(st.staff[0].token, 'the screen gets a sign-in for her');
  // she can mark with it; her own order is hers at once
  const id = v.fake.open({ table: '2', waiter: 1 }); v.fake.add(id, 10, 1); await v.engine.pollOpen();
  const u = (await scr('/api/kds/board')).data.tickets[0].units[0];
  assert.equal(u.taken_by, p.employee.id, 'own order taken by the Poster user on shift');
  assert.equal((await scr('/api/kds/action', { method: 'POST', body: { op_id: 'ps1', token: st.staff[0].token, action: 'ready', unit_ids: [u.id] } })).status, 200);
  // the screen already has her: no new sign-in
  const again = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [p.employee.id] } })).data;
  assert.equal(again.staff[0].token, undefined);
  assert.equal(st.staff[0].position, null, 'no position yet: the screen asks');
  await scr('/api/kds/position', { method: 'POST', body: { token: st.staff[0].token, position: 'Bar' } });
  // the screen reloads and forgets her: the new sign-in keeps today's position
  const reloaded = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data.staff[0];
  assert.equal(reloaded.position, 'Bar');
  // she ends her shift on the screen: gone everywhere
  await scr('/api/kds/logout', { method: 'POST', body: { token: reloaded.token, poster_shift_of: p.employee.id } });
  assert.deepEqual((await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [p.employee.id] } })).data, { staff: [], gone: [p.employee.id] });
  assert.equal((await scr('/api/kds/action', { method: 'POST', body: { op_id: 'ps2', token: reloaded.token, action: 'take', unit_ids: [u.id] } })).status, 401, 'the closed sign-in no longer works');
  // the register's 30-second repeat does not undo it while she is still signed in there
  assert.deepEqual((await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data, { on: false });
  assert.deepEqual((await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data.staff, [], 'still off the screens');
  // she signs in to Poster again (PIN, a switch of the user): back, still at the bar
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна', fresh: true } });
  const back = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data.staff[0];
  assert.equal(back.position, 'Bar', 'the position comes from the journal, not from the deleted sign-in');
  // a person the screen already has with a live sign-in gets no second one; once it has run out, a new one
  assert.equal((await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [p.employee.id] } })).data.staff[0].token, undefined);
  await s.db.query(`UPDATE kds_sessions SET expires_at = now() - interval '1 second' WHERE employee_id = $1 AND source = 'auto'`, [p.employee.id]);
  const renewed = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [p.employee.id] } })).data.staff[0];
  assert.ok(renewed.token, 'the screen gets a fresh sign-in instead of a 401 on the next tap');
  assert.equal((await scr('/api/kds/action', { method: 'POST', body: { op_id: 'ps-renew', token: renewed.token, action: 'take', unit_ids: [u.id] } })).status, 200);
  // the business day is over (a 24-hour venue): the Poster sign-in is not renewed past it
  await s.db.query(`UPDATE kds_sessions SET expires_at = now() + interval '1 minute' WHERE employee_id = $1 AND source = 'poster'`, [p.employee.id]);
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } });
  const until = (await s.db.query(`SELECT max(expires_at) > now() + interval '2 minutes' AS renewed FROM kds_sessions WHERE employee_id = $1 AND source = 'poster'`, [p.employee.id])).rows[0].renewed;
  assert.equal(until, true, 'a live sign-in is renewed to the end of the business day');
  // a screen is not a register
  assert.equal((await scr('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1 } })).data.on, false);
  assert.deepEqual((await scr('/api/pos/shift-close', { method: 'POST', body: {} })).data, { closed: [] }, 'nor can a screen close a cash shift');
  // Пётр is in at a second register; the cash shift of the first one is closed:
  // Анна leaves every screen, Пётр stays
  const reg2 = await pairedRegister(v);
  const oleg = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 2);
  await v.admin(`/api/admin/employees/${oleg.id}`, { method: 'PATCH', body: { kds_access: true } });
  const petr = (await reg2('/api/pos/presence', { method: 'POST', body: { poster_user_id: 2, name: 'Пётр' } })).data.employee;
  const both = (await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data.staff;
  assert.equal(both.length, 2);
  const closed = (await reg('/api/pos/shift-close', { method: 'POST', body: {} })).data;
  assert.deepEqual(closed, { closed: [p.employee.id] });
  assert.deepEqual((await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [p.employee.id, petr.id] } })).data, { staff: [{ id: petr.id, name: petr.name }], gone: [p.employee.id] });
  const annaTok = both.find((x) => x.id === p.employee.id).token;
  assert.equal((await scr('/api/kds/action', { method: 'POST', body: { op_id: 'ps3', token: annaTok, action: 'take', unit_ids: [u.id] } })).status, 401, 'her screen sign-in is closed');
  const log = (await s.db.query(`SELECT details FROM audit_log WHERE account_id = $1 AND action = 'poster_shift_closed'`, [v.acc.id])).rows;
  assert.deepEqual(log.map((r) => r.details.employees), [[p.employee.id]]);
  // closing it twice is harmless
  assert.deepEqual((await reg('/api/pos/shift-close', { method: 'POST', body: {} })).data, { closed: [] });
  // a repeat that slipped past the close does not bring her back; the next shift's sign-in does
  assert.equal((await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна' } })).data.on, false);
  assert.equal((await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 1, name: 'Анна', fresh: true } })).data.on, true);
  // «KDS access» off in the admin: a manager at the register stays off the screens, now and later
  await v.admin(`/api/admin/employees/${petr.id}`, { method: 'PATCH', body: { kds_access: false } });
  assert.deepEqual((await reg2('/api/pos/presence', { method: 'POST', body: { poster_user_id: 2, name: 'Пётр', fresh: true } })).data, { on: false });
  assert.ok(!(await scr('/api/kds/shift-staff', { method: 'POST', body: { have: [] } })).data.staff.some((x) => x.id === petr.id));
});

test('register app: a PIN sign-in at the register is sent at once (never the PIN); a closed cash shift takes them off and the repeat does not bring them back', { skip: !chromium }, async () => {
  const br = await chromium.launch();
  try {
    const v = await s.venue({ preset: 'bar' });
    await v.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true } });
    const d = await posDevice(v);
    const token = (await pair(d.pair_code, { tablet: 1 })).data.token;
    const page = await br.newPage();
    const sent = [];
    page.on('request', (r) => { if (r.url().includes('/api/pos/')) sent.push({ path: new URL(r.url()).pathname, body: r.postData() ?? '' }); });
    // a long repeat: whatever arrives quickly came from the event itself
    await page.route(`${s.base}/pos-harness`, (route) => route.fulfill({ contentType: 'text/html', body: harness(buildBundle(s.base), { presenceMs: 600000 }) }));
    await page.goto(`${s.base}/pos-harness`);
    await page.evaluate((tok) => { localStorage.setItem('kds_pos:testbar', JSON.stringify({ url: location.origin, token: tok })); }, token);
    await page.evaluate(() => { window.__activeUser = null; });
    await page.reload();
    await page.evaluate(() => { window.__activeUser = null; });
    const onShift = async () => (await s.db.query(`SELECT e.poster_user_id FROM kds_sessions k JOIN employees e ON e.id = k.employee_id WHERE e.account_id = $1 AND k.source = 'poster' AND k.expires_at > now() ORDER BY 1`, [v.acc.id])).rows.map((r) => Number(r.poster_user_id));
    // Мари enters her PIN at the register
    await page.evaluate(() => { window.__activeUser = { id: 7, name: 'Мари', posPass: '9876' }; window.__fire('userLogin', { user: window.__activeUser }); });
    await pollUntil(async () => (await onShift()).includes(7), { timeout: 3000 });
    assert.ok(sent.every((x) => !x.body.includes('9876')), 'the PIN never leaves the register');
    // she signs out of the register: still on shift (the app does not even listen to that)
    await page.evaluate(() => { window.__fire('userLogout', { user: { id: 7 } }); window.__activeUser = null; });
    assert.deepEqual(await onShift(), [7]);
    // the cash shift is closed while she is still signed in
    await page.evaluate(() => { window.__activeUser = { id: 7, name: 'Мари' }; window.__fire('shiftClose', { shift: { id: 1 } }); });
    await pollUntil(async () => (await onShift()).length === 0, { timeout: 3000 });
    // a reload sends the presence after 1.5 s: suppressed, the shift is closed
    await page.reload();
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual(await onShift(), [], 'not brought back by the repeat');
    await page.evaluate(() => window.__fire('userLogin', { user: { id: 7, name: 'Мари' } }));
    await new Promise((r) => setTimeout(r, 800));
    assert.deepEqual(await onShift(), [], 'nor by a sign-in after the close');
    // the next cash shift opens: she is back at once
    await page.evaluate(() => { window.__activeUser = { id: 7, name: 'Мари' }; window.__fire('shiftOpen', { shift: { id: 2 } }); });
    await pollUntil(async () => (await onShift()).includes(7), { timeout: 3000 });
    await page.close();
  } finally { await br.close(); }
});

test('register language: an Estonian register (et or ee) gets Estonian notices; with no language from Poster it follows the device, never Russian by default (Bunz, 10 Dec)', { skip: !chromium }, async () => {
  const br = await chromium.launch();
  try {
    const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
    const d = await posDevice(v);
    const token = (await pair(d.pair_code, { tablet: 1 })).data.token;
    const screen = as((await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: v.stations.find((x) => x.name === 'Кухня').id } })).data.token);
    const cook = (await screen('/api/kds/device-login', { method: 'POST', body: {} })).data.token;
    const run = async (lang, locale, table) => {
      const page = await br.newPage({ locale });
      await page.route(`${s.base}/pos-harness`, (route) => route.fulfill({ contentType: 'text/html', body: harness(buildBundle(s.base), { pollMs: 400, lang }) }));
      await page.goto(`${s.base}/pos-harness`);
      await page.evaluate((tok) => localStorage.setItem('kds_pos:testbar', JSON.stringify({ url: location.origin, token: tok })), token);
      await page.reload();
      const id = v.fake.open({ table, waiter: 1 }); v.fake.add(id, 20, 1); await v.engine.pollOpen();
      const u = (await screen('/api/kds/board')).data.tickets.find((x) => x.table_name === table).units[0];
      await screen('/api/kds/action', { method: 'POST', body: { op_id: `lang-${table}`, token: cook, action: 'ready', unit_ids: [u.id] } });
      let mine;
      await pollUntil(async () => (mine = (await page.evaluate(() => (window.__calls.notes || []).map((n) => n.title))).find((x) => x.includes(table))), { timeout: 5000 });
      await page.close();
      return mine;
    };
    assert.equal(await run('et', 'ru-RU', '11'), 'Laud 11 on valmis');
    assert.equal(await run('ee', 'ru-RU', '12'), 'Laud 12 on valmis');
    assert.equal(await run('', 'et-EE', '13'), 'Laud 13 on valmis', 'no language from Poster: the device language');
    assert.equal(await run('', 'lv-LV', '14'), 'Table 14 ready', 'a language we do not have: English');
    assert.equal(await run('ru', 'et-EE', '15'), 'Стол 15 готов', 'Russian when the register is set to Russian');
  } finally { await br.close(); }
});
