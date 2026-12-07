'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dt = (v) => (v ? new Date(v).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
function toast(msg) { $('toast').textContent = msg; $('toast').classList.remove('hidden'); setTimeout(() => $('toast').classList.add('hidden'), 3000); }

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/platform${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { $('login').classList.remove('hidden'); $('app').classList.add('hidden'); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/login', { method: 'POST', body: { password: $('password').value } }); $('login').classList.add('hidden'); load(); }
  catch { $('loginError').textContent = 'Неверный пароль'; }
};

$('platformLogout').onclick = async () => { await api('/logout', { method: 'POST', body: {} }).catch(() => {}); location.reload(); };

$('createForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try { await api('/accounts', { method: 'POST', body }); e.target.reset(); toast('Заведение создано'); load(); } catch (err) { toast(err.message); }
};

const ago = (v) => {
  if (!v) return '—';
  const m = Math.round((Date.now() - new Date(v)) / 60000);
  return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : dt(v);
};
const status = (a) => {
  if (!a.active) return '<span class="pill">отключено</span>';
  if (!a.connected) return '<span class="pill bad">нет токена</span>';
  if (a.health.ok) return '<span class="pill ok">работает</span>';
  return `<span class="pill bad" title="${esc(a.health.lastError ?? '')}">ошибка</span>`;
};
let logFor = 'all';
async function load() {
  const list = await api('/accounts');
  $('app').classList.remove('hidden');
  const active = list.filter((a) => a.active);
  const bad = active.filter((a) => !a.connected || !a.health.ok);
  $('summary').textContent = `Подключено: ${active.length}. С ошибками сейчас: ${bad.length}. Экранов онлайн: ${active.reduce((n, a) => n + a.devices_online, 0)} из ${active.reduce((n, a) => n + a.devices, 0)}.`;
  $('list').innerHTML = `<div class="table-wrap"><table><thead><tr><th>#</th><th>Заведение</th><th>Poster</th><th>Синхронизация</th>
    <th>Последняя ошибка</th><th class="num">Ошибок за сутки</th><th class="num">Экраны онлайн</th><th>Последний заказ</th><th class="num">Порций за сутки</th><th class="num">Вебхуков</th><th class="num">PIN</th><th>Партнёр</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr class="${a.active && (!a.connected || !a.health.ok || a.errors_24h) ? 'warn' : ''}"><td>${a.id}</td><td>${esc(a.name)}</td><td>${esc(a.poster_account ?? '—')}<br><small class="muted">${esc(a.pos_kind)}</small></td>
      <td>${status(a)}<br><small class="muted">опрос: ${ago(a.health.lastPollOkAt)}</small></td>
      <td class="err" title="${esc(a.health.lastError ?? '')}">${a.health.lastError ? `${esc(String(a.health.lastError).slice(0, 60))}<br><small class="muted">${ago(a.health.lastErrorAt)}</small>` : '—'}</td>
      <td class="num">${a.errors_24h || '—'}</td>
      <td class="num">${a.devices_online} / ${a.devices}${a.devices && !a.devices_online ? ' <span class="pill bad">все офлайн</span>' : ''}<br><small class="muted">${ago(a.last_screen_at)}</small></td>
      <td>${ago(a.last_order_at)}${a.open_tickets ? `<br><small class="muted">открыто: ${a.open_tickets}</small>` : ''}</td>
      <td class="num">${a.portions_24h}<br><small class="muted" title="уведомлений «готово» показано на кассах из готовых заказов за сутки">✉ ${a.notices_24h}/${a.ready_tickets_24h}</small></td><td class="num">${a.webhooks_24h}</td><td class="num">${a.staff_with_pin}</td>
      <td>${esc(a.partner_name ?? '—')}${a.feedback_new ? ` <span class="pill bad" title="новых сообщений">✉ ${a.feedback_new}</span>` : ''}<br><button class="ghost small" data-partner="${a.id}" data-current="${a.partner_id ?? ''}">Партнёр</button></td>
      <td><button class="light small" data-check="${a.id}">Проверить</button>
          <button class="light small" data-log="${a.id}" data-name="${esc(a.name)}">Ошибки</button>
          <button class="light small" data-open="${a.id}">Админка</button>
          <button class="light small" data-token="${a.id}">Токен</button>
          <button class="${a.active ? 'danger' : 'light'} small" data-toggle="${a.id}" data-active="${a.active}">${a.active ? 'Отключить' : 'Включить'}</button></td></tr>`).join('')}
    </tbody></table></div><div id="checkOut"></div>`;
  document.querySelectorAll('[data-open]').forEach((b) => { b.onclick = async () => { await api(`/accounts/${b.dataset.open}/impersonate`, { method: 'POST' }); window.open('/admin/', '_blank'); }; });
  document.querySelectorAll('[data-token]').forEach((b) => {
    b.onclick = async () => { const token = prompt('Новый токен API Poster'); if (token) { await api(`/accounts/${b.dataset.token}`, { method: 'PATCH', body: { token } }); load(); } };
  });
  document.querySelectorAll('[data-partner]').forEach((b) => {
    b.onclick = async () => {
      const list = partnersCache.length ? partnersCache : await api('/partners');
      const choice = prompt(`Номер партнёра для этого заведения (пусто — без партнёра):\n${list.map((p) => `${p.id} — ${p.name} (${p.code})`).join('\n')}`, b.dataset.current);
      if (choice === null) return;
      try { await api(`/accounts/${b.dataset.partner}`, { method: 'PATCH', body: { partner_id: choice.trim() === '' ? null : Number(choice) } }); load(); } catch (err) { toast(err.message); }
    };
  });
  document.querySelectorAll('[data-toggle]').forEach((b) => {
    b.onclick = async () => { await api(`/accounts/${b.dataset.toggle}`, { method: 'PATCH', body: { active: b.dataset.active !== 'true' } }); load(); };
  });
  document.querySelectorAll('[data-log]').forEach((b) => { b.onclick = () => { logFor = b.dataset.log; $('logTitle').textContent = `: ${b.dataset.name}`; loadLog(); $('log').scrollIntoView({ behavior: 'smooth' }); }; });
  document.querySelectorAll('[data-check]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Проверяю…';
      try {
        const r = await api(`/accounts/${b.dataset.check}/check`, { method: 'POST' });
        $('checkOut').innerHTML = r.ok
          ? `<p class="ok">✓ Poster отвечает за ${r.ms} мс: товаров ${r.products}, открытых чеков ${r.open_checks}, цеха: ${esc((r.workshops ?? []).join(', ') || '—')}, часовой пояс ${esc(r.timezone ?? '—')}, валюта ${esc(r.currency ?? '—')}</p>`
          : `<p class="error">✗ ${esc(r.error)}</p>`;
      } catch (err) { $('checkOut').innerHTML = `<p class="error">✗ ${esc(err.message)}</p>`; }
      b.disabled = false; b.textContent = 'Проверить';
    };
  });
  loadLog().catch(() => {});
  loadErrors().catch(() => {});
  loadSettings().catch(() => {});
  loadPartners().catch(() => {});
  loadFeedback().catch(() => {});
}
let partnersCache = [];
async function loadPartners() {
  partnersCache = await api('/partners');
  $('partners').innerHTML = partnersCache.length ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>Партнёр</th><th>Код</th><th>Контакт</th><th class="num">Заведений</th><th>Ссылка для подключения клиентов</th><th></th></tr></thead><tbody>
    ${partnersCache.map((p) => `<tr class="${p.active ? '' : 'warn'}"><td>${p.id}</td><td>${esc(p.name)}${p.active ? '' : ' <span class="pill bad">отключён</span>'}</td><td><code>${esc(p.code)}</code></td><td>${esc(p.contact ?? '—')}</td><td class="num">${p.venues}</td>
      <td><code>${esc(p.signup_url)}</code></td>
      <td><button class="light small" data-ppass="${p.id}">Пароль</button> <button class="${p.active ? 'danger' : 'light'} small" data-ptoggle="${p.id}" data-active="${p.active}">${p.active ? 'Отключить' : 'Включить'}</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">Партнёров пока нет.</p>';
  document.querySelectorAll('[data-ppass]').forEach((b) => {
    b.onclick = async () => { const password = prompt('Новый пароль партнёра (от 8 знаков)'); if (!password) return; try { await api(`/partners/${b.dataset.ppass}`, { method: 'PATCH', body: { password } }); toast('Пароль изменён'); } catch (err) { toast(err.message); } };
  });
  document.querySelectorAll('[data-ptoggle]').forEach((b) => {
    b.onclick = async () => { await api(`/partners/${b.dataset.ptoggle}`, { method: 'PATCH', body: { active: b.dataset.active !== 'true' } }); loadPartners(); };
  });
}
$('partnerForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  try { await api('/partners', { method: 'POST', body }); e.target.reset(); toast('Партнёр создан'); loadPartners(); } catch (err) { toast(err.message); }
};
let fbOnlyNew = true;
async function loadFeedback() {
  const rows = await api(`/feedback${fbOnlyNew ? '?status=new' : ''}`);
  $('fbTitle').textContent = fbOnlyNew ? 'новые' : 'все';
  $('feedback').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Когда</th><th>Заведение</th><th>Сообщение</th><th>Состояние на момент отправки</th><th></th></tr></thead><tbody>
    ${rows.map((f) => {
      const sn = f.snapshot ?? {}; const devs = sn.devices ?? [];
      const state = `экраны в сети: ${devs.filter((d) => d.online).length}/${devs.length}; Poster: ${sn.health?.ok ? 'ok' : esc(sn.health?.lastError ?? 'нет связи')}${(sn.errors ?? []).length ? `; ошибки: ${esc(sn.errors.map((e) => e.message).join(' | ').slice(0, 200))}` : ''}${sn.page ? `; раздел: ${esc(sn.page)}` : ''}`;
      return `<tr class="${f.status === 'new' ? 'warn' : ''}"><td>${dt(f.at)}</td><td>${esc(f.account_name)}</td><td>${f.kind === 'idea' ? '💡 ' : ''}${esc(f.message)}${f.contact ? `<br><small class="muted">контакт: ${esc(f.contact)}</small>` : ''}${f.note ? `<br><small class="muted">заметка: ${esc(f.note)}</small>` : ''}</td>
        <td><small class="muted">${state}</small></td>
        <td>${f.status === 'new' ? `<button class="light small" data-fbdone="${f.id}">Сделано</button>` : `<span class="pill ok">сделано</span> <button class="ghost small" data-fbreopen="${f.id}">Вернуть</button>`}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="muted">Сообщений нет.</p>';
  document.querySelectorAll('[data-fbdone]').forEach((b) => {
    b.onclick = async () => { const note = prompt('Что сделали (необязательно)') ?? ''; await api(`/feedback/${b.dataset.fbdone}`, { method: 'PATCH', body: { status: 'done', note } }); loadFeedback(); load(); };
  });
  document.querySelectorAll('[data-fbreopen]').forEach((b) => {
    b.onclick = async () => { await api(`/feedback/${b.dataset.fbreopen}`, { method: 'PATCH', body: { status: 'new' } }); loadFeedback(); };
  });
}
$('fbNew').onclick = () => { fbOnlyNew = true; loadFeedback(); };
$('fbAll').onclick = () => { fbOnlyNew = false; loadFeedback(); };
// The error journal: one row per kind of error, open ones first.
let errAll = false;
const SRC = { server: 'сервер', sync: 'связь с Poster', screen: 'экран', admin: 'админка', platform: 'платформа', partner: 'кабинет партнёра', pickup: 'ТВ выдачи', pos: 'касса', site: 'сайт', downloads: 'загрузки' };
async function loadErrors() {
  const rows = await api(`/errors${errAll ? '?resolved=1' : ''}`);
  const open = rows.filter((r) => !r.resolved_at).length;
  $('errTitle').textContent = errAll ? `все · открытых ${open}` : `открытых ${open}`;
  $('errors').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Последний раз</th><th>Сколько</th><th>Где</th><th>Заведение</th><th>Ошибка</th><th></th></tr></thead><tbody>
    ${rows.map((r) => {
      const c = r.context ?? {};
      const where = [c.page || c.path, c.where, c.device ? `экран «${c.device}»` : null, c.version ? `версия ${c.version}` : null].filter(Boolean).map(esc).join(' · ');
      return `<tr class="${r.resolved_at ? '' : 'warn'}"><td>${dt(r.last_at)}<br><small class="muted">с ${dt(r.first_at)}</small></td><td><b>${r.count}</b></td>
        <td>${esc(SRC[r.source] ?? r.source)}</td><td>${esc(r.venue ?? '—')}</td>
        <td class="err" style="white-space:normal;word-break:break-word;max-width:560px">${esc(r.message)}${where ? `<br><small class="muted">${where}</small>` : ''}${r.stack || c.agent ? `<details><summary class="muted">подробно</summary><pre style="white-space:pre-wrap;font-size:11px">${esc([r.stack, c.agent].filter(Boolean).join('\n\n'))}</pre></details>` : ''}</td>
        <td>${r.resolved_at ? '<span class="pill ok">решено</span>' : `<button class="light small" data-errok="${r.id}">Решено</button>`}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="muted">Ошибок нет.</p>';
  document.querySelectorAll('[data-errok]').forEach((b) => { b.onclick = async () => { await api(`/errors/${b.dataset.errok}/resolve`, { method: 'POST' }); loadErrors(); }; });
}
$('tgBot').onsubmit = async (e) => {
  e.preventDefault();
  try {
    await api('/settings', { method: 'PUT', body: { telegram_bot_token: $('tgToken').value } });
    $('tgToken').value = ''; toast('Бот подключён. Теперь нажмите «Подключить Telegram».'); loadSettings();
  } catch (err) { toast(err.message); }
};
$('errOpen').onclick = () => { errAll = false; loadErrors(); };
$('errAll').onclick = () => { errAll = true; loadErrors(); };
$('tgLink').onclick = async () => {
  try {
    const r = await api('/telegram/code', { method: 'POST' });
    $('tgCode').innerHTML = `<p>Откройте ${r.bot ? `бота <a href="https://t.me/${esc(r.bot)}" target="_blank" rel="noopener">@${esc(r.bot)}</a>` : 'бота KDS'} в Telegram и отправьте ему код <b style="font-size:20px;letter-spacing:2px">${esc(r.code)}</b>. Код действует 15 минут. Можно добавить бота в группу и отправить код там.</p>`;
  } catch (err) { toast(err.message); }
};

async function loadLog() {
  const rows = await api(`/accounts/${logFor}/log`);
  $('log').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Когда</th><th>Заведение</th><th>Где</th><th>Что</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="${r.level === 'error' ? 'warn' : ''}"><td>${dt(r.at)}</td><td>${esc(r.account_name)}</td><td>${esc(r.source)}</td><td class="err">${esc(r.message)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Ошибок нет.</p>';
}
async function loadSettings() {
  const st = await api('/settings');
  $('appId').value = st.poster_app_id || '';
  $('appSecret').placeholder = st.poster_app_secret_set ? 'Application Secret (сохранён; введите, чтобы заменить)' : 'Application Secret';
  $('oauthState').innerHTML = st.oauth_enabled ? '<span class="pill ok">подключение через Poster включено</span>' : '<span class="pill bad">ключи не заданы</span>';
  $('posAppState').textContent = st.pos_app_uploaded_at ? `Последняя загрузка: ${dt(st.pos_app_uploaded_at)}.` : 'Ещё не загружалось.';
  $('tgState').innerHTML = st.telegram_linked ? '<span class="pill ok">Telegram платформы подключён</span>' : st.telegram_bot ? '<span class="pill bad">Telegram платформы не подключён</span>' : '<span class="pill bad">бот не настроен</span>';
  $('tgLink').textContent = st.telegram_linked ? 'Подключить другой чат' : 'Подключить Telegram';
  $('tgLink').classList.toggle('hidden', !st.telegram_bot);
  $('tgBot').classList.toggle('hidden', !!st.telegram_bot);
  const names = { redirect: 'oAuth → redirect_url', connect: 'Страница подключения', manage: 'Manage-платформа', webhook: 'URL для вебхуков' };
  $('urls').innerHTML = Object.entries(st.urls).map(([k, u]) => `<tr><td class="muted">${names[k]}</td><td><code>${esc(u)}</code></td></tr>`).join('');
}
$('settingsForm').onsubmit = async (e) => {
  e.preventDefault();
  const body = { poster_app_id: $('appId').value };
  if ($('appSecret').value) body.poster_app_secret = $('appSecret').value;
  try { await api('/settings', { method: 'PUT', body }); $('appSecret').value = ''; toast('Сохранено'); loadSettings(); } catch (err) { toast(err.message); }
};
$('posUpload').onclick = async () => {
  const b = $('posUpload'); b.disabled = true; b.textContent = 'Загружаю…';
  try { const r = await api('/pos-app/upload', { method: 'POST' }); toast(`Загружено в Poster (${r.bytes} байт)`); loadSettings(); }
  catch (err) { toast(err.message); }
  b.disabled = false; b.textContent = 'Выложить приложение в кассу';
};
$('logAll').onclick = () => { logFor = 'all'; $('logTitle').textContent = 'по всем заведениям'; loadLog(); };
load().catch(() => {});
setInterval(() => load().catch(() => {}), 30000);
