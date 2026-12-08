// Pure functions: parsing Poster payloads, signatures, station routing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.POSTER_APP_SECRET ??= 'poster-secret';
const n = await import('../src/poster/normalize.js');
const { verifyWebhook, classifyWebhook, webhookData } = await import('../src/poster/webhook.js');
const { stationResolver, desiredUnits } = await import('../src/sync/reconcile.js');

test('parseDate: ms, seconds, SQL datetime, empty and "0"', () => {
  assert.equal(n.parseDate('1700000000000').toISOString(), '2023-11-14T22:13:20.000Z');
  assert.equal(n.parseDate(1700000000).toISOString(), '2023-11-14T22:13:20.000Z');
  assert.equal(n.parseDate('2024-01-02 03:04:05').getFullYear(), 2024);
  // a wall-clock string is the venue's local time, not the server's
  assert.equal(n.parseDate('2026-07-01 10:00:00', 'Europe/Tallinn').toISOString(), '2026-07-01T07:00:00.000Z', 'summer: UTC+3');
  assert.equal(n.parseDate('2026-01-15 10:00:00', 'Europe/Tallinn').toISOString(), '2026-01-15T08:00:00.000Z', 'winter: UTC+2');
  assert.equal(n.parseDate('2026-01-15 10:00', 'Asia/Almaty').toISOString(), '2026-01-15T05:00:00.000Z');
  const tx = n.normalizeTransaction({ transaction_id: '1', date_start: '2026-07-01 23:30:00' }, { timeZone: 'Europe/Tallinn' });
  assert.equal(tx.openedAt.toISOString(), '2026-07-01T20:30:00.000Z');
  for (const v of [null, undefined, '', '0', 0, 'nonsense']) assert.equal(n.parseDate(v), null, String(v));
});

test('modificationKey: none, variant id, dish JSON', () => {
  assert.equal(n.modificationKey({ modification_id: '0' }), '0');
  // a dish: the id fields read "0" while the modifier list sits in `modification`
  assert.equal(n.modificationKey({ modification_id: '0', modificator_id: '0', modification: '[{"m":5,"a":1}]' }), '[{"m":5,"a":1}]');
  assert.equal(n.modificationKey({ modification_id: '0', modification: [{ m: 5, a: 1 }] }), '[{"m":5,"a":1}]');
  assert.equal(n.modificationKey({ modification_id: '0', modification: [] }), '0');
  assert.equal(n.modificationKey({}), '0');
  assert.equal(n.modificationKey({ modification_id: '7' }), '7');
  assert.equal(n.modificationKey({ modification: '[]' }), '0');
  assert.equal(n.modificationKey({ modification: [{ m: 1, a: 1 }] }), '[{"m":1,"a":1}]');
});

test('normalizeProductLine reads alternate field names', () => {
  const l = n.normalizeProductLine({ dish_id: '5', count: '3', product_name: 'Суп', workshop_id: '2', modificator_name: 'Острый' });
  assert.deepEqual([l.productId, l.num, l.name, l.workshopId, l.modName, l.key], [5, 3, 'Суп', 2, 'Острый', '5:0']);
});

test('normalizeTransaction: fields, money in kopecks, register from history, sends counted', () => {
  const t = n.normalizeTransaction({
    transaction_id: '42', status: '2', table_name: '7', user_id: '3', name: 'Анна', guests_count: '4',
    transaction_comment: 'без льда', date_start: '1700000000000', date_close: '1700000600000',
    sum: '150000', payed_sum: '149950', spot_id: '1',
    products: [{ product_id: '10', modification_id: '0', num: '2' }],
    history: [
      { type_history: 'open', spot_tablet_id: '3', time: '1700000000000' },
      { type_history: 'sendtokitchen', time: '1700000100000' },
      { type_history: 'additem', time: '1700000200000' },
      { type_history: 'sendtokitchen', time: '1700000300000' },
    ],
  });
  assert.equal(t.id, 42);
  assert.equal(t.status, 2);
  assert.equal(t.sum, 1500);
  assert.equal(t.payedSum, 1499.5);
  assert.equal(t.tabletId, 3);
  assert.equal(t.sentCount, 2);
  assert.equal(t.guests, 4);
  assert.equal(t.closedAt.toISOString(), '2023-11-14T22:23:20.000Z');
  assert.equal(t.products[0].num, 2);
});

test('normalizeTransaction without history: sentCount unknown, no register', () => {
  const t = n.normalizeTransaction({ transaction_id: '1', products: [] });
  assert.equal(t.sentCount, null);
  assert.equal(t.tabletId, null);
  assert.equal(t.status, 1, 'missing status defaults to open');
});

test('dueTime: delivery time from the check history, only for delivery/takeaway and only when later than the order', () => {
  const base = { transaction_id: '5', date_start: '2026-11-29 12:00:00', products: [{ product_id: '1', num: '1', guestNumber: 2 }] };
  // written a minute after opening: a real change by the waiter
  const hist = (dt, at = '1795946460000') => [{ type_history: 'open', time: '1795946400000', spot_tablet_id: '1' }, { type_history: 'changedeliveryinfo', time: at, value_text: { deliveryTime: dt } }];
  const tz = { timeZone: 'Europe/Tallinn' };
  const d = n.normalizeTransaction({ ...base, service_mode: '3', history: hist('2026-11-29 12:40:00') }, tz);
  assert.equal(d.dueAt.toISOString(), '2026-11-29T10:40:00.000Z');
  assert.equal(d.products[0].guestNumber, 2, 'guest number per line');
  assert.equal(n.normalizeTransaction({ ...base, service_mode: '1', history: hist('2026-11-29 12:40:00') }, tz).dueAt, null, 'dine-in: no due time');
  assert.equal(n.normalizeTransaction({ ...base, service_mode: '2', history: hist('2026-11-29 12:01:00') }, tz).dueAt, null, 'the opening time Poster writes by default is not a due time');
  assert.equal(n.normalizeTransaction({ ...base, service_mode: '3' }, tz).dueAt, null);
  const two = n.normalizeTransaction({ ...base, service_mode: '3', history: [...hist('2026-11-29 12:40:00'), ...hist('2026-11-29 13:10:00', '1795946520000').slice(1)] }, tz);
  assert.equal(two.dueAt.toISOString(), '2026-11-29T11:10:00.000Z', 'the latest change wins');
  // Poster's own default, written in the same second as the opening (opening + 2 h on real venues): not a due time
  const dflt = n.normalizeTransaction({ ...base, service_mode: '2', history: hist('2026-11-29 14:00:00', '1795946400500') }, tz);
  assert.equal(dflt.dueAt, null, 'a delivery time written together with the opening is Poster\'s default');
});

test('catalog product: variants, dish modifiers, photo, cooking time, description', () => {
  const p = n.normalizeCatalogProduct({
    product_id: '9', product_name: 'Паста', category_name: 'Горячее', workshop: '2', hidden: '1',
    modifications: [{ modificator_id: '1', modificator_name: 'Большая' }],
    group_modifications: [{ modifications: [{ dish_modification_id: 4, name: 'Сыр' }] }],
    photo_origin: '/upload/p.jpg', cooking_time: '600', product_production_description: 'Варить 8 минут',
  });
  assert.equal(p.hidden, true);
  assert.deepEqual(p.modifications, { 1: 'Большая', d4: 'Сыр' });
  assert.equal(p.photo, '/upload/p.jpg');
  assert.equal(p.cookingSeconds, 600);
  assert.equal(p.description, 'Варить 8 минут');
  assert.equal(p.recipe, null, 'no tech card in the list');
});

test('cookingSeconds: minutes when small, seconds when large, null when absent', () => {
  assert.equal(n.cookingSeconds('5'), 300);
  assert.equal(n.cookingSeconds('60'), 3600);
  assert.equal(n.cookingSeconds('90'), 90);
  assert.equal(n.cookingSeconds('0'), null);
  assert.equal(n.cookingSeconds(undefined), null);
  assert.equal(n.cookingSeconds('abc'), null);
});

test('normalizeRecipe: units, zero amounts dropped, missing list', () => {
  const r = n.normalizeRecipe({ ingredients: [
    { ingredient_name: 'Ром', structure_unit: 'ml', structure_netto: '50' },
    { ingredient_name: 'Сахар', structure_unit: 'kg', structure_netto: '0.01' },
    { ingredient_name: 'Лёд', structure_unit: 'p', structure_netto: '0' },
    { name: 'Сироп', unit: 'l', netto: '0.02' },
  ] });
  assert.deepEqual(r, [
    { name: 'Ром', netto: 50, unit: 'мл' }, { name: 'Сахар', netto: 0.01, unit: 'кг' }, { name: 'Сироп', netto: 0.02, unit: 'л' }]);
  assert.deepEqual(n.normalizeRecipe(null), []);
  assert.deepEqual(n.normalizeRecipe({}), []);
});

test('modifierName: variant, dish JSON with counts, unknown ids, fallback', () => {
  const product = { modifications: { 3: '0,5 л', d5: 'Сыр', d6: 'Бекон' } };
  assert.equal(n.modifierName(product, '0', 'x'), 'x');
  assert.equal(n.modifierName(product, '3'), '0,5 л');
  assert.equal(n.modifierName(product, '[{"m":5,"a":2},{"m":6,"a":1}]'), 'Сыр ×2, Бекон');
  assert.equal(n.modifierName(product, '[{"m":99,"a":1}]', 'Из чека'), 'Из чека');
  assert.equal(n.modifierName(product, '[broken', 'Из чека'), 'Из чека');
  assert.equal(n.modifierName(undefined, '3', null), null);
});

const sign = (b, secret = 'poster-secret') => crypto.createHash('md5')
  .update([b.account, b.object, b.object_id, b.action, ...(b.data ? [typeof b.data === 'string' ? b.data : JSON.stringify(b.data)] : []), b.time, secret].join(';'))
  .digest('hex');

test('verifyWebhook: valid, tampered, wrong secret, data as string or object, no verify', () => {
  const body = { account: 'bar', object: 'transaction', object_id: 5, action: 'changed', time: '123' };
  assert.equal(verifyWebhook({ ...body, verify: sign(body) }), true);
  assert.equal(verifyWebhook({ ...body, verify: sign(body).toUpperCase() }), true, 'case-insensitive');
  assert.equal(verifyWebhook({ ...body, object_id: 6, verify: sign(body) }), false);
  assert.equal(verifyWebhook({ ...body, verify: sign(body, 'other') }), false);
  assert.equal(verifyWebhook(body), false);
  assert.equal(verifyWebhook({ ...body, verify: 'ж'.repeat(32) }), false, 'wrong shape is just invalid, never a throw');
  assert.equal(verifyWebhook({ ...body, verify: sign(body).slice(0, 31) }), false);
  const withData = { ...body, data: '{"a":1}' };
  assert.equal(verifyWebhook({ ...withData, verify: sign(withData) }), true);
  assert.equal(verifyWebhook({ ...withData, data: { a: 1 }, verify: sign(withData) }), true, 'parsed JSON is re-serialized');
});

test('classifyWebhook and webhookData', () => {
  assert.deepEqual(classifyWebhook({ object: 'transaction', object_id: '7' }), { kind: 'transaction', id: 7 });
  assert.equal(classifyWebhook({ object: 'incoming_order', object_id: 7 }).kind, 'ignore');
  assert.equal(classifyWebhook({ object: 'product' }).kind, 'catalog');
  assert.equal(classifyWebhook({ object: 'settings' }).kind, 'catalog');
  assert.deepEqual(classifyWebhook({ object: 'application', action: 'removed' }), { kind: 'application', action: 'removed' });
  assert.equal(classifyWebhook({}).kind, 'ignore');
  assert.deepEqual(webhookData({ data: '{"access_token":"t"}' }), { access_token: 't' });
  assert.deepEqual(webhookData({ data: { x: 1 } }), { x: 1 });
  assert.deepEqual(webhookData({ data: 'not json' }), {});
  assert.deepEqual(webhookData({}), {});
});

const st = (id, name, workshop_ids = [], extra = {}) => ({ id, name, kind: 'prep', workshop_ids, active: true, sort: id, ...extra });

test('stationResolver: inactive and expo stations never receive products', () => {
  const ws = new Map([[1, 'Бар'], [2, 'Кухня']]);
  const r = stationResolver([st(1, 'Бар', [], { active: false }), st(2, 'Раздача', [], { kind: 'expo' }), st(3, 'Кухня')], ws);
  assert.equal(r(1), null);
  assert.equal(r(2), 3);
});

test('stationResolver: with no Poster workshops at all, the first station takes everything', () => {
  const r = stationResolver([st(1, 'Кухня'), st(2, 'Бар')], new Map());
  assert.equal(r(null), 1);
  assert.equal(r(77), 1);
});

test('stationResolver: a workshop claimed twice goes to the first station by sort order', () => {
  const r = stationResolver([st(2, 'B', [5], { sort: 2 }), st(1, 'A', [5], { sort: 1 })], new Map([[5, 'X']]));
  assert.equal(r(5), 1);
});

test('desiredUnits: whole portions split, weighed amounts stay one unit, removed check wants nothing', () => {
  const catalog = new Map([[1, { name: 'Пиво', workshopId: 1, modifications: {} }], [2, { name: 'Виски', workshopId: 1, modifications: {} }]]);
  const t = { status: 1, products: [
    { productId: 1, modKey: '0', key: '1:0', num: 3 }, { productId: 2, modKey: '0', key: '2:0', num: 0.05 },
    { productId: 1, modKey: '0', key: '1:0', num: 1 }, { productId: 3, modKey: '0', key: '3:0', num: 1 },
    { productId: 2, modKey: '0', key: '2:0', num: 0 },
  ] };
  const { wanted, unknown } = desiredUnits(t, { catalog, stationFor: () => 1, includeUnknown: false });
  assert.deepEqual(wanted.get('1:0').qtys, [1, 1, 1, 1], 'same product on two lines adds up');
  assert.deepEqual(wanted.get('2:0').qtys, [0.05]);
  assert.deepEqual(unknown, [3]);
  assert.equal(desiredUnits({ ...t, status: 3 }, { catalog, stationFor: () => 1 }).wanted.size, 0);
  assert.equal(desiredUnits(t, { catalog, stationFor: () => null }).wanted.size, 0, 'no station, no units');
});

test('currency code and venue fallbacks', async () => {
  const { currencyCode, venueCurrency, venueTimeZone } = await import('../src/sync/engine.js');
  const { toCsv } = await import('../src/reports.js');
  assert.equal(currencyCode({ code_iso: 'EUR' }), 'EUR');
  assert.equal(currencyCode(' rub '), 'RUB');
  assert.equal(currencyCode({ currency_symbol: '€' }), null);
  assert.equal(currencyCode('Евро'), null);
  assert.equal(venueCurrency({}), 'EUR');
  assert.equal(venueTimeZone({ timezone: 'Not/AZone' }), 'Europe/Tallinn');
  // CSV times are written in the venue's zone: 21:30 UTC is 00:30 in Tallinn in summer
  const csv = toCsv([{ at: new Date('2026-07-01T21:30:00Z') }], [['at', 'Время']], 'Europe/Tallinn');
  assert.match(csv, /02\.07\.2026, 00:30/);
});

test('delivery services are recognised by comment, employee or client; the first rule wins', async () => {
  const { aggregatorOf, DEFAULT_AGGREGATORS } = await import('../src/units.js');
  assert.equal(aggregatorOf({ comment: 'WOLT #A12B, без лука' }, DEFAULT_AGGREGATORS).name, 'Wolt');
  assert.equal(aggregatorOf({ waiter_name: 'Bolt Food' }, DEFAULT_AGGREGATORS).name, 'Bolt Food');
  assert.equal(aggregatorOf({ client_name: 'Foodora Courier' }, DEFAULT_AGGREGATORS).color, '#DF1B6F');
  assert.equal(aggregatorOf({ comment: 'Аллергия на орехи', table_name: '5' }, DEFAULT_AGGREGATORS), null);
  assert.equal(aggregatorOf({}, DEFAULT_AGGREGATORS), null);
  const rules = [{ name: 'Своя доставка', match: 'доставка, курьер', color: '#111111' }, { name: 'Wolt', match: 'wolt', color: '#009DE0' }];
  assert.equal(aggregatorOf({ comment: 'Курьер Wolt' }, rules).name, 'Своя доставка');
  assert.equal(aggregatorOf({ comment: 'wolt' }, []), null, 'rules switched off');
});

test('POS adapters: Poster and Paprika OS are registered; an unknown POS is refused', async () => {
  const { posAdapter, POS_KINDS, posLabel } = await import('../src/pos/index.js');
  assert.deepEqual(POS_KINDS, ['poster', 'paprika']);
  const a = posAdapter('poster');
  for (const f of ['createClient', 'normalizeTransaction', 'normalizeCatalogProduct', 'normalizeRecipe', 'cookingSeconds']) assert.equal(typeof a[f], 'function', f);
  assert.equal(posLabel('poster'), 'Poster');
  assert.throws(() => posAdapter('square'), /Неизвестная касса/);
});

test('orderSource: the integration comment gives the source, the guest and a PREORDER time', () => {
  assert.deepEqual(n.orderSource('11:33 Bolt / Freddie T. Bolt integration'), { source: 'Bolt', client: 'Freddie T.', preorder: false, time: '11:33', extra: null });
  assert.deepEqual(n.orderSource('PREORDER 18:19 Bolt / Kristina K. Bolt integration'), { source: 'Bolt', client: 'Kristina K.', preorder: true, time: '18:19', extra: null });
  assert.deepEqual(n.orderSource('17:19 App_mobile / Andrei Rõbin'), { source: 'App_mobile', client: 'Andrei Rõbin', preorder: false, time: '17:19', extra: null });
  assert.equal(n.orderSource('Аллергия на орехи'), null);
  assert.equal(n.orderSource(''), null);
  // a PREORDER time becomes the due time on the day the check opened, in the venue's zone
  const opened = n.parseDate('2026-11-29 12:00:00', 'Europe/Tallinn');
  assert.equal(n.preorderFromComment('PREORDER 18:19 Bolt / K.', opened, 'Europe/Tallinn').toISOString(), '2026-11-29T16:19:00.000Z');
  assert.equal(n.preorderFromComment('PREORDER 00:30 Bolt / K.', opened, 'Europe/Tallinn').toISOString(), '2026-11-29T22:30:00.000Z', 'past midnight: the next day');
  assert.equal(n.preorderFromComment('11:33 Bolt / K.', opened, 'Europe/Tallinn'), null, 'an order time is not a due time');
  const tx = n.normalizeTransaction({ transaction_id: '9', date_start: '2026-11-29 12:00:00', service_mode: '2', transaction_comment: 'PREORDER 18:19 Bolt / K.', products: [] }, { timeZone: 'Europe/Tallinn' });
  assert.equal(tx.dueAt.toISOString(), '2026-11-29T16:19:00.000Z', 'no delivery info in the history: the comment time is the due time');
});

test('posterCourses: the course the waiter chose on the runner (feedPriority), last runner wins', () => {
  const h = (products, extra = {}) => ({ type_history: 'sendtokitchen', time: '1795946460000', value_text: { products, deviceId: 'x', ...extra } });
  const hist = n.normalizeHistory({ history: [
    h([{ product_id: 10, count: 1, guestNumber: 0, feedPriority: 2 }, { product_id: 20, count: 2, guestNumber: 0 }]),
    h([{ product_id: 20, count: 1, guestNumber: 0, feedPriority: 3 }]),
    { type_history: 'additem', time: '1795946461000', value_text: { product_id: 30 } },
    h([{ product_id: 30, count: 1 }], { feedPriority: 1 }),
    h([{ product_id: 40, count: 1, feedPriority: 0 }, { product_id: 50, count: 1, feedPriority: 'junk' }]),
  ] });
  assert.deepEqual(n.posterCourses(hist), { 10: 2, 20: 3, 30: 1 }, 'per product, entry-level as a fallback, 0 and junk ignored');
  assert.deepEqual(n.posterCourses(null), {});
  const tx = n.normalizeTransaction({ transaction_id: '1', date_start: '2026-11-29 12:00:00', products: [], history: [h([{ product_id: 10, count: 1, feedPriority: 2 }])] }, { timeZone: 'UTC' });
  assert.deepEqual(tx.courses, { 10: 2 });
});

test('lineDetails: add-ons from additem and a note from changeproductcomment fill what the product line lacks (LIT, Bolt)', () => {
  const t = { transaction_id: '433493', date_start: '2026-12-01 21:35:00', service_mode: '2',
    products: [{ product_id: '646', modification_id: '9326', num: '1' }, { product_id: '648', modification_id: '0', num: '1' }],
    history: [
      { type_history: 'open', time: '1796152214552', spot_tablet_id: '9', value: '16' },
      { type_history: 'additem', time: '1796152214557', value: '646', value3: '9326', value_text: { price: 13.3, modificationData: [{ a: 1, m: 313 }, { a: 1, m: 421 }] } },
      { type_history: 'additem', time: '1796152214585', value: '648', value3: '0', value_text: { price: 7 } },
      { type_history: 'changeproductcomment', time: '1796152214589', value: '648', value_text: { productComment: '(TikTok special - cheesy chicken bomb: without tomatoes, pleasee)' } },
      { type_history: 'comment', time: '1796152214596', value_text: '21:35 Bolt / Kristina K. Bolt integration / (TikTok special - cheesy chicken bomb: without tomatoes, pleasee)' },
    ] };
  const d = n.lineDetails(t);
  assert.equal(d.mods['646:9326'], JSON.stringify([{ m: 313, a: 1 }, { m: 421, a: 1 }]));
  assert.equal(d.comments['648'], 'without tomatoes, pleasee', 'the "(Dish: note)" wrapper is stripped');
  const tx = n.normalizeTransaction(t, { timeZone: 'Europe/Tallinn' });
  assert.equal(tx.products[0].modJson, JSON.stringify([{ m: 313, a: 1 }, { m: 421, a: 1 }]));
  assert.equal(tx.products[0].key, '646:9326', 'the key stays the combination id');
  assert.equal(tx.products[1].histComment, 'without tomatoes, pleasee');
  assert.equal(tx.products[1].key, '648:0', 'a note from the history is not part of the key');
  // names come from the catalog's dish modifiers
  const product = n.normalizeCatalogProduct({ product_id: '646', product_name: 'Red Bull Summer vibes', group_modifications: [
    { modifications: [{ dish_modification_id: 313, name: 'Red Bull Sugar free 0,25' }] }, { modifications: [{ dish_modification_id: 421, name: 'Cheddar juustukaste' }] }] });
  assert.equal(n.modifierName(product, tx.products[0].modJson, null), 'Red Bull Sugar free 0,25, Cheddar juustukaste');
  // the Bolt comment: guest first, the appended note separately
  assert.deepEqual(n.orderSource('21:35 Bolt / Kristina K. Bolt integration / (TikTok special: without tomatoes)'),
    { source: 'Bolt', client: 'Kristina K.', preorder: false, time: '21:35', extra: '(TikTok special: without tomatoes)' });
  assert.equal(n.orderSource('11:33 Bolt / Freddie T. Bolt integration').extra, null);
});
