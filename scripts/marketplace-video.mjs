// Demo video for the Poster app review (docs/marketplace). Run from the repo root:
//   node scripts/marketplace-video.mjs <workdir>
// Real KDS screens on a test server with made-up orders (needs the local Postgres used by the tests).
// One "stage" page holds the screens in frames, a caption bar and a visible pointer; it is recorded with
// the Chrome screencast and glued into <workdir>/paprika-kds-demo-ru.mp4 with ffmpeg.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const repo = process.cwd();
const { startServer } = await import(path.join(repo, 'test/server-helper.js'));
const { chromium } = createRequire(path.join(repo, 'package.json'))('playwright');
const OUT = path.resolve(process.argv[2] ?? 'video-out');
const FR = path.join(OUT, 'frames');
fs.rmSync(FR, { recursive: true, force: true });
fs.mkdirSync(FR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logo = fs.readFileSync(path.join(repo, 'docs/marketplace/logo/paprika-kds.svg'), 'utf8').replace(/<\?xml[^>]*>/, '');

const s = await startServer();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2, locale: 'ru-RU' });
// the screens go fullscreen on «Начать»: inside the stage they must stay in their frames
await ctx.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.resolve(); Element.prototype.webkitRequestFullscreen = () => {}; });
const page = await ctx.newPage();

// ---- the stage -------------------------------------------------------------------
const STAGE = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box} html,body{margin:0;height:100%;background:#0b0e13;overflow:hidden;font-family:Inter,"Segoe UI",Roboto,Arial,sans-serif;color:#fff}
  #frames{position:absolute;left:0;top:0;width:1600px;height:772px;display:flex;gap:8px;padding:8px 8px 0}
  .pane{flex:0 0 auto;display:flex;flex-direction:column;border-radius:12px;overflow:hidden;background:#151a22;transition:width .9s ease}
  .pane .lbl{height:30px;line-height:30px;padding:0 12px;font-size:14px;font-weight:600;color:#aab3c0;background:#1b212b;letter-spacing:.02em}
  .pane iframe{border:0;flex:1;width:100%;background:#111}
  #cap{position:absolute;left:0;right:0;bottom:0;height:128px;display:flex;align-items:center;gap:22px;padding:0 36px;background:#0b0e13}
  #cap svg{width:64px;height:64px;flex:0 0 auto;border-radius:14px}
  #capText{transition:opacity .35s} #capText.out{opacity:0}
  #capT{font-size:32px;font-weight:700;letter-spacing:-.01em} #capS{font-size:22px;color:#b9c2cf;margin-top:6px}
  #card{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;background:radial-gradient(circle at 50% 40%,#1d2430,#0b0e13 70%);transition:opacity .8s;z-index:5}
  #card.hide{opacity:0;pointer-events:none} #card svg{width:220px;height:220px;border-radius:44px;box-shadow:0 20px 60px rgba(0,0,0,.5)}
  #card h1{margin:0;font-size:72px;letter-spacing:-.02em} #card p{margin:0;font-size:30px;color:#c4ccd8;text-align:center;line-height:1.4}
  #card .url{font-size:34px;color:#F0502F;font-weight:700}
  #ptr{position:absolute;left:0;top:0;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;background:rgba(255,255,255,.35);border:3px solid #fff;box-shadow:0 2px 10px rgba(0,0,0,.5);z-index:9;pointer-events:none;transition:left .55s cubic-bezier(.4,0,.2,1),top .55s cubic-bezier(.4,0,.2,1),opacity .3s;opacity:0}
  .ring{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;border:3px solid #F0502F;z-index:8;pointer-events:none;animation:ring .6s ease-out forwards}
  @keyframes ring{to{transform:scale(3.2);opacity:0}}
</style></head><body>
<div id="frames"></div>
<div id="cap"><span>${logo}</span><div id="capText"><div id="capT"></div><div id="capS"></div></div></div>
<div id="card"></div><div id="ptr"></div>
<script>
  window.setPanes = (list) => { const f = document.getElementById('frames'); f.innerHTML = '';
    for (const p of list) f.insertAdjacentHTML('beforeend', '<div class="pane" id="pane-' + p.id + '" style="width:' + p.w + 'px"><div class="lbl">' + p.label + '</div><iframe id="' + p.id + '" src="' + p.src + '" allow="autoplay"></iframe></div>'); };
  window.paneWidth = (id, w) => { document.getElementById('pane-' + id).style.width = w + 'px'; };
  window.paneLabel = (id, t) => { document.querySelector('#pane-' + id + ' .lbl').textContent = t; };
  window.caption = (t, s) => { const c = document.getElementById('capText'); c.classList.add('out');
    setTimeout(() => { document.getElementById('capT').textContent = t; document.getElementById('capS').textContent = s || ''; c.classList.remove('out'); }, 350); };
  window.card = (html) => { const c = document.getElementById('card'); if (html == null) { c.classList.add('hide'); return; } c.innerHTML = html; c.classList.remove('hide'); };
  window.ptr = (x, y, show = true) => { const p = document.getElementById('ptr'); p.style.left = x + 'px'; p.style.top = y + 'px'; p.style.opacity = show ? 1 : 0; };
  window.ring = (x, y) => { const r = document.createElement('div'); r.className = 'ring'; r.style.left = x + 'px'; r.style.top = y + 'px'; document.body.appendChild(r); setTimeout(() => r.remove(), 700); };
</script></body></html>`;
await page.route(`${s.base}/__stage`, (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: STAGE }));
await page.goto(`${s.base}/__stage`);
const titleCard = `${logo}<h1>Paprika KDS</h1><p>Экран заказов для кухни и бара.<br>Работает с Poster.</p>`;
await page.evaluate((h) => card(h), titleCard);

// ---- recording -------------------------------------------------------------------
const frames = [];
const cdp = await ctx.newCDPSession(page);
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = path.join(FR, `f${String(frames.length).padStart(5, '0')}.jpg`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1920, maxHeight: 1080 });

// ---- helpers -------------------------------------------------------------------
const cap = (t, sub) => page.evaluate(([a, b]) => caption(a, b), [t, sub]);
const frame = async (id) => (await page.$(`#${id}`)).contentFrame();
let ptrShown = false;
async function tap(loc, { pause = 450 } = {}) {
  await loc.waitFor({ state: 'visible', timeout: 15000 });
  const b = await loc.boundingBox();
  const x = b.x + b.width / 2; const y = b.y + b.height / 2;
  if (!ptrShown) { await page.evaluate(([a, c]) => ptr(a, c, false), [x, y - 120]); await sleep(50); ptrShown = true; }
  await page.evaluate(([a, c]) => ptr(a, c), [x, y]);
  await sleep(650);
  await page.evaluate(([a, c]) => ring(a, c), [x, y]);
  await page.mouse.click(x, y);
  await sleep(pause);
}
const hidePtr = () => { ptrShown = false; return page.evaluate(() => ptr(-50, -50, false)); };

// catalogue: Russian dish names, kitchen and bar workshops
async function prepare(v) {
  const f = v.fake;
  const kitchen = (id, name) => ({ product_id: id, product_name: name, category_name: 'Кухня', workshop: '2', modifications: [] });
  f.products = f.products.filter((p) => !['20', '21'].includes(p.product_id));
  f.products.push(kitchen('20', 'Бургер классический'), kitchen('21', 'Куриное комбо'), kitchen('22', 'Цезарь'), kitchen('23', 'Маргарита'),
    kitchen('24', 'Картофель фри'), kitchen('25', 'Острый рамен'), kitchen('26', 'Рибай'));
  const ren = { 10: 'Мохито', 11: 'Негрони', 12: 'Латте', 13: 'Пиво разливное' };
  for (const p of f.products) if (ren[p.product_id]) p.product_name = ren[p.product_id];
  const lat = f.products.find((p) => p.product_id === '12');
  if (lat) lat.modifications = [{ modificator_id: '1', modificator_name: 'Овсяное молоко' }, { modificator_id: '2', modificator_name: 'Без сахара' }];
  f.nextId = 1041;
  f.employees = ['Анна', 'Олег', 'Кирилл', 'Мария'].map((name, i) => ({ user_id: String(i + 1), name, role_name: 'Официант' }));
  await v.engine.syncCatalog();
  await v.engine.syncEmployees?.().catch(() => {});
}
const adminLogin = (v) => page.request.post(`${s.base}/api/admin/login`, { data: { account: String(v.acc.id), password: 'password-123' } });
const resetScreens = () => page.evaluate(() => { try { localStorage.clear(); } catch {} });

// ---- 0. title --------------------------------------------------------------------
await sleep(3500);

// ---- 1. connection: setup wizard + pairing a tablet ---------------------------------------
const bistro = await s.venue({ preset: 'restaurant', accounting: 'off', name: 'Demo Bistro' });
await prepare(bistro);
await adminLogin(bistro);
await resetScreens();
await page.evaluate((b) => setPanes([{ id: 'adm', w: 960, label: 'Админка Paprika KDS (открывается внутри Poster)', src: b + '/admin/' },
  { id: 'kds', w: 616, label: 'Планшет на кухне', src: b + '/kds/' }]), s.base);
const adm = await frame('adm');
const kds = await frame('kds');
await adm.waitForSelector('[data-preset="restaurant"]', { timeout: 15000 });
await kds.waitForSelector('#pairForm:not(.hidden)', { timeout: 15000 }).catch(async () => { await kds.evaluate(() => showUnpaired?.()); });
await sleep(500);
await page.evaluate(() => card(null));
await cap('Подключение за несколько минут', 'Установите приложение из каталога Poster: откроется мастер настройки');
await sleep(2600);
await tap(adm.locator('[data-preset="restaurant"]'));
await tap(adm.locator('[data-acc="off"]'));
await tap(adm.locator('#next'), { pause: 1500 });
await cap('Код для планшета', 'У станции «Кухня» нажимаем «Получить код» и вводим его на планшете');
await sleep(1200);
await tap(adm.locator('.screen-row button[data-code]').first(), { pause: 1200 });
const code = (await adm.locator('.card.pair .code').first().textContent()).trim();
await tap(kds.locator('#pairCode'), { pause: 200 });
await page.keyboard.type(code, { delay: 200 });
await sleep(400);
await tap(kds.locator('#pairBtn'), { pause: 1800 });
await tap(kds.locator('#startBtn'), { pause: 600 });
await sleep(1400);
await cap('Планшет подключён', 'Цеха Poster уже разведены по экранам. Дальше админка не нужна');
await sleep(2600);

// ---- 2. kitchen ------------------------------------------------------------------------
await hidePtr();
await page.evaluate(() => { paneWidth('adm', 0); paneWidth('kds', 1584); paneLabel('kds', 'Экран кухни'); });
{
  await sleep(1200);
  await cap('Заказы приходят из Poster сами', 'Официант пробивает чек на кассе, позиции сразу на экране своего цеха');
  const f = bistro.fake;
  const send = async (o, items) => { const id = f.open(o); for (const it of items) f.add(id, ...it); f.sendToKitchen(id); await bistro.engine.pollOpen(); return id; };
  await sleep(900);
  await send({ table: '4', waiter: 1 }, [[26, 1, '0', { comment: 'прожарка medium well' }], [22, 2]]);
  await sleep(1500);
  await send({ table: '7', waiter: 2 }, [[20, 2, '0', { comment: 'без лука, соус отдельно' }], [24, 2]]);
  await sleep(1500);
  await send({ table: '12', waiter: 4 }, [[23, 2], [22, 1]]);
  await sleep(1800);
  await cap('Доставка и пожелания гостей', 'Bolt Food и Wolt с именем клиента, аллергии и комментарии выделены');
  await sleep(700);
  await send({ table: '', waiter: 3, comment: 'Bolt Food #B7K2, Liisa' }, [[21, 1], [24, 1]]);
  await sleep(1400);
  await send({ table: '', waiter: 3, comment: 'Wolt #A1F9, Mart' }, [[23, 1], [25, 1, '0', { comment: 'АЛЛЕРГИЯ: орехи' }]]);
  await sleep(3200);
  await cap('Одно касание: позиция готова', 'Готов весь заказ: карточка уходит, официант видит это в кассе Poster');
  await sleep(1200);
  const k = await frame('kds');
  await tap(k.locator('.ticket').first().locator('ul.units li:not(.guest-head)').first(), { pause: 900 });
  await tap(k.locator('.ticket').first().locator('ul.units li:not(.guest-head)').nth(1), { pause: 1500 });
  await tap(k.locator('.ticket').first().locator('.t-actions button').first(), { pause: 2200 });
  await cap('Сводка', 'Сколько каких блюд сейчас в работе: удобно ставить партиями');
  await tap(k.locator('#summaryBtn'), { pause: 3600 });
  await tap(k.locator('#summaryBtn'), { pause: 600 });
  await hidePtr();
}

// ---- 3. bar: Poster sign-in asks the position, filter by person ------------------------------
const bar = await s.venue({ preset: 'bar', name: 'Bar Demo' });
await prepare(bar);
await bar.admin('/api/admin/settings', { method: 'PUT', body: { poster_shift: true, shift_positions: 'Bar, Saal, BarBack', setup_done: true } });
const barSt = bar.stations.find((x) => /Бар/.test(x.name)) ?? bar.stations[0];
const pos = (await bar.admin('/api/admin/devices', { method: 'POST', body: { name: 'Касса', kind: 'pos' } })).data;
const reg = s.client({ headers: { 'x-device-token': (await s.client()('/api/pair', { method: 'POST', body: { code: pos.pair_code } })).data.token } });
const barDev = (await bar.admin('/api/admin/devices', { method: 'POST', body: { name: 'Бар', station_id: barSt.id } })).data;
await s.db.query('UPDATE employees SET kds_access = true WHERE account_id = $1', [bar.acc.id]);
await page.evaluate(() => card('<h1 style="font-size:56px">Бар</h1><p>Кто на смене и какие заказы чьи</p>'));
await sleep(900);
await resetScreens();
await page.evaluate(([b, t]) => setPanes([{ id: 'bar', w: 1584, label: 'Экран бара', src: b + '/kds/#pair=' + t }]), [s.base, barDev.token]);
const bf = await frame('bar');
await bf.waitForSelector('#startBtn', { timeout: 15000 });
await sleep(1200);
await page.evaluate(() => card(null));
await sleep(400);
await tap(bf.locator('#startBtn'), { pause: 800 });
await cap('Вход через кассу Poster', 'Бармен входит в Poster на кассе, экран сам спрашивает его позицию');
await sleep(1200);
await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 3, name: 'Кирилл' } });
await tap(bf.locator('#picker:not(.hidden) #pickGrid button', { hasText: /^Bar$/ }), { pause: 1500 });
await reg('/api/pos/presence', { method: 'POST', body: { poster_user_id: 4, name: 'Мария' } });
await bf.waitForSelector('#picker:not(.hidden) #pickTitle:has-text("Мария")', { timeout: 20000 });
await sleep(700);
await tap(bf.locator('#pickGrid button', { hasText: /^BarBack$/ }), { pause: 1000 });
{
  const f = bar.fake;
  const send = async (o, items) => { const id = f.open(o); for (const it of items) f.add(id, ...it); f.sendToKitchen(id); await bar.engine.pollOpen(); };
  await send({ table: '3', waiter: 3 }, [[10, 2], [11, 1]]);
  await sleep(900);
  await send({ table: '5', waiter: 4 }, [[13, 2]]);
  await sleep(900);
  await send({ table: '8', waiter: 1 }, [[12, 2, '1'], [10, 1]]);
  await sleep(900);
  await send({ table: '11', waiter: 4 }, [[11, 2], [13, 1]]);
  await sleep(2400);
}
await cap('Свои заказы', 'Касание по имени: только заказы этого человека. «Все заказы»: снова все');
await sleep(900);
await tap(bf.locator('#staff .chip', { hasText: 'Мария' }), { pause: 3000 });
await tap(bf.locator('button', { hasText: /Все заказы/ }).first(), { pause: 1800 });
await hidePtr();

// ---- 4. fast food: kitchen + pickup TV ------------------------------------------------------
const ff = await s.venue({ preset: 'fastfood', accounting: 'off', name: 'Burger Lab' });
await prepare(ff);
await ff.admin('/api/admin/settings', { method: 'PUT', body: { setup_done: true } });
const ffSt = ff.stations.find((x) => /Кухня/.test(x.name)) ?? ff.stations[0];
const ffDev = (await ff.admin('/api/admin/devices', { method: 'POST', body: { name: 'Кухня', station_id: ffSt.id } })).data;
const pickTok = (await ff.admin('/api/admin/pickup')).data.token;
for (let i = 0; i < 6; i++) { const id = ff.fake.open({ table: '', waiter: 1 }); ff.fake.add(id, 20 + (i % 5), 1 + (i % 2)); ff.fake.sendToKitchen(id); }
await ff.engine.pollOpen();
await page.evaluate(() => card('<h1 style="font-size:56px">Фастфуд</h1><p>Номера заказов и ТВ для гостей</p>'));
await sleep(900);
await resetScreens();
await page.evaluate(([b, t, k]) => setPanes([{ id: 'ffk', w: 900, label: 'Экран кухни', src: b + '/kds/#pair=' + t },
  { id: 'tv', w: 676, label: 'ТВ для гостей', src: b + '/pickup/#k=' + k + '&lang=ru' }]), [s.base, ffDev.token, pickTok]);
const fk = await frame('ffk');
const tv = await frame('tv');
await fk.waitForSelector('#startBtn', { timeout: 15000 });
await sleep(1500);
await page.evaluate(() => card(null));
await sleep(400);
await tap(fk.locator('#startBtn'), { pause: 900 });
await tv.evaluate(() => { try { enableSound(); } catch {} }).catch(() => {});
await cap('Готово: номер на экране для гостей', 'Кухня отмечает заказ, номер переходит в «Готово» на телевизоре');
await sleep(1500);
for (let i = 0; i < 3; i++) await tap(fk.locator('.ticket .t-actions button').first(), { pause: 1700 });
await sleep(1200);
await hidePtr();

// ---- 5. reports ---------------------------------------------------------------------------
{
  // a day of history for Demo Bistro: 40 orders since 08:00, made in 4–15 minutes by four cooks
  const f = bistro.fake;
  const hist = [];
  for (let i = 0; i < 40; i++) { const id = f.open({ table: String(1 + (i % 14)), waiter: 1 + (i % 4) }); f.add(id, 20 + (i % 7), 1 + (i % 2)); if (i % 3 === 0) f.add(id, 24, 1); f.sendToKitchen(id); hist.push(id); }
  await bistro.engine.pollOpen();
  await s.db.query(`UPDATE employees SET name = CASE poster_user_id WHEN 1 THEN 'Андрей' WHEN 2 THEN 'Света' WHEN 3 THEN 'Тимур' WHEN 4 THEN 'Катя' ELSE name END WHERE account_id = $1`, [bistro.acc.id]);
  await s.db.query(`WITH e AS (SELECT array_agg(id ORDER BY id) AS ids FROM employees WHERE account_id = $1 AND poster_user_id BETWEEN 1 AND 4),
      h AS (SELECT u.id, row_number() OVER (ORDER BY u.id) AS n FROM units u JOIN transactions t ON t.id = u.transaction_id
            WHERE u.account_id = $1 AND t.poster_transaction_id = ANY($2::bigint[]))
    UPDATE units u SET status = 'ready',
      created_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes'),
      taken_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes') + interval '1 minute',
      ready_at = date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes') + ((4 + (h.n * 37) % 11) * interval '1 minute') + ((h.n * 13) % 60) * interval '1 second',
      taken_by = e.ids[1 + h.n % 4], ready_by = e.ids[1 + h.n % 4], rate = (0.35 + (h.n % 4) * 0.1)::numeric(12,2)
    FROM h, e WHERE u.id = h.id AND (date_trunc('day', now()) + interval '8 hours' + (h.n * interval '7 minutes')) < now() - interval '20 minutes'`,
  [bistro.acc.id, hist]).catch((e) => console.error('seed', e.message));
  await s.db.query(`UPDATE tickets tk SET created_at = x.c FROM (SELECT ticket_id, min(created_at) AS c FROM units WHERE account_id = $1 GROUP BY 1) x WHERE x.ticket_id = tk.id`, [bistro.acc.id]).catch(() => {});
  await s.db.query(`DELETE FROM units WHERE account_id = $1 AND status = 'new' AND transaction_id IN (SELECT id FROM transactions WHERE poster_transaction_id = ANY($2::bigint[]))`, [bistro.acc.id, hist]).catch((e) => console.error('trim', e.message));
}
await adminLogin(bistro);
await page.evaluate(() => card('<h1 style="font-size:56px">Отчёты</h1><p>Для владельца и шефа</p>'));
await sleep(900);
await page.evaluate((b) => setPanes([{ id: 'rep', w: 1584, label: 'Админка Paprika KDS · Отчёты', src: b + '/admin/' }]), s.base);
const rp = await frame('rep');
await rp.waitForSelector('#tabs button[data-tab="reports"]', { timeout: 15000 });
await rp.evaluate(() => document.querySelector('#tabs button[data-tab="reports"]').click());
await sleep(2200);
await page.evaluate(() => card(null));
await cap('Отчёты', 'Кто сколько приготовил, среднее время по блюдам. Любую таблицу можно скачать в Excel');
await sleep(3500);
await rp.evaluate(() => {
  const h = [...document.querySelectorAll('h2, h3')].find((x) => /^Позиции/.test(x.textContent.trim()));
  const el = document.scrollingElement;
  el.scrollTo({ top: h ? h.getBoundingClientRect().top + el.scrollTop - 20 : 900, behavior: 'smooth' });
});
await sleep(4500);

// ---- 6. end card ----------------------------------------------------------------------------
await page.evaluate((l) => card(`${l}<h1>Paprika KDS</h1><p>Кухня, бар, фастфуд. Русский, эстонский, английский.</p><p class="url">kds.posterpos.ee</p>`), logo);
await sleep(5000);
const endT = Date.now() / 1000;
await cdp.send('Page.stopScreencast');
await browser.close(); await s.close(); await s.db.pool.end();

// ---- glue the frames -----------------------------------------------------------------------
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const next = i + 1 < frames.length ? frames[i + 1].t : endT;
  lines.push(`file '${frames[i].file}'`, `duration ${Math.max(0.001, next - frames[i].t).toFixed(4)}`);
}
lines.push(`file '${frames.at(-1).file}'`);
fs.writeFileSync(path.join(OUT, 'frames.txt'), lines.join('\n'));
const mp4 = path.join(OUT, 'paprika-kds-demo-ru.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(OUT, 'frames.txt'),
  '-vf', 'scale=1920:1080:flags=lanczos,fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', mp4], { stdio: 'inherit' });
console.log('ok', mp4, frames.length, 'frames', (endT - frames[0].t).toFixed(1), 's');
