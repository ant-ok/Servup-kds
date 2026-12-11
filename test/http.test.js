import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { db, resetDb, FakePoster } from './helpers.js';
import { createApp } from '../src/app.js';
import { EngineManager } from '../src/sync/engine.js';
import { oauthState } from '../src/auth.js';
import { config } from '../src/config.js';

let server;
let base;
const fakes = new Map(); // poster token -> FakePoster
const engines = new EngineManager({ posterFor: (token) => fakes.get(token) ?? new FakePoster() });

before(async () => {
  await resetDb();
  const app = createApp({
    engines, notify: () => {},
    exchangeCode: async ({ account }) => ({ access_token: `tok-${account}`, account_number: `n-${account}`, ownerInfo: { company_name: `Cafe ${account}` } }),
    exchangeManage: async ({ code }) => ({ access_token: 'tok-manage', account_number: `9${code.slice(0, 5)}`, ownerInfo: { company_name: 'Manage Cafe' } }),
  });
  server = http.createServer(app).listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(async () => {
  engines.stopAll();
  server.close();
  await db.pool.end();
});

// Tiny cookie-keeping client.
function client() {
  let cookie = '';
  return async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { 'content-type': 'application/json', cookie, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* html/redirect */ }
    return { status: res.status, data, location: res.headers.get('location') };
  };
}

test('venue connects through Poster OAuth and lands in its admin panel', async () => {
  fakes.set('tok-cafe', new FakePoster());
  const c = client();
  const state = oauthState('restaurant');
  // a state in the URL alone is not enough: it must be the one in the cookie set at /start
  assert.equal((await c(`/auth/poster/callback?code=abc&account=cafe&state=${encodeURIComponent(state)}`)).status, 400, 'no cookie: refused');
  const r = await c(`/auth/poster/callback?code=abc&account=cafe&state=${encodeURIComponent(state)}`, { headers: { cookie: `kds_oauth=${encodeURIComponent(state)}` } });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/');
  const st = await c('/api/admin/stations');
  assert.deepEqual(st.data.map((s) => s.name), ['Кухня', 'Бар', 'Раздача']);
});

test('OAuth callback with a forged state is refused', async () => {
  const r = await client()('/auth/poster/callback?code=abc&account=evil&state=1.2.3', { headers: { cookie: 'kds_oauth=1.2.3' } });
  assert.equal(r.status, 400);
  assert.equal((await client()('/auth/poster/callback?code=abc&account=evil')).status, 400, 'no state anywhere');
  // the venue is chosen by Poster's account number, never by ?account= in the URL
  fakes.set('tok-victim', new FakePoster()); fakes.set('tok-attacker', new FakePoster());
  const owner = client(); const st1 = oauthState('bar');
  await owner(`/auth/poster/callback?code=abc&account=victim&state=${encodeURIComponent(st1)}`, { headers: { cookie: `kds_oauth=${encodeURIComponent(st1)}` } });
  const victimId = (await owner('/api/admin/account')).data.id;
  const attacker = client(); const st2 = oauthState('bar');
  // the attacker's own code exchanges to the attacker's account number; the URL names the victim
  const r2 = await attacker(`/auth/poster/callback?code=abc&account=victim&state=${encodeURIComponent(st2)}`, { headers: { cookie: `kds_oauth=${encodeURIComponent(st2)}` } });
  assert.equal(r2.status, 302);
  assert.equal((await attacker('/api/admin/account')).data.id, victimId, 'same Poster number (n-victim) = same venue: that is the legitimate owner signing in again');
});

test('Poster returns only code and account: the state comes back from the cookie set at /start', async () => {
  fakes.set('tok-bistro', new FakePoster());
  const c = client();
  const saved = config.poster.appId; config.poster.appId = '77';
  const start = await c('/auth/poster/start?preset=fastfood');
  config.poster.appId = saved;
  assert.equal(start.status, 302);
  assert.match(start.location, /joinposter\.com\/api\/auth\?/);
  const r = await c('/auth/poster/callback?code=abc&account=bistro'); // the client keeps the kds_oauth cookie
  assert.equal(r.status, 302, 'accepted without ?state=');
  assert.equal(r.location, '/admin/');
  assert.equal((await c('/api/admin/settings')).data.quick_service, true, 'the preset chosen at start survives the round trip');
});

test('manage sign-in: Poster appends the code to the path; the venue lands in the admin inside the frame', async () => {
  fakes.set('tok-manage', new FakePoster());
  const c = client();
  const saved = config.poster.appId; config.poster.appId = '77';
  const r = await c('/auth/poster/manage/74367937cf906c097931a3888adf7a84');
  config.poster.appId = saved;
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/?in=poster');
  const st = await c('/api/admin/status');
  assert.equal(st.status, 200);
  assert.equal(st.data.setupDone, false, 'a fresh venue is sent through the setup wizard');
});

test('manage sign-in: the code glued to «/manage» without a slash is accepted too (Poster did that and kept spinning)', async () => {
  fakes.set('tok-manage', new FakePoster());
  const c = client();
  const saved = config.poster.appId; config.poster.appId = '77';
  const r = await c('/auth/poster/manage1d40120b75398e5d3faead1ed4586821');
  const other = await c('/auth/poster/managers');
  config.poster.appId = saved;
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/?in=poster');
  assert.equal(other.status, 404, 'a short tail is not a code');
});

test('webhooks are routed to the right venue by Poster account', async () => {
  const p = client();
  assert.equal((await p('/api/platform/login', { method: 'POST', body: { password: 'platform' } })).status, 200);
  const fake = new FakePoster();
  fakes.set('tok-bar1', fake);
  const acc = (await p('/api/platform/accounts', { method: 'POST', body: { name: 'Бар 1', poster_account: 'bar1', token: 'tok-bar1', password: 'secret123' } })).data;

  const id = fake.open({ table: '4' });
  fake.add(id, 10, 1);
  const crypto = await import('node:crypto');
  const sign = (b) => crypto.createHash('md5').update([b.account, b.object, b.object_id, b.action, b.data, b.time, 'poster-secret'].filter((x) => x !== undefined).join(';')).digest('hex');
  // What reaches the venue's sync engine. The engine also polls Poster by itself, so the check
  // landing in the database says nothing about the webhook: watch the hint instead.
  const engine = engines.get(acc.id);
  const hinted = [];
  const enqueue = engine.enqueue.bind(engine);
  engine.enqueue = (txId) => { hinted.push(Number(txId)); return enqueue(txId); };
  const until = async (fn) => { for (let i = 0; i < 100 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };
  // with an app secret configured an unsigned hint is ignored (anyone can post here)
  const unsigned = { account: 'bar1', object: 'transaction', object_id: id, action: 'changed', time: '1' };
  await p('/webhooks/poster', { method: 'POST', body: unsigned });
  await until(async () => (await db.query('SELECT count(*)::int AS n FROM webhook_log WHERE account_id = $1', [acc.id])).rows[0].n > 0);
  assert.deepEqual(hinted, [], 'unsigned hint ignored');
  await p('/webhooks/poster', { method: 'POST', body: { ...unsigned, verify: sign(unsigned) } });
  await until(() => hinted.includes(id));
  assert.deepEqual(hinted, [id], 'the signed hint goes to this venue');
  await engine.idle();

  const { rows } = await db.query('SELECT account_id FROM transactions WHERE poster_transaction_id = $1', [id]);
  assert.deepEqual(rows.map((r) => r.account_id), [acc.id]);
  const log = await db.query(`SELECT account_id FROM webhook_log ORDER BY id DESC LIMIT 1`);
  assert.equal(log.rows[0].account_id, acc.id);
});

test('one venue admin cannot touch another venue', async () => {
  const p = client();
  await p('/api/platform/login', { method: 'POST', body: { password: 'platform' } });
  await p('/api/platform/accounts', { method: 'POST', body: { name: 'A', poster_account: 'aaa', password: 'password-a' } });
  await p('/api/platform/accounts', { method: 'POST', body: { name: 'B', poster_account: 'bbb', password: 'password-b' } });

  const a = client();
  assert.equal((await a('/api/admin/login', { method: 'POST', body: { account: 'aaa', password: 'wrong' } })).status, 401);
  assert.equal((await a('/api/admin/login', { method: 'POST', body: { account: 'aaa', password: 'password-a' } })).status, 200);

  const b = client();
  await b('/api/admin/login', { method: 'POST', body: { account: 'bbb', password: 'password-b' } });
  const bEmp = (await b('/api/admin/employees', { method: 'POST', body: { name: 'Сотрудник B' } })).data;

  const r = await a(`/api/admin/employees/${bEmp.id}`, { method: 'PATCH', body: { pin: '1234' } });
  assert.equal(r.status, 404);
  assert.ok(!(await a('/api/admin/employees')).data.some((e) => e.id === bEmp.id));

  const bStation = (await b('/api/admin/stations')).data[0];
  const dev = await a('/api/admin/devices', { method: 'POST', body: { name: 'x', station_id: bStation.id } });
  assert.equal(dev.status, 404);
});

test('a KDS screen only works with its own token', async () => {
  const p = client();
  await p('/api/platform/login', { method: 'POST', body: { password: 'platform' } });
  await p('/api/platform/accounts', { method: 'POST', body: { name: 'C', poster_account: 'ccc', password: 'password-c' } });
  const admin = client();
  await admin('/api/admin/login', { method: 'POST', body: { account: 'ccc', password: 'password-c' } });
  const dev = (await admin('/api/admin/devices', { method: 'POST', body: { name: 'Экран' } })).data;

  const kds = client();
  assert.equal((await kds('/api/kds/board', { headers: { 'x-device-token': 'nope' } })).status, 401);
  const ok = await kds('/api/kds/board', { headers: { 'x-device-token': dev.token } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.station.name, 'Все станции');
  // what the screen runs on is kept for support
  await kds('/api/kds/board', { headers: { 'x-device-token': dev.token, 'user-agent': 'Mozilla/5.0 (Linux; Android 11; SM-T505) PaprikaKDS' } });
  assert.match((await db.query('SELECT agent FROM devices WHERE id = $1', [dev.id])).rows[0].agent, /SM-T505/);
});

test('application webhook: a signed token update is applied, an unsigned one ignored, uninstall revokes', async () => {
  const crypto = await import('node:crypto');
  const p = client();
  await p('/api/platform/login', { method: 'POST', body: { password: 'platform' } });
  const acc = (await p('/api/platform/accounts', { method: 'POST', body: { name: 'D', poster_account: 'ddd', token: 'old' } })).data;
  const sign = (b) => crypto.createHash('md5')
    .update([b.account, b.object, b.object_id, b.action, b.data, b.time, 'poster-secret'].filter((x) => x !== undefined).join(';')).digest('hex');
  const hook = (b) => p('/webhooks/poster', { method: 'POST', body: b });
  const token = async () => (await db.query('SELECT poster_token FROM accounts WHERE id = $1', [acc.id])).rows[0].poster_token;
  const settle = () => new Promise((r) => setTimeout(r, 150));

  const forged = { account: 'ddd', object: 'application', object_id: 1, action: 'changed', time: '1', data: JSON.stringify({ access_token: 'evil' }), verify: 'x' };
  await hook(forged);
  await settle();
  assert.equal(await token(), 'old');

  const update = { account: 'ddd', object: 'application', object_id: 1, action: 'changed', time: '2', data: JSON.stringify({ access_token: 'new' }) };
  await hook({ ...update, verify: sign(update) });
  await settle();
  assert.equal(await token(), 'new');

  const removed = { account: 'ddd', object: 'application', object_id: 1, action: 'removed', time: '3' };
  await hook({ ...removed, verify: sign(removed) });
  await settle();
  assert.equal(await token(), null);
});

test('a venue that signs up through a dealer link belongs to that dealer', async () => {
  const p = client();
  await p('/api/platform/login', { method: 'POST', body: { password: 'platform' } });
  const partner = (await p('/api/platform/partners', { method: 'POST', body: { name: 'Dealer', code: 'dl', password: 'dealer-pass-1' } })).data;
  fakes.set('tok-viadealer', new FakePoster());
  const c = client();
  // /start with ?partner= puts the code into the signed state cookie
  const saved = config.poster.appId; config.poster.appId = '77';
  const start = await fetch(`${base}/auth/poster/start?preset=bar&partner=dl`, { redirect: 'manual' });
  config.poster.appId = saved;
  assert.equal(start.status, 302);
  const state = decodeURIComponent((start.headers.get('set-cookie') ?? '').match(/kds_oauth=([^;]+)/)?.[1] ?? '');
  assert.ok(state.startsWith('bar~dl.'), `state carries preset and dealer: ${state}`);
  const r = await c(`/auth/poster/callback?code=abc&account=viadealer`, { headers: { cookie: `kds_oauth=${encodeURIComponent(state)}` } });
  assert.equal(r.status, 302);
  const id = (await c('/api/admin/account')).data.id;
  const acc = (await db.query('SELECT partner_id FROM accounts WHERE id = $1', [id])).rows[0];
  assert.equal(acc.partner_id, partner.id);
  // an unknown dealer code is ignored, the venue still connects
  fakes.set('tok-nodealer', new FakePoster());
  const c2 = client();
  const st2 = oauthState('bar~nobody');
  assert.equal((await c2(`/auth/poster/callback?code=abc&account=nodealer`, { headers: { cookie: `kds_oauth=${encodeURIComponent(st2)}` } })).status, 302);
  assert.equal((await db.query('SELECT partner_id FROM accounts WHERE id = $1', [(await c2('/api/admin/account')).data.id])).rows[0].partner_id, null);
});
