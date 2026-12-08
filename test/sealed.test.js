// The venue's POS key at rest. The database — and so its nightly copies — holds
// the key sealed; what opens it is APP_SECRET, which lives in .env only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db } from './helpers.js';
import { startServer, pollUntil } from './server-helper.js';

const { sealKey, openKey, isSealed } = await import('../src/sealed.js');
const { sealStoredKeys, accountWithKey } = await import('../src/accounts.js');

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); await db.pool.end(); });

const stored = async (id) => (await db.query('SELECT poster_token FROM accounts WHERE id = $1', [id])).rows[0].poster_token;
const newVenue = async (p, token, pos_kind = 'poster') => (await p('/api/platform/accounts', { method: 'POST', body: { name: `V ${token}`, poster_account: `acc-${token}`, token, pos_kind } })).data;

// ---- the seal itself -------------------------------------------------------------

test('seal: a sealed key opens to what was sealed and does not show it', () => {
  const sealed = sealKey('https://demo:4321@api.example.com/?venues=1');
  assert.ok(isSealed(sealed));
  assert.ok(!sealed.includes('4321') && !sealed.includes('demo'));
  assert.equal(openKey(sealed), 'https://demo:4321@api.example.com/?venues=1');
});

test('seal: the same key sealed twice is two different texts', () => {
  assert.notEqual(sealKey('same-key'), sealKey('same-key'));
});

test('seal: a key stored before sealing existed is read as it is; nothing stays nothing', () => {
  assert.equal(openKey('861052:0123456789abcdef'), '861052:0123456789abcdef');
  assert.equal(sealKey(null), null);
  assert.equal(sealKey(''), null);
  assert.equal(openKey(null), null);
});

test('seal: a key sealed under another APP_SECRET is refused in words', () => {
  const foreign = sealKey('some-key', 'another-installation-secret-0123456789');
  assert.throws(() => openKey(foreign), /APP_SECRET/);
  assert.throws(() => openKey(`${sealKey('some-key').slice(0, -4)}AAAA`), /APP_SECRET/, 'a damaged text is refused the same way');
});

// ---- where the key is written and read ------------------------------------------------
// Only a key that holds a staff PIN is sealed: Paprika OS. A Poster token stays as it was,
// so a rollback of the server to an earlier version keeps every Poster venue receiving orders.

test('platform: a Paprika OS venue\'s key is stored sealed, and its engine works with the key itself', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-A', 'paprika');
  const row = await stored(acc.id);
  assert.ok(isSealed(row) && !row.includes('key-A'), 'no key in the open');
  assert.equal(openKey(row), 'key-A');
  assert.ok(s.fakes.has('key-A'), 'the POS client was made with the key, not with its sealed text');
  assert.ok(s.engines.get(acc.id));
});

test('platform: a Poster venue\'s token is stored as it is', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-P');
  assert.equal(await stored(acc.id), 'key-P');
  await p(`/api/platform/accounts/${acc.id}`, { method: 'PATCH', body: { token: 'key-P2' } });
  assert.equal(await stored(acc.id), 'key-P2');
  assert.ok(s.fakes.has('key-P2'));
});

test('platform: a replaced Paprika OS key is stored sealed too', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-B', 'paprika');
  await p(`/api/platform/accounts/${acc.id}`, { method: 'PATCH', body: { token: 'key-B2' } });
  const row = await stored(acc.id);
  assert.ok(isSealed(row) && !row.includes('key-B2'));
  assert.ok(s.fakes.has('key-B2'));
});

test('start: Paprika OS keys stored in the open are sealed, once; Poster tokens are left as they are', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-C', 'paprika');
  const poster = await newVenue(p, 'key-C-poster');
  await db.query('UPDATE accounts SET poster_token = $2 WHERE id = $1', [acc.id, 'plain-from-before']);
  assert.equal(await sealStoredKeys(), 1);
  const row = await stored(acc.id);
  assert.ok(isSealed(row) && !row.includes('plain-from-before'));
  assert.equal(await stored(poster.id), 'key-C-poster', 'the Poster token is not touched');
  assert.equal(await sealStoredKeys(), 0, 'nothing left in the open');
  assert.ok(await s.engines.restart(acc.id));
  assert.ok(s.fakes.has('plain-from-before'));
});

test('start: a key that no longer opens — the venue is not connected and its log says why', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-D', 'paprika');
  await db.query('UPDATE accounts SET poster_token = $2 WHERE id = $1', [acc.id, sealKey('key-D', 'another-installation-secret-0123456789')]);
  assert.equal(await s.engines.restart(acc.id), null);
  assert.equal(s.engines.health(acc.id).ok, false);
  const line = await pollUntil(async () => (await db.query(`SELECT message FROM sync_log WHERE account_id = $1 AND level = 'error' ORDER BY id DESC LIMIT 1`, [acc.id])).rows[0]);
  assert.match(line.message, /APP_SECRET/);
});

test('start: the single venue of .env is found by its key, sealed or not', async () => {
  const p = await s.platform();
  const acc = await newVenue(p, 'key-E', 'paprika');
  const poster = await newVenue(p, 'key-E-poster');
  assert.equal(await accountWithKey('key-E'), acc.id);
  assert.equal(await accountWithKey('key-E-poster'), poster.id);
  assert.equal(await accountWithKey('no-such-key'), null);
  assert.equal(await accountWithKey('no-such-key', 'acc-key-E'), acc.id, 'or by its account name');
});
