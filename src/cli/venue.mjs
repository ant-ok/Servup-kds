// Server tasks run by scripts/remote.sh inside the app container. They go through
// the app's own HTTP routes with a short session, so every check and the audit
// trail are exactly those of the admin panel and the platform page.
//   node src/cli/venue.mjs config <poster_account>   JSON on stdin: { "settings": {...}, "stations": { "<name or id>": { "display": {...} } } }
//   node src/cli/venue.mjs show <poster_account>      current settings and stations
//   node src/cli/venue.mjs pos-upload                 put the register app into Poster
//   node src/cli/venue.mjs poster-secret              new Poster Application Secret on stdin (never printed)
//   node src/cli/venue.mjs pins                       who has a PIN that is not four digits (names only, never a PIN)
import { config } from '../config.js';
import { pool, query, audit } from '../db.js';
import { adminSession, signSession, platformSalt, pinLookup } from '../auth.js';

const base = `http://127.0.0.1:${config.port}`;
const readStdin = async () => { let s = ''; for await (const ch of process.stdin) s += ch; return s; };

async function call(cookie, method, path, body) {
  const r = await fetch(base + path, {
    method, headers: { cookie, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${data.error ?? ''}`);
  return data;
}
async function venue(posterAccount) {
  const acc = (await query('SELECT id, name FROM accounts WHERE poster_account = $1', [posterAccount])).rows[0];
  if (!acc) throw new Error(`нет заведения ${posterAccount}`);
  return { ...acc, cookie: `kds_admin=${encodeURIComponent(await adminSession(acc.id))}` };
}

async function main() {
  const [task, arg] = process.argv.slice(2);
  if (task === 'pos-upload') {
    const cookie = `kds_platform=${encodeURIComponent(signSession('platform', 'owner', platformSalt()))}`;
    console.log(await call(cookie, 'POST', '/api/platform/pos-app/upload', {}));
    return;
  }
  if (task === 'poster-secret') {
    const secret = (await readStdin()).trim();
    if (!/^\S{8,200}$/.test(secret)) throw new Error('секрет пустой или с пробелами: скопируйте Application Secret из dev.joinposter.com целиком');
    const cookie = `kds_platform=${encodeURIComponent(signSession('platform', 'owner', platformSalt()))}`;
    await call(cookie, 'PUT', '/api/platform/settings', { poster_app_secret: secret });
    console.log(`✓ Новый Application Secret сохранён (${secret.length} знаков). Секрет в GitHub теперь можно удалить.`);
    return;
  }
  if (task === 'pins') {
    // PINs are stored as keyed hashes; a four-digit one is found among the 10 000 candidates.
    const { rows } = await query(`SELECT a.poster_account, e.account_id, e.name, e.pin_lookup FROM employees e JOIN accounts a ON a.id = e.account_id
      WHERE e.active AND e.pin_lookup IS NOT NULL ORDER BY a.poster_account, e.name`);
    const four = new Map();
    const fourOf = (acc) => {
      if (!four.has(acc)) { const set = new Set(); for (let i = 0; i < 10000; i++) set.add(pinLookup(acc, String(i).padStart(4, '0'))); four.set(acc, set); }
      return four.get(acc);
    };
    const longer = rows.filter((r) => !fourOf(r.account_id).has(r.pin_lookup));
    console.log(`PIN у ${rows.length} сотрудников, не из 4 цифр: ${longer.length}`);
    for (const r of longer) console.log(`  ${r.poster_account}: ${r.name}`);
    return;
  }
  if (!['config', 'show'].includes(task) || !arg) throw new Error('usage: config|show <poster_account> | pos-upload | poster-secret | pins');
  const v = await venue(arg);
  if (task === 'config') {
    const input = JSON.parse(await readStdin());
    const stations = await call(v.cookie, 'GET', '/api/admin/stations');
    // check every station name first: nothing is written when one is wrong
    const plan = Object.entries(input.stations ?? {}).map(([key, patch]) => {
      const st = stations.find((s) => String(s.id) === key || s.name === key);
      if (!st) throw new Error(`нет станции «${key}» (есть: ${stations.map((s) => s.name).join(', ')})`);
      return [st, patch];
    });
    if (input.settings) await call(v.cookie, 'PUT', '/api/admin/settings', input.settings);
    for (const [st, patch] of plan) await call(v.cookie, 'PATCH', `/api/admin/stations/${st.id}`, patch);
    await audit(pool, { accountId: v.id, actor: 'ops', action: 'venue_config', details: input });
    console.log(`✓ ${v.name}: настройки применены`);
  }
  const s = await call(v.cookie, 'GET', '/api/admin/settings');
  const keys = ['release_mode', 'poster_shift', 'shift_positions', 'own_sale_pay', 'hide_modifiers'];
  console.log(JSON.stringify(Object.fromEntries(keys.map((k) => [k, s[k]])), null, 1));
  for (const st of await call(v.cookie, 'GET', '/api/admin/stations')) {
    console.log(`станция ${st.id} «${st.name}»: ${JSON.stringify({ taken_view: st.display.taken_view, own_first: st.display.own_first, offer_same: st.display.offer_same })}`);
  }
}
main().then(() => pool.end(), (e) => { console.error(`ошибка: ${e.message}`); pool.end(); process.exit(2); });
