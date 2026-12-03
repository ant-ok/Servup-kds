import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { query } from './db.js';

const scrypt = promisify(crypto.scrypt);

export const hmac = (v) => crypto.createHmac('sha256', config.appSecret).update(v).digest('hex');
// PINs are unique per venue, so the same "1111" can exist in two restaurants.
export const pinLookup = (accountId, pin) => hmac(`pin:${accountId}:${pin}`);
export const newToken = () => crypto.randomBytes(32).toString('base64url');

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${(await scrypt(password, salt, 32)).toString('hex')}`;
}
export async function verifyPassword(password, stored) {
  if (!stored || !password) return false;
  const [salt, hash] = stored.split(':');
  return safeEqual((await scrypt(password, salt, 32)).toString('hex'), hash);
}

// --- signed cookies: venue admin and platform owner -------------------------
const COOKIE = { admin: 'kds_admin', platform: 'kds_platform', partner: 'kds_partner' };
const TTL = 12 * 3600e3;

// The signature also covers a per-subject "salt" (the venue's password hash,
// the platform password): changing the password signs everyone out.
export const signSession = (kind, subject, salt = '') => {
  const exp = Date.now() + TTL;
  return `${subject}.${exp}.${hmac(`${kind}.${subject}.${exp}.${salt}`)}`;
};
function parseSession(req, kind) {
  const m = (req.headers.cookie ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE[kind]}=([^;]+)`));
  let raw = '';
  try { raw = m ? decodeURIComponent(m[1]) : ''; } catch { raw = ''; }
  const [subject, exp, sig] = raw.split('.');
  return subject && Number(exp) > Date.now() && sig ? { subject, exp, sig } : null;
}
const sessionValid = (s, kind, salt) => !!s && safeEqual(s.sig, hmac(`${kind}.${s.subject}.${s.exp}.${salt}`));
export const adminSalt = (acc) => hmac(`admin-salt.${acc?.admin_password ?? ''}`).slice(0, 16);
export const platformSalt = () => hmac(`platform-salt.${config.platformPassword}`).slice(0, 16);
// A signed admin session for a venue, bound to its current password.
export async function adminSession(accountId) {
  const acc = (await query('SELECT admin_password FROM accounts WHERE id = $1', [accountId])).rows[0];
  return signSession('admin', accountId, adminSalt(acc));
}
// Over HTTPS the cookie is SameSite=None so the admin panel also works when
// Poster shows it inside its own admin (an iframe). Browsers only accept None
// together with Secure, so plain-HTTP local installs keep Lax.
export const cookieAttrs = (publicUrl = config.publicUrl) =>
  (publicUrl.startsWith('https') ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax');

export function setSessionCookie(res, kind, value, maxAgeSec = TTL / 1000) {
  res.append('Set-Cookie', `${COOKIE[kind]}=${value}; HttpOnly; ${cookieAttrs()}; Path=/; Max-Age=${maxAgeSec}`);
}

// The venue of a signed-in admin, or null: for middleware and for the error journal.
export async function adminAccountOf(req) {
  const s = parseSession(req, 'admin');
  if (!s || !/^\d{1,15}$/.test(s.subject)) return null;
  const acc = (await query('SELECT id, name, poster_account, active, admin_password FROM accounts WHERE id = $1', [Number(s.subject)])).rows[0];
  return acc?.active && sessionValid(s, 'admin', adminSalt(acc)) ? { id: acc.id, name: acc.name, poster_account: acc.poster_account, active: acc.active } : null;
}

export async function requireAdmin(req, res, next) {
  const acc = await adminAccountOf(req);
  if (acc) { req.account = acc; return next(); }
  res.status(401).json({ error: 'Требуется вход администратора' });
}

export function requirePlatform(req, res, next) {
  const s = parseSession(req, 'platform');
  if (s?.subject === 'owner' && sessionValid(s, 'platform', platformSalt())) return next();
  res.status(401).json({ error: 'Требуется вход владельца платформы' });
}
export const platformLogin = (password) =>
  (safeEqual(hmac(password ?? ''), hmac(config.platformPassword)) ? signSession('platform', 'owner', platformSalt()) : null);

// --- dealers (partners): sign in with their code and password, see only their venues ---
export const partnerSalt = (p) => hmac(`partner-salt.${p?.password ?? ''}`).slice(0, 16);
export const PARTNER_CODE = /^[a-z0-9][a-z0-9-]{1,23}$/;
export async function partnerLogin(code, password) {
  const c = String(code ?? '').trim().toLowerCase();
  if (!PARTNER_CODE.test(c)) return null;
  const p = (await query('SELECT id, password, active FROM partners WHERE code = $1', [c])).rows[0];
  if (!p?.active || !(await verifyPassword(password, p.password))) return null;
  return signSession('partner', p.id, partnerSalt(p));
}
export async function requirePartner(req, res, next) {
  const s = parseSession(req, 'partner');
  if (s && /^\d{1,9}$/.test(s.subject)) {
    const p = (await query('SELECT id, name, code, password, active FROM partners WHERE id = $1', [Number(s.subject)])).rows[0];
    if (p?.active && sessionValid(s, 'partner', partnerSalt(p))) { req.partner = { id: p.id, name: p.name, code: p.code }; return next(); }
  }
  res.status(401).json({ error: 'Требуется вход партнёра' });
}

// --- KDS devices: a token issued from the admin panel; it also names the venue ----
export async function deviceByToken(token, agent = null) {
  if (!token) return null;
  const { rows } = await query(
    `UPDATE devices d SET last_seen_at = now(), agent = COALESCE($2, d.agent) FROM accounts a
     WHERE d.token_hash = $1 AND d.active AND a.id = d.account_id AND a.active
     RETURNING d.id, d.name, d.account_id, d.station_id, d.kind, d.spot_id`, [hmac(token), agent ? String(agent).slice(0, 300) : null]);
  return rows[0] ?? null;
}

export async function requireDevice(req, res, next) {
  const device = await deviceByToken(req.get('x-device-token'), req.get('user-agent'));
  if (device) { req.device = device; return next(); }
  res.status(401).json({ error: 'Устройство не подключено', code: 'device' });
}

// --- failure counters: a bounded map per purpose; old keys are dropped first,
// never the whole map (that would reopen every budget at once).
function counter(maxKeys = 20000) {
  const m = new Map();
  const recent = (key, windowMs) => (m.get(key) ?? []).filter((t) => Date.now() - t < windowMs);
  return {
    recent,
    hit(key, windowMs) {
      const list = [...recent(key, windowMs), Date.now()];
      m.delete(key); // re-insert at the end: Map keeps insertion order, oldest keys go first
      m.set(key, list);
      while (m.size > maxKeys) m.delete(m.keys().next().value);
    },
  };
}

// --- PIN brute-force guard: 5 wrong PINs per device per minute, 20 per hour ----
const pinC = counter();
export const pinAttemptAllowed = (deviceId) => pinC.recent(deviceId, 60e3).length < 5 && pinC.recent(deviceId, 3600e3).length < 20;
export const pinFailed = (deviceId) => pinC.hit(deviceId, 3600e3);

// --- password guessing on admin and platform sign-in, per 15 minutes: 10 misses per
// venue+address (or the platform), 100 per IP address (a whole venue can sit behind one router).
const loginC = counter();
const limitOf = (key) => (key.startsWith('ip:') ? 100 : 10);
export const loginAllowed = (...keys) => keys.every((k) => loginC.recent(k, 15 * 60e3).length < limitOf(k));
export function loginFailed(...keys) { for (const k of keys) loginC.hit(k, 15 * 60e3); }

// --- the Poster manage sign-in relays each request to Poster: 30 per IP per 15 min ----
const manageC = counter();
export const manageAllowed = (ip) => manageC.recent(ip, 15 * 60e3).length < 30;
export const manageHit = (ip) => manageC.hit(ip, 15 * 60e3);

// --- OAuth state: signed and short-lived, protects the Poster callback -------
// Carries a small payload (the chosen preset) through Poster's redirect.
export const oauthState = (payload = '') => {
  const exp = Date.now() + 10 * 60e3;
  return `${payload}.${exp}.${hmac(`oauth.${payload}.${exp}`)}`;
};
export const checkOauthState = (state) => {
  const [payload, exp, sig] = String(state ?? '').split('.');
  return Number(exp) > Date.now() && safeEqual(sig, hmac(`oauth.${payload}.${exp}`)) ? payload : null;
};

// --- one-time pairing codes for screens and Poster registers ---------------
export const newPairCode = () => String(crypto.randomInt(100000, 1000000));

// 10 misses per address per 10 minutes, and a global brake: the code space is a
// million, so a distributed guess shows up as hundreds of misses an hour.
const pairC = counter();
export const pairAttemptAllowed = (ip) => pairC.recent(ip, 10 * 60e3).length < 10 && pairC.recent('*', 60 * 60e3).length < 300;
export const pairFailed = (ip) => { pairC.hit(ip, 10 * 60e3); pairC.hit('*', 60 * 60e3); };
export const pairFailuresLastHour = () => pairC.recent('*', 60 * 60e3).length;
