// Real browser against the real server: screens, offline taps, the pass,
// the summary panel, the admin panel, phones.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startServer, pollUntil } from './server-helper.js';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  // Browser tests need Playwright: CI installs it, locally `npm i --no-save playwright`.
  console.log('# playwright not installed: browser tests skipped');
  process.exit(0);
}

let s;
let browser;
before(async () => {
  s = await startServer();
  browser = await chromium.launch(); // pages use locale ru-RU: the screen follows the device language until one is chosen
});
after(async () => {
  await browser?.close();
  await s.close();
  await s.db.pool.end();
});

async function setupVenue(preset = 'bar') {
  const v = await s.venue({ preset });
  for (const [name, pin] of [['Иван', '1111'], ['Пётр', '2222']]) {
    const e = (await v.admin('/api/admin/employees', { method: 'POST', body: { name } })).data;
    await v.admin(`/api/admin/employees/${e.id}`, { method: 'PATCH', body: { pin } });
  }
  return v;
}

async function openScreen(v, stationName, viewport = { width: 1280, height: 800 }) {
  const station = v.stations.find((x) => x.name === stationName);
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: stationName ?? 'все', station_id: station?.id ?? null } })).data;
  const page = await browser.newPage({ viewport, locale: 'ru-RU' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${s.base}/kds/#pair=${d.token}`);
  await page.click('#startBtn');
  page.errors = errors;
  return page;
}

async function pin(page, code) {
  for (const d of code) await page.click(`#pinGrid button:text-is("${d}")`);
  // four digits sign in by themselves; OK is only for a shorter entry
  if (code.length < 4) await page.click('#pinGrid button:text-is("OK")');
}

test('a new order appears on the open screen by itself, with table and waiter', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#empty:not(.hidden)');
  const id = v.fake.open({ table: '12', waiter: 1, comment: 'Аллергия на орехи' });
  v.fake.add(id, 10, 2);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket', { timeout: 5000 });
  const text = await page.textContent('.ticket');
  assert.match(text, /Стол 12/);
  assert.match(text, /Анна/);
  assert.equal(await page.locator('.ticket .unit').count(), 1, 'two identical portions are one row');
  assert.match(await page.textContent('.ticket .unit .count'), /2/);
  assert.equal(await page.locator('.comment.alert').count(), 1, 'allergy comment highlighted');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('allergy notes in Estonian and English are red too; a dish name that only contains the letters is not', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#empty:not(.hidden)');
  for (const [table, comment] of [['1', 'Allergia: pähklid'], ['2', 'No nuts please'], ['3', 'Extra donuts to go']]) {
    v.fake.add(v.fake.open({ table, comment }), 10, 1);
  }
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 3, null, { timeout: 5000 });
  assert.equal(await page.locator('.comment.alert').count(), 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('PIN, take, ready: the order leaves the board and lands in the done strip', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open({ table: '5' }), 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  await page.click('.ticket .unit');          // no one signed in yet: asks for the PIN
  await page.waitForSelector('#pinpad:not(.hidden)');
  await pin(page, '1111');
  await page.waitForSelector('.unit.taken');  // the tap that asked for the PIN is applied
  assert.match(await page.textContent('.unit.taken'), /взял: Иван/);
  await page.click('.unit.taken');
  // the strip re-renders when the server confirms the tap: wait for the text, not just the element
  await page.waitForFunction(() => /Стол 5 · Иван/.test(document.querySelector('.done-strip')?.textContent ?? ''), null, { timeout: 5000 });
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1`, [v.acc.id])).rows.every((r) => r.status === 'ready'), { timeout: 5000 });
  await page.close();
});

test('one-tap station: a single tap marks the portion ready, no "taken" step', async () => {
  const v = await setupVenue();
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { tap_mode: 'ready', order: 'late_first' } } });
  const page = await openScreen(v, 'Бар');
  await page.click('#addStaff');
  await pin(page, '1111');
  v.fake.add(v.fake.open({ table: '5' }), 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  assert.match(await page.textContent('#strip'), /1 в работе/);
  await page.click('.ticket .unit');
  await page.waitForSelector('.done-strip .done', { timeout: 5000 });
  assert.match(await page.textContent('.done-strip'), /Стол 5 · Иван/);
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1`, [v.acc.id])).rows.every((r) => r.status === 'ready'), { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a tap changes the card at once, before the server answers', async () => {
  const v = await s.venue({ accounting: 'off' });
  const page = await openScreen(v, 'Бар');
  const t9 = v.fake.open({ table: '9' }); v.fake.add(t9, 10, 1); v.fake.add(t9, 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  // hold the server's answer back: the card must not wait for it
  await page.route('**/api/kds/action', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  const t0 = Date.now();
  await page.click('.ticket .unit');
  // the server answer is held back 1500 ms: anything faster than that is the optimistic update (1200 leaves room for a loaded CI box)
  await page.waitForSelector('.unit.ready', { timeout: 1200 });
  assert.ok(Date.now() - t0 < 1200, `the row turned ready in ${Date.now() - t0} ms without the server`);
  await page.unroute('**/api/kds/action');
  await pollUntil(async () => (await s.db.query('SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = $2', [v.acc.id, 'ready'])).rows[0].n === 1, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('classic KDS in the browser: no PIN pad, a tap strikes the item, the header bumps the order, the strip brings it back', async () => {
  const v = await s.venue({ accounting: 'off' });
  await v.admin(`/api/admin/stations/${v.stations.find((x) => x.name === 'Бар').id}`, { method: 'PATCH', body: { group_items: true } });
  const page = await openScreen(v, 'Бар');
  const t9 = v.fake.open({ table: '9' }); v.fake.add(t9, 10, 2); v.fake.add(t9, 11, 1); // "2× Мохито" and a Латте
  v.fake.add(v.fake.open({ table: '8' }), 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  assert.equal(await page.locator('#addStaff').isHidden(), true, 'no staff button');
  assert.match(await page.locator('.ticket .unit .count').first().textContent(), /2×/);
  await page.click('.ticket .unit');
  await page.waitForSelector('.unit.ready', { timeout: 5000 });
  assert.equal(await page.locator('#pinpad').evaluate((e) => e.classList.contains('hidden')), true, 'no PIN asked');
  assert.equal(await page.locator('.unit.ready .who').count(), 0, 'no names on classic cards');
  // header tap closes the other order at once
  await page.locator('.ticket').nth(1).locator('.t-head').click();
  await page.waitForFunction(() => document.querySelectorAll('#board .ticket').length === 1, null, { timeout: 5000 });
  await page.waitForSelector('.done-strip .done', { timeout: 5000 });
  await page.click('.done-strip .done'); // no dialog in classic mode
  await page.waitForFunction(() => document.querySelectorAll('#board .ticket').length === 2, null, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('wrong PIN shows an error and lets you retry', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.click('#addStaff');
  await pin(page, '9999');
  await page.waitForFunction(() => document.querySelector('#pinError').textContent.length > 0);
  assert.match(await page.textContent('#pinError'), /Неверный PIN/);
  await pin(page, '2222');
  await page.waitForSelector('#pinpad.hidden', { state: 'attached' });
  assert.match(await page.textContent('#staff'), /Пётр/);
  await page.close();
});

test('taps made without network are queued, shown as pending and delivered later', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open(), 10, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  await page.click('#addStaff');
  await pin(page, '1111');
  await page.waitForSelector('#pinpad.hidden', { state: 'attached' });

  await page.route('**/api/kds/action', (route) => route.abort('internetdisconnected'));
  await page.click('.ticket .unit');
  await page.waitForSelector('.unit.pending');
  await page.waitForFunction(() => /не отправлено: 1/.test(document.querySelector('#statusText').textContent));
  const before = (await s.db.query(`SELECT status FROM units WHERE account_id = $1`, [v.acc.id])).rows[0].status;
  assert.equal(before, 'new', 'nothing reached the server');

  await page.unroute('**/api/kds/action');
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1`, [v.acc.id])).rows[0].status === 'taken',
    { timeout: 8000 });
  await page.waitForSelector('.unit.taken');
  assert.equal(await page.locator('.unit.pending').count(), 0);

  // The queue survives a reload of the page.
  await page.route('**/api/kds/action', (route) => route.abort('internetdisconnected'));
  await page.click('.unit.taken');
  await page.waitForSelector('.unit.pending');
  await page.unroute('**/api/kds/action');
  await page.reload();
  // No tap needed after a reload: the screen starts by itself and sends the queue.
  await page.waitForSelector('#start.hidden', { state: 'attached', timeout: 5000 });
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1`, [v.acc.id])).rows[0].status === 'ready',
    { timeout: 8000 });
  await page.close();
});

test('two people on shift: the screen asks who takes; ready goes to whoever took it', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open(), 10, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .unit');
  await page.click('#addStaff');
  await pin(page, '1111');
  await page.click('#addStaff');
  await pin(page, '2222');                         // Иван and Пётр on shift
  await page.click('.ticket .unit');
  await page.waitForSelector('#picker:not(.hidden)');
  assert.match(await page.textContent('#pickTitle'), /Кто берёт/);
  await page.click('#pickGrid button:has-text("Иван")');
  await page.waitForSelector('.unit.taken');
  await page.click('.unit.taken');                 // no question: Иван took it, Иван is here
  await pollUntil(async () => (await s.db.query(
    `SELECT e.name FROM units u JOIN employees e ON e.id = u.ready_by WHERE u.account_id = $1`, [v.acc.id])).rows[0]?.name === 'Иван');
  assert.ok(await page.locator('#picker.hidden').count());
  await page.close();
});

test('fast food: order number and takeaway badge instead of a table', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { quick_service: true } });
  const page = await openScreen(v, 'Бар');
  const id = v.fake.open({ table: '' });
  v.fake.transactions.get(String(id)).service_mode = '2';
  v.fake.add(id, 10, 1);
  v.fake.close(id);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket');
  const head = (await page.textContent('.ticket .t-head')).replace(/\s+/g, ' ');
  assert.match(head, new RegExp(`№ ${String(id % 1000).padStart(3, '0')}`));
  assert.match(head, /С собой/, 'service type badge in the header');
  await page.close();
});

test('a Wolt order carries a Wolt strip with the logo; an integration comment gives the guest and folds away', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open({ comment: 'Wolt #K7' }), 10, 1);
  const boltId = v.fake.open({ table: '', comment: '11:33 Bolt / Freddie T. Bolt integration' });
  v.fake.add(boltId, 11, 1); v.fake.add(boltId, 12, 1, '1', { comment: 'без сахара' });
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket .src');
  const wolt = page.locator('.ticket', { hasText: 'Wolt' });
  assert.equal(await wolt.locator('.src svg.logo').count(), 1, 'the wordmark is drawn');
  assert.equal(await wolt.locator('.src b, .src .badge').count(), 0, 'the strip is the wordmark alone, no name next to it');
  assert.match(await wolt.locator('.comment').textContent(), /Wolt #K7/, 'a free-text comment stays visible');
  const bolt = page.locator('.ticket', { hasText: 'Freddie T.' });
  assert.match(await bolt.locator('.table').textContent(), /^\d?Freddie T\.$/, 'a delivery order without a table is titled by the guest');
  assert.equal(await bolt.locator('.meta .src svg.logo').getAttribute('aria-label'), 'Bolt Food', 'the service wordmark leads the line under the title');
  assert.equal(await bolt.locator('.t-foot').count(), 0, 'no footer on the card');
  assert.equal(await bolt.locator('.comment').count(), 0, 'the integration line is not repeated as a comment');
  const latte = bolt.locator('.unit', { hasText: 'Латте' });
  assert.equal(await latte.locator('.mod').textContent(), '+Овсяное молоко', 'the add-on is its own line with a sign');
  assert.equal(await latte.locator('.note').textContent(), 'без сахара', 'the note is its own line');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('summary panel counts portions and ingredients; tapping a row highlights its orders; recipe opens', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open({ table: '1' }), 10, 2);
  v.fake.add(v.fake.open({ table: '2' }), 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket');
  await page.click('#summaryBtn');
  await page.waitForSelector('#summary:not(.hidden) .sum-row');
  assert.match(await page.textContent('#sumTotal'), /3/);
  await page.locator('.sum-row', { hasText: 'Мохито' }).click();
  await page.waitForSelector('.ticket.dim');
  assert.equal(await page.locator('.ticket.dim').count(), 1, 'the Негрони order is dimmed');
  await page.click('[data-st=ingredients]');
  assert.match(await page.textContent('#sumBody'), /100 мл\s*Ром белый/);
  await page.locator('.unit .info').first().click();
  await page.waitForSelector('#recipe:not(.hidden)');
  assert.match(await page.textContent('#recipeBody'), /Ром белый/);
  await page.close();
});

test('restaurant: kitchen marks ready, the pass sees 1/2, bar finishes, the runner serves', async () => {
  const v = await setupVenue('restaurant');
  const kitchen = await openScreen(v, 'Кухня');
  const bar = await openScreen(v, 'Бар');
  const pass = await openScreen(v, 'Раздача');
  const id = v.fake.open({ table: '8' });
  v.fake.add(id, 20, 1);
  v.fake.add(id, 10, 1);
  await v.engine.pollOpen();

  await kitchen.waitForSelector('.ticket .t-actions button');
  await kitchen.click('#addStaff');
  await pin(kitchen, '1111');
  await kitchen.click('.ticket .t-actions button');
  await pass.waitForFunction(() => /готово 1\/2/.test(document.querySelector('.ticket .meta')?.textContent ?? ''), null, { timeout: 5000 });

  await bar.waitForSelector('.ticket .t-actions button');
  await bar.click('#addStaff');
  await pin(bar, '2222');
  await bar.click('.ticket .t-actions button');
  await pass.waitForSelector('.ticket.all-ready', { timeout: 5000 });

  await pass.click('#addStaff');
  await pin(pass, '1111');
  await pass.click('.ticket.all-ready .t-actions button');
  await pass.waitForSelector('.done-strip .done', { timeout: 5000 });
  await pollUntil(async () => !!(await s.db.query(`SELECT served_by FROM tickets WHERE account_id = $1`, [v.acc.id])).rows[0]?.served_by, { timeout: 5000 });
  for (const p of [kitchen, bar, pass]) { assert.deepEqual(p.errors, []); await p.close(); }
});

test('the screen reloads itself after a new version is deployed', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#empty:not(.hidden)');
  await page.route('**/api/kds/board', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, version: 'new-version' } });
  });
  const reloaded = page.waitForEvent('load', { timeout: 25000 });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  v.fake.add(v.fake.open(), 10, 1);
  await v.engine.pollOpen();       // triggers a board refresh, which sees the new version
  await reloaded;
  await page.close();
});

test('an unpaired device explains what to do', async () => {
  const page = await browser.newPage({ locale: 'ru-RU' });
  await page.goto(`${s.base}/kds/`);
  assert.match(await page.textContent('#startMsg'), /Экран не подключён/);
  await page.close();
});

test('a 6-digit code in the link pairs the screen by itself (tablet/PC app flow)', async () => {
  const v = await setupVenue();
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'планшет', station_id: null } })).data;
  const page = await browser.newPage({ locale: 'ru-RU' });
  await page.goto(`${s.base}/kds/?app=android#code=${d.pair_code}`);
  await page.waitForSelector('#startBtn', { state: 'visible' });
  assert.equal(await page.evaluate(() => location.hash), '', 'the one-time code is dropped from the link');
  assert.ok(await page.evaluate(() => localStorage.getItem('kds_device')), 'device token stored');
  // a wrong code falls back to the pairing form with the code prefilled for correction
  const page2 = await browser.newPage({ locale: 'ru-RU' });
  await page2.goto(`${s.base}/kds/#code=000000`);
  await page2.waitForSelector('#pairError:not(:empty)');
  assert.equal(await page2.inputValue('#pairCode'), '000000');
  await page.close(); await page2.close();
});

test('done archive: opens from the strip header, lists made cards, translates with the screen', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  const id = v.fake.open({ table: '9' }); v.fake.add(id, 10, 2);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket');
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() - interval '10 minutes' WHERE account_id = $1`, [v.acc.id]);
  await page.click('#doneOpen');
  await page.waitForSelector('.done-row');
  assert.match(await page.textContent('#doneTitle'), /Сделано за смену: 1/);
  assert.match(await page.textContent('.done-row'), /Стол 9/);
  assert.match(await page.textContent('.done-row .items'), /2× Мохито/);
  await page.fill('#doneSearch', 'латте');
  assert.match(await page.textContent('#doneList'), /Ничего не найдено/);
  await page.fill('#doneSearch', '');
  // a row opens the full card; back returns to the list
  await page.click('.done-row');
  await page.waitForSelector('#doneCard:not(.hidden)');
  assert.match(await page.textContent('#doneTicket'), /Стол 9/);
  assert.equal(await page.locator('#doneTicket .unit').count(), 1, 'two identical portions made together are one line');
  assert.match(await page.textContent('#doneTicket .unit'), /2×.*Мохито.*готово \d\d:\d\d/s);
  assert.equal(await page.textContent('#doneUndo'), 'Вернуть в работу');
  await page.click('#doneBackList');
  await page.waitForSelector('#doneList:not(.hidden)');
  // the language switch translates the open sheet and the tone names too
  await page.click('#doneClose');
  await page.click('#settingsBtn');
  await page.click('#langSeg button[data-lang=en]');
  assert.match(await page.textContent('#toneSeg'), /Chime/);
  assert.equal(await page.textContent('#doneOpen'), '✓ Done');
  await page.click('#settingsClose');
  await page.click('#doneOpen');
  await page.waitForSelector('.done-row');
  assert.match(await page.textContent('#doneTitle'), /Done this shift: 1/);
  assert.match(await page.textContent('.done-row'), /Table 9/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('first-run wizard in the browser: venue → screens (code + QR, paired status) → test order → done', async () => {
  const v = await s.venue({ preset: 'bar' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'ru-RU' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${s.base}/admin/`);
  await page.fill('#account', String(v.acc.id));
  await page.fill('#password', 'password-123');
  await page.click('#loginForm > button');
  await page.waitForSelector('.wizard');
  await page.click('[data-acc=off]');
  assert.match(await page.textContent('.steps'), /1\. Заведение.*2\. Экраны.*3\. Проверка/s);
  await page.click('[data-preset=bar]');
  await page.click('.wizard #next');
  await page.waitForSelector('[data-code]');
  await page.click('[data-code]');
  await page.waitForSelector('.pair .code');
  const code = (await page.textContent('.pair .code')).trim();
  assert.match(code, /^\d{6}$/);
  assert.ok(await page.getAttribute('.pair .qr', 'src'), 'QR with the pairing link');
  // the tablet pairs with the code; the wizard notices
  const tablet = await browser.newPage({ locale: 'ru-RU' });
  await tablet.goto(`${s.base}/kds/#code=${code}`);
  await tablet.waitForSelector('#startBtn', { state: 'visible' });
  await tablet.click('#startBtn');
  await tablet.waitForSelector('#empty:not(.hidden)');
  assert.match(await tablet.textContent('#empty'), /Подключено:.*Бар/);
  await page.waitForSelector('.pair.paired', { timeout: 10000 });
  await page.click('.wizard #next');
  await page.waitForSelector('#sendTest');
  await page.click('#sendTest');
  await page.waitForSelector('.wizard .todo');
  // the test card reaches the tablet; one tap marks it ready (classic mode)
  await tablet.waitForSelector('.ticket');
  assert.match(await tablet.textContent('.ticket'), /ТЕСТ.*Пробный заказ/s);
  await tablet.click('.ticket .unit');
  await page.waitForSelector('.wizard .ok', { timeout: 10000 });
  await page.click('#finish');
  await page.waitForSelector('.stats');
  await pollUntil(async () => (await v.admin('/api/admin/settings')).data.setup_done === true);
  await tablet.waitForSelector('#empty:not(.hidden)', { timeout: 10000 });
  assert.deepEqual(errors, []);
  await page.close(); await tablet.close();
});

test('the register pings a live screen: the screen answers and shows it', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#empty:not(.hidden)');
  const d = (await v.admin('/api/admin/devices')).data.find((x) => x.name === 'Бар');
  const reg = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Касса', kind: 'pos' } })).data;
  const pos = s.client({ headers: { 'x-device-token': reg.token } });
  const r = (await pos(`/api/pos/screens/${d.id}/ping`, { method: 'POST', body: {} })).data;
  assert.equal(r.answered, true);
  assert.match(await page.textContent('#toast'), /Связь с кассой есть/);
  const list = (await pos('/api/pos/screens')).data.screens;
  assert.equal(list.find((x) => x.id === d.id).online, true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('screen: a held course is dimmed with a fire button, rush goes first with a badge, short items get a start hint', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { courses: { 'Кофе': 2 }, accounting: 'off' } });
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/products/10/info`, { method: 'PUT', body: { norm_seconds: 600 } });
  await v.admin(`/api/admin/products/11/info`, { method: 'PUT', body: { norm_seconds: 120 } });
  const page = await openScreen(v, 'Бар');
  const a = v.fake.open({ table: '1' }); v.fake.add(a, 10, 1); v.fake.add(a, 11, 1); v.fake.add(a, 12, 1); // мохито 10 мин, негрони 2 мин, латте = 2-я подача
  const b = v.fake.open({ table: '2', comment: 'срочно' }); v.fake.add(b, 13, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket.rush');
  const titles = await page.locator('.ticket .table').allTextContents();
  assert.match(titles[0], /Стол 2.*СРОЧНО/s, 'rush first');
  const held = page.locator('.ticket:not(.rush) .unit.held');
  assert.equal(await held.count(), 1);
  assert.match(await held.textContent(), /Латте.*Подача 2.*ждёт огня/s);
  assert.match(await page.textContent('.ticket:not(.rush) .t-actions'), /Огонь: подача 2/);
  assert.match(await page.textContent('.ticket:not(.rush) .start-in'), /старт через \d+:\d\d/, 'the 2-minute drink waits for the 10-minute one');
  // fire course 2 from the screen
  await page.click('.ticket:not(.rush) .t-actions .fire');
  await page.click('#confirmYes');
  await page.waitForFunction(() => document.querySelectorAll('.unit.held').length === 0, null, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
  void bar;
});

test('screen: batch mode shows one row per item across orders; "Made 1" readies the oldest portion', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'off' } });
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { mode: 'batches' } } });
  const page = await openScreen(v, 'Бар');
  const a = v.fake.open({ table: '1' }); v.fake.add(a, 10, 2);
  const b = v.fake.open({ table: '2' }); v.fake.add(b, 10, 1); v.fake.add(b, 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('.batch');
  const rows = await page.locator('.batch').allTextContents();
  assert.equal(rows.length, 2);
  assert.match(rows[0], /3.*Мохито.*Стол 1 ×2, Стол 2/s);
  await page.click('.batch .one');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = 'ready'`, [v.acc.id])).rows[0].n === 1, { timeout: 5000 });
  await page.waitForFunction(() => /^2/.test(document.querySelector('.batch .b-n')?.textContent ?? ''), null, { timeout: 5000 });
  await page.click('.batch .all');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = 'ready' AND name = 'Мохито'`, [v.acc.id])).rows[0].n === 3, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('screen: preorders lane with «start now», guest headers, split mode, hold-to-transfer', async () => {
  const v = await setupVenue('restaurant');
  await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'off' } });
  const page = await openScreen(v, 'Бар');
  // a delivery due in 2 hours
  const pre = v.fake.open({ table: '40' }); v.fake.add(pre, 10, 1);
  const raw = v.fake.transactions.get(String(pre)); raw.service_mode = '3';
  raw.history.push({ history_id: '7', type_history: 'changedeliveryinfo', spot_tablet_id: '1', time: String(Date.now() + 10000), value_text: { deliveryTime: String(Date.now() + 120 * 60000) } });
  // a table with numbered guests
  const g = v.fake.open({ table: '41' }); v.fake.add(g, 10, 1); v.fake.add(g, 11, 1);
  await v.engine.pollOpen();
  await s.db.query(`UPDATE units SET guest_number = CASE WHEN name = 'Мохито' THEN 1 ELSE 2 END WHERE transaction_id = (SELECT id FROM transactions WHERE poster_transaction_id = $1 AND account_id = $2)`, [g, v.acc.id]);
  await page.waitForSelector('#preLane .pre-row');
  assert.match(await page.textContent('#preLane'), /Предзаказы · 1.*Стол 40.*старт/s);
  assert.equal(await page.locator('.ticket').count(), 1, 'the preorder is not among the cards');
  await page.reload(); await page.waitForSelector('.guest-head');
  assert.deepEqual(await page.locator('.guest-head').allTextContents(), ['Гость 1', 'Гость 2']);
  // start the preorder now
  await page.click('#preLane [data-start]'); await page.click('#confirmYes');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 2, null, { timeout: 5000 });
  // hold a row: the station picker offers the kitchen; the portion moves there
  // (a hold is dropped if the board redraws under the finger, so let the redraws after the fire settle)
  await page.waitForTimeout(600);
  await page.locator('.ticket .unit').first().dispatchEvent('pointerdown');
  await page.waitForSelector('#picker:not(.hidden)', { timeout: 3000 });
  assert.match(await page.textContent('#pickGrid'), /Кухня/);
  await page.click('#pickGrid button');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units u JOIN stations st ON st.id = u.station_id WHERE u.account_id = $1 AND st.name = 'Кухня'`, [v.acc.id])).rows[0].n === 1, { timeout: 5000 });
  // split mode: cards on the left, batch rows on the right
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { mode: 'split' } } });
  await page.waitForSelector('.board.split .split-right .batch', { timeout: 10000 });
  assert.ok(await page.locator('.split-left .ticket').count() >= 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('phone: no horizontal scrolling, one column', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар', { width: 375, height: 740 });
  for (let i = 0; i < 3; i++) v.fake.add(v.fake.open({ table: String(i) }), 10, 2);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket');
  const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  assert.ok(scroll <= client, `page ${scroll}px wide on a ${client}px screen`);
  const xs = await page.locator('.ticket').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().left)))]);
  assert.equal(xs.length, 1, 'cards stack in one column');
  await page.close();
});

test('admin panel: sign in, reports show who made what, settings save', async () => {
  const v = await setupVenue();
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'x' } })).data;
  const kds = s.client({ headers: { 'x-device-token': d.token } });
  v.fake.add(v.fake.open(), 10, 1);
  await v.engine.pollOpen();
  const t = (await kds('/api/kds/login', { method: 'POST', body: { pin: '1111' } })).data.token;
  const u = (await kds('/api/kds/board')).data.tickets[0].units[0];
  await kds('/api/kds/action', { method: 'POST', body: { op_id: 'e2e-1', token: t, action: 'ready', unit_ids: [u.id] } });
  await v.admin('/api/admin/settings', { method: 'PUT', body: { setup_done: true } }); // a venue past the first-run wizard

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'ru-RU' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${s.base}/admin/`);
  await page.fill('#account', String(v.acc.id));
  await page.fill('#password', 'password-123');
  await page.click('#loginForm > button');
  await page.waitForSelector('.stats');
  assert.match(await page.textContent('main'), /Обзор/);
  assert.match(await page.textContent('.stats'), /Связь с Poster/);
  await page.click('[data-tab=reports]');
  await page.waitForSelector('table');
  assert.match(await page.textContent('main'), /Иван/);
  await page.click('[data-tab=settings]');
  await page.waitForSelector('#maker');
  await page.fill('#maker', 'Бармен');
  await page.click('#save');
  await pollUntil(async () => (await v.admin('/api/admin/settings')).data.maker_title === 'Бармен');
  for (const tab of ['anomalies', 'stations', 'employees', 'rates', 'devices', 'status', 'home']) {
    await page.click(`[data-tab=${tab}]`);
    await page.waitForSelector('main .card');
  }
  // dialogs replace browser prompts: a new station is created through one
  await page.click('[data-tab=stations]');
  await page.click('#addSt');
  await page.waitForSelector('#dlg[open]');
  await page.fill('#dlg input[name=name]', 'Гриль');
  await page.click('#dlg button[value=ok]');
  await pollUntil(async () => (await v.admin('/api/admin/stations')).data.some((x) => x.name === 'Гриль'));
  assert.deepEqual(errors, []);
  await page.close();
});

test('Romanian tablet: the screen follows the device language, keeps diacritics in names and reads "urgent" as rush', async () => {
  const v = await setupVenue();
  v.fake.products.push({ product_id: '30', product_name: 'Plăcintă cu brânză și mărar', category_name: 'Bucătărie', workshop: '1', modifications: [] });
  const station = v.stations.find((x) => x.name === 'Бар');
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Tabletă', station_id: station.id } })).data;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ro-RO' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${s.base}/kds/#pair=${d.token}`);
  assert.equal(await page.textContent('#startBtn'), 'Începe', 'a Romanian tablet starts in Romanian');
  await page.click('#startBtn');
  const id = v.fake.open({ table: '7', comment: 'URGENT, fără ceapă' }); v.fake.add(id, 30, 2);
  await v.engine.pollOpen();
  await page.waitForSelector('.ticket');
  const card = await page.textContent('.ticket');
  assert.match(card, /Masa 7/);
  assert.match(card, /Plăcintă cu brânză și mărar/, 'diacritics survive sync and rendering');
  assert.match(card, /URGENT/, '"urgent" in the comment flags the order as rush');
  await page.click('#summaryBtn');
  await page.waitForSelector('#summary .sum-row');
  assert.match(await page.textContent('#summary .sum-row'), /Plăcintă cu brânză și mărar/);
  assert.match(await page.textContent('#summary .sum-row'), /2/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('screen: «to waiter» picker sends a delay and an out-of item; the stop chip clears; the pass flags an order dying on it', async () => {
  const v = await s.venue({ preset: 'restaurant', accounting: 'off' });
  const page = await openScreen(v, 'Кухня');
  const id = v.fake.open({ table: '6', waiter: 1 }); v.fake.add(id, 20, 1);
  await v.engine.pollOpen();
  // the header's menu (hold the header): «To waiter», then the answer
  const toWaiter = async () => {
    await page.locator('.ticket .t-head').first().dispatchEvent('pointerdown');
    await page.click('#pickGrid button:has-text("Официанту")');
  };
  await page.waitForSelector('.ticket .t-head');
  await toWaiter();
  await page.waitForSelector('#picker:not(.hidden)');
  await page.click('#pickGrid button:has-text("10 мин")');
  await page.waitForSelector('.ticket .badge.msg');
  assert.match(await page.textContent('.ticket .badge.msg'), /\+10 мин/);
  // out of the burger: one item on the card, so no second question; the strip shows the stop chip
  await toWaiter();
  await page.click('#pickGrid button:has-text("Закончилось")');
  await page.waitForSelector('.strip .stop-chip');
  assert.match(await page.textContent('.strip .stop-chip'), /Бургер/);
  assert.match(await page.textContent('.ticket .badge.msg'), /нет: Бургер/);
  await page.click('.strip .stop-chip');
  await page.click('#confirmYes');
  await page.waitForSelector('.strip .stop-chip', { state: 'detached' });
  assert.deepEqual(page.errors, []);
  await page.close();
  // the pass: everything ready six minutes ago and nobody took it
  await s.db.query(`UPDATE units SET status = 'ready', ready_at = now() - interval '6 minutes' WHERE account_id = $1`, [v.acc.id]);
  const pass = await openScreen(v, 'Раздача');
  await pass.waitForSelector('.ticket.stale', { timeout: 5000 });
  assert.match(await pass.textContent('.ticket.stale .timer'), /^6:0/);
  assert.deepEqual(pass.errors, []);
  await pass.close();
});

test('regression (LIT, 1 Dec): a tablet at 150 % with eight orders hides nothing silently — compact view, «more ↓», a banner for a fresh order below the fold, and the report button', async () => {
  const v = await s.venue({ preset: 'bar', accounting: 'off' });
  const station = v.stations.find((x) => x.name === 'Бар');
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Бар', station_id: station.id } })).data;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'ru-RU' });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { try { localStorage.setItem('kds_scale', '150'); } catch {} });
  await page.goto(`${s.base}/kds/#pair=${d.token}`); await page.click('#startBtn');
  for (const t of ['1', '2', '3', '4', '5', '6', '7']) { const id = v.fake.open({ table: t }); v.fake.add(id, 10, 1); v.fake.add(id, 11, 1); }
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('#board .ticket').length === 7);
  await page.waitForTimeout(2500); // two ticks: hidden count, compact switch
  const seen = await page.evaluate(() => {
    const b = document.querySelector('#board').getBoundingClientRect();
    const cards = [...document.querySelectorAll('#board .ticket')].map((c) => c.getBoundingClientRect());
    return { total: cards.length, visible: cards.filter((r) => r.top < b.bottom - 8 && r.bottom > b.top + 8).length, more: document.querySelector('#moreHint').textContent, compact: document.documentElement.classList.contains('compact') };
  });
  assert.equal(seen.total, 7);
  if (seen.visible < seen.total) assert.match(seen.more, /ещё \d+ ↓/, `hidden cards are announced: ${JSON.stringify(seen)}`);
  assert.ok(seen.compact || seen.visible === seen.total, 'overflow switched the compact view on');
  // an eighth order lands below the fold while nobody touches the screen: the banner names it and the board scrolls to it
  const id8 = v.fake.open({ table: '99' }); v.fake.add(id8, 10, 1);
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('#board .ticket').length === 8);
  await page.waitForTimeout(1500);
  const below = await page.evaluate(() => {
    const b = document.querySelector('#board').getBoundingClientRect(); const r = document.querySelector('#board [data-tid]:last-child, #board .cards .ticket:last-child').getBoundingClientRect();
    return { off: r.top >= b.bottom - 8, banner: document.querySelector('#below').classList.contains('hidden') ? null : document.querySelector('#below').textContent };
  });
  // one unseen order is named; when several are below the fold the banner counts them
  if (below.off) assert.match(below.banner ?? "", /Стол 99|Новых заказов ниже: \d+/, `the banner announces the unseen order ${JSON.stringify(below)}`);
  // the tablet reports a problem from its settings sheet
  await page.click('#settingsBtn');
  await page.click('#setReport');
  await page.waitForSelector('#picker:not(.hidden)');
  await page.click('#pickGrid button:has-text("не пришёл")');
  await page.waitForSelector('#toast:not(.hidden)');
  const fb = (await s.db.query(`SELECT kind, message, snapshot FROM feedback WHERE account_id = $1 ORDER BY id DESC LIMIT 1`, [v.acc.id])).rows[0];
  assert.equal(fb.kind, 'screen');
  assert.match(fb.message, /Заказ не пришёл.*Бар/);
  assert.equal(fb.snapshot.scale, 150);
  assert.deepEqual(errors, []);
  await page.close();
});

test('bar with people: position after PIN, own orders go to the seller\'s column, a mate takes one over, the same drink from other orders on offer', async () => {
  const v = await setupVenue();
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin('/api/admin/settings', { method: 'PUT', body: { shift_positions: 'Бар 1, Бар 2' } });
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { own_first: true, offer_same: true, taken_view: 'lane', tap_mode: 'take_ready' } } });
  const anna = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 1);
  await v.admin(`/api/admin/employees/${anna.id}`, { method: 'PATCH', body: { pin: '3333', kds_access: true } });
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#addStaff:not(.hidden)');
  // Anna starts her shift at «Бар 1»
  await page.click('#addStaff'); await pin(page, '3333');
  await page.waitForSelector('#picker:not(.hidden)');
  assert.match(await page.textContent('#pickTitle'), /где вы сегодня работаете/);
  await page.click('#pickGrid button:has-text("Бар 1")');
  await page.waitForSelector('#staff .chip:has-text("Бар 1")');
  // Иван at «Бар 2»
  await page.click('#addStaff'); await pin(page, '1111');
  await page.click('#pickGrid button:has-text("Бар 2")');
  await page.waitForSelector('#staff .chip:has-text("Иван · Бар 2")');
  // Anna rings up two mojitos: they are hers at once and wait in her column, not on a card
  const own = v.fake.open({ table: '3', waiter: 1 }); v.fake.add(own, 10, 2);
  // someone else's order with a mojito and a negroni
  const other = v.fake.open({ table: '7', waiter: 2 }); v.fake.add(other, 10, 1); v.fake.add(other, 11, 1);
  await v.engine.pollOpen();
  await page.waitForSelector('#lanes .lane');
  const head = await page.textContent('#lanes .lane h3');
  assert.ok(head.includes(anna.name) && head.includes('Бар 1'), head);
  assert.match(await page.textContent('#lanes .lane'), /2×\s*Мохито.*Стол 3/s);
  assert.equal(await page.locator('.ticket', { hasText: 'Стол 3' }).count(), 0, 'nothing left on the card of table 3');
  assert.equal(await page.locator('.ticket', { hasText: 'Стол 7' }).locator('.waiter.seller').count(), 1, 'the seller is highlighted');
  // Иван takes the mojito of table 7: the screen offers nothing else (the other mojitos are taken)
  await page.locator('.ticket', { hasText: 'Стол 7' }).locator('.unit', { hasText: 'Мохито' }).click();
  await page.click('#pickGrid button:has-text("Иван")');
  await page.waitForSelector('#lanes .lane:has-text("Иван")');
  // Иван takes Anna's mojitos over from her column
  await page.locator('#lanes .lane', { hasText: anna.name }).locator('.lane-row').click();
  await page.click('#pickGrid button:has-text("Иван")');
  await page.waitForSelector('#pickGrid button:has-text("Взять себе (Иван)")');
  await page.click('#pickGrid button:has-text("Взять себе (Иван)")');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units u JOIN employees e ON e.id = u.taken_by WHERE u.account_id = $1 AND u.status = 'taken' AND e.name = 'Иван'`, [v.acc.id])).rows[0].n === 3);
  await page.waitForFunction((name) => ![...document.querySelectorAll('#lanes .lane h3')].some((h) => h.textContent.includes(name)), anna.name);
  // Anna's own column row marks ready as hers when she picks herself: here Иван finishes his three
  await page.locator('#lanes .lane', { hasText: 'Иван' }).locator('.lane-row').first().click();
  await page.click('#pickGrid button:has-text("Иван")');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units u JOIN employees e ON e.id = u.ready_by WHERE u.account_id = $1 AND e.name = 'Иван'`, [v.acc.id])).rows[0].n >= 1);
  // a new negroni order: taking one offers the negroni of table 7 too
  const third = v.fake.open({ table: '9', waiter: 2 }); v.fake.add(third, 11, 1);
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 2);
  await page.locator('.ticket', { hasText: 'Стол 9' }).locator('.unit').click();
  await page.click('#pickGrid button:has-text("Иван")');
  await page.waitForSelector('#confirm:not(.hidden)');
  assert.match(await page.textContent('#confirmText'), /Взять ещё «Негрони» ×1 из других заказов \(Стол 7\)/);
  await page.click('#confirmYes');
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND name = 'Негрони' AND status = 'taken' AND position = 'Бар 2'`, [v.acc.id])).rows[0].n === 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the screen archive: today and yesterday, a filter by person, totals, the seller and who made each portion', async () => {
  const v = await setupVenue();
  const page = await openScreen(v, 'Бар');
  await page.click('#addStaff'); await pin(page, '1111');                // Иван
  await page.click('#addStaff'); await pin(page, '2222');                // Пётр
  const a = v.fake.open({ table: '1', waiter: 1 }); v.fake.add(a, 10, 1);
  const b = v.fake.open({ table: '2', waiter: 1 }); v.fake.add(b, 11, 1);
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 2);
  for (const [table, who] of [['Стол 1', 'Иван'], ['Стол 2', 'Пётр']]) {
    await page.locator('.ticket', { hasText: table }).locator('.unit').click();
    await page.click(`#pickGrid button:has-text("${who}")`);
    await page.locator('.ticket', { hasText: table }).locator('.unit').click();
  }
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = 'ready'`, [v.acc.id])).rows[0].n === 2);
  // one more order, made yesterday
  const c = v.fake.open({ table: '3', waiter: 1 }); v.fake.add(c, 12, 1); await v.engine.pollOpen();
  await s.db.query(`UPDATE units SET status = 'ready', ready_by = (SELECT id FROM employees WHERE account_id = $1 AND name = 'Иван'), ready_at = now() - interval '1 day', created_at = now() - interval '1 day', fired_at = now() - interval '1 day'
                    WHERE account_id = $1 AND transaction_id = (SELECT id FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2)`, [v.acc.id, c]);
  await s.db.query(`UPDATE tickets SET created_at = now() - interval '1 day' WHERE account_id = $1 AND transaction_id = (SELECT id FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2)`, [v.acc.id, c]);
  await page.click('#doneOpen');
  await page.waitForSelector('.done-row');
  assert.equal(await page.locator('.done-row').count(), 2);
  assert.match(await page.textContent('#doneSum'), /Заказов 2 · порций 2/);
  assert.equal(await page.locator('.done-row .seller').count(), 2, 'who rang it up');
  await page.click('#donePeople button:has-text("Пётр")');
  assert.equal(await page.locator('.done-row').count(), 1);
  assert.match(await page.textContent('.done-row'), /Стол 2/);
  await page.fill('#doneSearch', 'иван'); await page.dispatchEvent('#doneSearch', 'input');
  assert.equal(await page.locator('.done-row').count(), 0, 'Пётр and Иван together: nothing');
  await page.click('#donePeople button:has-text("Все")');
  assert.equal(await page.locator('.done-row').count(), 1, 'search by name');
  await page.fill('#doneSearch', ''); await page.dispatchEvent('#doneSearch', 'input');
  // yesterday
  await page.click('#doneDays button:has-text("Вчера")');
  await page.waitForFunction(() => /Архив: 1/.test(document.querySelector('#doneTitle').textContent));
  assert.match(await page.textContent('.done-row'), /Стол 3/);
  await page.click('.done-row');
  assert.equal(await page.locator('#doneUndo').isDisabled(), true, 'yesterday cannot go back to work');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('regression (LIT, NUBA, 8 Dec): a classic screen whose sign-in ran out signs in again by itself, no PIN pad', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { accounting: 'off' } });
  const page = await openScreen(v, 'Бар');
  v.fake.add(v.fake.open({ table: '1' }), 10, 1);
  v.fake.add(v.fake.open({ table: '2' }), 11, 1);
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 2);
  // the screen ran all night: its sign-in is over
  await s.db.query(`UPDATE kds_sessions SET expires_at = now() - interval '1 minute' WHERE employee_id IN (SELECT id FROM employees WHERE account_id = $1 AND device_id IS NOT NULL)`, [v.acc.id]);
  await page.locator('.ticket', { hasText: 'Стол 1' }).locator('.unit').click();
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = 'ready'`, [v.acc.id])).rows[0].n === 1, { timeout: 8000 });
  // the header of the other order bumps it, still without a PIN
  await page.locator('.ticket', { hasText: 'Стол 2' }).locator('.t-head').click();
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND status = 'ready'`, [v.acc.id])).rows[0].n === 2, { timeout: 8000 });
  assert.equal(await page.locator('#pinpad').evaluate((e) => e.classList.contains('hidden')), true, 'no PIN pad');
  // a screen's sign-in now lasts a month and is renewed by use
  const left = (await s.db.query(`SELECT max(expires_at) - now() > interval '20 days' AS long FROM kds_sessions s JOIN employees e ON e.id = s.employee_id WHERE e.account_id = $1 AND e.device_id IS NOT NULL`, [v.acc.id])).rows[0].long;
  assert.equal(left, true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Poster sign-in = on shift: the person signed in at the register is on the screen without a PIN and marks as themselves', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true, shift_positions: 'Бар 1, Бар 2' } });
  { const o = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 2); await v.admin(`/api/admin/employees/${o.id}`, { method: 'PATCH', body: { kds_access: true } }); } // works on the screens
  const pos = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Касса', kind: 'pos' } })).data;
  const reg = (await s.client()('/api/pair', { method: 'POST', body: { code: pos.pair_code } })).data.token;
  await s.client({ headers: { 'x-device-token': reg } })('/api/pos/presence', { method: 'POST', body: { poster_user_id: 2, name: 'Олег' } });
  v.fake.add(v.fake.open({ table: '5' }), 10, 1);
  await v.engine.pollOpen();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('#staff .chip');
  const oleg = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 2);
  assert.equal((await page.textContent('#staff .chip')).trim(), oleg.name);
  // the screen asks where he works today by itself
  await page.waitForSelector('#picker:not(.hidden) #pickGrid button:has-text("Бар 2")');
  assert.ok((await page.textContent('#pickTitle')).includes(oleg.name), 'the question names him');
  await page.click('#pickGrid button:has-text("Бар 2")');
  await page.waitForSelector(`#staff .chip:has-text("Бар 2")`);
  // he marks without a PIN
  await page.click('.ticket .unit');
  await page.click('.ticket .unit');
  await pollUntil(async () => (await s.db.query(`SELECT ready_by, position FROM units WHERE account_id = $1`, [v.acc.id])).rows[0]?.ready_by === oleg.id);
  assert.equal((await s.db.query(`SELECT position FROM units WHERE account_id = $1`, [v.acc.id])).rows[0].position, 'Бар 2');
  assert.equal(await page.locator('#pinpad').evaluate((e) => e.classList.contains('hidden')), true, 'no PIN pad');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a tap on a name shows only that person\'s orders; the position is not changed during the shift', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { shift_positions: 'Бар 1, Бар 2' } });
  const page = await openScreen(v, 'Бар');
  await page.click('#addStaff'); await pin(page, '1111');                // Иван
  await page.click('#pickGrid button:has-text("Бар 1")');
  await page.click('#addStaff'); await pin(page, '2222');                // Пётр
  await page.click('#pickGrid button:has-text("Бар 2")');
  for (const table of ['1', '2', '3']) { const id = v.fake.open({ table }); v.fake.add(id, 10, 1); }
  await v.engine.pollOpen();
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 3);
  for (const [table, who] of [['Стол 1', 'Иван'], ['Стол 2', 'Пётр']]) {
    await page.locator('.ticket', { hasText: table }).locator('.unit').click();
    await page.click(`#pickGrid button:has-text("${who}")`);
  }
  await pollUntil(async () => (await s.db.query(`SELECT count(*)::int AS n FROM units WHERE account_id = $1 AND taken_by IS NOT NULL`, [v.acc.id])).rows[0].n === 2);
  // Иван's chip: his order only, no question about the position
  await page.click('#staff .chip:has-text("Иван")');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 1);
  assert.match(await page.textContent('.ticket'), /Стол 1/);
  assert.equal(await page.locator('#picker').evaluate((e) => e.classList.contains('hidden')), true, 'no position picker');
  assert.equal(await page.locator('#staff .chip.on').count(), 1);
  assert.match(await page.textContent('#whoAll'), /Все заказы \(\+2\)/);
  assert.match(await page.textContent('#staff .chip:has-text("Иван")'), /Бар 1/, 'the position stays');
  // Пётр's chip switches to his; «all orders» brings everyone back
  await page.click('#staff .chip:has-text("Пётр")');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 1 && document.querySelector('.ticket').textContent.includes('Стол 2'));
  await page.click('#whoAll');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 3);
  assert.equal(await page.locator('#whoAll').count(), 0);
  // a second tap on the same name clears the filter too
  await page.click('#staff .chip:has-text("Иван")');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 1);
  await page.click('#staff .chip:has-text("Иван")');
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length === 3);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Poster sign-in reaches an open screen at once, and the closed cash shift takes the person off at once', async () => {
  const v = await setupVenue();
  await v.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true } });
  { const o = (await v.admin('/api/admin/employees')).data.find((e) => e.poster_user_id === 2); await v.admin(`/api/admin/employees/${o.id}`, { method: 'PATCH', body: { kds_access: true } }); } // works on the screens
  const pos = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Касса', kind: 'pos' } })).data;
  const reg = s.client({ headers: { 'x-device-token': (await s.client()('/api/pair', { method: 'POST', body: { code: pos.pair_code } })).data.token } });
  v.fake.add(v.fake.open({ table: '5' }), 10, 1);
  await v.engine.pollOpen();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('.ticket');
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 2, name: 'Олег' } });
  await page.waitForSelector('#staff .chip', { timeout: 5000 });
  assert.ok(Date.now() - t0 < 5000, 'pushed, not the 15-second check');
  // signing out of the register changes nothing; closing the cash shift does
  await reg('/api/pos/shift-close', { method: 'POST', body: {} });
  await page.waitForFunction(() => !document.querySelector('#staff .chip'), null, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a taken portion can always be marked: the old «hide» setting uses the takers\' columns, a phone keeps it on the card', async () => {
  const v = await setupVenue();
  const bar = v.stations.find((x) => x.name === 'Бар');
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { taken_view: 'hide' } } });
  const id = v.fake.open({ table: '4' }); v.fake.add(id, 10, 1); v.fake.add(id, 11, 1);
  await v.engine.pollOpen();
  const page = await openScreen(v, 'Бар');
  await page.click('#addStaff'); await pin(page, '1111');
  await page.locator('.ticket .unit', { hasText: 'Мохито' }).click();
  await page.waitForSelector('#lanes .lane:has-text("Иван") .lane-row');
  await page.click('#lanes .lane-row');
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1 AND name = 'Мохито'`, [v.acc.id])).rows[0].status === 'ready');
  // a phone: the columns do not fit, the taken portion stays on the card with the taker's name
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { taken_view: 'lane' } } });
  const phone = await openScreen(v, 'Бар', { width: 390, height: 800 });
  await phone.click('#addStaff'); await pin(phone, '1111');
  await phone.locator('.ticket .unit', { hasText: 'Негрони' }).click();
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1 AND name = 'Негрони'`, [v.acc.id])).rows[0].status === 'taken');
  await phone.waitForSelector('.ticket .unit:has-text("Негрони")');
  await phone.locator('.ticket .unit', { hasText: 'Негрони' }).click();
  await pollUntil(async () => (await s.db.query(`SELECT status FROM units WHERE account_id = $1 AND name = 'Негрони'`, [v.acc.id])).rows[0].status === 'ready');
  assert.deepEqual([...page.errors, ...phone.errors], []);
  await page.close(); await phone.close();
});

test('screen theme: dark by default, light or the device setting from the settings sheet, kept after a reload', async () => {
  const v = await setupVenue();
  for (const [table, n] of [['3', 1], ['8', 2], ['15', 1]]) { const id = v.fake.open({ table, waiter: 1 }); v.fake.add(id, 10, n); }
  await v.engine.pollOpen();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('.ticket');
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(await theme(), 'dark');
  const darkBg = await bg();
  if (process.env.THEME_SHOTS) await page.screenshot({ path: `${process.env.THEME_SHOTS}/dark.png` });
  await page.click('#settingsBtn');
  await page.click('#themeSeg button[data-theme=light]');
  assert.equal(await theme(), 'light');
  assert.notEqual(await bg(), darkBg, 'the page really changed colour');
  assert.equal(await page.textContent('#themeSeg button.on'), 'Светлая');
  await page.click('#settingsClose');
  if (process.env.THEME_SHOTS) await page.screenshot({ path: `${process.env.THEME_SHOTS}/light.png` });
  await page.reload();
  assert.equal(await theme(), 'light', 'set before the page draws, after a reload too');
  // «as on the device» follows the system setting
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.click('#startBtn').catch(() => {});
  await page.click('#settingsBtn');
  await page.click('#themeSeg button[data-theme=auto]');
  assert.equal(await theme(), 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('PIN pad: the fourth digit signs in by itself, a fifth is not taken', async () => {
  const v = await setupVenue();
  const id = v.fake.open({ table: '4' }); v.fake.add(id, 10, 1); await v.engine.pollOpen();
  const page = await openScreen(v, 'Бар');
  await page.waitForSelector('.ticket .unit');
  await page.click('#addStaff');
  await page.waitForSelector('#pinpad:not(.hidden)');
  for (const d of '111') await page.click(`#pinGrid button:text-is("${d}")`);
  assert.equal(await page.locator('#pinDots span').count(), 3);
  await page.click('#pinGrid button:text-is("1")');
  await page.waitForFunction(() => document.querySelector('#pinpad').classList.contains('hidden'));
  assert.equal((await page.textContent('#staff .chip')).trim(), 'Иван');
  // a wrong four-digit PIN is refused at once and the pad stays at four digits at most
  await page.click('#addStaff');
  await page.waitForSelector('#pinpad:not(.hidden)');
  for (const d of '98765') await page.click(`#pinGrid button:text-is("${d}")`).catch(() => {});
  await page.waitForFunction(() => document.querySelector('#pinError').textContent.length > 0);
  assert.ok(await page.locator('#pinDots span').count() <= 4);
  assert.deepEqual(page.errors, []);
  await page.close();
});
