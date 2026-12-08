// A Paprika OS venue end to end against the database: the fake Paprika server,
// the real client, the real sync engine, the units the screens show.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { db, resetDb, unitsOf } from './helpers.js';

const { FakePaprika } = await import('./fake-paprika.js');
const { createPaprikaClient } = await import('../src/paprika/client.js');
const { SyncEngine } = await import('../src/sync/engine.js');
const { posAdapter } = await import('../src/pos/index.js');
const { createAccount } = await import('../src/accounts.js');
const { NO_WORKSHOP_ID } = await import('../src/paprika/normalize.js');
const { stationResolver } = await import('../src/sync/reconcile.js');

before(resetDb);
after(() => db.pool.end());

// "now" on the Paprika API's clock, as the server writes it.
const wall = (d = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Tallinn', dateStyle: 'short', timeStyle: 'medium' }).format(d);

async function venue() {
  const fake = new FakePaprika();
  fake.clock = () => wall();
  const acc = await createAccount({ name: 'Paprika venue', token: fake.connection(), preset: 'restaurant', posKind: 'paprika' });
  const engine = new SyncEngine({ accountId: acc.id, poster: createPaprikaClient(fake.connection(), { fetch: fake.fetch }), adapter: posAdapter('paprika') });
  // The API's clock ticks in seconds: the venue has been on the KDS for a minute already.
  await db.query(`UPDATE settings SET value = $2 WHERE account_id = $1 AND key = 'kds_started_at'`, [acc.id, JSON.stringify(new Date(Date.now() - 60000).toISOString())]);
  await engine.syncCatalog();
  // The venue's workshops are named in another language than the stations: the admin ties them by hand.
  await db.query(`UPDATE stations SET workshop_ids = '{2}' WHERE account_id = $1 AND name = 'Кухня'`, [acc.id]);
  await db.query(`UPDATE stations SET workshop_ids = '{1}' WHERE account_id = $1 AND name = 'Бар'`, [acc.id]);
  await engine.loadStations();
  const stations = Object.fromEntries((await db.query('SELECT id, name FROM stations WHERE account_id = $1', [acc.id])).rows.map((s) => [s.id, s.name]));
  const v = { accountId: acc.id, fake, engine, stations };
  v.order = (opts = {}) => fake.order({ created_at: wall(), ...opts });
  v.units = async (id) => (await unitsOf(v, id)).map((u) => ({ name: u.name, station: stations[u.station_id], status: u.status, modifiers: u.modifiers }));
  return v;
}

test('paprika: dishes sent to the kitchen reach the station of their workshop', async () => {
  const v = await venue();
  const id = v.order({ table_name: 'A5', lines: [
    v.fake.line({ product_id: 20, name: 'Burger', quantity: 2, mods: ['Juust'], comments: ['ilma sibulata'] }),
    v.fake.line({ product_id: 52, name: 'Cappuccino' }),
    v.fake.line({ product_id: 21, name: 'Friikartulid', sent: false })] });
  await v.engine.pollOpen();
  assert.deepEqual(await v.units(id), [
    { name: 'Burger', station: 'Кухня', status: 'new', modifiers: 'Juust · ilma sibulata' },
    { name: 'Burger', station: 'Кухня', status: 'new', modifiers: 'Juust · ilma sibulata' },
    { name: 'Cappuccino', station: 'Бар', status: 'new', modifiers: null },
  ]);
  const t = (await db.query('SELECT table_name, waiter_name, spot_id, status FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2', [v.accountId, id])).rows[0];
  assert.deepEqual(t, { table_name: 'A5', waiter_name: 'Anna', spot_id: 1, status: 1 });
});

// What the admin's «Цеха без экрана» warning is built from: the workshops no station takes.
const workshopsWithoutScreen = async (accountId) => {
  const stations = (await db.query('SELECT * FROM stations WHERE account_id = $1', [accountId])).rows;
  const workshops = (await db.query('SELECT poster_workshop_id AS id, name FROM workshops WHERE account_id = $1 ORDER BY id', [accountId])).rows;
  const resolve = stationResolver(stations, new Map(workshops.map((w) => [w.id, w.name])));
  return workshops.filter((w) => !resolve(w.id)).map((w) => w.name);
};

test('paprika: a dish without a workshop — every station has its workshops, the admin is told nobody takes it', async () => {
  const v = await venue();
  assert.deepEqual(await workshopsWithoutScreen(v.accountId), ['Ilma tsehhita']);
});

test('paprika: a dish without a workshop reaches the station that took «no workshop»', async () => {
  const v = await venue();
  await db.query(`UPDATE stations SET workshop_ids = $2 WHERE account_id = $1 AND name = 'Кухня'`, [v.accountId, [2, NO_WORKSHOP_ID]]);
  await v.engine.loadStations();
  const id = v.order({ table_name: '3', lines: [v.fake.line({ product_id: 60, name: 'Vesi' }), v.fake.line({ product_id: 52, name: 'Cappuccino' })] });
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(id)).map((u) => [u.name, u.station]), [['Vesi', 'Кухня'], ['Cappuccino', 'Бар']]);
  assert.deepEqual(await workshopsWithoutScreen(v.accountId), []);
});

test('paprika: nothing about the guest is stored', async () => {
  const v = await venue();
  v.order({ source: 'web_site', type: 'delivery' });
  await v.engine.pollOpen();
  const { rows } = await db.query('SELECT row_to_json(t)::text AS all FROM transactions t WHERE account_id = $1', [v.accountId]);
  for (const secret of ['Kristina', '55512345', 'Pikk 1', 'k@example.com']) assert.ok(!rows[0].all.includes(secret), secret);
});

test('paprika: a dish sent later joins the order; a dish taken off is cancelled on the screen', async () => {
  const v = await venue();
  const id = v.order({ table_name: '1', lines: [v.fake.line({ product_id: 20, name: 'Burger' })] });
  await v.engine.pollOpen();
  v.fake.edit(id, (o) => { o.lines[0].cook_status_dish = 'sent_to_kitchen'; o.lines.push(v.fake.line({ product_id: 52, name: 'Cappuccino' })); });
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(id)).map((u) => [u.name, u.status]), [['Burger', 'new'], ['Cappuccino', 'new']]);
  v.fake.edit(id, (o) => o.lines.shift());
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(id)).map((u) => [u.name, u.status]), [['Burger', 'cancelled'], ['Cappuccino', 'new']]);
});

test('paprika: a paid and closed order keeps its dishes for the kitchen; a cancelled one drops them', async () => {
  const v = await venue();
  const paid = v.order({ type: 'takeaway' });
  const cancelled = v.order({ source: 'bolt', type: 'bolt_delivery' });
  await v.engine.pollOpen();
  v.fake.complete(paid);
  v.fake.cancel(cancelled);
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(paid)).map((u) => u.status), ['new']);
  assert.deepEqual((await v.units(cancelled)).map((u) => u.status), ['cancelled']);
  const st = (await db.query('SELECT poster_transaction_id AS id, status FROM transactions WHERE account_id = $1 ORDER BY 1', [v.accountId])).rows;
  assert.deepEqual(st.map((r) => [Number(r.id), r.status]), [[paid, 2], [cancelled, 3]]);
});

test('paprika: an order paid and closed between two polls still reaches the kitchen', async () => {
  const v = await venue();
  await v.engine.pollOpen();
  const id = v.order({ type: 'takeaway' });
  v.fake.complete(id);
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(id)).map((u) => [u.name, u.status]), [['Burger', 'new']]);
});

test('paprika: an order removed on the server leaves the screens', async () => {
  const v = await venue();
  const id = v.order();
  await v.engine.pollOpen();
  v.fake.remove(id);
  await v.engine.pollOpen();
  await v.engine.pollOpen();
  assert.deepEqual((await v.units(id)).map((u) => u.status), ['cancelled']);
});

test('paprika: a Bolt order is shown as Bolt with its number', async () => {
  const v = await venue();
  const id = v.order({ source: 'bolt', type: 'bolt_delivery', number: '7', aggregator_order_id: 'ABC-12', user: null });
  await v.engine.pollOpen();
  const { getBoard } = await import('../src/units.js');
  const device = (await db.query(`INSERT INTO devices (account_id, name, station_id, token_hash) VALUES ($1, 'все', NULL, $2) RETURNING id, account_id, station_id`, [v.accountId, Math.random().toString()])).rows[0];
  const card = (await getBoard(device)).tickets.find((t) => Number(t.transaction_id) === id);
  assert.equal(card.aggregator.name, 'Bolt Food');
  assert.equal(card.aggregator.client, '№7 ABC-12');
  assert.equal(card.service_mode, 3);
});
