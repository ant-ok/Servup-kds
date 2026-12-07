// The error journal: one row per kind, venue known from the screen or the admin,
// a burst from one address capped, Telegram only for new or returning kinds.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, pollUntil } from './server-helper.js';
import { recordError, setErrorAlerts, fingerprintOf } from '../src/errors.js';
import { logEvent } from '../src/sync/engine.js';

let s;
before(async () => { s = await startServer(); });
after(async () => { setErrorAlerts(null); await s.close(); await s.db.pool.end(); });

const rows = async () => (await s.db.query('SELECT * FROM error_log ORDER BY id')).rows;

test('the same error with other numbers is one row with a counter; a resolved one reopens and alerts again', async () => {
  await s.db.query('DELETE FROM error_log');
  const sent = [];
  setErrorAlerts(async (text) => { sent.push(text); });
  await recordError({ source: 'server', message: 'check 433493 not found', stack: 'Error\n    at findCheck (/app/src/pos.js:40:11)' });
  await recordError({ source: 'server', message: 'check 433494 not found', stack: 'Error\n    at findCheck (/app/src/pos.js:41:3)' });
  let r = await rows();
  assert.equal(r.length, 1);
  assert.equal(r[0].count, 2);
  assert.equal(sent.length, 1, 'a known kind does not alert twice');
  assert.match(sent[0], /Новая ошибка · server/);
  // resolved, then it comes back
  const p = await s.platform();
  assert.deepEqual((await p(`/api/platform/errors/${r[0].id}/resolve`, { method: 'POST' })).data, { ok: true });
  assert.equal((await p('/api/platform/errors')).data.length, 0, 'resolved rows are hidden by default');
  assert.equal((await p('/api/platform/errors?resolved=1')).data.length, 1);
  await recordError({ source: 'server', message: 'check 1 not found', stack: 'Error\n    at findCheck (/app/src/pos.js:40:11)' });
  r = await rows();
  assert.equal(r[0].resolved_at, null, 'it reopened');
  assert.equal(r[0].count, 3);
  // the 30-minute window per kind keeps the second alert back
  assert.equal(sent.length, 1);
  assert.notEqual(fingerprintOf({ source: 'screen', message: 'x' }), fingerprintOf({ source: 'admin', message: 'x' }));
  setErrorAlerts(null);
});

test('browser errors: the screen token and the admin cookie name the venue; noise is dropped; 30 a minute per address', async () => {
  await s.db.query('DELETE FROM error_log');
  const v = await s.venue();
  const dev = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: v.stations[0].id } })).data;
  const anon = s.client();
  assert.equal((await anon('/api/client-errors', { method: 'POST', body: { source: 'screen', message: 'x is undefined', stack: 'TypeError\n at render (kds.js:10:2)', token: dev.token, page: '/kds/' } })).status, 204);
  await v.admin('/api/client-errors', { method: 'POST', body: { source: 'admin', message: 'cannot read name', page: '/admin/' } });
  await anon('/api/client-errors', { method: 'POST', body: { source: 'site', message: 'ResizeObserver loop limit exceeded' } });
  await anon('/api/client-errors', { method: 'POST', body: { source: 'bogus', message: 'stranger' } });
  await pollUntil(async () => (await rows()).length === 3);
  const r = await rows();
  const by = Object.fromEntries(r.map((x) => [x.message, x]));
  assert.equal(by['x is undefined'].account_id, v.acc.id);
  assert.equal(by['x is undefined'].context.device, 'Кухня');
  assert.equal(by['cannot read name'].account_id, v.acc.id);
  assert.equal(by.stranger.source, 'site', 'an unknown source is filed under the site');
  assert.equal(by.stranger.account_id, null);
  // a flood from one address stops at 30 a minute
  for (let i = 0; i < 40; i++) await anon('/api/client-errors', { method: 'POST', body: { message: `flood ${i} ${'x'.repeat(i)}` } });
  await new Promise((res) => setTimeout(res, 300));
  const flood = (await rows()).filter((x) => x.message.startsWith('flood'));
  assert.ok(flood.length <= 30 && flood.length >= 20, `capped: ${flood.length}`);
});

test('a sync error with Poster lands in the journal under its venue', async () => {
  await s.db.query('DELETE FROM error_log');
  const v = await s.venue();
  logEvent(v.acc.id, 'error', 'open', 'Poster timeout after 8000 ms');
  logEvent(v.acc.id, 'warn', 'open', 'slow answer');
  await pollUntil(async () => (await rows()).length === 1);
  const r = await rows();
  assert.equal(r[0].source, 'sync');
  assert.equal(r[0].account_id, v.acc.id);
  assert.match(r[0].message, /open: Poster timeout/);
});

test('every page loads the error collector', async () => {
  for (const page of ['/kds/', '/admin/', '/platform/', '/partner/', '/pickup/', '/']) {
    assert.match((await s.client()(page)).data, /<script src="\/err\.js"><\/script>/, page);
  }
  assert.equal((await s.client()('/err.js', { raw: true })).status, 200);
});

test('the bot token is entered on the platform page: a wrong one is refused, the page never sees it back', async () => {
  const p = await s.platform();
  assert.equal((await p('/api/platform/settings', { method: 'PUT', body: { telegram_bot_token: 'hello' } })).status, 400);
  const st = (await p('/api/platform/settings')).data;
  assert.equal(st.telegram_bot, false);
  assert.equal(JSON.stringify(st).includes('token'), false, 'no token in the answer');
  assert.equal((await p('/api/platform/telegram/code', { method: 'POST' })).status, 400, 'no code without a bot');
});
