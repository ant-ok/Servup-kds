// Screenshots for the Poster app catalog (docs/marketplace). Run from the repo root:
//   node scripts/marketplace-shots.mjs <outdir> <ru|en|et>
// Real KDS screens on a test server with made-up orders; needs the local Postgres used by the tests.
import { createRequire } from 'node:module';
import path from 'node:path';
const repo = process.cwd();
const { startServer } = await import(path.join(repo, 'test/server-helper.js'));
const { chromium } = createRequire(path.join(repo, 'package.json'))('playwright');
const [OUT, LANG = 'en'] = process.argv.slice(2);
const locale = { en: 'en-US', ru: 'ru-RU', et: 'et-EE' }[LANG];
const s = await startServer();
const browser = await chromium.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VIEW = { viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2, locale };
const min = (m) => Date.now() - m * 60000;

const N = {
  en: { kitchen: 'Kitchen', bar: 'Bar', burger: 'Classic burger', combo: 'Chicken combo', caesar: 'Caesar salad', pizza: 'Margherita', fries: 'Fries', ramen: 'Spicy ramen', steak: 'Ribeye steak',
        mojito: 'Mojito', negroni: 'Negroni', latte: 'Latte', beer: 'Draft beer', noOnion: 'no onion, sauce on the side', allergy: 'ALLERGY: nuts', well: 'medium well',
        waiters: ['Anna', 'Oleg', 'Kirill', 'Maria'], oat: 'Oat milk', noSugar: 'No sugar', maker: 'Bartender', venue: 'Burger Lab' },
  ru: { kitchen: 'Кухня', bar: 'Бар', burger: 'Бургер классический', combo: 'Куриное комбо', caesar: 'Цезарь', pizza: 'Маргарита', fries: 'Картофель фри', ramen: 'Острый рамен', steak: 'Рибай',
        mojito: 'Мохито', negroni: 'Негрони', latte: 'Латте', beer: 'Пиво разливное', noOnion: 'без лука, соус отдельно', allergy: 'АЛЛЕРГИЯ: орехи', well: 'прожарка medium well',
        waiters: ['Анна', 'Олег', 'Кирилл', 'Мария'], oat: 'Овсяное молоко', noSugar: 'Без сахара', maker: 'Бармен', venue: 'Burger Lab' },
  et: { kitchen: 'Köök', bar: 'Baar', burger: 'Klassikaline burger', combo: 'Kanakombo', caesar: 'Caesari salat', pizza: 'Margherita', fries: 'Friikartulid', ramen: 'Vürtsikas ramen', steak: 'Ribeye steik',
        mojito: 'Mojito', negroni: 'Negroni', latte: 'Latte', beer: 'Vaadiõlu', noOnion: 'ilma sibulata, kaste eraldi', allergy: 'ALLERGIA: pähklid', well: 'medium well',
        waiters: ['Anna', 'Oleg', 'Kirill', 'Maria'], oat: 'Kaerapiim', noSugar: 'Suhkruta', maker: 'Baarmen', venue: 'Burger Lab' },
}[LANG] ?? null;

async function prepare(v) {
  const f = v.fake;
  const kitchen = (id, name) => ({ product_id: id, product_name: name, category_name: N.kitchen, workshop: '2', modifications: [] });
  f.products = f.products.filter((p) => !['20', '21'].includes(p.product_id));
  f.products.push(kitchen('20', N.burger), kitchen('21', N.combo), kitchen('22', N.caesar), kitchen('23', N.pizza), kitchen('24', N.fries), kitchen('25', N.ramen), kitchen('26', N.steak));
  const ren = { 10: N.mojito, 11: N.negroni, 12: N.latte, 13: N.beer };
  for (const p of f.products) if (ren[p.product_id]) p.product_name = ren[p.product_id];
  const lat = f.products.find((p) => p.product_id === '12');
  if (lat) lat.modifications = [{ modificator_id: '1', modificator_name: N.oat }, { modificator_id: '2', modificator_name: N.noSugar }];
  f.nextId = 1041;
  await v.admin('/api/admin/settings', { method: 'PUT', body: { maker_title: N.maker } });
  f.employees = N.waiters.map((name, i) => ({ user_id: String(i + 1), name, role_name: 'Waiter' }));
  await v.engine.syncCatalog();
  await v.engine.syncEmployees?.().catch(() => {});
  for (const st of v.stations) {
    const name = st.name === 'Кухня' ? N.kitchen : st.name === 'Бар' ? N.bar : null;
    if (name) await v.admin(`/api/admin/stations/${st.id}`, { method: 'PATCH', body: { name } });
  }
  v.stations = (await v.admin('/api/admin/stations')).data;
}
async function screen(v, stationName, url = '') {
  const st = v.stations.find((x) => x.name === stationName);
  const d = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: stationName, station_id: st?.id } })).data;
  const page = await browser.newPage(VIEW);
  await page.goto(`${s.base}/kds/${url}#pair=${d.token}`);
  await page.click('#startBtn');
  await sleep(600);
  return page;
}

// 1. Kitchen: dine-in and delivery orders, ages, notes
async function kitchenScene() {
  const v = await s.venue({ preset: 'restaurant', accounting: 'off', name: 'Demo Bistro' });
  await prepare(v);
  const f = v.fake;
  const a = f.open({ table: '4', waiter: 1, openedAt: min(14) }); f.add(a, 26, 1, '0', { comment: N.well }); f.add(a, 22, 2);
  const b = f.open({ table: '7', waiter: 2, openedAt: min(9) }); f.add(b, 20, 2, '0', { comment: N.noOnion }); f.add(b, 24, 2);
  const c = f.open({ table: '', waiter: 3, comment: 'Bolt Food #B7K2, Liisa', openedAt: min(6) }); f.add(c, 21, 1); f.add(c, 24, 1);
  const d = f.open({ table: '', waiter: 3, comment: 'Wolt #A1F9, Mart', openedAt: min(3) }); f.add(d, 23, 1); f.add(d, 25, 1, '0', { comment: N.allergy });
  const e = f.open({ table: '12', waiter: 4, openedAt: min(2) }); f.add(e, 23, 2); f.add(e, 22, 1);
  const g = f.open({ table: '9', waiter: 1, openedAt: min(1) }); f.add(g, 26, 2); f.add(g, 24, 1);
  for (const id of [a, b, c, d, e, g]) f.sendToKitchen(id);
  await v.engine.pollOpen();
  // make the ages real
  await s.db.query(`UPDATE tickets tk SET created_at = to_timestamp((t.raw->>'date_start')::bigint / 1000.0)
    FROM transactions t WHERE t.id = tk.transaction_id AND tk.account_id = $1`, [v.acc.id]).catch((e) => console.error('age', e.message));
  await s.db.query(`UPDATE units u SET created_at = tk.created_at FROM tickets tk WHERE tk.id = u.ticket_id AND u.account_id = $1`, [v.acc.id]).catch(() => {});
  const page = await screen(v, N.kitchen);
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length >= 5, null, { timeout: 10000 });
  // one portion already ready on table 7
  await page.click('#summaryBtn').catch(async () => { await page.locator('button', { hasText: /Summary|Сводка|Kokkuvõte/ }).first().click(); });
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/${LANG}-1-kitchen.png` });
  return { v, page };
}
// 2. Bar: who is on shift, positions, filter by person (Poster sign-in puts them on the screen)
async function barScene() {
  const v = await s.venue({ preset: 'bar' });
  await prepare(v);
  await v.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true, shift_positions: 'Bar, Saal, BarBack' } });
  const bar = v.stations.find((x) => x.name === N.bar);
  await v.admin(`/api/admin/stations/${bar.id}`, { method: 'PATCH', body: { display: { own_first: true, offer_same: true, taken_view: 'lane' } } });
  const pos = (await v.admin('/api/admin/devices', { method: 'POST', body: { name: 'Kassa', kind: 'pos' } })).data;
  const reg = s.client({ headers: { 'x-device-token': (await s.client()('/api/pair', { method: 'POST', body: { code: pos.pair_code } })).data.token } });
  const page = await screen(v, N.bar);
  await s.db.query(`UPDATE employees SET kds_access = true WHERE account_id = $1`, [v.acc.id]);
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 3, name: N.waiters[2] } });
  await page.waitForSelector('#picker:not(.hidden) #pickGrid button:has-text("Bar")', { timeout: 15000 });
  await page.click('#pickGrid button:has-text("Bar")');
  await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 4, name: N.waiters[3] } });
  await page.waitForSelector(`#picker:not(.hidden) #pickTitle:has-text("${N.waiters[3]}")`, { timeout: 20000 });
  await page.click('#pickGrid button:has-text("BarBack")');
  const f = v.fake;
  const a = f.open({ table: '3', waiter: 3, openedAt: min(4) }); f.add(a, 10, 2); f.add(a, 11, 1);
  const b = f.open({ table: '5', waiter: 4, openedAt: min(2) }); f.add(b, 13, 2);
  const c = f.open({ table: '8', waiter: 1, openedAt: min(6) }); f.add(c, 12, 2, '1'); f.add(c, 10, 1);
  const d = f.open({ table: '11', waiter: 2, openedAt: min(1) }); f.add(d, 11, 2); f.add(d, 13, 1);
  const e2 = f.open({ table: '14', waiter: 1, openedAt: min(3) }); f.add(e2, 10, 3);
  await v.engine.pollOpen();
  await s.db.query(`UPDATE tickets tk SET created_at = to_timestamp((t.raw->>'date_start')::bigint / 1000.0) FROM transactions t WHERE t.id = tk.transaction_id AND tk.account_id = $1`, [v.acc.id]).catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('.ticket').length >= 2, null, { timeout: 10000 });
  await sleep(3800);
  await page.screenshot({ path: `${OUT}/${LANG}-2-bar.png` });
  await page.close();
}
// 3. Pickup TV for guests (fast food)
async function pickupScene() {
  const v = await s.venue({ preset: 'fastfood', accounting: 'off', name: N.venue });
  await prepare(v);
  const f = v.fake;
  const ids = [];
  for (let i = 0; i < 9; i++) { const id = f.open({ table: '', waiter: 1, openedAt: min(12 - i) }); f.add(id, 20 + (i % 5), 1); f.sendToKitchen(id); ids.push(id); }
  await v.engine.pollOpen();
  const kit = await screen(v, N.kitchen);
  await kit.waitForFunction(() => document.querySelectorAll('.ticket').length >= 5, null, { timeout: 10000 });
  // mark the first four ready from the kitchen screen
  for (let i = 0; i < 4; i++) {
    await kit.locator('.ticket .t-actions button').first().click();
    await sleep(500);
  }
  await sleep(1500);
  const token = (await v.admin('/api/admin/pickup')).data.token;
  const page = await browser.newPage(VIEW);
  await page.goto(`${s.base}/pickup/#k=${token}&lang=${LANG === 'ru' ? 'ru' : LANG}`);
  await sleep(1500);
  await page.mouse.click(700, 400).catch(() => {});
  await page.evaluate(() => { try { enableSound(); } catch {} }).catch(() => {});
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/${LANG}-3-pickup.png` });
  await page.close(); await kit.close();
}
async function adminShots(v, kit) {
  // some work done so the overview has numbers
  await sleep(1500);
  // a day of history for the reports: 40 orders since 10:00, made in 4–15 minutes by four cooks
  const f = v.fake;
  const hist = [];
  for (let i = 0; i < 40; i++) { const id = f.open({ table: String(1 + (i % 14)), waiter: 1 + (i % 4) }); f.add(id, 20 + (i % 7), 1 + (i % 2)); if (i % 3 === 0) f.add(id, 24, 1); f.sendToKitchen(id); hist.push(id); }
  await v.engine.pollOpen();
  await s.db.query(`UPDATE employees SET name = CASE poster_user_id WHEN 1 THEN 'Андрей' WHEN 2 THEN 'Света' WHEN 3 THEN 'Тимур' WHEN 4 THEN 'Катя' ELSE name END WHERE account_id = $1`, [v.acc.id]);
  await s.db.query(`WITH e AS (SELECT array_agg(id ORDER BY id) AS ids FROM employees WHERE account_id = $1 AND poster_user_id BETWEEN 1 AND 4),
      h AS (SELECT u.id, row_number() OVER (ORDER BY u.id) AS n FROM units u JOIN transactions t ON t.id = u.transaction_id
            WHERE u.account_id = $1 AND t.poster_transaction_id = ANY($2::bigint[]))
    UPDATE units u SET status = 'ready',
      created_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes'),
      taken_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes') + interval '1 minute',
      ready_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes') + ((4 + (h.n * 37) % 11) * interval '1 minute') + ((h.n * 13) % 60) * interval '1 second',
      taken_by = e.ids[1 + h.n % 4], ready_by = e.ids[1 + h.n % 4], rate = (0.35 + (h.n % 4) * 0.1)::numeric(12,2)
    FROM h, e WHERE u.id = h.id AND (date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes')) < now() - interval '20 minutes'`,
    [v.acc.id, hist]).catch((e) => console.error('seed', e.message));
  await s.db.query(`UPDATE tickets tk SET created_at = x.c FROM (SELECT ticket_id, min(created_at) AS c FROM units WHERE account_id = $1 GROUP BY 1) x WHERE x.ticket_id = tk.id`, [v.acc.id]).catch(() => {});
  await s.db.query(`DELETE FROM units WHERE account_id = $1 AND status = 'new' AND transaction_id IN (SELECT id FROM transactions WHERE poster_transaction_id = ANY($2::bigint[]))`, [v.acc.id, hist]).catch((e) => console.error('trim', e.message));
  const page = await browser.newPage({ ...VIEW, locale: 'ru-RU' });
  await page.goto(`${s.base}/admin/`);
  await page.waitForSelector('#login:not(.hidden)', { timeout: 10000 }).catch(async () => { await page.screenshot({ path: `${OUT}/dbg-admin.png` }); });
  await page.fill('#account', String(v.acc.id));
  await page.fill('#password', 'password-123');
  await page.press('#password', 'Enter');
  await sleep(2500);
  await page.screenshot({ path: `${OUT}/${LANG}-4-admin-home.png` });
  for (const [tab, name] of [['reports', '5-admin-reports']]) {
    await page.click(`#tabs button[data-tab="${tab}"]`);
    await sleep(2000);
    await page.screenshot({ path: `${OUT}/${LANG}-${name}.png` });
  }
  await page.close();
}

try {
  const k = await kitchenScene();
  if (LANG === 'ru') await adminShots(k.v, k.page);
  await k.page.close();
  await barScene();
  await pickupScene();
} finally { await browser.close(); await s.close(); await s.db.pool.end(); }
console.log('ok');
