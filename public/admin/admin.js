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
let tab = 'home';
for (const b of document.querySelectorAll('#tabs button')) {
  b.onclick = () => {
    tab = b.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    render();
  };
}
const views = {};
const render = run(async () => { await views[tab](); checkBanner().catch(() => {}); });

// ---- overview: is everything working, what is left to set up ---------------------------
const goTab = (name) => { tab = name; document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x.dataset.tab === name)); render(); window.scrollTo(0, 0); };
views.home = async () => {
  const today = bizToday();
  const [st, devices, stations, stats] = await Promise.all([api('/status'), api('/devices'), api('/stations'),
    api(`/reports/stations?from=${today}&to=${today}`).catch(() => [])]);
  stationsCache = stations;
  const view = $('view');
  view.innerHTML = '';
  const classic = st.accounting === 'off';
  const screens = devices.filter((d) => d.active);
  const online = screens.filter((d) => d.kind === 'screen' && minutesAgo(d.last_seen_at) < 3);
  const screenCount = screens.filter((d) => d.kind === 'screen').length;
  const made = stats.reduce((s, r) => s + Number(r.portions ?? 0), 0);
  view.appendChild(pageHead('Обзор', 'Состояние заведения прямо сейчас и что осталось настроить.',
    '<button id="hAddScreen">+ Подключить экран</button> <button class="light" id="hWizard">Мастер настройки</button>'));
  const statsEl = document.createElement('div');
  statsEl.className = 'stats';
  const poster = !st.posterConnected ? ['bad', 'не подключён'] : st.health.ok ? ['ok', 'работает'] : ['bad', 'нет связи'];
  statsEl.innerHTML = `
    <div class="stat ${poster[0]}"><b>${poster[1]}</b><span>Связь с Poster</span></div>
    <div class="stat ${screenCount ? (online.length === screenCount ? 'ok' : 'warn') : ''}"><b>${online.length} / ${screenCount}</b><span>Экранов в сети</span></div>
    <div class="stat"><b>${st.counts.open_units}</b><span>Порций готовится сейчас</span></div>
    <div class="stat"><b>${made}</b><span>Порций сделано сегодня</span></div>`;
  view.appendChild(statsEl);

  // What is left to do, in the order a venue meets it.
  const prep = stations.filter((s) => s.kind === 'prep');
  const items = [
    { ok: st.posterConnected, txt: 'Poster подключён', sub: st.posterConnected ? 'Чеки приходят с кассы сами.' : 'Войдите через Poster или подключите заведение на главной странице.', tab: 'status' },
    { ok: prep.length > 0 && !st.unroutedWorkshops?.length, soft: prep.length > 0, txt: 'Станции и цеха', sub: prep.length ? (st.unroutedWorkshops?.length ? `Цеха без экрана: ${st.unroutedWorkshops.join(', ')}. Их позиции никуда не попадут.` : `${prep.length} ${prep.length === 1 ? 'станция' : 'станции'}, каждому цеху Poster назначен экран.`) : 'Создайте хотя бы одну станцию: бар, кухня, раздача.', tab: 'stations' },
    { ok: screens.length > 0, txt: 'Экраны подключены', sub: screens.length ? `${screens.length} ${screens.length === 1 ? 'устройство' : 'устройств'}, в сети ${online.length}.` : 'Выдайте код и введите его на планшете или в кассе.', tab: 'devices' },
    ...(classic ? [] : [
      { ok: Number(st.counts.kds_staff) > 0 && Number(st.counts.kds_staff_without_pin) === 0, soft: Number(st.counts.kds_staff) > 0, txt: 'Сотрудники и PIN', sub: Number(st.counts.kds_staff) === 0 ? 'Отметьте, кто работает на экранах, и выдайте PIN.' : Number(st.counts.kds_staff_without_pin) > 0 ? `Без PIN: ${st.counts.kds_staff_without_pin}.` : `${st.counts.kds_staff} с доступом, у всех есть PIN.`, tab: 'employees' }]),
    { ok: st.hasPassword, soft: true, txt: 'Пароль админки', sub: st.hasPassword ? 'Задан. Вход по названию заведения и паролю или через Poster.' : 'Не задан: вход пока только через Poster. Задайте в Настройках.', tab: 'settings' },
  ];
  const next = items.find((i) => !i.ok && !i.soft) ?? items.find((i) => !i.ok);
  if (next) {
    const hero = card('Следующий шаг');
    hero.insertAdjacentHTML('beforeend', `<div class="next-step"><div><b>${esc(next.txt)}</b><p class="muted">${esc(next.sub)}</p></div>
      <button class="big" data-go="${next.tab}">Открыть</button> ${st.setupDone ? '' : '<button class="light big" id="hWizard2">Пройти мастер</button>'}</div>`);
    view.appendChild(hero);
    hero.querySelector('#hWizard2')?.addEventListener('click', () => { setupStep = 0; goTab('setup'); });
  }
  const todo = card(next ? 'Всё по порядку' : 'Что настроить');
  todo.insertAdjacentHTML('beforeend', `<ul class="todo">${items.map((i) => `<li class="${i.ok ? 'done' : i.soft ? 'soft' : 'open'}">
    <span class="mark">${i.ok ? '✓' : '!'}</span><span class="txt">${esc(i.txt)}<small>${esc(i.sub)}</small></span>
    <button class="light small" data-go="${i.tab}">Открыть</button></li>`).join('')}</ul>`);
  view.appendChild(todo);

  if (screens.length) {
    const sc = card('Экраны', '<button class="light small" data-go="devices">Все устройства</button>');
    sc.appendChild(table([
      { key: 'name', title: 'Название' },
      { key: 'kind', title: 'Тип', fmt: (v) => (v === 'pos' ? 'Касса Poster' : 'Экран') },
      { key: 'station_name', title: 'Показывает', fmt: (v) => v ?? 'Все станции' },
      { key: 'last_seen_at', title: 'Связь', html: (r) => onlinePill(r.last_seen_at) },
    ], screens));
    view.appendChild(sc);
  }

  const how = card('Как это работает');
  how.insertAdjacentHTML('beforeend', `<div class="how">
    <div><b>1. Касса</b><span>Официант или бармен пробивает позиции в Poster. KDS забирает чек сам, ничего нажимать не нужно${classic ? '' : ' (или после «Отправить в цех», если так выбрано в Настройках)'}.</span></div>
    <div><b>2. Станция</b><span>Позиция попадает на экран своей станции по цеху Poster: напитки на бар, горячее на кухню. Раздача видит заказ целиком.</span></div>
    <div><b>3. Экран</b><span>${classic ? 'Одно касание: готово. Без PIN и без выбора сотрудника.' : 'Касание «взял», ещё одно «готово». Кто что сделал, видно в отчётах.'} Карточка краснеет, если заказ ждёт слишком долго.</span></div>
    <div><b>4. Архив и отчёты</b><span>На экране кнопка «✓ Сделано» показывает всё за смену. В админке отчёты по сотрудникам, станциям и позициям.</span></div>
  </div>`);
  view.appendChild(how);

  view.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => goTab(b.dataset.go); });
  view.querySelector('#hWizard').onclick = () => { setupStep = 0; goTab('setup'); };
  view.querySelector('#hAddScreen').onclick = () => { pendingAdd = 'screen'; goTab('devices'); };
};
let pendingAdd = null;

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
// Every page starts with a title and one sentence about what the page is for.
function pageHead(title, lead = '', actionsHtml = '') {
  const h = document.createElement('div');
  h.className = 'page-head';
  h.innerHTML = `<h1>${title}</h1>${lead ? `<p>${lead}</p>` : ''}${actionsHtml ? `<div class="actions">${actionsHtml}</div>` : ''}`;
  return h;
}
// A labelled control with a hint under it: label, control, why it matters.
const field = (label, control, hint = '', cls = '') => {
  const tag = /type="checkbox"/.test(control) ? 'div' : 'label';
  return `<${tag} class="field ${cls}">${label ? `<span>${label}</span>` : ''}${control}${hint ? `<small>${hint}</small>` : ''}</${tag}>`;
};
const section = (title, lead, fieldsHtml) => `<div class="section"><h3>${title}</h3>${lead ? `<p class="muted">${lead}</p>` : ''}<div class="fields">${fieldsHtml}</div></div>`;

// Forms in a dialog: the browser's prompt() can't explain anything and looks alien inside Poster.
function askForm({ title, lead = '', fields = [], okText = 'Сохранить', danger = false, html = '' }) {
  return new Promise((resolve) => {
    const dlg = $('dlg');
    const control = (f) => {
      if (f.type === 'select') return `<select name="${f.key}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      if (f.type === 'textarea') return `<textarea name="${f.key}" rows="3" placeholder="${esc(f.placeholder ?? '')}">${esc(f.value ?? '')}</textarea>`;
      return `<input name="${f.key}" type="${f.type ?? 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder ?? '')}" ${f.attrs ?? ''} autocomplete="off">`;
    };
    dlg.innerHTML = `<form method="dialog" class="dlg-form"><h2>${esc(title)}</h2>${lead ? `<p class="lead">${lead}</p>` : ''}${html}
      ${fields.map((f) => field(esc(f.label), control(f), f.hint ?? '')).join('')}
      <div class="dlg-nav"><button type="button" class="ghost" data-cancel>Отмена</button><button value="ok" class="${danger ? 'danger' : ''}">${esc(okText)}</button></div></form>`;
    const form = dlg.querySelector('form');
    form.querySelector('[data-cancel]').onclick = () => dlg.close('cancel');
    dlg.onclose = () => { const v = dlg.returnValue === 'ok' ? Object.fromEntries(new FormData(form)) : null; dlg.onclose = null; resolve(v); };
    dlg.showModal();
    form.querySelector('input:not([type=hidden]),select,textarea')?.focus();
  });
}
const askConfirm = async (title, lead = '', okText = 'Да', danger = true) => (await askForm({ title, lead, okText, danger })) !== null;
const showInfo = (title, bodyHtml) => askForm({ title, html: bodyHtml, okText: 'Закрыть' });
const minutesAgo = (v) => (v ? (Date.now() - new Date(v)) / 60000 : Infinity);
const onlinePill = (lastSeen) => (minutesAgo(lastSeen) < 3 ? '<span class="online on">в сети</span>'
  : `<span class="online">${lastSeen ? `не в сети с ${dt(lastSeen)}` : 'ещё не подключался'}</span>`);

function card(title, actionsHtml = '') {
  const c = document.createElement('section');
  c.className = 'card';
  c.innerHTML = `<h2><span>${title}</span><span>${actionsHtml}</span></h2>`;
  return c;
}
const sum = (rows, k) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
const csvLink = (kind, extra) => `<a href="/api/admin/reports/${kind}?${qs({ ...extra, format: 'csv' })}"><button class="light small">Скачать Excel (CSV)</button></a>`;

// ---- first-run wizard: venue → (staff) → screens → check ------------------------------
// Three steps for most venues; the staff step appears only with per-person accounting.
let setupStep = 0;
let setupChosen = null;
let setupAccounting = 'off';
let setupSpot = null;
let testOrder = null;
const STEP_NAMES = { 0: 'Заведение', 2: 'Сотрудники', 3: 'Экраны', 5: 'Проверка' };
const stepList = () => (setupAccounting === 'off' ? [0, 3, 5] : [0, 2, 3, 5]);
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
const qrUrl = (text) => `/api/admin/qr.svg?text=${encodeURIComponent(text)}`;
// A pairing card: the code, a QR with the pairing link, three steps, and whether the device has arrived.
function pairCardHtml(d, { kind = 'screen', station = '' } = {}) {
  const link = d.token && kind !== 'pos' ? `${location.origin}/kds/#code=${d.pair_code}` : null;
  const steps = kind === 'pos'
    ? '<li>На кассе Poster откройте приложение <b>KDS</b> (кнопка в меню терминала).</li><li>Введите этот код.</li><li>Касса покажет экран станции и готовность для официанта.</li>'
    : `<li>На планшете откройте приложение <b>Paprika KDS</b> или отсканируйте QR камерой: откроется страница экрана.</li><li>Введите код${link ? ' (по QR он подставится сам)' : ''}.</li><li>Экран подключится и запомнит устройство, код больше не понадобится.</li>`;
  return `<div class="card pair" data-pair="${d.id}">
    <div><div class="code">${esc(d.pair_code)}</div>${link ? `<img class="qr" src="${qrUrl(link)}" alt="QR" width="150" height="150">` : ''}</div>
    <div><ol>${steps}</ol><p class="pair-state muted" data-state="${d.id}">⏳ Ждём устройство…</p></div>
    <div class="exp">Код действует 15 минут и срабатывает один раз. ${station ? `Станция: ${esc(station)}. ` : ''}Устройство: «${esc(d.name)}».
      <button class="light small" data-print="${d.id}">Распечатать</button></div></div>`;
}
function wirePairCards(root) {
  root.querySelectorAll('[data-print]').forEach((b) => {
    b.onclick = () => { const card = b.closest('.pair'); card.classList.add('print-me'); window.print(); setTimeout(() => card.classList.remove('print-me'), 500); };
  });
}
// Poll the device list so a card turns green the moment the tablet pairs.
let pairWatch = null;
function watchPairs(root) {
  clearInterval(pairWatch);
  const tick = async () => {
    const els = [...root.querySelectorAll('[data-state]')];
    if (!els.length || !root.isConnected) { clearInterval(pairWatch); return; }
    const devices = await api('/devices').catch(() => null);
    if (!devices) return;
    for (const el of els) {
      const d = devices.find((x) => String(x.id) === el.dataset.state);
      if (d && minutesAgo(d.last_seen_at) < 3) { el.innerHTML = '<span class="pill ok">✓ Подключён</span>'; el.classList.remove('muted'); el.closest('.pair')?.classList.add('paired'); }
    }
  };
  pairWatch = setInterval(tick, 3000);
}

views.setup = async () => {
  const view = $('view');
  view.innerHTML = '';
  const st = await api('/status');
  if (setupStep === 0) {
    const w = wizardFrame('Что это за заведение?', 'Три шага: заведение, экраны, проверка. Минут десять. Всё потом можно поменять в разделах админки.');
    const types = [['bar', 'Бар', 'Один экран на баре.'],
      ['restaurant', 'Ресторан или кафе', 'Кухня, бар и раздача. Раздача видит заказ целиком.'],
      ['fastfood', 'Фастфуд', 'Кухня и выдача. Номера заказов вместо столов, телевизор для гостей.']];
    setupAccounting = st.accounting ?? 'off';
    const spots = await api('/spots');
    const spotPick = spots.length > 1 ? `<h3>Для какого заведения</h3><p class="muted">В аккаунте Poster несколько заведений. Станции создаются для одного за раз; повторите мастер для каждого.</p>
      <select id="setupSpot">${spots.map((x) => `<option value="${x.id}" ${String(setupSpot) === String(x.id) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : '';
    w.querySelector('.body').innerHTML = `${spotPick}<h3>Тип заведения</h3><div class="choices">${types.map(([k, t, d]) => `<button type="button" class="choice ${setupChosen === k ? 'sel' : ''}" data-preset="${k}"><b>${t}</b><span>${d}</span></button>`).join('')}</div>
      <h3>Как отмечать готовность</h3><div class="choices acc">
        <button type="button" class="choice ${setupAccounting === 'off' ? 'sel' : ''}" data-acc="off"><b>Классический KDS</b><span>Одно касание: позиция готова. Без PIN и без вопросов. Так работает большинство.</span></button>
        <button type="button" class="choice ${setupAccounting === 'staff' ? 'sel' : ''}" data-acc="staff"><b>С учётом сотрудников</b><span>Каждый входит по PIN, экран записывает, кто взял и кто приготовил. Для сдельной оплаты и контроля.</span></button>
      </div>`;
    w.querySelectorAll('[data-acc]').forEach((b) => { b.onclick = () => { setupAccounting = b.dataset.acc; w.querySelectorAll('[data-acc]').forEach((x) => x.classList.toggle('sel', x === b)); w.querySelector('.steps').outerHTML = wizardFrame('', '').querySelector('.steps').outerHTML; }; });
    w.querySelectorAll('[data-preset]').forEach((b) => { b.onclick = () => { setupChosen = b.dataset.preset; w.querySelectorAll('[data-preset]').forEach((x) => x.classList.toggle('sel', x === b)); w.querySelector('#next').disabled = false; }; });
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="skipSetup">Пропустить мастер</button><button class="big" id="next" ${setupChosen ? '' : 'disabled'}>Дальше</button>`;
    w.querySelector('#next').onclick = run(async () => {
      setupSpot = w.querySelector('#setupSpot')?.value ?? null;
      try { await api('/setup/preset', { method: 'POST', body: { preset: setupChosen, accounting: setupAccounting, spot_id: setupSpot } }); }
      catch (err) { if (!/уже проходили/.test(err.message)) throw err; toast(err.message); await api('/settings', { method: 'PUT', body: { accounting: setupAccounting } }); }
      stationsCache = await api('/stations');
      nextStep();
    });
    w.querySelector('#skipSetup').onclick = run(async () => { await api('/settings', { method: 'PUT', body: { setup_done: true } }); goTab('home'); });
    view.appendChild(w);
    return;
  }
  if (setupStep === 2) {
    const emps = (await api('/employees')).filter((e) => e.active);
    const w = wizardFrame('Кто работает на экранах', 'Отметьте поваров, барменов и раздачу. Каждый получит PIN из четырёх цифр, им он отмечает «взял» и «готово». Официантам PIN не нужен.');
    const guess = (e) => e.kds_access || /повар|кух|бар|cook|chef|kitchen|bar|kokk|baar/i.test(`${e.role_name ?? ''} ${e.name}`);
    w.querySelector('.body').innerHTML = `<div class="staff-pick">${emps.map((e) => `<label><input type="checkbox" value="${e.id}" ${guess(e) ? 'checked' : ''}> ${esc(e.name)} <small>${esc(e.role_name ?? '')}${e.has_pin ? ' · PIN уже есть' : ''}</small></label>`).join('')}</div>
      ${emps.length ? '' : '<p class="muted">Сотрудники из Poster ещё не загрузились. Нажмите «Обновить» через минуту или добавьте человека в разделе «Сотрудники».</p>'}
      <div id="pinsOut"></div>`;
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><span><button class="light" id="refresh">Обновить</button> <button class="big" id="pins">Выдать PIN</button> <button class="light" id="next">Дальше</button></span>`;
    w.querySelector('#back').onclick = prevStep;
    w.querySelector('#refresh').onclick = () => render();
    w.querySelector('#next').onclick = nextStep;
    w.querySelector('#pins').onclick = run(async () => {
      const ids = [...w.querySelectorAll('input:checked')].map((i) => Number(i.value));
      const rows = await api('/setup/pins', { method: 'POST', body: { ids } });
      w.querySelector('#pinsOut').innerHTML = `<h3>PIN-коды <button class="light small" onclick="window.print()">Распечатать</button></h3>
        <p class="muted">Показываются один раз. У кого PIN уже был, он не менялся: его можно задать заново в разделе «Сотрудники».</p>
        <div class="table-wrap"><table class="pins"><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.pin ?? '<span class="muted">прежний</span>'}</td></tr>`).join('')}</tbody></table></div>`;
      w.querySelector('#next').className = 'big';
    });
    view.appendChild(w);
    return;
  }
  if (setupStep === 3) {
    const [stations, workshops, devices] = await Promise.all([api('/stations'), api('/workshops'), api('/devices')]);
    const mine = stations.filter((x) => setupSpot == null || x.spot_id == null || String(x.spot_id) === String(setupSpot));
    const target = (x) => (setupSpot != null ? x.by_spot?.[setupSpot] ?? x.station_id : x.station_id);
    const routed = (s) => workshops.filter((x) => target(x) === s.id).map((x) => x.name);
    const unrouted = workshops.filter((x) => !target(x));
    const online = (s) => devices.filter((d) => d.active && d.station_id === s.id && minutesAgo(d.last_seen_at) < 3).length;
    const w = wizardFrame('Экраны', 'На каждую станцию один планшет (или ТВ, или компьютер). Нажмите «Получить код» у станции и введите код на устройстве: приложение Paprika KDS или камера по QR.');
    w.querySelector('.body').innerHTML = `
      ${unrouted.length ? `<p class="error">Цеха Poster без экрана: ${esc(unrouted.map((x) => x.name).join(', '))}. Их позиции не покажутся нигде — отметьте их у станции в разделе «Станции».</p>` : ''}
      ${workshops.length ? '' : '<p class="muted">Цеха из Poster ещё не загрузились: это занимает до минуты после подключения. Коды можно выдавать уже сейчас.</p>'}
      ${mine.map((s) => `<div class="screen-row"><b>${esc(s.name)}${s.kind === 'expo' ? ' <span class="pill">раздача</span>' : ''}</b>
          <span class="muted">${s.kind === 'expo' ? 'видит заказы целиком' : routed(s).length ? `цеха: ${esc(routed(s).join(', '))}` : 'цеха подберутся по названию'}</span>
          ${online(s) ? `<span class="pill ok">в сети: ${online(s)}</span>` : ''}
          <button class="light" data-code="${s.id}" data-name="${esc(s.name)}">Получить код</button></div><div id="out${s.id}"></div>`).join('')}
      <div class="screen-row"><b>Касса Poster</b><span class="muted">кнопка «KDS» в кассе: официант видит, что уже готово</span><button class="light" id="posCode">Код для кассы</button></div><div id="outPos"></div>
      ${st.quickService ? '<div class="screen-row"><b>ТВ для гостей</b><span class="muted">номера заказов: готовится / готово</span><button class="light" id="tvLink">Ссылка на экран выдачи</button></div><div id="tvOut"></div>' : ''}
      <p class="muted">Приложение для планшета и Windows: <a href="/downloads/" target="_blank" rel="noopener">${esc(location.host)}/downloads/</a>. Без приложения подойдёт браузер: страница <code>${esc(location.host)}/kds/</code>.</p>`;
    w.querySelectorAll('[data-code]').forEach((b) => {
      b.onclick = run(async () => {
        const d = await api('/devices', { method: 'POST', body: { name: `Планшет: ${b.dataset.name}`, station_id: Number(b.dataset.code), spot_id: setupSpot || null } });
        $(`out${b.dataset.code}`).innerHTML = pairCardHtml(d, { station: b.dataset.name });
        wirePairCards(w); watchPairs(w);
      });
    });
    w.querySelector('#posCode').onclick = run(async () => {
      const d = await api('/devices', { method: 'POST', body: { name: 'Касса Poster', kind: 'pos', station_id: mine.find((x) => x.kind === 'prep')?.id ?? null, spot_id: setupSpot || null } });
      $('outPos').innerHTML = pairCardHtml(d, { kind: 'pos' });
      wirePairCards(w); watchPairs(w);
    });
    w.querySelector('#tvLink')?.addEventListener('click', run(async () => {
      const { token } = await api('/pickup');
      $('tvOut').innerHTML = `<p><code>${esc(`${location.origin}/pickup/#k=${token}`)}</code> <span class="muted">откройте на телевизоре</span></p>`;
    }));
    w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><span><button class="light" id="manual">Настроить станции вручную</button> <button class="big" id="next">Дальше: проверка</button></span>`;
    w.querySelector('#back').onclick = prevStep;
    w.querySelector('#manual').onclick = () => goTab('stations');
    w.querySelector('#next').onclick = nextStep;
    view.appendChild(w);
    return;
  }
  // step 5: the check
  const w = wizardFrame('Проверка', 'Отправим пробный заказ на все экраны. Отметьте его готовым на планшете: так вы увидите весь путь, не трогая кассу.');
  const body = w.querySelector('.body');
  const drawCheck = async () => {
    if (!testOrder) {
      body.innerHTML = '<p><button class="big" id="sendTest">Отправить пробный заказ</button></p>';
      body.querySelector('#sendTest').onclick = run(async () => { testOrder = await api('/test-order', { method: 'POST', body: { spot_id: setupSpot || null } }); drawCheck(); });
      return;
    }
    const r = await api(`/test-order/${testOrder.id}`);
    body.innerHTML = `<p>Пробный заказ «ТЕСТ» отправлен. На экранах должна появиться карточка с одной позицией:</p>
      <ul class="todo">${r.units.map((u) => `<li class="${u.status === 'ready' ? 'done' : u.online ? 'soft' : 'open'}"><span class="mark">${u.status === 'ready' ? '✓' : u.online ? '…' : '!'}</span><span class="txt">${esc(u.station ?? 'Экран')}<small>${u.status === 'ready' ? 'отмечено готовым' : !u.online ? 'экран этой станции не подключён — вернитесь на шаг «Экраны» или подключите позже' : u.status === 'taken' ? 'взято в работу' : 'ждём отметки на экране'}</small></span></li>`).join('')}</ul>
      ${r.done ? '<p class="ok" style="font-size:18px;font-weight:600">✓ Всё работает: заказ дошёл до экранов и вернулся готовым.</p>'
        : r.passed ? '<p class="ok" style="font-size:18px;font-weight:600">✓ Работает на подключённых экранах. Остальные станции проверьте, когда подключите их планшеты.</p>'
        : '<p class="muted">Если карточки нет: проверьте, что планшет подключён (шаг «Экраны») и показывает нужную станцию. Карточка не появится на кассе Poster, только на экранах станций.</p>'}
      <p><button class="light small" id="again">Отправить ещё раз</button></p>`;
    body.querySelector('#again').onclick = run(async () => { await api(`/test-order/${testOrder.id}/finish`, { method: 'POST', body: {} }); testOrder = await api('/test-order', { method: 'POST', body: { spot_id: setupSpot || null } }); drawCheck(); });
    if (r.done || r.passed) { clearInterval(drawCheck.timer); const f = w.querySelector('#finish'); if (f) f.className = 'big'; }
  };
  w.querySelector('.nav').innerHTML = `<button class="ghost" id="back">Назад</button><button class="light" id="finish">Завершить</button>`;
  view.appendChild(w);
  await drawCheck();
  clearInterval(drawCheck.timer);
  drawCheck.timer = setInterval(() => { if (!w.isConnected || !testOrder) { clearInterval(drawCheck.timer); return; } drawCheck().catch(() => {}); }, 3000);
  w.querySelector('#back').onclick = prevStep;
  w.querySelector('#finish').onclick = run(async () => {
    if (testOrder) { await api(`/test-order/${testOrder.id}/finish`, { method: 'POST', body: {} }).catch(() => {}); testOrder = null; }
    await api('/settings', { method: 'PUT', body: { setup_done: true } });
    toast('Готово. Заказы с кассы идут на экраны.');
    goTab('home');
  });
};
$('setupBtn').onclick = () => { setupStep = 0; goTab('setup'); };
// "Report a problem": the text goes to support together with a snapshot of the venue's state, so nobody has to ask what was on the screens.
$('feedbackBtn').onclick = run(async () => {
  const v = await askForm({ title: 'Сообщить о проблеме', lead: 'Опишите, что случилось и на каком экране. Состояние заведения (экраны в сети, связь с Poster, последние ошибки) приложится само.',
    fields: [
      { key: 'kind', label: 'Что это', type: 'select', value: 'problem', options: [['problem', 'Проблема: что-то не работает'], ['idea', 'Идея: чего не хватает']] },
      { key: 'message', label: 'Что случилось', type: 'textarea', placeholder: 'Например: на экране бара не появился чек №1234, пробит в 14:05' },
      { key: 'contact', label: 'Как с вами связаться', placeholder: 'Телефон или e-mail (не обязательно)' },
    ], okText: 'Отправить' });
  if (!v) return;
  await api('/feedback', { method: 'POST', body: { ...v, page: tab, version: document.querySelector('meta[name=kds-version]')?.content ?? '' } });
  toast('Отправлено. Спасибо, мы посмотрим.');
});

// ---- reports -----------------------------------------------------------------
views.reports = async () => {
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Отчёты', 'Кто сколько приготовил и как быстро, что продавали, какие позиции тормозят. Любую таблицу можно скачать в Excel.'));
  view.appendChild(periodBar(render));
  const [bart, sell, prods, stats, runs] = await Promise.all([
    api(`/reports/makers?${qs()}`), api(`/reports/sellers?${qs()}`), api(`/reports/products?${qs()}`),
    api(`/reports/stations?${qs()}`), api(`/reports/runners?${qs()}`),
  ]);

  const c1 = card('Кто приготовил', csvLink('makers'));
  c1.appendChild(table([
    { key: 'name', title: 'Сотрудник' },
    ...(prepStations().length > 1 ? [{ key: 'stations', title: 'Станции' }] : []),
    ...(bart.some((r) => r.positions) ? [{ key: 'positions', title: 'Позиция в смене' }] : []),
    { key: 'portions', title: 'Порций', num: true },
    ...(bart.some((r) => Number(r.own_portions) > 0) ? [{ key: 'own_portions', title: 'Из своих чеков', num: true }, { key: 'others_portions', title: 'Из чужих', num: true }] : []),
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

  // Who worked where on which day (positions picked at the start of the shift).
  const shifts = await api(`/reports/shifts?${qs()}`);
  if (shifts.some((r) => r.position)) {
    const cw = card('Кто где работал по дням', csvLink('shifts'));
    cw.appendChild(table([
      { key: 'day', title: 'День', fmt: (v) => new Date(`${v}T12:00:00Z`).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short' }) },
      { key: 'employee', title: 'Сотрудник' }, { key: 'position', title: 'Позиция', fmt: (v) => v || '—' },
      { key: 'started', title: 'Начало', fmt: (v) => v || '—' }, { key: 'ended', title: 'Последняя отметка', fmt: (v) => v || '—' },
      { key: 'portions', title: 'Порций', num: true },
      ...(shifts.some((r) => Number(r.own_portions) > 0) ? [{ key: 'own_portions', title: 'Из своих чеков', num: true }] : []),
      { key: 'earned', title: 'Начислено', num: true, fmt: money },
    ], shifts, { foot: { day: 'Итого', portions: sum(shifts, 'portions'), earned: money(sum(shifts, 'earned')) } }));
    view.appendChild(cw);
  }

  // Extra pay by category: who made what and what it earned.
  const cats = await api(`/reports/categories?${qs()}`);
  if (cats.some((r) => Number(r.earned) > 0 || r.positions)) {
    const cc = card('Доплата по категориям', csvLink('categories'));
    cc.appendChild(table([
      { key: 'employee', title: 'Сотрудник' }, { key: 'category', title: 'Категория' },
      ...(cats.some((r) => r.positions) ? [{ key: 'positions', title: 'Позиция в смене' }] : []),
      { key: 'portions', title: 'Порций', num: true }, { key: 'own_portions', title: 'Из своих чеков', num: true },
      { key: 'rate', title: 'Ставка', num: true, fmt: money }, { key: 'earned', title: 'Начислено', num: true, fmt: money },
    ], cats, { foot: { employee: 'Итого', portions: sum(cats, 'portions'), earned: money(sum(cats, 'earned')) } }));
    view.appendChild(cc);
  }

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

  const hours = await api(`/reports/hourly?${qs()}`);
  const ch = card('По часам дня', csvLink('hourly'));
  ch.insertAdjacentHTML('beforeend', `<p class="lead">${hours[0]?.target_minutes ? `Цель выдачи: ${hours[0].target_minutes} мин. «В цель» — доля порций, готовых не позже цели.` : 'Задайте «Цель выдачи» в Настройках, и здесь появится доля заказов, уложившихся в неё.'}</p>`);
  ch.appendChild(table([
    { key: 'hour', title: 'Час', fmt: (v) => `${String(v).padStart(2, '0')}:00` }, { key: 'checks', title: 'Чеков', num: true }, { key: 'portions', title: 'Порций', num: true },
    { key: 'avg_total_sec', title: 'Ср. время', num: true, fmt: dur }, { key: 'p90_total_sec', title: '90% быстрее', num: true, fmt: dur },
    { key: 'within_target_pct', title: 'В цель', num: true, fmt: (v) => (v == null ? '—' : `${v}%`) },
  ], hours));
  view.appendChild(ch);

  const wdNames = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  const cp = card('Заготовки: сколько обычно уходит', `<select id="prepWd">${wdNames.map((n, i) => `<option value="${i}" ${(period.weekday ?? new Date().getDay()) === i ? 'selected' : ''}>${n}</option>`).join('')}</select>`);
  cp.insertAdjacentHTML('beforeend', '<p class="lead">Среднее число порций по часам за прошлые недели (последние 8 недель, если период не задан). Накопленный итог подсказывает, сколько заготовить к открытию и к пику.</p><div id="prepBody"></div>');
  view.appendChild(cp);
  const drawPrep = async () => {
    const wd = Number(cp.querySelector('#prepWd').value);
    period.weekday = wd;
    const from = shift(bizToday(), -56);
    const rows = await api(`/reports/prep?from=${from}&to=${bizToday()}&weekday=${wd}${period.station ? `&station_id=${period.station}` : ''}`);
    const hs = [...new Set(rows.flatMap((r) => Object.keys(r.by_hour).map(Number)))].sort((a, b) => a - b);
    const body = cp.querySelector('#prepBody');
    if (!rows.length) { body.innerHTML = '<p class="muted">Пока нет данных за этот день недели.</p>'; return; }
    body.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Позиция</th><th class="num">За день</th>${hs.map((h) => `<th class="num">к ${String(h + 1).padStart(2, '0')}:00</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => { let acc = 0; return `<tr><td>${esc(r.name)}${r.station ? ` <span class="muted">· ${esc(r.station)}</span>` : ''}</td><td class="num"><b>${r.total}</b></td>${hs.map((h) => { acc += r.by_hour[h] ?? 0; return `<td class="num">${acc ? Math.ceil(acc) : ''}</td>`; }).join('')}</tr>`; }).join('')}
      </tbody></table></div><p class="muted">Дней в расчёте: ${rows[0]?.days ?? 0}. Числа — накопленный итог к концу часа, округлены вверх.</p>`;
  };
  cp.querySelector('#prepWd').onchange = run(drawPrep);
  await drawPrep();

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
  const r = await askForm({ title: 'Кто на самом деле приготовил?', lead: 'Исправление попадёт в журнал с причиной.',
    fields: [{ key: 'employee_id', label: 'Сотрудник', type: 'select', options: list.map((e) => [e.id, e.name]) },
      { key: 'reason', label: 'Причина', placeholder: 'Отметил не тот, кто готовил' }], okText: 'Исправить' });
  if (!r || !r.reason?.trim()) return;
  await api(`/units/${unitId}/reassign`, { method: 'POST', body: { employee_id: Number(r.employee_id), reason: r.reason.trim() } });
  toast('Исправлено, запись добавлена в журнал');
  done();
});

// ---- anomalies -----------------------------------------------------------------
views.anomalies = async () => {
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Контроль потерь', 'Случаи, на которые стоит посмотреть: приготовили и удалили из чека, заказ завис, порцию отметил не тот, кто взял, ручные исправления.'));
  view.appendChild(periodBar(render));
  const a = await api(`/reports/anomalies?${qs()}`);
  const c1 = card(`Приготовлено, но удалено из чека <span class="pill ${a.removed.length ? 'warn' : ''}">${a.removed.length}</span>`);
  c1.insertAdjacentHTML('beforeend', '<p class="muted">Позицию приготовили, а потом убрали из чека. Частая причина потерь: проверьте каждый случай.</p>');
  c1.appendChild(table([
    { key: 'ready_at', title: 'Сделано', fmt: dt }, { key: 'cancelled_at', title: 'Удалено', fmt: dt }, { key: 'name', title: 'Позиция' },
    { key: 'station', title: 'Станция' },
    { key: 'made_by', title: 'Сделал' }, { key: 'sold_by', title: 'Официант' }, { key: 'table_name', title: 'Стол' }, { key: 'check_id', title: 'Чек' },
  ], a.removed));
  view.appendChild(c1);
  const c2 = card(`Висят больше 30 минут <span class="pill ${a.unfinished.length ? 'warn' : ''}">${a.unfinished.length}</span>`);
  c2.appendChild(table([
    { key: 'created_at', title: 'Заказано', fmt: dt }, { key: 'name', title: 'Позиция' }, { key: 'taken_by', title: 'Взял' },
    { key: 'table_name', title: 'Стол' }, { key: 'check_id', title: 'Чек' },
  ], a.unfinished));
  view.appendChild(c2);
  const c3 = card(`Перехваты <span class="pill">${a.intercepted.length}</span>`);
  c3.insertAdjacentHTML('beforeend', '<p class="muted">Позицию взял один сотрудник, а готовой отметил другой.</p>');
  c3.appendChild(table([
    { key: 'at', title: 'Когда', fmt: dt }, { key: 'name', title: 'Позиция' }, { key: 'from_name', title: 'Взял' }, { key: 'by_name', title: 'Отметил' },
  ], a.intercepted));
  view.appendChild(c3);
  const c4 = card(`Ручные исправления <span class="pill">${a.corrections.length}</span>`);
  c4.appendChild(table([
    { key: 'at', title: 'Когда', fmt: dt }, { key: 'unit_id', title: 'Порция' }, { key: 'details', title: 'Причина', fmt: (v) => v?.reason },
  ], a.corrections));
  view.appendChild(c4);
};

// ---- employees -------------------------------------------------------------------
views.employees = async () => {
  const [list, st] = await Promise.all([api('/employees'), api('/status')]);
  const classic = st.accounting === 'off';
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Сотрудники', classic
    ? 'Сейчас включён классический режим: экраны работают без PIN, и этот список почти не нужен. Он пригодится, если включить «учёт по сотрудникам» в Настройках.'
    : 'Список подтягивается из Poster. Отметьте тех, кто работает на экранах (повара, бармены, раздача), и выдайте каждому PIN для входа на планшете.',
    '<button class="light" id="addEmp">+ Сотрудник вне Poster</button>'));
  const c = card('Список');
  c.appendChild(table([
    { key: 'name', title: 'Имя' }, { key: 'role_name', title: 'Роль в Poster', fmt: (v, r) => v ?? (r.poster_user_id ? '' : 'добавлен вручную') },
    { key: 'kds_access', title: 'Работает на экранах', html: (r) => `<input type="checkbox" data-bt="${r.id}" ${r.kds_access ? 'checked' : ''}>` },
    { key: 'has_pin', title: 'PIN', html: (r) => `${r.has_pin ? '<span class="pill ok">задан</span>' : `<span class="pill ${classic ? '' : 'warn'}">нет</span>`} <button class="light small" data-pin="${r.id}">${r.has_pin ? 'Сменить' : 'Задать'}</button>` },
    { key: 'active', title: 'Активен', html: (r) => `<input type="checkbox" data-act="${r.id}" ${r.active ? 'checked' : ''}>` },
  ], list));
  view.appendChild(c);
  view.querySelector('#addEmp').onclick = run(async () => {
    const r = await askForm({ title: 'Сотрудник вне Poster', lead: 'Например, помощник на кухне, которого нет в кассе.', fields: [{ key: 'name', label: 'Имя', placeholder: 'Имя Фамилия' }], okText: 'Добавить' });
    if (r?.name?.trim()) { await api('/employees', { method: 'POST', body: { name: r.name.trim() } }); render(); }
  });
  c.querySelectorAll('[data-bt]').forEach((el) => { el.onchange = run(() => api(`/employees/${el.dataset.bt}`, { method: 'PATCH', body: { kds_access: el.checked } })); });
  c.querySelectorAll('[data-act]').forEach((el) => { el.onchange = run(() => api(`/employees/${el.dataset.act}`, { method: 'PATCH', body: { active: el.checked } })); });
  c.querySelectorAll('[data-pin]').forEach((el) => {
    el.onclick = run(async () => {
      const emp = list.find((x) => String(x.id) === el.dataset.pin);
      const r = await askForm({ title: `PIN для ${emp?.name ?? ''}`, lead: 'Сотрудник вводит его на экране, чтобы отмечать позиции от своего имени.',
        fields: [{ key: 'pin', label: 'PIN', type: 'text', attrs: 'inputmode="numeric" pattern="[0-9]{4}" maxlength="4"', placeholder: '4 цифры', hint: 'Оставьте пустым, чтобы убрать PIN.' }] });
      if (r === null) return;
      await api(`/employees/${el.dataset.pin}`, { method: 'PATCH', body: { pin: r.pin } });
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
  view.appendChild(pageHead('Позиции и нормы', 'Меню из Poster. Норма — сколько секунд должна занимать порция: на экране таймер краснеет, если дольше. Ставка нужна только при учёте по сотрудникам. Заметка показывается повару по кнопке «i».',
    '<button class="light" id="suggest">Заполнить нормы по факту</button>'));
  const c = card('Меню');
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
  // Rates per category: for products without a rate of their own; reports show the category of every extra pay.
  const catRates = await api('/category-rates');
  if (catRates.length) {
    const cr = card('Ставки по категориям');
    cr.insertAdjacentHTML('beforeend', '<p class="muted">Ставка за порцию для всей категории. Действует для позиций без своей ставки; своя ставка позиции важнее. В отчёте «Доплата по категориям» видно, за какую категорию начислено.</p>');
    cr.appendChild(table([
      { key: 'name', title: 'Категория' }, { key: 'products', title: 'Позиций', num: true },
      { key: 'rate', title: 'Ставка за порцию', html: (r) => `<input type="number" min="0" step="0.01" inputmode="decimal" style="width:90px" data-catrate="${esc(r.name)}" value="${r.rate ?? ''}" placeholder="—">` },
    ], catRates));
    view.appendChild(cr);
    cr.querySelectorAll('[data-catrate]').forEach((el) => {
      el.onchange = run(async () => { await api('/category-rates', { method: 'PUT', body: { name: el.dataset.catrate, rate: el.value === '' ? null : Number(el.value) } }); toast('Ставка категории сохранена'); });
    });
  }
  c.querySelectorAll('[data-rate]').forEach((el) => {
    el.onchange = run(async () => { await api(`/rates/${el.dataset.rate}`, { method: 'PUT', body: { rate: Number(el.value || 0) } }); toast('Ставка сохранена'); });
  });
  c.querySelectorAll('[data-norm]').forEach((el) => {
    el.onchange = run(async () => { await api(`/products/${el.dataset.norm}/info`, { method: 'PUT', body: { norm_seconds: el.value ? Number(el.value) : null } }); toast('Норма сохранена'); });
  });
  c.querySelectorAll('[data-note]').forEach((b) => {
    b.onclick = run(async () => {
      const prod = list.find((p) => String(p.id) === b.dataset.note);
      const r = await askForm({ title: prod?.name ?? 'Заметка', lead: 'Видна повару на экране по кнопке «i» рядом с позицией: как подавать, на что обратить внимание.',
        fields: [{ key: 'note', label: 'Заметка', type: 'textarea', value: prod?.recipe_note ?? '', placeholder: 'Подавать с лаймом, лёд крупный' }] });
      if (r === null) return;
      await api(`/products/${b.dataset.note}/info`, { method: 'PUT', body: { recipe_note: r.note.trim() || null } });
      render();
    });
  });
  c.querySelectorAll('[data-recipe]').forEach((b) => {
    b.onclick = run(async () => {
      const r = await api(`/products/${b.dataset.recipe}/recipe`);
      await showInfo(r.name, r.ingredients.length
        ? `<ul style="margin:0;padding-left:18px">${r.ingredients.map((i) => `<li>${esc(i.name)} — ${esc(i.netto)} ${esc(i.unit)}</li>`).join('')}</ul>`
        : '<p class="muted">В Poster нет техкарты для этой позиции.</p>');
    });
  });
  view.querySelector('#suggest').onclick = run(async () => {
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
  view.appendChild(pageHead('Экраны и кассы', 'Экран — планшет, ТВ или компьютер на кухне, в баре или на раздаче. Касса Poster — кнопка «KDS» прямо в терминале официанта. Каждое устройство подключается один раз шестизначным кодом.'));
  const spotOptions = (sel) => `<option value="">по станции / все</option>${spots.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  const stOptions = (sel) => `<option value="">Все станции</option>${stationsCache.map((st) =>
    `<option value="${st.id}" ${st.id === sel ? 'selected' : ''}>${esc(st.name)}${st.kind === 'expo' ? ' (раздача)' : ''}</option>`).join('')}`;

  // One form for a new device: name, what it shows, (venue), kind.
  const add = card('Подключить устройство');
  add.insertAdjacentHTML('beforeend', `<div class="add-form">
      ${field('Название', `<input id="newName" placeholder="Планшет на баре">`)}
      ${field('Показывает', `<select id="newStation">${stOptions(stationsCache[0]?.id)}</select>`)}
      ${spots.length > 1 ? field('Заведение', `<select id="newSpot">${spotOptions(null)}</select>`) : '<span></span>'}
      <div class="toolbar" style="margin:0"><button id="addDev">Код для экрана</button><button class="light" id="addPos">Код для кассы Poster</button></div>
    </div>
    ${spots.length > 1 ? '<p class="muted">Заведение у планшета: он показывает только чеки этой точки. «По станции» — точка берётся из станции; у станции «все точки» планшет видит всё.</p>' : ''}
    <div id="newDev"></div>`);
  view.appendChild(add);

  const c = card('Подключённые устройства');
  if (!list.length) c.insertAdjacentHTML('beforeend', '<p class="empty">Пока ни одного. Выдайте код выше и введите его на планшете.</p>');
  else c.appendChild(table([
    { key: 'name', title: 'Название' },
    { key: 'kind', title: 'Тип', fmt: (v, r) => (v === 'pos' ? `Касса Poster${r.poster_tablet_id ? ` №${r.poster_tablet_id}` : ''}` : 'Экран') },
    { key: 'last_seen_at', title: 'Связь', html: (r) => (r.active ? onlinePill(r.last_seen_at) : '<span class="pill">отключён</span>') },
    { key: 'station_id', title: 'Показывает', html: (r) => `<select data-dst="${r.id}">${stOptions(r.station_id)}</select>` },
    ...(spots.length > 1 ? [{ key: 'spot_id', title: 'Заведение', html: (r) => `<select data-dspot="${r.id}">${spotOptions(r.spot_id)}</select>` }] : []),
    { key: 'active', title: '', html: (r) => (r.active
      ? `<button class="light small" data-code="${r.id}" title="Переподключить это же устройство или заменить его другим">Новый код</button> <button class="danger small" data-off="${r.id}">Отключить</button>`
      : '') },
  ], list));
  view.appendChild(c);

  const showCode = (d, kind) => {
    const box = add.querySelector('#newDev');
    box.innerHTML = pairCardHtml(d, { kind, station: stationsCache.find((x) => String(x.id) === String(d.station_id))?.name ?? '' });
    wirePairCards(box); watchPairs(box);
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const addDevice = (kind) => run(async () => {
    const name = add.querySelector('#newName').value.trim() || (kind === 'pos' ? 'Касса Poster' : `${stationsCache.find((s) => String(s.id) === add.querySelector('#newStation').value)?.name ?? 'Экран'} — планшет`);
    const d = await api('/devices', { method: 'POST', body: { name, kind, station_id: add.querySelector('#newStation').value || null, spot_id: add.querySelector('#newSpot')?.value || null } });
    showCode(d, kind);
    // the new device belongs in the table below: redraw it, keep the pairing card
    const cardHtml = add.querySelector('#newDev').innerHTML;
    await render();
    const box = $('view').querySelector('#newDev'); if (box) { box.innerHTML = cardHtml; wirePairCards(box); watchPairs(box); box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  });
  add.querySelector('#addDev').onclick = addDevice('screen');
  add.querySelector('#addPos').onclick = addDevice('pos');
  if (pendingAdd) { pendingAdd = null; add.querySelector('#newName').focus(); }
  c.querySelectorAll('[data-code]').forEach((b) => {
    b.onclick = run(async () => {
      const d0 = list.find((x) => String(x.id) === b.dataset.code);
      if (!await askConfirm(`Новый код для «${d0?.name ?? ''}»`, 'Подходит, чтобы переподключить то же устройство или заменить его другим. После ввода нового кода старое устройство отключится.', 'Выдать код', false)) return;
      const d = await api(`/devices/${b.dataset.code}/code`, { method: 'POST', body: {} });
      showCode({ ...d, name: d0?.name }, d0?.kind);
    });
  });
  c.querySelectorAll('[data-dst]').forEach((el) => {
    el.onchange = run(async () => { await api(`/devices/${el.dataset.dst}`, { method: 'PATCH', body: { station_id: el.value || null } }); toast('Сохранено — экран переключится сам'); });
  });
  c.querySelectorAll('[data-dspot]').forEach((el) => {
    el.onchange = run(async () => { await api(`/devices/${el.dataset.dspot}`, { method: 'PATCH', body: { spot_id: el.value || null } }); toast('Сохранено'); });
  });
  c.querySelectorAll('[data-off]').forEach((b) => {
    b.onclick = run(async () => {
      const d0 = list.find((x) => String(x.id) === b.dataset.off);
      if (await askConfirm(`Отключить «${d0?.name ?? ''}»?`, 'Устройство перестанет получать заказы. Подключить снова можно новым кодом.', 'Отключить')) { await api(`/devices/${b.dataset.off}`, { method: 'DELETE' }); render(); }
    });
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
      <p class="muted">Телевизор у стойки: слева номера, которые готовятся, справа — готовые к выдаче. Номер — последние три цифры чека Poster. После касания экрана телевизор ещё и озвучивает готовые номера.
        ${st.quick_service ? '' : 'Включите «Фастфуд» в настройках, чтобы номера заказов были и на экранах кухни.'}</p>
      <p><code>${esc(link)}</code></p>
      <p class="muted">Язык надписей и голоса на телевизоре: добавьте к ссылке <code>&amp;lang=ro</code> (румынский), <code>&amp;lang=ru</code>, <code>&amp;lang=et</code> или <code>&amp;lang=en</code>. Без этого эстонский; клавиша L переключает язык по кругу.</p>
      <p><button class="light small" id="pkCopy">Копировать ссылку</button> <a href="${esc(link)}" target="_blank" rel="noopener"><button class="light small">Открыть</button></a>
        <button class="danger small" id="pkRenew">Сменить ссылку</button></p></div>`);
    c.querySelector('#pkCopy').onclick = () => navigator.clipboard?.writeText(link).then(() => toast('Скопировано'));
    c.querySelector('#pkRenew').onclick = run(async () => {
      if (!await askConfirm('Сменить ссылку экрана выдачи?', 'Старая ссылка перестанет работать: телевизор придётся открыть заново по новой.', 'Сменить')) return;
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
    имени сотрудника, от которого пришёл заказ, имени клиента, зале или столе. Несколько слов — через запятую.
    Для Wolt, Bolt, Glovo, Foodora, Fudy и заказов с сайта или приложения (слово «app») на карточке будет логотип. Комментарий вида «17:19 App_mobile / Имя» разбирается сам: источник и имя гостя выносятся в шапку.</p>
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
  const [st, acc, cats] = await Promise.all([api('/settings'), api('/account'), api('/categories').catch(() => [])]);
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Настройки', 'Как заказы попадают на экраны, когда карточка меняет цвет и как считать работу сотрудников. Всё остальное на экране выбирается на нём самом (кнопка ⚙).'));
  const c = card('Заведение');
  const opt = (v, cur, label) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${label}</option>`;
  c.insertAdjacentHTML('beforeend', `
    ${section('', '', `
      ${field('Название', `<input id="accName" value="${esc(acc.name)}">`, 'Показывается в шапке админки и в уведомлениях.')}
      ${field('Формат заведения', `<select id="quick">${opt(0, st.quick_service ? 1 : 0, 'Зал: столы, официанты')}${opt(1, st.quick_service ? 1 : 0, 'Фастфуд: номера заказов, оплата сразу, экран выдачи')}</select>`,
        'Фастфуд показывает номер заказа вместо стола и включает телевизор выдачи для гостей.')}
      ${field('Валюта и часовой пояс', `<span class="muted">${esc(st.currency)} · ${esc(st.timezone)}</span>`, 'Берутся из настроек Poster.')}
    `)}
    ${section('Как заказы попадают на экран', '', `
      ${field('Когда заказ появляется', `<select id="release">${opt('on_add', st.release_mode === 'on_send' ? 'on_send' : 'on_add', 'Сразу, как пробили в чек')}${opt('on_send', st.release_mode, 'После «Отправить бегунок» в Poster (или оплаты)')}</select>`,
        'Для «после бегунка» на кассе Poster должно быть устройство для бегунков (принтер или Kitchen Kit), иначе кнопки на кассе нет. Без принтера оставьте «сразу».')}
      ${field('Предзаказ: если срок дальше чем, мин', `<input type="number" id="preAhead" min="0" max="1440" value="${st.preorder_min_ahead ?? 90}">`,
        'Заказ с сайта или от курьера на ближайший час должен готовиться сразу. В полосу «Предзаказы» уходит только заказ, срок которого дальше этого порога.')}
      ${field('Предзаказы: старт за, мин', `<input type="number" id="preLead" min="0" max="240" value="${st.preorder_lead_min ?? 20}">`,
        'Предзаказ ждёт в полосе и начинает готовиться сам за столько минут до срока. На полосе есть кнопка «Начать сейчас».')}
      ${field('Ждёт выдачи дольше, мин', `<input type="number" id="passAlert" min="0" max="60" value="${st.pass_alert_min ?? 5}">`,
        'Заказ готов, а официант не забрал. Через столько минут карточка на раздаче краснеет и звучит сигнал, а официанту в кассу приходит повторное уведомление. 0 — выключено.')}
      ${field('Позиции одного заказа в одной карточке, сек', `<input type="number" id="merge" min="0" max="600" value="${st.round_merge_sec ?? 90}">`,
        'Позиции, пробитые в течение этого времени, собираются в одну карточку. Добавленное позже становится отдельной карточкой «Дозаказ». 0 — без объединения.')}
    `)}
    ${section('Подачи (курсы)', 'Закуски сначала, горячее потом. Если официант выбирает подачу в Poster при отправке бегунка, она главнее. Для чеков без выбора подача берётся отсюда, по категориям меню. Позиции второй и следующих подач ждут «огня»: кнопка на экране станции, на раздаче или в кассе, либо авто-огонь по таймеру.', `
      ${field('Подача по категориям', cats.length
        ? `<div class="course-map">${cats.map((c) => `<label><span>${esc(c.name)} <small class="muted">${c.products}</small></span><select data-course="${esc(c.name)}">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(st.courses?.[c.name] ?? 1) === n ? 'selected' : ''}>${n === 1 ? '1 — сразу' : `${n}-я подача`}</option>`).join('')}</select></label>`).join('')}</div>`
        : '<span class="muted">Категории появятся после загрузки меню из Poster.</span>', 'Категория без выбора — первая подача. Заказ, где есть только горячее, стартует сразу.', 'wide')}
      ${field('Авто-огонь, мин', `<input type="number" id="autoFire" min="0" max="180" value="${st.course_auto_fire_min ?? 0}">`, 'Следующая подача загорается сама через столько минут после готовности предыдущей. 0 — только вручную.')}
    `)}
    ${section('Срочные заказы', 'Срочный заказ встаёт первым на всех станциях с красной меткой.', `
      ${field('Слова в комментарии к чеку', `<input id="rushWords" value="${esc(st.rush_words ?? 'срочно, rush, vip, kiire, urgent')}">`, 'Через запятую. Официант пишет слово в комментарий к чеку, и заказ становится срочным. Ещё срочность ставится кнопкой в кассе (окно «Готовность») и удержанием шапки карточки на экране.')}
    `)}
    ${section('Добавки', 'Добавки идут столбиком под блюдом: «+ Cheddar», «− БЕЗ ЛУКА». Варианты по умолчанию из Poster («обычная порция», «стандарт») только шумят.', `
      ${field('Не показывать на экране', `<input id="hideMods" value="${esc(st.hide_modifiers ?? '')}">`, 'Через запятую. Добавка с таким названием не показывается. Регистр не важен.')}
    `)}
    ${section('Время и цвета карточек', 'Сколько ждёт гость от первой позиции в чеке.', `
      ${field('Жёлтая через, мин', `<input type="number" id="warn" min="1" value="${st.warn_minutes}">`, 'Карточка желтеет: заказ ждёт дольше обычного.')}
      ${field('Красная через, мин', `<input type="number" id="crit" min="1" value="${st.critical_minutes}">`, 'Карточка краснеет и уходит в начало, если так настроена станция.')}
      ${field('Цель выдачи, мин', `<input type="number" id="target" min="0" max="120" value="${st.target_minutes ?? 0}">`, 'Сколько минут от заказа до готовности считается нормой. Отчёт «По часам» показывает долю заказов, уложившихся в цель. 0 — не задано.')}
      ${field('Готовые видны, сек', `<input type="number" id="vis" min="5" value="${st.ready_visible_seconds}">`, 'Сколько готовая карточка остаётся внизу экрана, чтобы её можно было вернуть одним касанием. Полный список за смену всегда есть в «✓ Сделано».')}
      ${field('Начало рабочего дня, час', `<input type="number" id="dsh" min="0" max="12" value="${st.day_start_hour}">`, 'До этого часа чеки относятся к предыдущему дню: заведение, которое работает после полуночи, видит целую смену в одном отчёте.')}
    `)}
    ${section('Сотрудники', '', `
      ${field('Учёт по сотрудникам', `<select id="accounting">${opt('off', st.accounting === 'off' ? 'off' : 'staff', 'Классический KDS: одно касание = готово, без PIN')}${opt('staff', st.accounting === 'off' ? 'off' : 'staff', 'С учётом: кто взял и кто приготовил, вход по PIN')}</select>`,
        'Классический режим подходит большинству. Учёт нужен, если платите за порции или хотите видеть, кто что сделал.')}
      ${field('Как экран называет сотрудников', `<input id="maker" value="${esc(st.maker_title ?? 'Сотрудник')}" placeholder="Бармен / Повар / Сотрудник">`, 'Слово на кнопке «+ Сотрудник» и в вопросах «кто приготовил».')}
      ${field('', `<label class="inline"><input type="checkbox" id="posterShift" ${st.poster_shift ? 'checked' : ''}> Вошёл в кассу Poster — сразу на смене в KDS, без PIN</label>`,
        'Кассовое приложение KDS сообщает, кто вошёл в Poster, и человек сразу появляется на экранах заведения (только сотрудники с отметкой «Работает на экранах»). Выход из кассы или смена пользователя его не снимают; снимают закрытие кассовой смены в Poster, долгое нажатие на имя или начало следующего рабочего дня. Работает при учёте по сотрудникам.', 'wide')}
      ${field('Где работают сегодня', `<input id="shiftPos" value="${esc(st.shift_positions ?? '')}" placeholder="Бар 1, Бар 2, Касса">`, 'Через запятую. После PIN экран спросит, где человек сегодня работает; позиция видна на экране и в отчётах. Пусто — не спрашивать.')}
      ${field('Своя продажа', `<select id="ownSale">${opt('pay', st.own_sale_pay ?? 'pay', 'Ставка за порцию всегда, кто бы ни пробил')}${opt('none', st.own_sale_pay ?? 'pay', 'Пробил сам и сам сделал — без ставки (оплата одна, с продажи)')}</select>`, 'Ставка за чужие чеки начисляется в обоих случаях. В отчётах видно, сколько сделано из своих чеков и сколько из чужих.')}
      ${field('', `<label class="inline"><input type="checkbox" id="credit" ${st.credit_made_then_removed !== false ? 'checked' : ''}> Начислять сотруднику, если позиция приготовлена, а потом удалена из чека</label>`,
        'Такие случаи отдельно видны в «Контроле потерь».', 'wide')}
    `)}
    ${section('Доступ', '', `
      ${field('Новый пароль админки', `<input type="password" id="pwd" placeholder="не менять" autocomplete="new-password">`,
        `Вход: заведение <code>${esc(acc.poster_account ?? acc.id)}</code> и пароль${acc.poster_account ? ', или кнопка «Войти через Poster»' : ''}. Минимум 8 символов.`)}
    `)}
    <div class="save-bar"><button id="save">Сохранить</button><span class="muted">Экраны подхватят изменения сами.</span></div>`);
  view.appendChild(c);
  c.querySelector('#save').onclick = run(async () => {
    await api('/settings', { method: 'PUT', body: {
      warn_minutes: Number(c.querySelector('#warn').value), critical_minutes: Number(c.querySelector('#crit').value),
      ready_visible_seconds: Number(c.querySelector('#vis').value), day_start_hour: Number(c.querySelector('#dsh').value),
      shift_positions: c.querySelector('#shiftPos').value.trim(), own_sale_pay: c.querySelector('#ownSale').value, poster_shift: c.querySelector('#posterShift').checked,
      credit_made_then_removed: c.querySelector('#credit').checked, maker_title: c.querySelector('#maker').value.trim() || 'Сотрудник',
      accounting: c.querySelector('#accounting').value,
      release_mode: c.querySelector('#release').value, quick_service: c.querySelector('#quick').value === '1',
      round_merge_sec: Number(c.querySelector('#merge').value),
      courses: Object.fromEntries([...c.querySelectorAll('[data-course]')].map((el) => [el.dataset.course, Number(el.value)])),
      course_auto_fire_min: Number(c.querySelector('#autoFire').value), rush_words: c.querySelector('#rushWords').value.trim(), hide_modifiers: c.querySelector('#hideMods').value.trim(),
      preorder_lead_min: Number(c.querySelector('#preLead').value), preorder_min_ahead: Number(c.querySelector('#preAhead').value), pass_alert_min: Number(c.querySelector('#passAlert').value), target_minutes: Number(c.querySelector('#target').value),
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
  const sel = (key, opts) => `<select data-disp="${stn.id}:${key}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(d[key] ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const chk = (key, label) => `<label class="inline"><input type="checkbox" data-disp="${stn.id}:${key}" ${(d[key] ?? (key === 'stagger')) ? 'checked' : ''}> ${label}</label>`;
  return `<details class="disp"><summary>Как работает экран этой станции</summary>
    <div class="kv">
      <span>Вид экрана</span>${sel('mode', [['cards', 'Карточки: один заказ — одна карточка'], ['batches', 'Партии: одна строка на позицию по всем заказам (фри, гриль)'], ['split', 'Карточки слева, партии справа']])}
      <span>Перелив при перегрузке</span><span>${sel('overflow_to', [[0, 'Выключен'], ...stationsCache.filter((x) => x.kind === 'prep' && x.id !== stn.id).map((x) => [x.id, `на «${x.name}»`])])}
        ${sel('overflow_after', [[0, '—'], [5, 'когда открыто 5 порций'], [8, '8 порций'], [12, '12 порций'], [16, '16 порций'], [20, '20 порций'], [30, '30 порций']])}</span>
      <span>Колонок карточек</span>${sel('columns', [['auto', 'По ширине экрана'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5'], ['6', '6'], ['7', '7'], ['8', '8']])}
      <span>Отметка позиции</span>${sel('tap_mode', [['take_ready', 'Два касания: «взял», потом «готово» (кухня)'], ['ready', 'Одно касание = «готово» (фри, напитки)']])}
      <span>Взятая позиция</span>${sel('taken_view', [['inline', 'Остаётся в карточке с именем'], ['bottom', 'Уходит вниз карточки, серая'], ['lane', 'Переезжает в колонку того, кто взял']])}
      <span>Порядок заказов</span>${sel('order', [['oldest', 'По времени прихода'], ['late_first', 'Просроченные первыми']])}
      <span>Время на карточке</span>${sel('wait_display', [['guest', 'Одна цифра: сколько ждёт гость'], ['norm', 'Плюс таймер позиции к норме']])}
      <span>Повтор сигнала</span>${sel('alert_repeat_min', [[0, 'Выключен'], [1, 'Каждую минуту, пока заказ просрочен'], [2, 'Каждые 2 минуты'], [5, 'Каждые 5 минут']])}
      <span>Звук</span>${sel('sound', [['on', 'Включён'], ['off', 'Выключен']])}
    </div>
    <p>${chk('stagger', 'Подсказка «старт через m:ss» у коротких позиций, чтобы всё в заказе было готово вместе (по нормам времени)')}<br>
       ${chk('photos', 'Фото блюда из Poster на каждой строке (для новых сотрудников)')}<br>
       ${chk('own_first', 'Пробил сам — сразу моё: позиции чека того, кто на смене у этой станции, сразу взяты им (другой может забрать)')}<br>
       ${chk('offer_same', 'Взял позицию — предложить такую же из других заказов')}<br>
       ${chk('quick_first', 'Быстрые позиции сверху (пиво над коктейлями — по норме времени)')}<br>
       ${chk('summary_open', 'Сводка «сколько всего сделать» открыта всегда')}</p>
    <p class="muted">Язык, размер текста и звук выбираются на каждом экране отдельно (кнопка «⚙» в его шапке). Цвета таймера: жёлтый и красный — во вкладке «Настройки». В классическом режиме (без учёта по сотрудникам) любая позиция отмечается одним касанием, а касание по шапке карточки закрывает весь заказ.</p>
  </details>`;
}

views.stations = async () => {
  const [list, workshops, spots] = await Promise.all([api('/stations'), api('/workshops'), api('/spots')]);
  stationsCache = list;
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Станции', 'Станция — место, где готовят: бар, горячий цех, холодный цех, раздача. Каждая позиция из Poster попадает на станцию по своему цеху. Экран показывает одну станцию.',
    '<button id="addSt">+ Станция</button> <button class="light" id="addExpo">+ Раздача</button>'));
  const c = document.createElement('div');
  const spotName = (id) => spots.find((x) => x.id === id)?.name ?? `точка ${id}`;
  const spotSel = (stn) => spots.length > 1 ? `<label class="inline">Заведение: <select data-spot="${stn.id}"><option value="">все точки</option>${spots.map((x) => `<option value="${x.id}" ${stn.spot_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : '';
  const routedTo = (stn) => workshops.filter((w) => stn.spot_id == null ? w.station_id === stn.id : w.by_spot?.[stn.spot_id] === stn.id).map((w) => w.name);
  if (spots.length > 1) c.insertAdjacentHTML('beforeend', `<p class="muted">В аккаунте Poster ${spots.length} заведения: ${spots.map((x) => esc(x.name)).join(', ')}. Станция с выбранным заведением получает чеки только его касс; «все точки» — чеки всех заведений.</p>`);
  if (!list.length) c.insertAdjacentHTML('beforeend', '<p class="empty">Станций ещё нет. Добавьте первую или пройдите мастер настройки.</p>');
  for (const stn of list) {
    const box = document.createElement('div');
    box.className = 'card station';
    const routed = routedTo(stn);
    const spotPill = stn.spot_id != null ? ` <span class="pill">${esc(spotName(stn.spot_id))}</span>` : '';
    box.innerHTML = stn.kind === 'expo'
      ? `<h2><span>${esc(stn.name)} <span class="pill">раздача</span>${spotPill}</span><span>${spotSel(stn)} <button class="danger small" data-del="${stn.id}">Удалить</button></span></h2>
         <p class="muted">Раздача видит каждый заказ целиком, со всех станций, до отметки «Отдано». Это экран у окна выдачи или у официантов.</p>`
      : `<h2><span>${esc(stn.name)}${spotPill}</span><span>${spotSel(stn)} <button class="light small" data-ren="${stn.id}">Переименовать</button>
           <button class="danger small" data-del="${stn.id}">Удалить</button></span></h2>
         <div class="grid2"><div><b>Цеха Poster на этой станции</b><div class="ws">${workshops.map((w) => `<label class="inline"><input type="checkbox" data-ws="${stn.id}:${w.id}"
           ${stn.workshop_ids.includes(w.id) ? 'checked' : ''}> ${esc(w.name)}</label>`).join('') || '<span class="muted">Цеха ещё не загружены из Poster: откройте «Связь с Poster» → «Обновить меню»</span>'}</div>
           ${stn.workshop_ids.length ? '' : '<p class="muted" style="margin:8px 0 0">Цеха не отмечены: станция подбирается по названию («Кухня» ↔ «Кухня горячая»), а станция без совпадений забирает остальные цеха. Отметьте цеха, чтобы не зависеть от названий.</p>'}</div>
         <div><b>Сейчас сюда идут:</b> ${routed.length ? routed.map(esc).join(', ') : '<span class="muted">ничего — отметьте цеха слева</span>'}
           <p><label class="inline"><input type="checkbox" data-grp="${stn.id}" ${stn.group_items ? 'checked' : ''}>
           Группировать одинаковые позиции («Бургер ×4»)</label></p></div></div>
         ${displayForm(stn)}`;
    c.appendChild(box);
  }
  view.appendChild(c);
  const add = (kind) => run(async () => {
    const r = await askForm({ title: kind === 'expo' ? 'Новая раздача' : 'Новая станция',
      lead: kind === 'expo' ? 'Экран, который видит заказы целиком и отмечает «отдано».' : 'Место, где готовят. После создания отметьте цеха Poster, которые сюда идут.',
      fields: [{ key: 'name', label: 'Название', value: kind === 'expo' ? 'Раздача' : 'Горячий цех' }], okText: 'Создать' });
    if (r?.name?.trim()) { await api('/stations', { method: 'POST', body: { name: r.name.trim(), kind } }); render(); }
  });
  c.querySelectorAll('[data-spot]').forEach((el) => {
    el.onchange = run(async () => { await api(`/stations/${el.dataset.spot}`, { method: 'PATCH', body: { spot_id: el.value === '' ? null : Number(el.value) } }); render(); });
  });
  view.querySelector('#addSt').onclick = add('prep');
  view.querySelector('#addExpo').onclick = add('expo');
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
      const value = el.type === 'checkbox' ? el.checked : (['alert_repeat_min', 'overflow_to', 'overflow_after'].includes(key) ? Number(el.value) : el.value);
      await api(`/stations/${id}`, { method: 'PATCH', body: { display: { [key]: value } } });
      toast('Сохранено — экран обновится сам');
    });
  });
  c.querySelectorAll('[data-ren]').forEach((b) => {
    b.onclick = run(async () => {
      const cur = list.find((x) => String(x.id) === b.dataset.ren);
      const r = await askForm({ title: 'Переименовать станцию', fields: [{ key: 'name', label: 'Название', value: cur?.name ?? '' }] });
      if (r?.name?.trim()) { await api(`/stations/${b.dataset.ren}`, { method: 'PATCH', body: { name: r.name.trim() } }); render(); }
    });
  });
  c.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = run(async () => {
      const cur = list.find((x) => String(x.id) === b.dataset.del);
      if (await askConfirm(`Удалить «${cur?.name ?? ''}»?`, 'Экраны этой станции переключатся на «Все станции». Отчёты за прошлое сохранятся.', 'Удалить')) { await api(`/stations/${b.dataset.del}`, { method: 'DELETE' }); render(); }
    });
  });
};

// ---- status -----------------------------------------------------------------------------------
views.status = async () => {
  const [st, hooks, auditRows] = await Promise.all([api('/status'), api('/webhooks'), api('/audit')]);
  const h = st.health;
  const view = $('view');
  view.innerHTML = '';
  view.appendChild(pageHead('Связь с Poster', 'Заказы приходят тремя путями: события с кассы (приложение KDS на терминале), вебхуки Poster и опрос открытых чеков как сверка. Здесь видно, живы ли все три, и журнал всего, что происходило.'));
  const c = card('Соединение', `${h.ok ? '<span class="pill ok">работает</span>' : '<span class="pill bad">проблема</span>'} <button class="light small" id="syncCat">Обновить меню и сотрудников</button>`);
  c.insertAdjacentHTML('beforeend', `<div class="kv">
    <span>События с кассы</span><span>${h.lastPosEventAt ? `${dt(h.lastPosEventAt)} (с запуска сервера: ${h.posEvents ?? 0})` : '<span class="muted">ещё не было. Приложение KDS в кассе шлёт их при каждом изменении заказа; если кассы подключены, перезапустите терминал, чтобы он взял новую версию</span>'}</span>
    <span>Опрос открытых чеков</span><span>${dt(h.lastPollOkAt)} ${h.pollMode === 'backstop' ? '<span class="muted">· редкий, как сверка: события идут</span>' : '<span class="muted">· частый: событий сейчас нет</span>'}</span>
    <span>Полная сверка</span><span>${dt(h.lastFullOkAt)}</span>
    <span>Меню и сотрудники</span><span>${dt(h.lastCatalogAt)}</span>
    <span>Последний вебхук</span><span>${dt(h.lastWebhookAt)} (за сутки: ${st.counts.webhooks_24h}, без подписи: ${st.counts.webhooks_unverified_24h})</span>
    <span>Последняя ошибка</span><span>${h.lastError ? `${esc(h.lastError)} — ${dt(h.lastErrorAt)}` : '—'}</span>
    <span>Товаров в меню</span><span>${st.counts.products}</span>
    <span>Открытых порций</span><span>${st.counts.open_units}</span></div>
    <p class="muted">Вебхуки Poster настраиваются сами при подключении через Poster. Адрес, если нужно указать вручную: <code>${esc(st.webhookUrl)}</code></p>`);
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
  $('modePill').textContent = st.accounting === 'off' ? 'классический' : 'с учётом сотрудников';
  $('modePill').title = 'Режим отметки на экранах, меняется в Настройках';
  // The banner is for what stops orders reaching the screens; everything else is the overview's checklist.
  const msgs = [];
  if (!st.posterConnected) msgs.push('Poster не подключён: заказы не поступают. Войдите через Poster или подключите заведение на главной странице.');
  else if (!st.health.ok) msgs.push(`Нет связи с Poster${st.health.lastError ? `: ${st.health.lastError}` : ''}. Проверьте «Связь с Poster».`);
  if (st.unroutedWorkshops?.length) msgs.push(`Цеха без экрана: ${st.unroutedWorkshops.join(', ')}. Их позиции никуда не попадут — отметьте цеха в «Станциях».`);
  if (st.accounting !== 'off' && Number(st.counts.kds_staff) === 0) msgs.push('Включён учёт по сотрудникам, но никому не дан доступ к экранам: отметьте людей в «Сотрудниках».');
  $('banner').innerHTML = msgs.map(esc).join('<br>');
  // The wizard walks through exactly these points: no nagging while it is open.
  $('banner').classList.toggle('hidden', !msgs.length || tab === 'setup');
  $('banner').classList.toggle('bad', !st.health.ok);
}

async function boot() {
  let st;
  try { await checkBanner(); stationsCache = await api('/stations'); st = await api('/settings'); }
  catch (e) { if (!$('login').classList.contains('hidden')) return; showLogin(); $('loginError').textContent = `Сервер не отвечает: ${e.message}`; return; }
  currency = st.currency ?? null;
  venue.dayStartHour = Number(st.day_start_hour ?? 6);
  venue.timeZone = st.timezone || undefined;
  period.from = period.to = bizToday();
  $('app').classList.remove('hidden');
  if (!bootStatus.setupDone) { setupStep = 0; tab = 'setup'; document.querySelectorAll('#tabs button').forEach((x) => x.classList.remove('active')); }
  render();
  clearInterval(boot.timer);
  boot.timer = setInterval(() => checkBanner().catch(() => {}), 30000);
}
// Inside the Poster admin panel: tell Poster the page is ready, hide "sign out".
if (window.top !== window || new URLSearchParams(location.search).has('in')) {
  document.documentElement.classList.add('in-poster');
  const hideSpinner = () => { try { window.top.postMessage({ hideSpinner: true }, '*'); } catch { /* not framed */ } };
  hideSpinner(); // right away: Poster keeps its overlay up until it hears this
  window.addEventListener('load', hideSpinner);
}
boot();
