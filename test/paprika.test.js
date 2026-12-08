// The Paprika OS adapter without a database: what the client asks of the
// Paprika server and what it hands the sync engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.APP_SECRET ??= 'test-secret';
const { FakePaprika } = await import('./fake-paprika.js');
const { createPaprikaClient, parseConnection } = await import('../src/paprika/client.js');
const { normalizeTransaction, normalizeCatalogProduct, NO_WORKSHOP_ID } = await import('../src/paprika/normalize.js');
const { orderSource } = await import('../src/poster/normalize.js');
const { desiredUnits } = await import('../src/sync/reconcile.js');
const { posAdapter, POS_KINDS } = await import('../src/pos/index.js');

const win = { from: new Date('2026-12-01T00:00:00Z'), to: new Date('2026-12-04T00:00:00Z') };
const setup = (extra) => { const fake = new FakePaprika(); return { fake, client: createPaprikaClient(fake.connection(extra), { fetch: fake.fetch }) }; };
const open = (client) => client.getTransactions({ ...win, status: 1 });

// ---- the connection string ---------------------------------------------------------

test('connection: account, PIN, servers, venues and language come from one string', () => {
  const c = parseConnection('https://demo:4321@beta.api.paprika-digital.com/?venues=1,5&lang=ru');
  assert.deepEqual(c, { api: 'https://beta.api.paprika-digital.com', node: 'https://beta.node.paprika-digital.com', account: 'demo', pin: '4321', venues: [1, 5], lang: 'ru', tz: 'Europe/Tallinn' });
  assert.equal(parseConnection('https://demo:4321@api.fake/?tz=Europe/Riga').tz, 'Europe/Riga');
  assert.equal(parseConnection('https://demo:4321@api.fake/?node=node.fake').node, 'https://node.fake');
  assert.equal(parseConnection('https://demo:4321@api.fake/').lang, 'et');
});

test('connection: a string without account or PIN is refused in words', () => {
  assert.throws(() => parseConnection('abc'), /Paprika/);
  assert.throws(() => parseConnection('https://api.fake/'), /PIN/);
});

// ---- the adapter is registered -----------------------------------------------------

test('adapter: «paprika» is a POS kind next to Poster', () => {
  assert.ok(POS_KINDS.includes('paprika'));
  const a = posAdapter('paprika');
  assert.equal(a.label, 'Paprika OS');
  for (const fn of ['createClient', 'normalizeTransaction', 'normalizeCatalogProduct', 'normalizeRecipe', 'cookingSeconds']) assert.equal(typeof a[fn], 'function', fn);
});

// ---- open orders ---------------------------------------------------------------------

test('open orders: signs in with the account and PIN and returns the live list', async () => {
  const { fake, client } = setup();
  const id = fake.order({ table_name: 'A5' });
  const list = await open(client);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, id);
  assert.equal(list[0].status, 1);
  assert.equal(list[0].table_name, 'A5');
  assert.equal(fake.logins, 1);
  const login = fake.calls.find((c) => c.path.endsWith('/loginApp'));
  assert.deepEqual(login.body, { user_name: 'demo', password: '4321' });
});

test('open orders: nothing about the guest leaves the client', async () => {
  const { fake, client } = setup();
  fake.order({ source: 'web_site', type: 'delivery' });
  const text = JSON.stringify(await open(client));
  for (const secret of ['Kristina', '55512345', 'Pikk 1', 'k@example.com', 'anna@example.com']) assert.ok(!text.includes(secret), secret);
});

test('open orders: only dishes sent to the kitchen, each with its workshop', async () => {
  const { fake, client } = setup();
  fake.order({ lines: [fake.line({ product_id: 20, name: 'Burger' }), fake.line({ product_id: 52, name: 'Cappuccino' }), fake.line({ product_id: 21, name: 'Fries', sent: false })] });
  const [o] = await open(client);
  assert.deepEqual(o.products.map((p) => [p.product_id, p.workshop_id]), [[20, 2], [52, 1]]);
});

test('open orders: the first read follows the portions of a long live list', async () => {
  const { fake, client } = setup();
  for (let i = 0; i < 65; i++) fake.order();
  assert.equal((await open(client)).length, 65);
});

test('open orders: the next read asks only what changed after the cursor', async () => {
  const { fake, client } = setup();
  const a = fake.order({ table_name: '1' });
  await open(client);
  const b = fake.order({ table_name: '2' });
  fake.edit(a, (o) => o.lines.push(fake.line({ product_id: 52, name: 'Cappuccino' })));
  const list = await open(client);
  const last = fake.calls.filter((c) => c.path.endsWith('/orders/changes')).pop();
  assert.equal(last.query.get('after'), '101');
  assert.deepEqual(list.map((o) => o.id).sort(), [a, b]);
  assert.equal(list.find((o) => o.id === a).products.length, 2);
});

test('open orders: an order older than the window is left out', async () => {
  const { fake, client } = setup();
  fake.order({ created_at: '2026-10-01 10:00:00' });
  const fresh = fake.order();
  assert.deepEqual((await open(client)).map((o) => o.id), [fresh]);
});

test('open orders: a venue list in the connection limits the feed to those venues', async () => {
  const { fake, client } = setup('&venues=1');
  fake.restaurants.push({ id: 5, name: 'Second', slug: 'second' });
  fake.order({ restaurant_id: 5 });
  const mine = fake.order({ restaurant_id: 1 });
  assert.deepEqual((await open(client)).map((o) => o.id), [mine]);
});

test('open orders: a cancelled order still on the live list comes as removed', async () => {
  const { fake, client } = setup();
  const id = fake.order();
  await open(client);
  fake.cancel(id);
  const [o] = await open(client);
  assert.equal(o.status, 3);
});

test('closed: an order that left the live list comes once more as closed, then is gone', async () => {
  const { fake, client } = setup();
  const id = fake.order();
  await open(client);
  fake.complete(id);
  const list = await open(client);
  assert.deepEqual(list.map((o) => [o.id, o.status]), [[id, 2]]);
  assert.equal(list[0].products.length, 1, 'the kitchen may still be cooking it');
  assert.deepEqual(await open(client), []);
  assert.equal((await client.getTransaction(id)).status, 2);
});

test('closed: paid and closed between two reads — the kitchen still gets it', async () => {
  const { fake, client } = setup();
  await open(client);
  const id = fake.order();
  fake.complete(id);
  assert.deepEqual((await open(client)).map((o) => [o.id, o.status, o.products.length]), [[id, 2, 1]]);
});

test('closed: a deleted order is «not found»', async () => {
  const { fake, client } = setup();
  const id = fake.order();
  await open(client);
  fake.remove(id);
  assert.deepEqual(await open(client), []);
  assert.equal(await client.getTransaction(id), null);
});

test('feed: «reset» drops what the client held', async () => {
  const { fake, client } = setup();
  const old = fake.order();
  await open(client);
  fake.orders.get(old).live = false; // left the list while the cursor was too old to say so
  const fresh = fake.order();
  fake.forceReset = true;
  assert.deepEqual((await open(client)).map((o) => o.id), [fresh]);
});

test('feed: two reads that start together are one read of the feed', async () => {
  const { fake, client } = setup();
  const id = fake.order();
  await open(client);
  fake.complete(id);
  const feedCalls = () => fake.calls.filter((c) => c.path.endsWith('/orders/changes')).length;
  const before = feedCalls();
  const [a, b] = await Promise.all([open(client), open(client)]);
  assert.equal(feedCalls() - before, 1);
  assert.equal(a.length + b.length, 1, 'the closed order is handed over once');
});

test('feed: switched off for the account — an error that says so', async () => {
  const { fake, client } = setup();
  fake.feedEnabled = false;
  await assert.rejects(open(client), (e) => /лента заказов/i.test(e.message) && e.retryable === false);
});

// ---- the session -----------------------------------------------------------------------

test('session: a token that ran out is replaced and the request repeated', async () => {
  const { fake, client } = setup();
  fake.order();
  await open(client);
  fake.expireTokens();
  fake.order();
  assert.equal((await open(client)).length, 2);
  assert.equal(fake.logins, 2);
});

test('session: calls that start together sign in once', async () => {
  const { fake, client } = setup();
  fake.order();
  await Promise.all([open(client), client.getProducts(), client.getEmployees(), client.getSpots()]);
  assert.equal(fake.logins, 1);
});

test('session: a token about to run out is traded for a fresh one without the PIN', async () => {
  const fake = new FakePaprika();
  let clock = Date.parse('2026-12-02T10:00:00Z');
  const client = createPaprikaClient(fake.connection(), { fetch: fake.fetch, now: () => clock });
  await open(client);
  clock += 58 * 60000;
  await open(client);
  assert.equal(fake.logins, 1);
  assert.equal(fake.calls.filter((c) => c.path.endsWith('/auth/user/refresh')).length, 1);
});

test('session: a wrong PIN is an «unauthorized» error that polling does not repeat as sign-ins', async () => {
  const { fake, client } = setup();
  fake.pin = '0000';
  await assert.rejects(open(client), (e) => /unauthorized/i.test(e.message) && e.retryable === false);
  await assert.rejects(open(client), /unauthorized/i);
  assert.equal(fake.logins, 1, 'the PIN sign-in is rate-limited on the server: one try, then wait');
});

// ---- catalog ------------------------------------------------------------------------------

test('catalog: dishes of the menu with their workshop, category and photo', async () => {
  const { client } = setup('&lang=ru');
  const products = (await client.getProducts()).map(normalizeCatalogProduct);
  assert.deepEqual(products.find((p) => p.id === 52),
    { id: 52, name: 'Капучино', category: 'Напитки', workshopId: 1, hidden: false, modifications: {}, photo: 'https://cdn.fake/52.jpeg', cookingSeconds: null, description: null, recipe: null });
  assert.equal(products.find((p) => p.id === 21).category, 'Гарниры', 'a dish of a sub-category');
  assert.equal(products.find((p) => p.id === 21).workshopId, 2);
});

test('catalog: a dish the menu does not show is not invented, its order line still names the workshop', async () => {
  const { fake, client } = setup();
  fake.workshops[1].product_ids.push(77);
  assert.equal((await client.getProducts()).find((x) => x.id === 77), undefined);
  fake.order({ lines: [fake.line({ product_id: 77, name: 'Päevasupp' })] });
  assert.deepEqual((await open(client))[0].products.map((p) => [p.name, p.workshop_id]), [['Päevasupp', 2]]);
});

test('catalog: workshops, venues, staff and the venue time zone', async () => {
  const { client } = setup();
  assert.deepEqual((await client.getWorkshops()).slice(0, 2), [{ id: 1, name: 'Bar' }, { id: 2, name: 'Kitchen' }]);
  assert.deepEqual(await client.getSpots(), [{ id: 1, name: 'Mr Burger' }]);
  assert.deepEqual(await client.getEmployees(), [{ id: 33, name: 'Anna', role_name: 'Manager' }, { id: 7, name: 'Johanna', role_name: null }]);
  assert.equal((await client.getSettings()).timezones, 'Europe/Tallinn');
  assert.deepEqual(await client.getProduct(52), { ingredients: [] });
});

// A dish may have no workshop. The till prints it on the kitchen printer with no workshops chosen;
// the screens get it under a workshop of its own, so the venue chooses its station and is warned when nobody takes it.
test('catalog: «no workshop» is a workshop of its own, named in the venue language', async () => {
  assert.deepEqual((await setup().client.getWorkshops()).at(-1), { id: NO_WORKSHOP_ID, name: 'Ilma tsehhita' });
  assert.equal((await setup('&lang=ru').client.getWorkshops()).at(-1).name, 'Без цеха');
  assert.equal((await setup('&lang=fi').client.getWorkshops()).at(-1).name, 'No workshop');
});

test('catalog: a dish without a workshop belongs to «no workshop», on the menu and in an order', async () => {
  const { fake, client } = setup();
  fake.menu[0].products.push({ id: 60, name: { et: 'Vesi' }, image_webp_url: '', is_disabled: false, groupModifications: [] });
  assert.equal((await client.getProducts()).map(normalizeCatalogProduct).find((p) => p.id === 60).workshopId, NO_WORKSHOP_ID);
  fake.order({ lines: [fake.line({ product_id: 60, name: 'Vesi' })] });
  const [raw] = await open(client);
  assert.deepEqual(normalizeTransaction(raw).products.map((l) => [l.name, l.workshopId]), [['Vesi', NO_WORKSHOP_ID]]);
});

// ---- the order as the screens need it ----------------------------------------------------------

const normalized = async (orderOpts, extra) => {
  const { fake, client } = setup(extra);
  fake.order(orderOpts);
  const [raw] = await open(client);
  return normalizeTransaction(raw, { timeZone: 'Europe/Tallinn' });
};

test('order: a table order from the till', async () => {
  const f = new FakePaprika();
  const t = await normalized({ table_name: 'A5', guests: 3, comment: 'kiire', lines: [
    f.line({ product_id: 20, name: 'Burger', quantity: 2, mods: ['Juust', { name: { et: 'Peekon' }, quantity: 2 }], comments: ['ilma sibulata'], guest: 2, course: 2 })] });
  assert.equal(t.status, 1);
  assert.equal(t.tableName, 'A5');
  assert.equal(t.serviceMode, 1);
  assert.equal(t.guests, 3);
  assert.equal(t.comment, 'kiire');
  assert.deepEqual([t.waiterId, t.waiterName, t.spotId], [33, 'Anna', 1]);
  assert.equal(t.openedAt.toISOString(), '2026-12-02T10:30:00.000Z', '12:30 in Tallinn');
  assert.equal(t.dueAt, null);
  const [line] = t.products;
  assert.deepEqual([line.productId, line.num, line.name, line.workshopId, line.guestNumber, line.comment], [20, 2, 'Burger', 2, 2, 'ilma sibulata']);
  assert.deepEqual(line.addons, ['Juust', 'Peekon ×2']);
  assert.deepEqual(t.courses, { 20: 2 });
  assert.equal(t.raw.id, t.id);
});

test('order: the same dish with other add-ons, note or guest is another line of the card', async () => {
  const f = new FakePaprika();
  const t = await normalized({ lines: [f.line(), f.line(), f.line({ mods: ['Juust'] }), f.line({ comments: ['ilma'] }), f.line({ guest: 2 })] });
  const keys = t.products.map((p) => p.key);
  assert.equal(keys[0], keys[1], 'two equal lines are two portions of one row');
  assert.equal(new Set(keys).size, 4);
});

test('order: a Bolt order names its source and number the way the screens read it', async () => {
  const t = await normalized({ source: 'bolt', type: 'bolt_delivery', number: '7', aggregator_order_id: 'ABC-12', comment: 'no onion', user: null });
  assert.equal(t.comment, '12:30 Bolt / №7 ABC-12 / no onion');
  assert.deepEqual(orderSource(t.comment), { source: 'Bolt', client: '№7 ABC-12', preorder: false, time: '12:30', extra: 'no onion' });
  assert.equal(t.serviceMode, 3);
});

test('order: site and app orders are told apart from the till', async () => {
  assert.match((await normalized({ source: 'web_site', type: 'takeaway', number: '2' })).comment, /^12:30 Сайт \/ №2$/);
  assert.match((await normalized({ source: 'app_mobile', type: 'takeaway', number: '3' })).comment, /^12:30 App \/ №3$/);
  assert.equal((await normalized({ source: 'till', type: 'takeaway', number: '4' })).comment, null);
});

test('order: an order without a table carries its number for the card', async () => {
  assert.equal((await normalized({ source: 'till', type: 'takeaway', number: '4' })).raw.client_name, '№4');
  assert.equal((await normalized({ table_name: 'A5' })).raw.client_name, undefined);
});

test('order: takeaway and delivery carry the time the guest expects it', async () => {
  const t = await normalized({ source: 'web_site', type: 'takeaway', delivery_datetime: '2026-12-02 13:15:00' });
  assert.equal(t.serviceMode, 2);
  assert.equal(t.dueAt.toISOString(), '2026-12-02T11:15:00.000Z');
});

test('order: a pre-order says so with its time', async () => {
  const t = await normalized({ source: 'wolt', type: 'wolt_delivery', number: '9', pre_order: true, delivery_datetime: '2026-12-02 18:19:00' });
  assert.match(t.comment, /^PREORDER 18:19 Wolt \/ №9$/);
  assert.equal(orderSource(t.comment).preorder, true);
});

test('order: a table order has no due time even when the server sends one', async () => {
  assert.equal((await normalized({ table_name: 'A5', delivery_datetime: '2026-12-02 13:15:00' })).dueAt, null);
});

test('order: the send counter grows with every send to the kitchen', async () => {
  const f = new FakePaprika();
  const one = await normalized({ lines: [f.line({ sentAt: 1000 })] });
  const two = await normalized({ lines: [f.line({ sentAt: 1000 }), f.line({ sentAt: 1060 })] });
  assert.ok(two.sentCount > one.sentCount);
});

test('order: a line name given in several languages is shown in the venue language', async () => {
  const f = new FakePaprika();
  const t = await normalized({ lines: [f.line({ name: { et: 'Supp', ru: 'Суп' }, mods: [{ name: { et: 'Leib', ru: 'Хлеб' } }] })] }, '&lang=ru');
  assert.deepEqual([t.products[0].name, t.products[0].addons], ['Суп', ['Хлеб']]);
});

// ---- the engine takes the add-ons the adapter gives ---------------------------------------

test('units: add-ons named by the adapter reach the portion as they are', () => {
  const t = { status: 1, spotId: 1, courses: {}, products: [
    { productId: 20, key: '20:x', num: 1, name: 'Burger', modKey: '0', modName: null, addons: ['Juust', 'Peekon ×2'], comment: 'ilma sibulata', workshopId: 2, guestNumber: null }] };
  const { wanted } = desiredUnits(t, { catalog: new Map(), stationFor: () => 7, settings: {} });
  const u = wanted.get('20:x');
  assert.deepEqual(u.addons, ['Juust', 'Peekon ×2']);
  assert.equal(u.modifiers, 'Juust, Peekon ×2 · ilma sibulata');
});
