'use strict';
// Dealer cabinet: the platform page cut down to one partner's venues.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dt = (v) => (v ? new Date(v).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
function toast(msg) { $('toast').textContent = msg; $('toast').classList.remove('hidden'); setTimeout(() => $('toast').classList.add('hidden'), 3000); }

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api/partner${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { $('login').classList.remove('hidden'); $('app').classList.add('hidden'); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await api('/login', { method: 'POST', body: { code: $('code').value, password: $('password').value } }); $('login').classList.add('hidden'); load(); }
  catch (err) { $('loginError').textContent = err.message || 'Неверный код или пароль'; }
};
$('partnerLogout').onclick = async () => { await api('/logout', { method: 'POST', body: {} }).catch(() => {}); location.reload(); };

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
  const me = await api('/me');
  $('app').classList.remove('hidden');
  $('title').textContent = `Кабинет партнёра: ${me.name}`;
  $('signup').textContent = me.signup_url;
  $('copySignup').onclick = () => navigator.clipboard?.writeText(me.signup_url).then(() => toast('Скопировано'));
  const list = await api('/accounts');
  const active = list.filter((a) => a.active);
  const bad = active.filter((a) => !a.connected || !a.health.ok);
  $('summary').textContent = list.length
    ? `Заведений: ${list.length}. С ошибками сейчас: ${bad.length}. Экранов онлайн: ${active.reduce((n, a) => n + a.devices_online, 0)} из ${active.reduce((n, a) => n + a.devices, 0)}.`
    : 'Заведений пока нет: отправьте клиенту ссылку выше.';
  $('list').innerHTML = list.length ? `<div class="table-wrap"><table><thead><tr><th>Заведение</th><th>Poster</th><th>Связь</th><th>Последняя ошибка</th><th class="num">Экраны онлайн</th><th>Последний заказ</th><th class="num">Порций за сутки</th><th></th></tr></thead><tbody>
    ${list.map((a) => `<tr class="${a.active && (!a.connected || !a.health.ok || a.errors_24h) ? 'warn' : ''}"><td>${esc(a.name)}${a.feedback_new ? ` <span class="pill bad">✉ ${a.feedback_new}</span>` : ''}</td><td>${esc(a.poster_account ?? '—')}</td>
      <td>${status(a)}<br><small class="muted">опрос: ${ago(a.health.lastPollOkAt)}</small></td>
      <td class="err" title="${esc(a.health.lastError ?? '')}">${a.health.lastError ? `${esc(String(a.health.lastError).slice(0, 60))}<br><small class="muted">${ago(a.health.lastErrorAt)}</small>` : '—'}</td>
      <td class="num">${a.devices_online} / ${a.devices}${a.devices && !a.devices_online ? ' <span class="pill bad">все офлайн</span>' : ''}<br><small class="muted">${ago(a.last_screen_at)}</small></td>
      <td>${ago(a.last_order_at)}${a.open_tickets ? `<br><small class="muted">открыто: ${a.open_tickets}</small>` : ''}</td>
      <td class="num">${a.portions_24h}</td>
      <td><button class="light small" data-check="${a.id}">Проверить</button>
          <button class="light small" data-log="${a.id}" data-name="${esc(a.name)}">Ошибки</button>
          <button class="light small" data-open="${a.id}">Админка</button></td></tr>`).join('')}
    </tbody></table></div>` : '';
  document.querySelectorAll('[data-open]').forEach((b) => { b.onclick = async () => { await api(`/accounts/${b.dataset.open}/impersonate`, { method: 'POST' }); window.open('/admin/', '_blank'); }; });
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
  loadFeedback().catch(() => {});
}
async function loadLog() {
  const rows = await api(`/accounts/${logFor}/log`);
  $('log').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Когда</th><th>Заведение</th><th>Где</th><th>Что</th></tr></thead><tbody>
    ${rows.map((r) => `<tr class="${r.level === 'error' ? 'warn' : ''}"><td>${dt(r.at)}</td><td>${esc(r.account_name)}</td><td>${esc(r.source)}</td><td class="err">${esc(r.message)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Ошибок нет.</p>';
}
async function loadFeedback() {
  const rows = await api('/feedback');
  $('feedback').innerHTML = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Когда</th><th>Заведение</th><th>Сообщение</th><th>Статус</th></tr></thead><tbody>
    ${rows.map((f) => `<tr class="${f.status === 'new' ? 'warn' : ''}"><td>${dt(f.at)}</td><td>${esc(f.account_name)}</td><td>${f.kind === 'idea' ? '💡 ' : ''}${esc(f.message)}${f.contact ? `<br><small class="muted">контакт: ${esc(f.contact)}</small>` : ''}</td><td>${f.status === 'new' ? 'новое' : `сделано${f.note ? `: ${esc(f.note)}` : ''}`}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Сообщений нет.</p>';
}
$('logAll').onclick = () => { logFor = 'all'; $('logTitle').textContent = 'по всем вашим заведениям'; loadLog(); };
load().catch(() => { $('login').classList.remove('hidden'); });
setInterval(() => { if (!$('app').classList.contains('hidden')) load().catch(() => {}); }, 30000);
