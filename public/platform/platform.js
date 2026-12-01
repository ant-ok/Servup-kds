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
    <th>Последняя ошибка</th><th class="num">Ошибок за сутки</th><th class="num">Экраны онлайн</th><th>Последний заказ</th><th class="num">Порций за сутки</th><th class="num">Вебхуков</th><th class="num">PIN</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr class="${a.active && (!a.connected || !a.health.ok || a.errors_24h) ? 'warn' : ''}"><td>${a.id}</td><td>${esc(a.name)}</td><td>${esc(a.poster_account ?? '—')}<br><small class="muted">${esc(a.pos_kind)}</small></td>
      <td>${status(a)}<br><small class="muted">опрос: ${ago(a.health.lastPollOkAt)}</small></td>
      <td class="err" title="${esc(a.health.lastError ?? '')}">${a.health.lastError ? `${esc(String(a.health.lastError).slice(0, 60))}<br><small class="muted">${ago(a.health.lastErrorAt)}</small>` : '—'}</td>
      <td class="num">${a.errors_24h || '—'}</td>
      <td class="num">${a.devices_online} / ${a.devices}${a.devices && !a.devices_online ? ' <span class="pill bad">все офлайн</span>' : ''}<br><small class="muted">${ago(a.last_screen_at)}</small></td>
      <td>${ago(a.last_order_at)}${a.open_tickets ? `<br><small class="muted">открыто: ${a.open_tickets}</small>` : ''}</td>
      <td class="num">${a.portions_24h}</td><td class="num">${a.webhooks_24h}</td><td class="num">${a.staff_with_pin}</td>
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
  loadSettings().catch(() => {});
}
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
