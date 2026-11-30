'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// The venue's currency (from Poster) is loaded at startup; until then amounts show as plain numbers.
let currency = null;
const money = (v) => Number(v ?? 0).toLocaleString('ru-RU', currency
  ? { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
// A negative duration can only come from clocks out of step: show a dash, not "-3:-12".
const dur = (s) => (s == null || s < 0 ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const dt = (v) => (v ? new Date(v).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/admin${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { showLogin(); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => $('toast').classList.add('hidden'), 3000);
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

// ---- login -------------------------------------------------------------------
function showLogin() {
  $('login').classList.remove('hidden');
  $('app').classList.add('hidden');
  fetch('/api/admin/oauth').then((r) => r.json()).then((o) => $('posterLogin').classList.toggle('hidden', !o.enabled)).catch(() => {});
}
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: $('account').value, password: $('password').value }) });
  if (!res.ok) { $('loginError').textContent = 'Неверное заведение или пароль'; return; }
  $('login').classList.add('hidden');
  boot();
};
$('logout').onclick = async () => { await fetch('/api/admin/logout', { method: 'POST', headers: { 'content-type': 'application/json' } }); showLogin(); };

// ---- tabs --------------------------------------------------------------------
let tab = 'reports';
for (const b of document.querySelectorAll('#tabs button')) {
  b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    render();
  };
}
const views = {};
const render = run(async () => { await views[tab](); checkBanner().catch(() => {}); });

// ---- period picker shared by reports -----------------------------------------
// Business day: before the venue's day start (06:00 unless changed in Settings)
// still counts as the previous day, in the venue's own time zone.
const venue = { dayStartHour: 6, timeZone: undefined };
const bizToday = () => {
  const d = new Date(Date.now() - venue.dayStartHour * 3600e3);
  try { return d.toLocaleDateString('sv-SE', { timeZone: venue.timeZone }); } catch { return d.toLocaleDateString('sv-SE'); }
};
const shift = (iso, days) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + days); return d.toLocaleDateString('sv-SE'); };
const period = { from: '', to: '', employee: '', station: '' };
let stationsCache = [];
const prepStations = () => stationsCache.filter((s) => s.kind === 'prep');
function periodBar(onChange) {
  const el = document.createElement('div');
  el.className = 'toolbar';
  el.innerHTML = `
    <input type="date" id="pFrom" value="${period.from}"> — <input type="date" id="pTo" value="${period.to}">
    <button class="light small" data-p="0">Сегодня</button><button class="light small" data-p="1">Вчера</button>
    <button class="light small" data-p="7">7 дней</button><button class="light small" data-p="month">Этот месяц</button>
    <button class="light small" data-p="prevmonth">Прошлый месяц</button>
    ${prepStations().length > 1 ? `<select id="pStation"><option value="">Все станции</option>${prepStations().map((st) =>
      `<option value="${st.id}" ${String(st.id) === String(period.station) ? 'selected' : ''}>${esc(st.name)}</option>`).join('')}</select>` : ''}`;
  el.querySelector('#pStation')?.addEventListener('change', (e) => { period.station = e.target.value; onChange(); });
  el.querySelector('#pFrom').onchange = (e) => { period.from = e.target.value; onChange(); };
  el.querySelector('#pTo').onchange = (e) => { period.to = e.target.value; onChange(); };
  for (const b of el.querySelectorAll('[data-p]')) {
    b.onclick = () => {
      const t = bizToday(); const p = b.dataset.p;
      if (p === '0') { period.from = period.to = t; }
      else if (p === '1') { period.from = period.to = shift(t, -1); }
      else if (p === '7') { period.from = shift(t, -6); period.to = t; }
      else if (p === 'month') { period.from = `${t.slice(0, 8)}01`; period.to = t; }
      else { const first = `${t.slice(0, 8)}01`; period.to = shift(first, -1); period.from = `${period.to.slice(0, 8)}01`; }
      onChange();
    };
  }
  return el;
}
const qs = (extra = {}) => new URLSearchParams({ from: period.from, to: period.to, ...(period.station ? { station_id: period.station } : {}), ...extra }).toString();

function table(cols, rows, { onRow, foot } = {}) {
  const head = cols.map((c) => `<th class="${c.num ? 'num' : ''}">${c.title}</th>`).join('');
  const body = rows.map((r, i) => `<tr data-i="${i}" class="${onRow ? 'click' : ''}">${cols.map((c) =>
    `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(r) : esc(c.fmt ? c.fmt(r[c.key], r) : r[c.key])}</td>`).join('')}</tr>`).join('');
  const footer = foot ? `<tfoot><tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${esc(foot[c.key] ?? '')}</td>`).join('')}</tr></tfoot>` : '';
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.innerHTML = rows.length ? `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${footer}</table>` : '<p class="muted">Нет данных за период</p>';
  if (onRow) wrap.querySelectorAll('tbody tr').forEach((tr) => { tr.onclick = () => onRow(rows[tr.dataset.i]); });
  return wrap;
}
function card(title, actionsHtml = '') {
  const c = document.createElement('section');
  c.className = 'card';
  c.innerHTML = `<h2><span>${title}</span><span>${actionsHtml}</span></h2>`;
  return c;
}
const sum = (rows, k) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
const csvLink = (kind, extra) => `<a href="/api/admin/reports/${kind}?${qs({ ...extra, format: 'csv' })}"><button class="light small">Скачать Excel (CSV)</button></a>`;

// ---- first-run wizard: type → stations → staff PINs → screens → done ----------
let setupStep = 0;
let setupChosen = null;
let setupAccounting = 'off';
let setupSpot = null;
const STEP_NAMES = { 0: 'Тип заведения', 1: 'Станции', 2: 'Сотрудники', 3: 'Экраны', 4: 'Готово' };
const stepList = () => (setupAccounting === 'off' ? [0, 1, 3, 4] : [0, 1, 2, 3, 4]);
function wizardFrame(title, lead) {
  const w = document.createElement('section');
  w.className = 'card wizard';
  const steps = stepList();
  w.innerHTML = `<ul class="steps">${steps.map((n, i) => `<li class="${n === setupStep ? 'cur' : n < setupStep ? 'done' : ''}">${i + 1}. ${STEP_NAMES[n]}</li>`).join('')}</ul>
    <h2>${title}</h2><p class="lead">${lead}</p><div class="body"></div><div class="nav"></div>`;
  return w;
}
const goStep = (n) => { setupStep = n; render(); window.scrollTo(0, 0); };
const nextStep = () => { const l = stepList(); goStep(l[Math.min(l.indexOf(setupStep) + 1, l.length - 1)]); };
const prevStep = () => { const l = stepList(); goStep(l[Math.max(l.indexOf(setupStep) - 1, 0)]); };
views.setup = async () => {
  const view = $('view');
  view.innerHTML = '';
  const st = await api('/status');
  if (setupStep === 0) {
    const w = wizardFrame('Что это за заведение?', 'От этого зависят станции и экран. Потом всё можно поменять во вкладке «Станции».');
    const types = [['fastfood', 'Фастфуд', 'Кухня и выдача. Номера заказов вместо столов, «С собой / В зале», телевизор для гостей.'],
      ['restaurant', 'Ресторан', 'Кухня, бар и раздача. Раздача видит заказ целиком и отмечает, кто отдал.'],
      ['bar', 'Бар', 'Один экран на баре: кто взял, кто сделал.']];
    setupAccounting = st.accounting ?? 'off';
    const spots = await api('/spots');
    const spotPick = spots.length > 1 ? `<h3>Для какого заведения</h3><p class="muted">В аккаунте Poster несколько заведений. Станции создаются для одного за раз; повторите мастер для каждого.</p>
      <select id="setupSpot">${spots.map((x) => `<option value="${x.id}" ${String(setupSpot) === String(x.id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : '';
    w.querySelector('.body').innerHTML = `${spotPick}<h3>Как отмечать</h3><div class="choices acc">
        <button type="button" class="choice ${setupAccounting === 'off' ? 'sel' : ''}" data-acc="off"><b>Классический KDS</b><span>Одно касание: позиция готова. Касание по шапке: весь заказ. Без PIN и без вопросов. Так работает большинство.</span></button>
        <button type="button" class="choice ${setupAccounting === 'staff' ? 'sel' : ''}" data-acc="staff"><b>С учётом сотрудников</b><span>Каждый входит по PIN, экран записывает, кто взял и кто приготовил. Для сдельной оплаты и контроля.</span></button>
      </div><h3>Тип заведения</h3><div class="choices">${types.map(([k, t, d]) => `<button type="button" class="choice ${setupChosen === k ? 'sel' : ''}" data-preset="${k}"><b>${t}</b><span>${d}</span></button>`).join('')}</div>`;
    w.querySelectorAll('[data-acc]').forEach((b) => { b.onclick = () => { setupAccounting = b.dataset.acc; w.querySelectorAll('[data-acc]').forEach((x) => x.classList.toggle('sel', x === b)); }; });
    w.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = run(async () => {
        setupChosen = b.dataset.preset;
        setupSpot = w.querySelector('#setupSpot')?.value ?? null;
        try { await api('/setup/preset', { method: 'POST', body: { preset: setupChosen, accounting: setupAccounting, spot_id: setupSpot } }); }
        catch (err) { if (!/уже проходили/.test(err.message)) throw err; toast(err.message); await api('/settings', { method: 'PUT', body: { accounting: setupAccounting } }); }
        stationsCache = await api('/stations');
        goStep(1);
      });
    });
    w.querySelector('.nav').innerHTML = `<span class="muted">Сейчас: ${st.quickService ? 'фастфуд' : 'ресторан или бар'}</span><button class="ghost" id="skipSetup">Пропустить мастер</button>`;
    w.querySelector('#skipSetup').onclick = run(async () => { await api('/settings', { method: 'PUT', body: { setup_done: true } }); tab = 'reports'; render(); });
    view.appendChild(w);
    return;
  }
  if (setupStep === 1) {
    const [stations, workshops] = await Promise.all([api('/stations'), api('/workshops')]);
    const w = wizardFrame('Куда идут позиции', 'Каждый товар в Poster привязан к цеху. Вот куда попадёт каждый цех. Если что-то не так, поправьте во вкладке «Станции».');
    const name = (id) => stations.find((s) => s.id === id)?.name;
    const target = (x) => (setupSpot != null ? x.by_spot?.[setupSpot] ?? x.station_id : x.station_id);
    const unrouted = workshops.filter((x) => !target(x));
    w.querySelector('.body').innerHTML = `<div class="table-wrap"><table><thead><tr><th>Цех в Poster</th><th>Экран</th></tr></thead><tbody>
      ${workshops.map((x) => `<tr class="${target(x) ? '' : 'warn'}"><td>${esc(x.name)}</td><td>${target(x) ? esc(name(target(x))) : '<span class="pill bad">никуда</span>'}</td></tr>`).join('')}
      </tbody></table></div>
      ${workshops.length ? '' : '<p class="muted">Цеха из Poster ещё не загрузились. Это занимает до минуты после подключения, нажмите «Обновить».</p>'}
      ${unrouted.length ? `<p class="error">Цеха без экрана: ${esc(unrouted.map((x) => x.name).join(', '))}. Их позиции не покажутся нигде. Во вкладке «Станции» отметьте их у нужной станции.</p>` : ''}
      <p class="muted">Экраны: ${stations.map((s) => `<b>${esc(s.name)}</b>${s.kind === 'expo' ? ' (раздача)' : ''}`).join(', ')}.</p>`;
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><span><button class="light" id="refresh">Обновить</button> <button class="light" id="manual">Настроить вручную</button> <button class="big" id="next">Всё верно, дальше</button></span>`;
    w.querySelector('#back').onclick = prevStep;
    w.querySelector('#refresh').onclick = () => render();
    w.querySelector('#manual').onclick = () => { tab = 'stations'; render(); };
    w.querySelector('#next').onclick = nextStep;
    view.appendChild(w);
    return;
  }
  if (setupStep === 2) {
    const emps = (await api('/employees')).filter((e) => e.active);
    const w = wizardFrame('Кто работает на экранах', 'Отметьте поваров, барменов и раздачу. Каждый получит PIN из четырёх цифр, им он отмечает «взял» и «готово». Официантам PIN не нужен.');
    const guess = (e) => e.kds_access || /повар|кух|бар|cook|chef|kitchen|bar|kokk|baar/i.test(`${e.role_name ?? ''} ${e.name}`);
    w.querySelector('.body').innerHTML = `<div class="staff-pick">${emps.map((e) => `<label><input type="checkbox" value="${e.id}" ${guess(e) ? 'checked' : ''}> ${esc(e.name)} <small>${esc(e.role_name ?? '')}${e.has_pin ? ' · PIN уже есть' : ''}</small></label>`).join('')}</div>
      ${emps.length ? '' : '<p class="muted">Сотрудники из Poster ещё не загрузились. Нажмите «Обновить» через минуту или добавьте человека во вкладке «Сотрудники».</p>'}
      <div id="pinsOut"></div>`;
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><span><button class="light" id="refresh">Обновить</button> <button class="big" id="pins">Выдать PIN</button> <button class="light" id="next">Дальше</button></span>`;
    w.querySelector('#back').onclick = prevStep;
    w.querySelector('#refresh').onclick = () => render();
    w.querySelector('#next').onclick = nextStep;
    w.querySelector('#pins').onclick = run(async () => {
      const ids = [...w.querySelectorAll('input:checked')].map((i) => Number(i.value));
      const rows = await api('/setup/pins', { method: 'POST', body: { ids } });
      w.querySelector('#pinsOut').innerHTML = `<h3>PIN-коды <button class="light small" onclick="window.print()">Распечатать</button></h3>
        <p class="muted">Показываются один раз. У кого PIN уже был, он не менялся: его можно задать заново во вкладке «Сотрудники».</p>
        <div class="table-wrap"><table class="pins"><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.pin ?? '<span class="muted">прежний</span>'}</td></tr>`).join('')}</tbody></table></div>`;
      w.querySelector('#next').className = 'big';
    });
    view.appendChild(w);
    return;
  }
  if (setupStep === 3) {
    const stations = (await api('/stations')).filter((x) => setupSpot == null || x.spot_id == null || String(x.spot_id) === String(setupSpot));
    const w = wizardFrame('Планшеты', `На каждом планшете откройте <b>${esc(location.origin)}/kds/</b> и введите код своей станции. Код действует 15 минут и один раз. Дальше экран привязан к станции навсегда.${setupAccounting === 'off' ? ' PIN никому не нужен: экран работает сразу.' : ''}`);
    w.querySelector('.body').innerHTML = stations.map((s) => `<div class="screen-row"><b>${esc(s.name)}</b><button class="light" data-code="${s.id}" data-name="${esc(s.name)}">Получить код</button><span class="out" id="out${s.id}"></span></div>`).join('')
      + (st.quickService ? `<div class="screen-row"><b>ТВ для гостей</b><button class="light" id="tvLink">Ссылка на экран выдачи</button><span id="tvOut"></span></div>` : '');
    w.querySelectorAll('[data-code]').forEach((b) => {
      b.onclick = run(async () => {
        const d = await api('/devices', { method: 'POST', body: { name: `Планшет: ${b.dataset.name}`, station_id: Number(b.dataset.code), spot_id: setupSpot || null } });
        $(`out${b.dataset.code}`).innerHTML = `<span class="code-big">${esc(d.pair_code)}</span>`;
      });
    });
    w.querySelector('#tvLink')?.addEventListener('click', run(async () => {
      const { token } = await api('/pickup');
      $('tvOut').innerHTML = `<code>${esc(`${location.origin}/pickup/#k=${token}`)}</code> <span class="muted">откройте на телевизоре</span>`;
    }));
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><button class="big" id="next">Дальше</button>`;
    w.querySelector('#back').onclick = prevStep;
    w.querySelector('#next').onclick = nextStep;
    view.appendChild(w);
    return;
  }
  await api('/settings', { method: 'PUT', body: { setup_done: true } });
  const w = wizardFrame('Готово', 'Заказы с кассы уже идут на экраны. Что дальше:');
  w.querySelector('.body').innerHTML = `<ul>
    <li><b>Планшет:</b> добавьте страницу на главный экран, выключите автоблокировку, держите на зарядке.</li>
    <li><b>Отчёты:</b> кто сколько сделал, по дням и по сотрудникам, вкладка «Отчёты».</li>
    <li><b>Настройки экрана:</b> одно или два касания, порядок заказов, звуки, вкладка «Станции».</li>
    <li><b>Пароль админки:</b> задайте во вкладке «Настройки», чтобы входить без Poster.</li></ul>`;
  w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><button class="big" id="done">Открыть отчёты</button>`;
  w.querySelector('#back').onclick = prevStep;
  w.querySelector('#done').onclick = () => { setupStep = 0; tab = 'reports'; document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.tab === 'reports')); render(); };
  view.appendChild(w);
};
$('setupBtn').onclick = () => { setupStep = 0; document.querySelectorAll('#tabs button').forEach((x) => x.classList.remove('active')); tab = 'setup'; render(); };

// ---- reports -----------------------------------------------------------------
views.reports = async () => {
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(periodBar(render));
  const [bart, sell, prods, stats, runs] = await Promise.all([
    api(`/reports/makers?${qs()}`), api(`/reports/sellers?${qs()}`), api(`/reports/products?${qs()}`),
    api(`/reports/stations?${qs()}`), api(`/reports/runners?${qs()}`),
  ]);

  const c1 = card('Кто приготовил', csvLink('makers'));
  c1.appendChild(table([
    { key: 'name', title: 'Сотрудник' },
    ...(prepStations().length > 1 ? [{ key: 'stations', title: 'Станции' }] : []),
    { key: 'portions', title: 'Порций', num: true },
    { key: 'earned', title: 'Начислено', num: true, fmt: money },
    { key: 'checks', title: 'Чеков', num: true },
    { key: 'avg_make_sec', title: 'Ср. приготовление', num: true, fmt: dur },
    { key: 'avg_total_sec', title: 'Ср. ожидание гостя', num: true, fmt: dur },
    { key: 'within_norm_pct', title: 'В норму', num: true, fmt: (v) => (v == null ? '—' : `${v}%`) },
    { key: 'without_rate', title: 'Без ставки', num: true },
    { key: 'made_then_removed', title: 'Сделано→удалено', num: true },
  ], bart, {
    onRow: (r) => { period.employee = r.id; showDetails(r.name); },
    foot: { name: 'Итого', portions: sum(bart, 'portions'), earned: money(sum(bart, 'earned')), checks: '' },
  }));
  if (bart.some((r) => Number(r.without_rate) > 0)) {
    c1.insertAdjacentHTML('beforeend', '<p class="muted">Есть порции без ставки — задайте ставки во вкладке «Ставки». Новые ставки действуют только на будущие порции.</p>');
  }
  view.appendChild(c1);

  if (stats.length > 1 || runs.length) {
    const cs = card('Станции', csvLink('stations'));
    cs.appendChild(table([
      { key: 'name', title: 'Станция' }, { key: 'portions', title: 'Порций', num: true },
      { key: 'avg_total_sec', title: 'Ср. время', num: true, fmt: dur }, { key: 'p90_total_sec', title: '90% быстрее', num: true, fmt: dur },
      { key: 'earned', title: 'Начислено', num: true, fmt: money }, { key: 'people', title: 'Сотрудников', num: true },
    ], stats));
    view.appendChild(cs);
  }
  if (runs.length) {
    const cr = card('Раздача — кто отдал заказы', csvLink('runners'));
    cr.appendChild(table([
      { key: 'name', title: 'Сотрудник' }, { key: 'tickets', title: 'Отдано заказов', num: true },
      { key: 'avg_wait_sec', title: 'Ср. ожидание на раздаче', num: true, fmt: dur },
      { key: 'avg_total_sec', title: 'Ср. от заказа до выдачи', num: true, fmt: dur },
    ], runs));
    view.appendChild(cr);
  }

  const c2 = card('Продажи — кто пробил и продал', csvLink('sellers'));
  c2.appendChild(table([
    { key: 'name', title: 'Сотрудник' },
    { key: 'checks', title: 'Закрыто чеков', num: true },
    { key: 'payed', title: 'Оплачено', num: true, fmt: money },
    { key: 'avg_check', title: 'Средний чек', num: true, fmt: money },
    { key: 'kds_portions', title: 'Порций через KDS', num: true },
  ], sell, { foot: { name: 'Итого', checks: sum(sell, 'checks'), payed: money(sum(sell, 'payed')), kds_portions: sum(sell, 'kds_portions') } }));
  c2.insertAdjacentHTML('beforeend', '<p class="muted">Данные из закрытых чеков Poster. Для прошлых периодов до запуска KDS загрузите историю во вкладке «Состояние».</p>');
  view.appendChild(c2);

  const c3 = card('Позиции', csvLink('products'));
  c3.appendChild(table([
    { key: 'name', title: 'Позиция' }, { key: 'station', title: 'Станция' }, { key: 'portions', title: 'Порций', num: true },
    { key: 'avg_make_sec', title: 'Ср. приготовление', num: true, fmt: dur }, { key: 'norm_sec', title: 'Норма', num: true, fmt: dur },
    { key: 'within_norm_pct', title: 'В норму', num: true, fmt: (v) => (v == null ? '—' : `${v}%`) },
    { key: 'rate', title: 'Ставка', num: true, fmt: money },
  ], prods));
  view.appendChild(c3);

  const c4 = card('Все порции', csvLink('details'));
  c4.querySelector('h2 span').innerHTML = 'Все порции <button class="light small" id="loadDetails">Показать</button>';
  view.appendChild(c4);
  c4.querySelector('#loadDetails').onclick = () => { period.employee = ''; showDetails(); };
};

let employeesCache = [];
async function showDetails(name) {
  const rows = await api(`/reports/details?${qs(period.employee ? { employee_id: period.employee } : {})}`);
  employeesCache = await api('/employees');
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(periodBar(() => showDetails(name)));
  const c = card(`Порции${name ? ` — ${esc(name)}` : ''}`,
    `<button class="light small" id="back">← К отчётам</button> ${csvLink('details', period.employee ? { employee_id: period.employee } : {})}`);
  const statusText = (r) => (r.status === 'cancelled' ? (r.made_then_removed ? 'сделано→удалено' : 'отменено') : r.status === 'ready' ? 'готово' : 'в работе');
  c.appendChild(table([
    { key: 'created_at', title: 'Заказ', fmt: dt }, { key: 'table_name', title: 'Стол' }, { key: 'check_id', title: 'Чек' },
    { key: 'name', title: 'Позиция', fmt: (v, r) => (r.modifiers ? `${v} (${r.modifiers})` : v) },
    { key: 'station', title: 'Станция' }, { key: 'sold_by', title: 'Продал' }, { key: 'taken_by', title: 'Взял' },
    { key: 'made_by', title: 'Сделал' }, { key: 'served_by', title: 'Отдал' }, { key: 'total_sec', title: 'Время', num: true, fmt: dur }, { key: 'rate', title: 'Ставка', num: true, fmt: (v) => (v == null ? '—' : money(v)) },
    { key: 'status', title: 'Статус', fmt: (v, r) => statusText(r) },
    { key: 'id', title: '', html: (r) => (r.made_by ? `<button class="light small" data-fix="${r.id}">Исправить</button>` : '') },
  ], rows));
  view.appendChild(c);
  c.querySelector('#back').onclick = () => { period.employee = ''; render(); };
  c.querySelectorAll('[data-fix]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); fixUnit(Number(b.dataset.fix), () => showDetails(name)); }; });
}

const fixUnit = run(async (unitId, done) => {
  const list = employeesCache.filter((e) => e.kds_access && e.active);
  const choice = prompt(`Кто на самом деле приготовил? Введите номер:\n${list.map((e, i) => `${i + 1}. ${e.name}`).join('\n')}`);
  const emp = list[Number(choice) - 1];
  if (!emp) return;
  const reason = prompt('Причина исправления (попадёт в журнал):');
  if (!reason) return;
  await api(`/units/${unitId}/reassign`, { method: 'POST', body: { employee_id: emp.id, reason } });
  toast('Исправлено, запись добавлена в журнал');
  done();
});

// ---- anomalies -----------------------------------------------------------------
views.anomalies = async () => {
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(periodBar(render));
  const a = await api(`/reports/anomalies?${qs()}`);
  const c1 = card(`Приготовлено, но удалено из чека — ${a.removed.length}`);
  c1.insertAdjacentHTML('beforeend', '<p class="muted">Позицию приготовили, а потом убрали из чека. Частая причина потерь: проверьте каждый случай.</p>');
  c1.appendChild(table([
    { key: 'ready_at', title: 'Сделано', fmt: dt }, { key: 'cancelled_at', title: 'Удалено', fmt: dt }, { key: 'name', title: 'Позиция' },
    { key: 'station', title: 'Станция' },
    { key: 'made_by', title: 'Сделал' }, { key: 'sold_by', title: 'Официант' }, { key: 'table_name', title: 'Стол' }, { key: 'check_id', title: 'Чек' },
  ], a.removed));
  view.appendChild(c1);
  const c2 = card(`Висят больше 30 минут — ${a.unfinished.length}`);
  c2.appendChild(table([
    { key: 'created_at', title: 'Заказано', fmt: dt }, { key: 'name', title: 'Позиция' }, { key: 'taken_by', title: 'Взял' },
    { key: 'table_name', title: 'Стол' }, { key: 'check_id', title: 'Чек' },
  ], a.unfinished));
  view.appendChild(c2);
  const c3 = card(`Перехваты — ${a.intercepted.length}`);
  c3.insertAdjacentHTML('beforeend', '<p class="muted">Позицию взял один сотрудник, а готовой отметил другой.</p>');
  c3.appendChild(table([
    { key: 'at', title: 'Когда', fmt: dt }, { key: 'name', title: 'Позиция' }, { key: 'from_name', title: 'Взял' }, { key: 'by_name', title: 'Отметил' },
  ], a.intercepted));
  view.appendChild(c3);
  const c4 = card(`Ручные исправления — ${a.corrections.length}`);
  c4.appendChild(table([
    { key: 'at', title: 'Когда', fmt: dt }, { key: 'unit_id', title: 'Порция' }, { key: 'details', title: 'Причина', fmt: (v) => v?.reason },
  ], a.corrections));
  view.appendChild(c4);
};

// ---- employees -------------------------------------------------------------------
views.employees = async () => {
  const list = await api('/employees');
  const view = $('view');
  view.innerHTML = '';
  const c = card('Сотрудники', '<button class="small" id="addEmp">+ Сотрудник вне Poster</button>');
  c.insertAdjacentHTML('beforeend', '<p class="muted">Сотрудники подтягиваются из Poster. Отметьте тех, кто работает на экранах (повара, бармены, раздача), и выдайте каждому PIN.</p>');
  c.appendChild(table([
    { key: 'name', title: 'Имя' }, { key: 'role_name', title: 'Роль в Poster', fmt: (v, r) => v ?? (r.poster_user_id ? '' : 'добавлен вручную') },
    { key: 'kds_access', title: 'Работает на KDS', html: (r) => `<input type="checkbox" data-bt="${r.id}" ${r.kds_access ? 'checked' : ''}>` },
    { key: 'has_pin', title: 'PIN', html: (r) => `${r.has_pin ? '<span class="pill ok">задан</span>' : '<span class="pill">нет</span>'} <button class="light small" data-pin="${r.id}">Задать</button>` },
    { key: 'active', title: 'Активен', html: (r) => `<input type="checkbox" data-act="${r.id}" ${r.active ? 'checked' : ''}>` },
  ], list));
  view.appendChild(c);
  c.querySelector('#addEmp').onclick = run(async () => {
    const name = prompt('Имя сотрудника');
    if (name) { await api('/employees', { method: 'POST', body: { name } }); render(); }
  });
  c.querySelectorAll('[data-bt]').forEach((el) => { el.onchange = run(() => api(`/employees/${el.dataset.bt}`, { method: 'PATCH', body: { kds_access: el.checked } })); });
  c.querySelectorAll('[data-act]').forEach((el) => { el.onchange = run(() => api(`/employees/${el.dataset.act}`, { method: 'PATCH', body: { active: el.checked } })); });
  c.querySelectorAll('[data-pin]').forEach((el) => {
    el.onclick = run(async () => {
      const pin = prompt('Новый PIN (4–8 цифр). Пусто — удалить PIN.');
      if (pin === null) return;
      await api(`/employees/${el.dataset.pin}`, { method: 'PATCH', body: { pin } });
      toast('PIN сохранён');
      render();
    });
  });
};

// ---- rates --------------------------------------------------------------------------
views.rates = async () => {
  const list = await api('/products');
  const stName = new Map(stationsCache.map((st) => [st.id, st.name]));
  list.forEach((p) => { p.station_name = stName.get(p.station_id); });
  const view = $('view');
  view.innerHTML = '';
  const c = card('Позиции: ставки, нормы времени, рецептура',
    '<button class="light small" id="suggest">Заполнить нормы по факту</button>');
  c.insertAdjacentHTML('beforeend', `<p class="muted"><b>Ставка</b> — сколько получает сотрудник за порцию; фиксируется в момент отметки «готово».
    <b>Норма</b> — сколько секунд от «взял» до «готово»; на экране таймер краснеет, если дольше. «Заполнить по факту» берёт время,
    за которое делали 75% порций за последние 30 дней. <b>Техкарта</b> подтягивается из Poster; заметка — ваши подсказки по приготовлению и подаче.</p>`);
  c.appendChild(table([
    { key: 'station_name', title: 'Станция' }, { key: 'category_name', title: 'Категория' }, { key: 'name', title: 'Позиция' },
    { key: 'rate', title: 'Ставка за порцию', html: (r) => `<input type="number" min="0" step="0.01" inputmode="decimal" style="width:90px" data-rate="${r.id}" value="${r.rate ?? ''}" placeholder="—">` },
    { key: 'norm_seconds', title: 'Норма, сек', html: (r) => `<input type="number" min="1" step="5" style="width:90px" data-norm="${r.id}" value="${r.norm_seconds ?? ''}" placeholder="—">` },
    { key: 'median_sec', title: 'Факт (медиана)', num: true, fmt: (v, r) => (v == null ? '—' : `${dur(v)} (${r.samples})`) },
    { key: 'ingredients', title: 'Техкарта', html: (r) => `<button class="light small" data-recipe="${r.id}">${r.ingredients ? `${r.ingredients} ингр.` : 'открыть'}</button>` },
    { key: 'recipe_note', title: 'Заметка', html: (r) => `<button class="light small" data-note="${r.id}" title="${esc(r.recipe_note ?? '')}">${r.recipe_note ? 'изменить' : '+ добавить'}</button>` },
  ], list));
  view.appendChild(c);
  c.querySelectorAll('[data-rate]').forEach((el) => {
    el.onchange = run(async () => { await api(`/rates/${el.dataset.rate}`, { method: 'PUT', body: { rate: Number(el.value || 0) } }); toast('Ставка сохранена'); });
  });
  c.querySelectorAll('[data-norm]').forEach((el) => {
    el.onchange = run(async () => { await api(`/products/${el.dataset.norm}/info`, { method: 'PUT', body: { norm_seconds: el.value ? Number(el.value) : null } }); toast('Норма сохранена'); });
  });
  c.querySelectorAll('[data-note]').forEach((b) => {
    b.onclick = run(async () => {
      const current = list.find((p) => String(p.id) === b.dataset.note)?.recipe_note ?? '';
      const note = prompt('Заметка к рецептуре (видна на экране по кнопке «i»)', current);
      if (note === null) return;
      await api(`/products/${b.dataset.note}/info`, { method: 'PUT', body: { recipe_note: note.trim() || null } });
      render();
    });
  });
  c.querySelectorAll('[data-recipe]').forEach((b) => {
    b.onclick = run(async () => {
      const r = await api(`/products/${b.dataset.recipe}/recipe`);
      alert(r.ingredients.length ? `${r.name}:\n${r.ingredients.map((i) => `• ${i.name} — ${i.netto} ${i.unit}`).join('\n')}` : `${r.name}: в Poster нет техкарты`);
    });
  });
  c.querySelector('#suggest').onclick = run(async () => {
    const r = await api('/products/norms/suggest', { method: 'POST', body: {} });
    toast(r.updated ? `Нормы заполнены: ${r.updated}` : 'Мало данных: нужно хотя бы 5 приготовленных порций за 30 дней');
    render();
  });
};

// ---- devices ---------------------------------------------------------------------------
views.devices = async () => {
  const [list, spots] = await Promise.all([api('/devices'), api('/spots')]);
  const view = $('view');
  view.innerHTML = '';
  const spotOptions = (sel) => `<option value="">по станции / все</option>${spots.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  const c = card('Экраны и кассы', '<button class="small" id="addDev">+ Экран</button> <button class="light small" id="addPos">+ Касса Poster</button>');
  const stOptions = (sel) => `<option value="">Все станции</option>${stationsCache.map((st) =>
    `<option value="${st.id}" ${st.id === sel ? 'selected' : ''}>${esc(st.name)}${st.kind === 'expo' ? ' (раздача)' : ''}</option>`).join('')}`;
  c.insertAdjacentHTML('beforeend', `<p class="muted"><b>Экран</b> — планшет или ТВ на кухне, в баре или на раздаче; заказы на него приходят с кассы заведения сами.
    <b>Касса Poster</b> — для заведений на Poster: кнопка «KDS» прямо в терминале открывает экран станции, а «Готовность» показывает официанту, что уже готово.
    Нужно, чтобы приложение KDS было установлено в Poster.</p>
    <p class="muted">Новое устройство будет показывать: <select id="newStation">${stOptions(stationsCache[0]?.id)}</select>
      ${spots.length > 1 ? ` в заведении <select id="newSpot">${spotOptions(null)}</select>` : ''}</p><div id="newDev"></div>`);
  if (spots.length > 1) c.insertAdjacentHTML('beforeend', '<p class="muted">Заведение у планшета: он показывает только чеки этой точки. «По станции» — точка берётся из станции, которую он показывает; у станции «все точки» планшет видит всё.</p>');
  c.appendChild(table([
    { key: 'name', title: 'Название' },
    { key: 'kind', title: 'Тип', fmt: (v, r) => (v === 'pos' ? `Касса Poster${r.poster_tablet_id ? ` №${r.poster_tablet_id}` : ''}` : 'Экран') },
    { key: 'station_id', title: 'Показывает', html: (r) => `<select data-dst="${r.id}">${stOptions(r.station_id)}</select>` },
    ...(spots.length > 1 ? [{ key: 'spot_id', title: 'Заведение', html: (r) => `<select data-dspot="${r.id}">${spotOptions(r.spot_id)}</select>` }] : []),
    { key: 'last_seen_at', title: 'Последняя связь', fmt: dt },
    { key: 'active', title: '', html: (r) => (r.active
      ? `<button class="light small" data-code="${r.id}">Новый код</button> <button class="danger small" data-off="${r.id}">Отключить</button>`
      : '<span class="pill">отключён</span>') },
  ], list));
  view.appendChild(c);

  const showCode = (d, kind) => {
    // A register pairs by code only; the link would turn a browser into a stray screen on its token.
    const link = d.token && kind !== 'pos' ? `${location.origin}/kds/#pair=${d.token}` : null;
    c.querySelector('#newDev').innerHTML = `<div class="card">
      <p>Код подключения (действует 15 минут, один раз):</p>
      <p style="font-size:40px;letter-spacing:8px;font-weight:700;margin:8px 0">${esc(d.pair_code)}</p>
      <p class="muted">${kind === 'pos'
        ? 'В кассе Poster нажмите кнопку «KDS» и введите этот код.'
        : 'Откройте на устройстве адрес <code>' + esc(location.origin) + '/kds/</code> и введите код.'}</p>
      ${link ? `<p class="muted">Или откройте на устройстве ссылку (покажется один раз): <code>${esc(link)}</code>
        <button class="light small" id="copy">Копировать</button></p>` : ''}</div>`;
    c.querySelector('#copy')?.addEventListener('click', () => navigator.clipboard?.writeText(link).then(() => toast('Скопировано')));
  };
  const add = (kind) => run(async () => {
    const name = prompt(kind === 'pos' ? 'Название кассы' : 'Название экрана',
      kind === 'pos' ? 'Касса у бара' : `${stationsCache[0]?.name ?? 'Экран'} — планшет`);
    if (!name) return;
    const d = await api('/devices', { method: 'POST', body: { name, kind, station_id: c.querySelector('#newStation').value || null, spot_id: c.querySelector('#newSpot')?.value || null } });
    showCode(d, kind);
  });
  c.querySelector('#addDev').onclick = add('screen');
  c.querySelector('#addPos').onclick = add('pos');
  c.querySelectorAll('[data-code]').forEach((b) => {
    b.onclick = run(async () => {
      if (!confirm('Выдать новый код? После подключения по нему старое устройство отключится.')) return;
      const d = await api(`/devices/${b.dataset.code}/code`, { method: 'POST', body: {} });
      showCode(d, list.find((x) => String(x.id) === b.dataset.code)?.kind);
    });
  });
  c.querySelectorAll('[data-dst]').forEach((el) => {
    el.onchange = run(async () => { await api(`/devices/${el.dataset.dst}`, { method: 'PATCH', body: { station_id: el.value || null } }); toast('Сохранено'); });
  });
  c.querySelectorAll('[data-dspot]').forEach((el) => {
    el.onchange = run(async () => { await api(`/devices/${el.dataset.dspot}`, { method: 'PATCH', body: { spot_id: el.value || null } }); toast('Сохранено'); });
  });
  c.querySelectorAll('[data-off]').forEach((b) => {
    b.onclick = run(async () => { if (confirm('Отключить устройство?')) { await api(`/devices/${b.dataset.off}`, { method: 'DELETE' }); render(); } });
  });
  view.appendChild(await pickupCard());
};

// Guest-facing pickup TV (fast food): a secret read-only link, renewable.
async function pickupCard() {
  const st = await api('/settings');
  const c = card('Экран выдачи для гостей');
  const draw = (token) => {
    const link = `${location.origin}/pickup/#k=${token}`;
    c.querySelector('#pk')?.remove();
    c.insertAdjacentHTML('beforeend', `<div id="pk">
      <p class="muted">Телевизор у стойки: слева номера, которые готовятся, справа — готовые к выдаче. Номер — последние три цифры чека Poster.
        ${st.quick_service ? '' : 'Включите «Фастфуд» в настройках, чтобы номера заказов были и на экранах кухни.'}</p>
      <p><code>${esc(link)}</code></p>
      <p><button class="light small" id="pkCopy">Копировать ссылку</button> <a href="${esc(link)}" target="_blank" rel="noopener"><button class="light small">Открыть</button></a>
        <button class="danger small" id="pkRenew">Сменить ссылку</button></p></div>`);
    c.querySelector('#pkCopy').onclick = () => navigator.clipboard?.writeText(link).then(() => toast('Скопировано'));
    c.querySelector('#pkRenew').onclick = run(async () => {
      if (!confirm('Старая ссылка перестанет работать. Сменить?')) return;
      draw((await api('/pickup/renew', { method: 'POST', body: {} })).token);
    });
  };
  draw((await api('/pickup')).token);
  return c;
}

// Delivery services: how to recognise their orders and the badge colour.
function aggregatorsCard(list) {
  const c = card('Агрегаторы доставки');
  c.insertAdjacentHTML('beforeend', `<p class="muted">Заказы Wolt, Bolt Food и других приходят в Poster через интеграции. На экране кухни и на телевизоре выдачи
    они отмечаются цветной меткой, чтобы курьер сразу нашёл свой заказ. Метка ставится, если слово встречается в комментарии к чеку,
    имени сотрудника, от которого пришёл заказ, имени клиента, зале или столе. Несколько слов — через запятую.</p>
    <div id="aggRows"></div>
    <p><button class="light small" id="aggAdd">+ Агрегатор</button> <button id="aggSave">Сохранить</button></p>`);
  const rows = c.querySelector('#aggRows');
  const row = (a = { name: '', match: '', color: '#4C8DFF' }) => {
    const d = document.createElement('div');
    d.className = 'kv';
    d.style.gridTemplateColumns = 'minmax(0,1fr) minmax(0,2fr) auto auto';
    d.style.marginBottom = '6px';
    d.innerHTML = `<input data-f="name" placeholder="Название" value="${esc(a.name)}"><input data-f="match" placeholder="слова для поиска: wolt" value="${esc(a.match)}">
      <input data-f="color" type="color" value="${esc(a.color)}" style="width:48px;padding:2px"><button class="danger small" title="Убрать">✕</button>`;
    d.querySelector('button').onclick = () => d.remove();
    rows.appendChild(d);
  };
  list.forEach(row);
  c.querySelector('#aggAdd').onclick = () => row();
  c.querySelector('#aggSave').onclick = run(async () => {
    const aggregators = [...rows.children].map((d) => Object.fromEntries([...d.querySelectorAll('[data-f]')].map((i) => [i.dataset.f, i.value.trim()])))
      .filter((a) => a.name || a.match);
    await api('/settings', { method: 'PUT', body: { aggregators } });
    toast('Сохранено');
  });
  return c;
}

// ---- settings ------------------------------------------------------------------------------
views.settings = async () => {
  const [st, acc] = await Promise.all([api('/settings'), api('/account')]);
  const view = $('view');
  view.innerHTML = '';
  const c = card('Настройки');
  c.insertAdjacentHTML('beforeend', `
    <div class="kv">
      <span>Название заведения</span><input id="accName" value="${esc(acc.name)}">
      <span>Когда заказ появляется на экране</span><select id="release">
        <option value="on_add" ${st.release_mode !== 'on_send' ? 'selected' : ''}>Сразу, как пробили в чек</option>
        <option value="on_send" ${st.release_mode === 'on_send' ? 'selected' : ''}>После «Отправить в цех» в Poster (или оплаты)</option></select>
      <span>Позиции одного заказа в одной карточке, сек</span><input type="number" id="merge" min="0" max="600" value="${st.round_merge_sec ?? 90}" title="Позиции, пробитые в чек в течение этого времени после появления карточки, попадают в неё же. Позже — отдельная карточка «Дозаказ». 0 — каждая порция сразу отдельной карточкой.">
      <span>Формат заведения</span><select id="quick">
        <option value="0" ${st.quick_service ? '' : 'selected'}>Зал: столы, официанты</option>
        <option value="1" ${st.quick_service ? 'selected' : ''}>Фастфуд: номера заказов, оплата сразу, экран выдачи</option></select>
      <span>Учёт по сотрудникам</span><select id="accounting">
        <option value="off" ${st.accounting === 'off' ? 'selected' : ''}>Классический KDS: одно касание = готово, без PIN</option>
        <option value="staff" ${st.accounting !== 'off' ? 'selected' : ''}>С учётом: кто взял и кто приготовил, вход по PIN</option></select>
      <span>Как экран называет сотрудников</span><input id="maker" value="${esc(st.maker_title ?? 'Сотрудник')}" placeholder="Бармен / Повар / Сотрудник">
      <span>Жёлтый через, мин</span><input type="number" id="warn" value="${st.warn_minutes}">
      <span>Красный через, мин</span><input type="number" id="crit" value="${st.critical_minutes}">
      <span>Готовые видны, сек</span><input type="number" id="vis" value="${st.ready_visible_seconds}">
      <span>Начало рабочего дня, час</span><input type="number" id="dsh" min="0" max="12" value="${st.day_start_hour}">
      <span>Валюта и часовой пояс</span><span class="muted">${esc(st.currency)} · ${esc(st.timezone)} — из настроек Poster</span>
      <span>Новый пароль админки</span><input type="password" id="pwd" placeholder="не менять" autocomplete="new-password">
    </div>
    <p><label class="inline"><input type="checkbox" id="credit" ${st.credit_made_then_removed !== false ? 'checked' : ''}>
      Начислять сотруднику, если позиция приготовлена, а потом удалена из чека</label></p>
    <p class="muted">Вход в админку: заведение <code>${esc(acc.poster_account ?? acc.id)}</code> и пароль${acc.poster_account ? ', или «Войти через Poster»' : ''}.</p>
    <button id="save">Сохранить</button>`);
  view.appendChild(c);
  c.querySelector('#save').onclick = run(async () => {
    await api('/settings', { method: 'PUT', body: {
      warn_minutes: Number(c.querySelector('#warn').value), critical_minutes: Number(c.querySelector('#crit').value),
      ready_visible_seconds: Number(c.querySelector('#vis').value), day_start_hour: Number(c.querySelector('#dsh').value),
      credit_made_then_removed: c.querySelector('#credit').checked, maker_title: c.querySelector('#maker').value.trim() || 'Сотрудник',
      accounting: c.querySelector('#accounting').value,
      release_mode: c.querySelector('#release').value, quick_service: c.querySelector('#quick').value === '1',
      round_merge_sec: Number(c.querySelector('#merge').value),
    } });
    const pwd = c.querySelector('#pwd').value;
    await api('/account', { method: 'PATCH', body: { name: c.querySelector('#accName').value.trim(), ...(pwd ? { password: pwd } : {}) } });
    toast('Сохранено');
    checkBanner();
  });
  view.appendChild(aggregatorsCard(st.aggregators ?? []));
  view.appendChild(await telegramCard());
};

async function telegramCard() {
  const t = await api('/telegram');
  const c = card('Уведомления в Telegram');
  if (!t.enabled) {
    c.insertAdjacentHTML('beforeend', '<p class="muted">Бот для уведомлений ещё не настроен на сервере (TELEGRAM_BOT_TOKEN).</p>');
    return c;
  }
  c.insertAdjacentHTML('beforeend', `<p class="muted">Сообщим, если нет связи с Poster больше 3 минут, экран выключился во время работы
    или заказ не готов дольше 30 минут. И ещё раз — когда всё восстановится.</p>
    <p>${t.linked ? '<span class="pill ok">подключено</span>' : '<span class="pill">не подключено</span>'}</p>
    <div class="toolbar">${t.linked
      ? '<button class="light small" id="tgTest">Отправить проверку</button><button class="danger small" id="tgOff">Отключить</button>'
      : '<button class="small" id="tgLink">Подключить</button>'}</div><div id="tgCode"></div>`);
  c.querySelector('#tgLink')?.addEventListener('click', run(async () => {
    const r = await api('/telegram/link', { method: 'POST', body: {} });
    c.querySelector('#tgCode').innerHTML = r.url
      ? `<p>Откройте <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a> и нажмите «Start». Код действует 15 минут.</p>`
      : `<p>Отправьте боту код <code>${esc(r.code)}</code>. Код действует 15 минут.</p>`;
  }));
  c.querySelector('#tgTest')?.addEventListener('click', run(async () => { await api('/telegram/test', { method: 'POST', body: {} }); toast('Отправлено'); }));
  c.querySelector('#tgOff')?.addEventListener('click', run(async () => { await api('/telegram/unlink', { method: 'POST', body: {} }); render(); }));
  return c;
}

// ---- stations ------------------------------------------------------------------------------
// How this station's screen behaves. Defaults suit a hot kitchen; a fry or bar
// station usually wants one tap and the quick items first.
function displayForm(stn) {
  const d = stn.display ?? {};
  const sel = (key, opts) => `<select data-disp="${stn.id}:${key}">${opts.map(([v, l]) => `<option value="${v}" ${d[key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const chk = (key, label) => `<label class="inline"><input type="checkbox" data-disp="${stn.id}:${key}" ${d[key] ? 'checked' : ''}> ${label}</label>`;
  return `<details class="disp"><summary>Как работает экран этой станции</summary>
    <div class="kv">
      <span>Колонок карточек</span>${sel('columns', [['auto', 'По ширине экрана'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6'], ['7', '7'], ['8', '8']])}
      <span>Отметка позиции</span>${sel('tap_mode', [['take_ready', 'Два касания: «взял», потом «готово» (кухня)'], ['ready', 'Одно касание = «готово» (фри, напитки)']])}
      <span>Порядок заказов</span>${sel('order', [['oldest', 'По времени прихода'], ['late_first', 'Просроченные первыми']])}
      <span>Время на карточке</span>${sel('wait_display', [['guest', 'Одна цифра: сколько ждёт гость'], ['norm', 'Плюс таймер позиции к норме']])}
      <span>Повтор сигнала</span>${sel('alert_repeat_min', [[0, 'Выключен'], [1, 'Каждую минуту, пока заказ просрочен'], [2, 'Каждые 2 минуты'], [5, 'Каждые 5 минут']])}
      <span>Звук</span>${sel('sound', [['on', 'Включён'], ['off', 'Выключен']])}
    </div>
    <p>${chk('quick_first', 'Быстрые позиции сверху (пиво над коктейлями — по норме времени)')}<br>
       ${chk('summary_open', 'Сводка «сколько всего сделать» открыта всегда')}</p>
    <p class="muted">Язык, размер текста и звук выбираются на каждом экране отдельно (кнопка «⚙» в его шапке). Цвета таймера: жёлтый и красный — во вкладке «Настройки». В классическом режиме (без учёта по сотрудникам) любая позиция отмечается одним касанием, а касание по шапке карточки закрывает весь заказ.</p>
  </details>`;
}

views.stations = async () => {
  const [list, workshops, spots] = await Promise.all([api('/stations'), api('/workshops'), api('/spots')]);
  stationsCache = list;
  const view = $('view');
  view.innerHTML = '';
  const c = card('Станции', '<button class="small" id="addSt">+ Станция</button> <button class="light small" id="addExpo">+ Раздача</button>');
  const spotName = (id) => spots.find((x) => x.id === id)?.name ?? `точка ${id}`;
  const spotSel = (stn) => spots.length > 1 ? `<label class="inline">Заведение: <select data-spot="${stn.id}"><option value="">все точки</option>${spots.map((x) => `<option value="${x.id}" ${stn.spot_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : '';
  const routedTo = (stn) => workshops.filter((w) => stn.spot_id == null ? w.station_id === stn.id : w.by_spot?.[stn.spot_id] === stn.id).map((w) => w.name);
  if (spots.length > 1) c.insertAdjacentHTML('beforeend', `<p class="muted">В аккаунте Poster ${spots.length} заведения: ${spots.map((x) => esc(x.name)).join(', ')}. Станция с выбранным заведением получает чеки только его касс; «все точки» — чеки всех заведений.</p>`);
  c.insertAdjacentHTML('beforeend', `<p class="muted">Станция — место, где готовят: бар, горячий цех, холодный цех, кондитерская.
    Каждая позиция из Poster попадает на станцию по своему цеху. Если цеха не отмечены, система сопоставляет по названию
    («Кухня» ↔ «Кухня горячая»), а станция без совпадений забирает все остальные цеха.
    <b>Раздача</b> видит заказ целиком и отмечает, кто его отдал.</p>`);
  for (const stn of list) {
    const box = document.createElement('div');
    box.className = 'card';
    const routed = routedTo(stn);
    const spotPill = stn.spot_id != null ? ` <span class="pill">${esc(spotName(stn.spot_id))}</span>` : '';
    box.innerHTML = stn.kind === 'expo'
      ? `<h2><span>${esc(stn.name)} <span class="pill">раздача</span>${spotPill}</span><span>${spotSel(stn)} <button class="danger small" data-del="${stn.id}">Удалить</button></span></h2>
         <p class="muted">Показывает все заказы до отметки «Отдано».</p>`
      : `<h2><span>${esc(stn.name)}${spotPill}</span><span>${spotSel(stn)} <button class="light small" data-ren="${stn.id}">Переименовать</button>
           <button class="danger small" data-del="${stn.id}">Удалить</button></span></h2>
         <div class="grid2"><div><b>Цеха Poster</b><br>${workshops.map((w) => `<label class="inline"><input type="checkbox" data-ws="${stn.id}:${w.id}"
           ${stn.workshop_ids.includes(w.id) ? 'checked' : ''}> ${esc(w.name)}</label>`).join('') || '<span class="muted">Цеха ещё не загружены из Poster</span>'}</div>
         <div><b>Сейчас сюда идут:</b> ${routed.length ? routed.map(esc).join(', ') : '<span class="muted">ничего</span>'}
           <p><label class="inline"><input type="checkbox" data-grp="${stn.id}" ${stn.group_items ? 'checked' : ''}>
           Группировать одинаковые позиции («Бургер ×4»)</label></p></div></div>
         ${displayForm(stn)}`;
    c.appendChild(box);
  }
  view.appendChild(c);
  const add = (kind) => run(async () => {
    const name = prompt('Название', kind === 'expo' ? 'Раздача' : 'Горячий цех');
    if (name) { await api('/stations', { method: 'POST', body: { name, kind } }); render(); }
  });
  c.querySelectorAll('[data-spot]').forEach((el) => {
    el.onchange = run(async () => { await api(`/stations/${el.dataset.spot}`, { method: 'PATCH', body: { spot_id: el.value === '' ? null : Number(el.value) } }); render(); });
  });
  c.querySelector('#addSt').onclick = add('prep');
  c.querySelector('#addExpo').onclick = add('expo');
  c.querySelectorAll('[data-ws]').forEach((el) => {
    el.onchange = run(async () => {
      const id = Number(el.dataset.ws.split(':')[0]);
      const ids = [...c.querySelectorAll(`[data-ws^="${id}:"]:checked`)].map((x) => Number(x.dataset.ws.split(':')[1]));
      await api(`/stations/${id}`, { method: 'PATCH', body: { workshop_ids: ids } });
      render();
    });
  });
  c.querySelectorAll('[data-grp]').forEach((el) => {
    el.onchange = run(() => api(`/stations/${el.dataset.grp}`, { method: 'PATCH', body: { group_items: el.checked } }));
  });
  c.querySelectorAll('[data-disp]').forEach((el) => {
    el.onchange = run(async () => {
      const [id, key] = el.dataset.disp.split(':');
      // Only alert_repeat_min is numeric; the other selects are enums kept as strings ('4' columns, not 4).
      const value = el.type === 'checkbox' ? el.checked : (key === 'alert_repeat_min' ? Number(el.value) : el.value);
      await api(`/stations/${id}`, { method: 'PATCH', body: { display: { [key]: value } } });
      toast('Сохранено — экран обновится сам');
    });
  });
  c.querySelectorAll('[data-ren]').forEach((b) => {
    b.onclick = run(async () => {
      const name = prompt('Новое название');
      if (name) { await api(`/stations/${b.dataset.ren}`, { method: 'PATCH', body: { name } }); render(); }
    });
  });
  c.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = run(async () => {
      if (confirm('Удалить станцию? Экраны этой станции переключатся на «Все станции».')) { await api(`/stations/${b.dataset.del}`, { method: 'DELETE' }); render(); }
    });
  });
};

// ---- status -----------------------------------------------------------------------------------
views.status = async () => {
  const [st, hooks, auditRows] = await Promise.all([api('/status'), api('/webhooks'), api('/audit')]);
  const h = st.health;
  const view = $('view');
  view.innerHTML = '';
  const c = card('Связь с Poster', '<button class="light small" id="syncCat">Обновить меню и сотрудников</button>');
  c.insertAdjacentHTML('beforeend', `<div class="kv">
    <span>Состояние</span><span>${h.ok ? '<span class="pill ok">работает</span>' : '<span class="pill bad">проблема</span>'}</span>
    <span>Опрос открытых чеков</span><span>${dt(h.lastPollOkAt)}</span>
    <span>Полная сверка</span><span>${dt(h.lastFullOkAt)}</span>
    <span>Меню и сотрудники</span><span>${dt(h.lastCatalogAt)}</span>
    <span>Последний вебхук</span><span>${dt(h.lastWebhookAt)} (за сутки: ${st.counts.webhooks_24h}, без подписи: ${st.counts.webhooks_unverified_24h})</span>
    <span>Последняя ошибка</span><span>${h.lastError ? `${esc(h.lastError)} — ${dt(h.lastErrorAt)}` : '—'}</span>
    <span>Товаров в меню</span><span>${st.counts.products}</span>
    <span>Открытых порций</span><span>${st.counts.open_units}</span></div>
    <p class="muted">Адрес для вебхуков в Poster: <code>${esc(st.webhookUrl)}</code></p>`);
  view.appendChild(c);
  c.querySelector('#syncCat').onclick = run(async () => { await api('/sync/catalog', { method: 'POST' }); toast('Обновлено'); render(); });

  const b = card('Загрузить историю продаж из Poster');
  b.insertAdjacentHTML('beforeend', `<p class="muted">Подтягивает закрытые чеки за прошлые дни для отчёта «Продажи». На экран бара они не попадают.</p>
    <div class="toolbar"><input type="date" id="bfFrom"> — <input type="date" id="bfTo"><button id="bfGo">Загрузить</button></div>`);
  view.appendChild(b);
  b.querySelector('#bfGo').onclick = run(async () => {
    const r = await api('/sync/backfill', { method: 'POST', body: { from: b.querySelector('#bfFrom').value, to: b.querySelector('#bfTo').value } });
    toast(`Загружено чеков: ${r.checks}`);
  });

  const a = card('Журнал действий (последние 300)');
  a.appendChild(table([
    { key: 'at', title: 'Когда', fmt: dt }, { key: 'actor', title: 'Кто' }, { key: 'employee_name', title: 'Сотрудник' },
    { key: 'action', title: 'Действие' }, { key: 'unit_name', title: 'Позиция' }, { key: 'transaction_id', title: 'Чек' },
    { key: 'device_name', title: 'Экран' },
  ], auditRows));
  view.appendChild(a);

  const w = card('Последние вебхуки от Poster');
  w.appendChild(table([
    { key: 'received_at', title: 'Когда', fmt: dt }, { key: 'verified', title: 'Подпись', html: (r) => (r.verified ? '<span class="pill ok">ok</span>' : '<span class="pill bad">нет</span>') },
    { key: 'payload', title: 'Данные', fmt: (v) => JSON.stringify(v).slice(0, 160) },
  ], hooks));
  view.appendChild(w);
};

// ---- warnings banner -----------------------------------------------------------------------------
let bootStatus = {};
async function checkBanner() {
  const st = await api('/status');
  bootStatus = st;
  document.title = `${st.account.name} — KDS`;
  $('venueName').textContent = st.account.name;
  const msgs = [];
  if (!st.posterConnected) msgs.push('Poster не подключён: заказы не поступают. Подключите через Poster или попросите поддержку указать токен.');
  else if (!st.health.ok) msgs.push(`Нет связи с Poster${st.health.lastError ? `: ${st.health.lastError}` : ''}.`);
  if (st.unroutedWorkshops?.length) msgs.push(`Цеха без экрана: ${st.unroutedWorkshops.join(', ')}. Их позиции никуда не попадут (вкладка «Станции»).`);
  if (Number(st.counts.kds_staff) === 0) msgs.push('Нет сотрудников с доступом к KDS: отметьте их во вкладке «Сотрудники».');
  if (Number(st.counts.kds_staff_without_pin) > 0) msgs.push(`Сотрудников без PIN: ${st.counts.kds_staff_without_pin}.`);
  if (!st.hasPassword) msgs.push('Не задан пароль админки (Настройки), вход пока только через Poster.');
  $('banner').innerHTML = msgs.map(esc).join('<br>');
  // The wizard walks through exactly these points: no nagging while it is open.
  $('banner').classList.toggle('hidden', !msgs.length || tab === 'setup');
  $('banner').classList.toggle('bad', !st.health.ok);
}

async function boot() {
  let st;
  try { await checkBanner(); stationsCache = await api('/stations'); st = await api('/settings'); } catch { return; }
  currency = st.currency ?? null;
  venue.dayStartHour = Number(st.day_start_hour ?? 6);
  venue.timeZone = st.timezone || undefined;
  period.from = period.to = bizToday();
  $('app').classList.remove('hidden');
  if (!bootStatus.setupDone) { setupStep = 0; tab = 'setup'; document.querySelectorAll('#tabs button').forEach((x) => x.classList.remove('active')); }
  render();
  setInterval(() => checkBanner().catch(() => {}), 30000);
}
// Inside the Poster admin panel: tell Poster the page is ready, hide "sign out".
if (window.top !== window || new URLSearchParams(location.search).has('in')) {
  document.documentElement.classList.add('in-poster');
  const hideSpinner = () => { try { window.top.postMessage({ hideSpinner: true }, '*'); } catch { /* not framed */ } };
  hideSpinner(); // right away: Poster keeps its overlay up until it hears this
  window.addEventListener('load', hideSpinner);
}
boot();
