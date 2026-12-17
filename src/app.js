import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { pool, query, tx, audit, getSettings } from './db.js';
import {
  requireAdmin, requireDevice, requirePlatform, requirePartner, partnerLogin, PARTNER_CODE, signSession, setSessionCookie, platformLogin, verifyPassword,
  hashPassword, pinAttemptAllowed, pinFailed, pinLookup, newToken, hmac, oauthState, checkOauthState,
  newPairCode, pairAttemptAllowed, pairFailed, loginAllowed, loginFailed, adminSession, manageAllowed, manageHit, pairFailuresLastHour,
  adminAccountOf, deviceByToken,
} from './auth.js';
import { recordError, listErrors, resolveError } from './errors.js';
import { orderStatus, findCheck } from './pos.js';
import { POS_KINDS, keyToStore } from './pos/index.js';
import { posterPresence, closeRegisterShift, shiftStaff, endPosterShift, setSessionPosition, applyAction, serveTicket, startSession, endSession, dismissTicket, getBoard, getDoneList, getPickupBoard, aggregatorRules, ActionError, startPosSession, startDeviceSession, fireCourse, setRush, readyEvents, transferUnit } from './units.js';
import { REPORTS, toCsv } from './reports.js';
import { getSummary, getRecipe, suggestNorms } from './kitchen.js';
import { createLinkCode } from './alerts.js';
import { createAccount, DEFAULT_SETTINGS, STATION_DISPLAY, cleanStationDisplay, PRESETS } from './accounts.js';
import QRCode from 'qrcode';
import { stationResolver } from './sync/reconcile.js';
import { venueTimeZone, venueCurrency, logEvent } from './sync/engine.js';
import { savePlatformSettings, describePlatformSettings, newPlatformTelegramCode } from './platformSettings.js';
import { uploadBundle } from '../pos-app/upload.mjs';
import { verifyWebhook, classifyWebhook, webhookData } from './poster/webhook.js';
import { exchangeOAuthCode, exchangeManageCode } from './poster/client.js';
import { sendKitchenMessage, clearStopItem, stopList, kitchenFeed } from './messages.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Version of the screen code: a hash of the files the screen loads. Screens
// compare it on every board refresh and reload themselves after a deploy.
const CLIENT_VERSION = (() => {
  const h = crypto.createHash('sha1');
  for (const f of ['kds/index.html', 'kds/kds.js', 'kds/kds.css', 'sw.js', 'err.js']) {
    try { h.update(fs.readFileSync(path.join(publicDir, f))); } catch { /* missing in tests */ }
  }
  return h.digest('hex').slice(0, 12);
})();

export function createApp({ engines, notify, exchangeCode = exchangeOAuthCode, exchangeManage = exchangeManageCode, telegram = null, pingDevice = async () => false, notifyStaff = () => {} }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback, uniquelocal'); // behind Caddy: real client IPs for rate limits
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Pages may be shown inside Poster (admin panel, register app), nowhere else.
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${config.frameAncestors}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // Served over TLS (the proxy terminates it): browsers must not fall back to http.
    if (config.publicUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    next();
  });

  // The register app runs on Poster's origin and calls us with a device token
  // (never cookies), so any origin may call these routes.
  const cors = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-device-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
    // Private Network Access preflight: lets a register reach a KDS on the venue's LAN
    // in browsers that ask the server (newer ones ask the user instead).
    if (req.get('access-control-request-private-network')) res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  };
  app.use(['/api/kds', '/api/pos', '/api/pair', '/health', '/api/client-errors'], cors);

  // Errors from the browser: every page (screens, admin, platform, register app)
  // posts what broke. The venue is known from the screen's token or the admin
  // cookie; anyone else is still recorded, without a venue. 30 a minute per address.
  const clientErrHits = new Map();
  app.post('/api/client-errors', async (req, res) => {
    res.status(204).end();
    const ip = req.ip ?? '';
    const now = Date.now();
    const hits = (clientErrHits.get(ip) ?? []).filter((t) => now - t < 60000);
    if (hits.length >= 30) return;
    hits.push(now); clientErrHits.set(ip, hits);
    if (clientErrHits.size > 5000) clientErrHits.clear();
    const b = req.body ?? {};
    const token = req.get('x-device-token') || (typeof b.token === 'string' ? b.token : null);
    const device = token ? await deviceByToken(token).catch(() => null) : null;
    const admin = device ? null : await adminAccountOf(req).catch(() => null);
    const str = (v, n) => (v == null ? null : String(v).slice(0, n));
    await recordError({
      source: str(b.source, 20), accountId: device?.account_id ?? admin?.id ?? null,
      message: str(b.message, 1000), stack: str(b.stack, 4000),
      context: { page: str(b.page, 200), where: str(b.where, 200), device: device?.name ?? null, version: str(b.version, 40), agent: str(req.get('user-agent'), 200) },
    });
  });
  // Cookie-authenticated areas: a write must be a JSON request. Browsers let
  // another site send forms and text/plain, never application/json, without CORS.
  app.use(['/api/admin', '/api/platform'], (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || /^application\/json\b/i.test(req.get('content-type') ?? '')) return next();
    res.status(415).json({ error: 'Ожидается JSON' });
  });

  app.use(express.static(publicDir, { extensions: ['html'] }));
  // For an external uptime monitor: 200 while the DB answers, 503 otherwise.
  // The latest published tablet/PC apps (GitHub release tagged apps-v*), for /downloads/.
  // Cached for 10 minutes so a page open on every tablet never hits GitHub hard.
  let appsCache = { at: 0, data: null };
  app.get('/api/apps/latest', async (req, res) => {
    if (Date.now() - appsCache.at < 600e3 && appsCache.data) return res.json(appsCache.data);
    try {
      const r = await fetch(`https://api.github.com/repos/${config.appsRepo}/releases?per_page=10`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'servup-kds' }, signal: AbortSignal.timeout(8000) });
      const list = await r.json();
      if (!Array.isArray(list)) throw new Error(list?.message ?? `HTTP ${r.status}`);
      const rel = list.find((x) => /^apps-v/.test(x.tag_name) && !x.draft);
      if (!rel) { appsCache = { at: Date.now() - 540e3, data: { ok: false, error: 'Сборка ещё не опубликована' } }; return res.json(appsCache.data); }
      const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/github\.com\//.test(u) ? u : null);
      const asset = (re) => safeUrl(rel.assets.find((a) => re.test(a.name))?.browser_download_url);
      const version = rel.tag_name.replace(/^apps-v/, '');
      if (!/^[\w.+-]{1,40}$/.test(version)) throw new Error('странный тег релиза');
      appsCache = { at: Date.now(), data: { ok: true, version, published_at: rel.published_at,
        apk: asset(/\.apk$/i), setup: asset(/Setup.*\.exe$/i), portable: asset(/Portable.*\.exe$/i), page: safeUrl(rel.html_url) } };
      res.json(appsCache.data);
    } catch (err) {
      appsCache = { at: Date.now() - 540e3, data: { ok: false, error: `GitHub не ответил: ${err.message}` } }; // retried after a minute
      res.json(appsCache.data);
    }
  });

  // Venue counts only for the server itself (doctor.sh, the proxy host): the public answer is just "ok".
  const isLocal = (ip) => /^(::1|::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(String(ip ?? '')) || ip === '::1';
  app.get('/health', async (req, res) => {
    try {
      await query('SELECT 1');
      if (!isLocal(req.ip)) return res.json({ ok: true, version: CLIENT_VERSION });
      const venues = [...engines.engines.values()];
      res.json({ ok: true, version: CLIENT_VERSION, venues: venues.length, venuesSyncing: venues.filter((e) => e.getHealth().ok).length });
    } catch (err) {
      res.status(503).json({ ok: false, error: 'database unavailable' });
    }
  });

  // ---- Poster webhooks: one URL for every venue, routed by `account` -------
  app.post('/webhooks/poster', async (req, res) => {
    const body = req.body ?? {};
    const verified = verifyWebhook(body);
    const strict = config.poster.webhookStrict || (!!config.poster.appSecret && process.env.POSTER_WEBHOOK_STRICT !== 'false');
    const acc = body.account || body.account_number
      ? (await query(
        `SELECT id FROM accounts WHERE active AND (poster_account = $1 OR poster_account_number = $2)
         ORDER BY (poster_account = $1) DESC LIMIT 1`,
        [String(body.account ?? ''), String(body.account_number ?? '')])).rows[0]
      : null;
    // An application webhook carries the venue's new token: the log keeps the structure, never the secret.
    const dataObj = webhookData(body);
    const logged = { ...body, data: { ...dataObj, ...(dataObj.access_token !== undefined ? { access_token: '[скрыто]' } : {}) } };
    const compact = JSON.stringify(logged).length > 4000 ? { object: body.object, action: body.action, object_id: body.object_id, truncated: true } : logged;
    // Unknown venues are counted, not stored: anyone may post here.
    if (acc) await query('INSERT INTO webhook_log (account_id, payload, verified, error) VALUES ($1, $2, $3, $4)', [acc.id, compact, verified, null]).catch(() => {});
    else if (verified) await query('INSERT INTO webhook_log (account_id, payload, verified, error) VALUES (NULL, $1, true, $2)', [{ object: body.object, action: body.action }, 'unknown account']).catch(() => {});
    // Answer immediately; the payload is only a hint, data is always re-fetched from the API.
    res.json({ ok: true });
    const what = classifyWebhook(body);
    // A new token or an uninstall changes access, so it is accepted only signed.
    if (acc && what.kind === 'application' && verified) {
      const data = webhookData(body);
      if (what.action === 'removed') {
        await query('UPDATE accounts SET poster_token = NULL, updated_at = now() WHERE id = $1', [acc.id]);
        await audit(pool, { accountId: acc.id, actor: 'poster', action: 'application_removed' });
      } else if (data.access_token) {
        await query('UPDATE accounts SET poster_token = $2, updated_at = now() WHERE id = $1', [acc.id, data.access_token]);
        await audit(pool, { accountId: acc.id, actor: 'poster', action: 'token_updated' });
      }
      await engines.restart(acc.id);
      return;
    }
    const engine = acc && engines.get(acc.id);
    if (!engine || (!verified && strict)) return;
    engine.health.lastWebhookAt = new Date().toISOString();
    engine.notePush('webhook');
    if (what.kind === 'transaction' && what.id) engine.enqueue(what.id);
    if (what.kind === 'catalog') engine.syncCatalog().catch((err) => engine.fail('catalog', err));
  });

  // ---- Venue self-onboarding through Poster OAuth --------------------------
  app.get('/auth/poster/start', (req, res) => {
    if (!config.poster.appId) return res.status(503).send('Подключение через Poster не настроено (POSTER_APP_ID)');
    const preset = PRESETS.includes(req.query.preset) ? req.query.preset : 'bar';
    // A dealer's signup link (/?partner=CODE) rides along in the state so the venue lands under that dealer.
    const partner = String(req.query.partner ?? '').trim().toLowerCase();
    const payload = PARTNER_CODE.test(partner) ? `${preset}~${partner}` : preset;
    const url = new URL(config.poster.oauthAuthorizeUrl);
    url.searchParams.set('application_id', config.poster.appId);
    url.searchParams.set('redirect_uri', `${config.publicUrl}/auth/poster/callback`);
    url.searchParams.set('response_type', 'code');
    // Poster sends back only code and account, never `state`, so the signed
    // state travels in a short-lived cookie set here and checked on return.
    const state = oauthState(payload);
    url.searchParams.set('state', state);
    res.append('Set-Cookie', `kds_oauth=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/auth/poster; Max-Age=600${config.publicUrl.startsWith('https') ? '; Secure' : ''}`);
    res.redirect(url.toString());
  });

  app.get('/auth/poster/callback', async (req, res) => {
    const { code, account } = req.query;
    const fromCookie = (req.headers.cookie ?? '').match(/(?:^|;\s*)kds_oauth=([^;]+)/)?.[1];
    let cookieState = '';
    try { cookieState = fromCookie ? decodeURIComponent(fromCookie) : ''; } catch { cookieState = ''; }
    // The state lives in the cookie set at /start, so the return lands in the browser that began it;
    // a ?state= in the URL is accepted only when it matches that cookie.
    const payload = cookieState && (!req.query.state || req.query.state === cookieState) ? checkOauthState(cookieState) : null;
    res.append('Set-Cookie', 'kds_oauth=; Max-Age=0; Path=/auth/poster');
    if (!code || !account || payload === null) return res.status(400).send('Неверный ответ от Poster. Попробуйте подключиться ещё раз с главной страницы.');
    const [preset, partnerCode] = payload.split('~');
    let data;
    try {
      data = await exchangeCode({ account: String(account), code: String(code) });
    } catch (err) {
      console.error('[oauth]', err.message);
      return res.status(502).type('text').send(`Poster не выдал доступ: ${err.message}`);
    }
    // Which venue this is comes from Poster's answer (account number), never from ?account= in the URL:
    // that string only labels a venue we see for the first time.
    if (data.account_number == null) { console.error('[oauth] no account_number in the token answer'); return res.status(502).type('text').send('Poster не сообщил номер аккаунта. Попробуйте ещё раз.'); }
    const acc = await upsertPosterAccount({ posterAccount: String(account), data, preset, matchByName: false });
    if (partnerCode) await linkPartner(acc.id, partnerCode);
    if (acc.tokenChanged) await engines.restart(acc.id);
    setSessionCookie(res, 'admin', await adminSession(acc.id));
    res.redirect('/admin/');
  });

  // Opened from inside the Poster admin panel (Poster Platform application):
  // Poster passes a `code`, the exchange returns the token and account number.
  // Poster appends the code to the address given in the developer account: with the
  // address ".../manage/" that is ".../manage/<code>", with ".../manage" it is glued on
  // (".../manage<code>"), which used to answer 404 and left Poster spinning. All forms,
  // and the query form, are accepted.
  app.get(['/auth/poster/manage', '/auth/poster/manage/:code', /^\/auth\/poster\/manage([0-9A-Za-z_-]{8,})\/?$/], async (req, res) => {
    const code = req.params.code || req.params[0] || req.query.code;
    // Every refused attempt is logged too: "the admin does not open in Poster" must be visible here.
    if (!config.poster.appId || !code) {
      console.warn(`[manage] refused: ${!config.poster.appId ? 'no POSTER_APP_ID' : `no code (query keys: ${Object.keys(req.query).join(',') || 'none'})`}`);
      return res.status(400).type('text').send('Нет кода от Poster');
    }
    if (!manageAllowed(req.ip)) { console.warn('[manage] refused: too many attempts from one address'); return res.status(429).type('text').send('Слишком много попыток входа. Подождите 15 минут.'); }
    manageHit(req.ip);
    const t0 = Date.now();
    let data;
    try {
      data = await exchangeManage({ code: String(code) });
    } catch (err) {
      console.error('[manage]', err.message);
      return res.status(502).type('text').send(`Poster не выдал доступ: ${err.message}`);
    }
    const t1 = Date.now();
    // The account comes only from Poster's answer: `?account=` in the URL is
    // whatever the caller typed and must never pick which venue to sign into.
    if (data.account_number == null) return res.status(502).send('Poster не сообщил номер аккаунта. Попробуйте ещё раз.');
    const acc = await upsertPosterAccount({ posterAccount: null, data, preset: 'bar' });
    // Poster opens this page on every visit to the app: the sync engine is only
    // restarted when the token actually changed, never on a plain sign-in.
    if (acc.tokenChanged) await engines.restart(acc.id);
    setSessionCookie(res, 'admin', await adminSession(acc.id));
    res.redirect('/admin/?in=poster');
    console.log(`[manage] venue ${acc.id}: poster ${t1 - t0} ms, db ${Date.now() - t1} ms${acc.tokenChanged ? ', engine restarted' : ''}`);
  });

  // A venue that came through a dealer's link belongs to that dealer, unless it already has one.
  async function linkPartner(accountId, code) {
    const p = (await query('SELECT id FROM partners WHERE code = $1 AND active', [String(code).toLowerCase()])).rows[0];
    if (!p) return false;
    const r = await query('UPDATE accounts SET partner_id = $2, updated_at = now() WHERE id = $1 AND partner_id IS NULL', [accountId, p.id]);
    if (r.rowCount) await audit(pool, { accountId, actor: 'poster', action: 'partner_linked', details: { partner_id: p.id, code } });
    return !!r.rowCount;
  }

  async function upsertPosterAccount({ posterAccount, data, preset, matchByName = false }) {
    const number = data.account_number != null ? String(data.account_number) : null;
    // The account number is Poster's own answer and wins; a name match is only for
    // venues created before numbers were stored (platform-created rows).
    let acc = (await query(
      `SELECT id FROM accounts WHERE ($2::text IS NOT NULL AND poster_account_number = $2)
          OR ($3::boolean AND $1::text IS NOT NULL AND poster_account = $1 AND poster_account_number IS NULL)
       ORDER BY (poster_account_number = $2) DESC NULLS LAST LIMIT 1`,
      [posterAccount, number, matchByName])).rows[0];
    if (!acc && number && posterAccount) {
      // First sign-in of a venue that the platform created by name (no number yet): adopt it by name.
      acc = (await query('SELECT id FROM accounts WHERE poster_account = $1 AND poster_account_number IS NULL LIMIT 1', [posterAccount])).rows[0];
    }
    if (acc) {
      const cur = (await query('SELECT active, poster_token FROM accounts WHERE id = $1', [acc.id])).rows[0];
      if (cur?.active === false) {
        throw Object.assign(new Error('Заведение отключено. Обратитесь к поставщику системы.'), { status: 403, expose: true });
      }
      await query(
        `UPDATE accounts SET poster_token = $2, poster_account = COALESCE(poster_account, $3),
           poster_account_number = COALESCE(poster_account_number, $4), updated_at = now() WHERE id = $1`,
        [acc.id, data.access_token, posterAccount, number]);
      acc.tokenChanged = cur?.poster_token !== data.access_token;
    } else {
      acc = await createAccount({ name: data.ownerInfo?.company_name || posterAccount || `Poster ${number}`, posterAccount,
        token: data.access_token, preset });
      if (number) await query('UPDATE accounts SET poster_account_number = $2 WHERE id = $1', [acc.id, number]);
      acc.tokenChanged = true;
    }
    return acc;
  }

  // ---- Pairing: a screen or a register enters the 6-digit code from the admin --
  // Pickup screen for guests: a TV by the counter opens /pickup/#k=TOKEN.
  // Read-only and shows order numbers only, so a long secret link is enough.
  app.get('/api/pickup/:token', async (req, res) => {
    const { rows } = await query(
      `SELECT a.id, a.name FROM settings s JOIN accounts a ON a.id = s.account_id
       WHERE s.key = 'pickup_token' AND s.value = to_jsonb($1::text)`, [String(req.params.token)]);
    if (!rows[0]) return res.status(404).json({ error: 'Ссылка на экран выдачи устарела. Возьмите новую в админке.' });
    res.set('Cache-Control', 'no-store');
    res.json({ venue: rows[0].name, ...(await getPickupBoard(rows[0].id)), serverTime: new Date().toISOString(), version: CLIENT_VERSION });
  });

  app.post('/api/pair', async (req, res) => {
    const ip = req.ip;
    if (!pairAttemptAllowed(ip)) return res.status(429).json({ error: 'Слишком много попыток, подождите 10 минут' });
    const code = String(req.body?.code ?? '').replace(/\D/g, '');
    const token = newToken();
    const { rows } = await query(
      `UPDATE devices d SET token_hash = $2, pair_code = NULL, pair_exp = NULL, last_seen_at = now(),
         poster_tablet_id = COALESCE($3, d.poster_tablet_id), spot_id = COALESCE($4, d.spot_id)
       FROM accounts a
       WHERE d.pair_code = $1 AND d.pair_exp > now() AND d.active AND a.id = d.account_id AND a.active
       RETURNING d.id, d.name, d.kind, d.account_id, d.station_id, d.spot_id`,
      [code, hmac(token), intOrNull(req.body?.tablet), intOrNull(req.body?.spot)]);
    if (!rows[0]) {
      pairFailed(ip);
      return res.status(404).json({ error: 'Код не подошёл или устарел. Получите новый в админке → Экраны.' });
    }
    const d = rows[0];
    await audit(pool, { accountId: d.account_id, actor: 'device', deviceId: d.id, action: 'device_paired', details: { kind: d.kind } });
    res.json({ token, device: { id: d.id, name: d.name, kind: d.kind, station_id: d.station_id, spot_id: d.spot_id }, kdsUrl: config.publicUrl });
  });
  function intOrNull(v) { return v != null && v !== '' && Number.isInteger(Number(v)) ? Number(v) : null; }
  // An id from a URL or body: digits only, else 400 (pg would turn NaN / 1e30 into a 500).
  const idOf = (v, label = 'id') => {
    if (!/^\d{1,15}$/.test(String(v ?? ''))) throw new ActionError(`${label}: нужен номер`, 400);
    return Number(v);
  };

  // ---- KDS screens ------------------------------------------------------------
  const kds = express.Router();
  kds.use(requireDevice);

  kds.get('/me', async (req, res) => {
    const s = await getSettings(req.device.account_id);
    const spotName = req.device.spot_id == null ? null
      : (await query('SELECT name FROM spots WHERE account_id = $1 AND poster_spot_id = $2', [req.device.account_id, req.device.spot_id])).rows[0]?.name ?? null;
    res.json({
      device: { ...req.device, spot_name: spotName },
      venueName: req.account?.name ?? (await query('SELECT name FROM accounts WHERE id = $1', [req.device.account_id])).rows[0]?.name ?? null,
      settings: { warnMinutes: Number(s.warn_minutes), criticalMinutes: Number(s.critical_minutes),
        undoWindowSec: config.kds.undoWindowSec, makerTitle: s.maker_title ?? DEFAULT_SETTINGS.maker_title,
        accounting: s.accounting === 'off' ? 'off' : 'staff', preorderLeadMin: Number(s.preorder_lead_min ?? 20), passAlertMin: Number(s.pass_alert_min ?? 5),
        hideModifiers: String(s.hide_modifiers ?? DEFAULT_SETTINGS.hide_modifiers).split(',').map((w) => w.trim().toLowerCase()).filter(Boolean),
        shiftPositions: String(s.shift_positions ?? '').split(',').map((w) => w.trim()).filter(Boolean).slice(0, 20),
        posterShift: s.poster_shift === true && s.accounting !== 'off' },
      // Prep stations this screen may hand a portion to.
      stations: (await query(
        `SELECT id, name FROM stations WHERE account_id = $1 AND active AND kind = 'prep' AND ($2::int IS NULL OR spot_id IS NULL OR spot_id = $2) ORDER BY sort, id`,
        [req.device.account_id, req.device.spot_id ?? null])).rows,
      health: engines.health(req.device.account_id),
    });
  });
  kds.post('/units/:id/transfer', async (req, res) => {
    const r = await transferUnit({ accountId: req.device.account_id, unitId: idOf(req.params.id), stationId: idOf(req.body?.station_id, 'station_id'), deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });

  kds.get('/board', async (req, res) => {
    res.json({ ...(await getBoard(req.device)), serverTime: new Date().toISOString(), health: engines.health(req.device.account_id),
      version: CLIENT_VERSION });
  });

  kds.get('/summary', async (req, res) => res.json(await getSummary(req.device, engines.get(req.device.account_id))));

  // Archive of what this screen finished today (the strip shows only the last minute).
  kds.get('/done', async (req, res) => res.json({ ...(await getDoneList(req.device, Number(req.query.limit) || 500, Number(req.query.day) || 0)), serverTime: new Date().toISOString() }));

  kds.get('/recipe/:productId', async (req, res) => {
    const r = await getRecipe(req.device.account_id, idOf(req.params.productId, 'product'), engines.get(req.device.account_id));
    if (!r) return res.status(404).json({ error: 'Позиция не найдена' });
    res.json(r);
  });

  kds.post('/login', async (req, res) => {
    if (!pinAttemptAllowed(req.device.id)) return res.status(429).json({ error: 'Слишком много попыток, подождите минуту' });
    const s = await startSession(String(req.body?.pin ?? ''), req.device);
    if (!s) {
      pinFailed(req.device.id);
      return res.status(401).json({ error: 'Неверный PIN' });
    }
    res.json(s);
  });

  // Where the person works today («Бар 1», «Касса»): asked after the PIN when the venue lists positions.
  kds.post('/position', async (req, res) => res.json(await setSessionPosition(req.body?.token, req.device.account_id, req.body?.position)));

  // Classic KDS: the screen signs in as itself, no PIN (venue setting accounting=off).
  kds.post('/device-login', async (req, res) => res.json(await startDeviceSession(req.device)));
  // The register's cashier, already signed in to Poster: no PIN.
  kds.post('/pos-login', async (req, res) => {
    const b = req.body ?? {};
    res.json(await startPosSession({ posterUserId: b.poster_user_id, name: b.name }, req.device));
  });

  kds.post('/logout', async (req, res) => {
    await endSession(req.body?.token);
    if (req.body?.poster_shift_of) { await endPosterShift(req.device.account_id, req.body.poster_shift_of); notifyStaff(req.device.account_id); }
    res.json({ ok: true });
  });
  // People on shift through their Poster sign-in (setting poster_shift).
  kds.post('/shift-staff', async (req, res) => res.json(await shiftStaff(req.device, req.body?.have)));

  kds.post('/action', async (req, res) => {
    const b = req.body ?? {};
    const result = await applyAction({ opId: b.op_id, token: b.token, action: b.action, unitIds: b.unit_ids, force: !!b.force, device: req.device });
    notify(req.device.account_id);
    res.json(result);
  });

  kds.post('/tickets/:id/serve', async (req, res) => {
    const b = req.body ?? {};
    const result = await serveTicket({ opId: b.op_id, token: b.token, ticketId: idOf(req.params.id), undo: !!b.undo, device: req.device });
    notify(req.device.account_id);
    res.json(result);
  });

  kds.post('/tickets/:id/dismiss', async (req, res) => {
    await dismissTicket(idOf(req.params.id), req.device);
    notify(req.device.account_id);
    res.json({ ok: true });
  });
  // Courses and rush from a screen or the pass (by our transaction id).
  kds.post('/transactions/:id/fire', async (req, res) => {
    const r = await fireCourse({ accountId: req.device.account_id, transactionId: idOf(req.params.id), course: req.body?.course == null ? null : idOf(req.body.course, 'course'), actor: 'screen', deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });
  // What a tablet sees of itself: script errors, cards hidden off the visible board for a minute,
  // overdue orders with nobody touching the screen. Logged per venue; bad news goes to Telegram, throttled per screen.
  const screenAlertAt = new Map();
  const venueName = async (id) => (await query('SELECT name FROM accounts WHERE id = $1', [id])).rows[0]?.name ?? String(id);
  const snapshotOf = (b) => ({
    version: String(b?.version ?? '').slice(0, 40), scale: Number(b?.scale) || null, lang: String(b?.lang ?? '').slice(0, 5), viewport: String(b?.viewport ?? '').slice(0, 20),
    agent: String(b?.agent ?? '').slice(0, 120), cards: Number(b?.cards) || 0, hidden: Number(b?.hidden) || 0, hiddenSec: Number(b?.hiddenSec) || 0,
    idleSec: Number(b?.idleSec) || 0, overdue: Number(b?.overdue) || 0, queue: Number(b?.queue) || 0, online: b?.online !== false,
    errors: (Array.isArray(b?.errors) ? b.errors : []).slice(0, 20).map((e) => String(e).slice(0, 300)),
  });
  // Problems are tracked as states: one line in the venue's log when a problem starts
  // and one when it ends, not one a minute while it lasts. "Nobody touched the screen"
  // is a station's state: mirror screens nobody uses are not idle while a cook works
  // on the first one.
  const screenState = new Map();  // `${scope}|${kind}` -> { since, text }
  const stationTouch = new Map(); // `${account}:${station}` -> last touch on any screen of it (ms)
  const telemetryFrom = Date.now(); // after a restart every screen reports once before a station counts as idle
  const transition = async (a, scope, kind, text, label) => {
    const key = `${scope}|${kind}`;
    const was = screenState.get(key);
    if (text && !was) {
      screenState.set(key, { since: Date.now(), text });
      logEvent(a, 'warn', label, `началось: ${text}`);
      if (telegram && config.telegram.platformChatId && Date.now() - (screenAlertAt.get(key) ?? 0) > 10 * 60000) {
        screenAlertAt.set(key, Date.now());
        telegram.send(config.telegram.platformChatId, `🖥 ${await venueName(a)} · ${label.replace(/^screen:/, '')}: ${text}`).catch((err) => console.error('[telemetry] telegram:', err.message));
      }
    } else if (!text && was) {
      screenState.delete(key);
      logEvent(a, 'info', label, `прошло через ${Math.max(1, Math.round((Date.now() - was.since) / 60000))} мин: ${was.text}`);
    }
    if (screenState.size > 5000) screenState.clear();
  };
  kds.post('/telemetry', async (req, res) => {
    const a = req.device.account_id;
    const snap = snapshotOf(req.body);
    const now = Date.now();
    const stKey = `${a}:${req.device.station_id ?? 'all'}`;
    stationTouch.set(stKey, Math.max(stationTouch.get(stKey) ?? 0, now - snap.idleSec * 1000));
    const stationIdleSec = Math.round((now - stationTouch.get(stKey)) / 1000);
    const screen = `screen:${req.device.name}`;
    const problems = [
      ['errors', snap.errors.length ? `ошибки на экране: ${snap.errors.slice(0, 3).join(' | ')}` : null],
      ['hidden', snap.hiddenSec >= 60 ? `карточки не помещаются на экран (шрифт ${snap.scale}%, экран ${snap.viewport})` : null],
      ['queue', snap.queue >= 5 ? 'касания не отправляются на сервер' : null],
    ];
    for (const [kind, text] of problems) await transition(a, `dev${req.device.id}`, kind, text, screen);
    // the station: overdue orders and no screen of it touched for five minutes
    const idle = snap.overdue && stationIdleSec >= 300 && now - telemetryFrom > 90000;
    await transition(a, `st${stKey}`, 'idle', idle ? 'есть просроченные заказы, а экраны станции никто не трогает' : null,
      `station:${req.device.station_id ? (await query('SELECT name FROM stations WHERE id = $1', [req.device.station_id])).rows[0]?.name ?? req.device.name : 'все станции'}`);
    const noted = problems.filter(([, x]) => x).length + (idle ? 1 : 0);
    res.json({ ok: true, noted });
  });
  // "Report a problem" from the tablet itself: one tap, the state of the screen rides along.
  kds.post('/report', async (req, res) => {
    const a = req.device.account_id;
    const kind = ['noOrder', 'cantMark', 'slow', 'other'].includes(req.body?.kind) ? req.body.kind : 'other';
    const text = String(req.body?.text ?? kind).slice(0, 200);
    const snap = snapshotOf(req.body?.snapshot);
    const recent = (await query(`SELECT count(*)::int AS n FROM feedback WHERE account_id = $1 AND at > now() - interval '1 hour'`, [a])).rows[0].n;
    if (recent >= 20) throw new ActionError('Слишком много сообщений за час', 429);
    const row = (await query(`INSERT INTO feedback (account_id, kind, message, contact, snapshot) VALUES ($1, 'screen', $2, $3, $4) RETURNING id, at`,
      [a, `${text} (экран «${req.device.name}»)`, null, { ...snap, device: req.device.name, health: engines.health(a) }])).rows[0];
    await audit(pool, { accountId: a, actor: 'device', deviceId: req.device.id, action: 'screen_report', details: { id: row.id, kind } });
    if (telegram && config.telegram.platformChatId) {
      telegram.send(config.telegram.platformChatId, `🆘 ${await venueName(a)} · экран «${req.device.name}»: ${text}\nКарточек ${snap.cards}, скрыто ${snap.hidden}, шрифт ${snap.scale}%, ${snap.viewport}, версия ${snap.version}${snap.errors.length ? `\nОшибки: ${snap.errors.slice(0, 2).join(' | ')}` : ''}`)
        .catch((err) => console.error('[report] telegram:', err.message));
    }
    notify(a);
    res.json({ ok: true, id: row.id });
  });
  // The kitchen answers the waiter from a card: "+N min", "out of X", "ask the guest".
  kds.post('/tickets/:id/message', async (req, res) => {
    const b = req.body ?? {};
    const r = await sendKitchenMessage({ accountId: req.device.account_id, ticketId: idOf(req.params.id, 'ticket'), kind: String(b.kind ?? ''),
      minutes: b.minutes, unitId: b.unit_id == null ? null : idOf(b.unit_id, 'unit_id'), byName: b.by ? String(b.by).slice(0, 60) : req.device.name, deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });
  kds.get('/stop', async (req, res) => res.json({ stop: await stopList(req.device.account_id) }));
  kds.post('/stop/:productId/clear', async (req, res) => {
    await clearStopItem(req.device.account_id, idOf(req.params.productId, 'product'), req.body?.by ? String(req.body.by).slice(0, 60) : req.device.name);
    notify(req.device.account_id);
    res.json({ ok: true });
  });
  kds.post('/transactions/:id/rush', async (req, res) => {
    const r = await setRush({ accountId: req.device.account_id, transactionId: idOf(req.params.id), rush: req.body?.rush !== false, by: req.body?.by ? String(req.body.by).slice(0, 60) : null, deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });

  app.use('/api/kds', kds);

  // ---- Poster register app: the KDS opened inside the register ------------------
  // The register is a device like a screen: same token, same rights.
  const pos = express.Router();
  pos.use(requireDevice);
  const ids = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  pos.get('/order-status', async (req, res) => {
    res.json(await orderStatus(req.device.account_id, { ids: ids(req.query.ids), table: req.query.table || null, tablet: req.query.tablet ?? null, spot: req.device.spot_id ?? null }));
  });
  // The register tells us a check changed (closed, sent): fetch it now instead
  // of waiting for the webhook or the next poll.
  pos.post('/event', async (req, res) => {
    const engine = engines.get(req.device.account_id);
    // The register also sends its local order id (a millisecond timestamp) for a check
    // Poster has not numbered yet: that one cannot be fetched by id, so the open checks are re-read.
    const list = ids((req.body?.ids ?? []).join?.(',') ?? req.body?.ids).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 1e11);
    if (engine) {
      engine.notePush();
      for (const id of list.slice(0, 20)) engine.enqueue(id);
      if (!list.length) engine.pollOpen().catch((err) => engine.fail('pos event', err));
    }
    res.json({ ok: true, queued: list.length });
  });
  // ---- screens, managed from the register --------------------------------------
  // The register thinks in tablets, not stations: for each tablet a switch per
  // Poster workshop. Stations stay underneath: a tablet shows one station, and
  // the switches edit that station's workshop list (or pick / create a station
  // with exactly that list). A workshop goes to one station, so switching it on
  // for a tablet takes it away from the others; two tablets with identical
  // switches share one station and mirror each other.
  const NOTHING = -1; // a station with workshop_ids = {-1} claims no workshop at all (empty = catch-all)
  async function screensOf(device) {
    const a = device.account_id;
    const spotId = device.spot_id ?? null;
    const resolve = await resolverFor(a);
    const workshops = (await query('SELECT poster_workshop_id AS id, name FROM workshops WHERE account_id = $1 ORDER BY name', [a])).rows;
    const devices = (await query(
      `SELECT d.id, d.name, d.station_id, s.name AS station_name, s.kind AS station_kind, d.last_seen_at, d.spot_id
       FROM devices d LEFT JOIN stations s ON s.id = d.station_id
       WHERE d.account_id = $1 AND d.active AND d.kind = 'screen' AND ($2::int IS NULL OR d.spot_id IS NULL OR d.spot_id = $2) ORDER BY d.id`, [a, spotId])).rows;
    return devices.map((d) => ({
      id: d.id, name: d.name, station: d.station_name, expo: d.station_kind === 'expo',
      online: d.last_seen_at != null && Date.now() - new Date(d.last_seen_at) < 3 * 60000, last_seen_at: d.last_seen_at,
      workshops: d.station_kind === 'expo' ? [] : workshops.map((w) => ({ id: w.id, name: w.name, on: d.station_id == null || resolve(w.id, d.spot_id ?? spotId) === d.station_id })),
    }));
  }
  async function setScreenWorkshops(device, screenId, ids) {
    const a = device.account_id;
    const want = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((x, y) => x - y);
    const target = (await query(`SELECT id, name, station_id, spot_id FROM devices WHERE id = $1 AND account_id = $2 AND active AND kind = 'screen'`, [screenId, a])).rows[0];
    if (!target) throw new ActionError('Экран не найден', 404);
    const scope = target.spot_id ?? device.spot_id ?? null;
    await tx(async (c) => {
      const stations = (await c.query(
        `SELECT s.id, s.workshop_ids, s.spot_id, (SELECT count(*) FROM devices d WHERE d.station_id = s.id AND d.active AND d.id <> $3) AS others
         FROM stations s WHERE s.account_id = $1 AND s.active AND s.kind = 'prep' AND ($2::int IS NULL OR s.spot_id IS NULL OR s.spot_id = $2) ORDER BY s.id`,
        [a, scope, target.id])).rows;
      const same = (s) => JSON.stringify([...new Set(s.workshop_ids)].sort((x, y) => x - y)) === JSON.stringify(want.length ? want : [NOTHING]);
      let stationId = stations.find(same)?.id ?? null;
      if (stationId == null) {
        const own = stations.find((s) => s.id === target.station_id && Number(s.others) === 0);
        if (own) {
          await c.query('UPDATE stations SET workshop_ids = $3 WHERE id = $1 AND account_id = $2', [own.id, a, want.length ? want : [NOTHING]]);
          stationId = own.id;
        } else {
          stationId = (await c.query(
            `INSERT INTO stations (account_id, name, kind, workshop_ids, spot_id) VALUES ($1, $2, 'prep', $3, $4) RETURNING id`,
            [a, target.name, want.length ? want : [NOTHING], target.spot_id ?? null])).rows[0].id;
        }
      }
      // The chosen workshops now belong to this tablet's station only.
      for (const s of stations) {
        if (s.id === stationId) continue;
        const rest = s.workshop_ids.filter((w) => !want.includes(w));
        if (rest.length !== s.workshop_ids.length) {
          await c.query('UPDATE stations SET workshop_ids = $3 WHERE id = $1 AND account_id = $2', [s.id, a, rest.length ? rest : [NOTHING]]);
        }
      }
      await c.query('UPDATE devices SET station_id = $3 WHERE id = $1 AND account_id = $2', [target.id, a, stationId]);
      await audit(c, { accountId: a, actor: 'pos', action: 'screen_workshops', details: { device: target.name, workshops: want, byDevice: device.name } });
    });
    await stationChanged(a);
  }
  // Rush and courses from the register's order window; ready orders for waiter notifications.
  const checkFromHints = async (req) => {
    const b = req.body ?? {};
    const t = await findCheck(req.device.account_id, { ids: ids(Array.isArray(b.ids) ? b.ids.join(',') : b.ids), table: b.table || null, tablet: b.tablet ?? null, spot: req.device.spot_id ?? null });
    if (!t) throw new ActionError('KDS пока не видит этот чек', 404);
    return t;
  };
  pos.post('/rush', async (req, res) => {
    const t = await checkFromHints(req);
    const r = await setRush({ accountId: req.device.account_id, transactionId: t.id, rush: req.body?.rush !== false, by: req.body?.by ? String(req.body.by).slice(0, 60) : 'касса', deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });
  pos.post('/fire', async (req, res) => {
    const t = await checkFromHints(req);
    const r = await fireCourse({ accountId: req.device.account_id, transactionId: t.id, course: req.body?.course == null ? null : idOf(req.body.course, 'course'), actor: 'pos', deviceId: req.device.id });
    notify(req.device.account_id);
    res.json(r);
  });
  pos.get('/ready-events', async (req, res) => {
    const since = new Date(String(req.query.since ?? ''));
    const from = Number.isNaN(since.getTime()) ? new Date(Date.now() - 60000) : since;
    const spotId = req.device.spot_id ?? null;
    const feed = await kitchenFeed(req.device.account_id, { since: from, spotId });
    res.json({ events: await readyEvents(req.device.account_id, { since: from, spotId }), ...feed, now: new Date().toISOString() });
  });
  // The register showed "Table N ready": remember when and on which register.
  pos.post('/notified', async (req, res) => {
    const ids = (Array.isArray(req.body?.ticket_ids) ? req.body.ticket_ids : []).slice(0, 100).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0);
    const r = ids.length ? await query('UPDATE tickets SET notified_at = now(), notified_device = $3 WHERE account_id = $1 AND id = ANY($2::bigint[])', [req.device.account_id, ids, req.device.id]) : { rowCount: 0 };
    res.json({ ok: true, noted: r.rowCount });
  });
  pos.post('/stop/:productId/clear', async (req, res) => {
    await clearStopItem(req.device.account_id, idOf(req.params.productId, 'product'), 'касса');
    notify(req.device.account_id);
    res.json({ ok: true });
  });
  // The register says who is signed in to Poster here: with poster_shift on, they are on the KDS shift.
  // Who signed in at the register: screens are told at once to pick a new person up.
  pos.post('/presence', async (req, res) => {
    const r = await posterPresence(req.device, { posterUserId: req.body?.poster_user_id, name: req.body?.name, fresh: req.body?.fresh === true });
    if (r.started) notifyStaff(req.device.account_id);
    res.json({ on: r.on, ...(r.employee ? { employee: r.employee } : {}) });
  });
  // The cash shift was closed at this register: its people leave the screens.
  pos.post('/shift-close', async (req, res) => {
    const r = await closeRegisterShift(req.device);
    if (r.closed.length) notifyStaff(req.device.account_id);
    res.json(r);
  });
  pos.get('/screens', async (req, res) => res.json({ screens: await screensOf(req.device) }));
  pos.put('/screens/:id/workshops', async (req, res) => {
    if (!Array.isArray(req.body?.workshop_ids)) throw new ActionError('workshop_ids: список цехов', 400);
    await setScreenWorkshops(req.device, idOf(req.params.id), req.body.workshop_ids);
    res.json({ screens: await screensOf(req.device) });
  });
  pos.post('/screens/:id/ping', async (req, res) => {
    const d = (await query('SELECT id, last_seen_at FROM devices WHERE id = $1 AND account_id = $2 AND active', [idOf(req.params.id), req.device.account_id])).rows[0];
    if (!d) throw new ActionError('Экран не найден', 404);
    res.json({ answered: await pingDevice(d.id), last_seen_at: d.last_seen_at });
  });
  pos.post('/screens/:id/test', async (req, res) => {
    const d = (await query(
      `SELECT d.id, d.station_id, d.spot_id, s.spot_id AS station_spot FROM devices d LEFT JOIN stations s ON s.id = d.station_id
       WHERE d.id = $1 AND d.account_id = $2 AND d.active`, [idOf(req.params.id), req.device.account_id])).rows[0];
    if (!d) throw new ActionError('Экран не найден', 404);
    // The card must land where that screen looks: the station's spot first, then the device's.
    res.json(await createTestOrder(req.device.account_id, { spotId: d.station_spot ?? d.spot_id ?? req.device.spot_id ?? null, stationIds: d.station_id ? [d.station_id] : null }));
  });
  pos.get('/test-order/:id', async (req, res) => {
    const r = await testOrderStatus(req.device.account_id, req.params.id);
    if (!r) return res.status(404).json({ error: 'Пробный заказ не найден' });
    res.json(r);
  });
  pos.post('/test-order/:id/finish', async (req, res) => { await finishTestOrder(req.device.account_id, req.params.id); res.json({ ok: true }); });
  app.use('/api/pos', pos);

  // ---- Venue admin --------------------------------------------------------------
  // Sign in by Poster account name (or venue id) and password; or via Poster OAuth.
  app.post('/api/admin/login', async (req, res) => {
    const login = String(req.body?.account ?? '').trim().toLowerCase();
    const keys = [`ip:${req.ip}`, `acc:${login}:${req.ip}`];
    if (!loginAllowed(...keys)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут.' });
    const acc = (await query(
      `SELECT id, admin_password FROM accounts WHERE active AND (lower(poster_account) = $1 OR id::text = $1)`, [login])).rows[0];
    if (!acc || !(await verifyPassword(req.body?.password, acc.admin_password))) {
      loginFailed(...keys);
      return res.status(401).json({ error: 'Неверное заведение или пароль' });
    }
    setSessionCookie(res, 'admin', await adminSession(acc.id));
    res.json({ ok: true });
  });
  app.post('/api/admin/logout', (req, res) => {
    setSessionCookie(res, 'admin', 'x', 0);
    res.json({ ok: true });
  });
  app.get('/api/admin/oauth', (req, res) => res.json({ enabled: !!config.poster.appId }));

  const admin = express.Router();
  admin.use(requireAdmin);
  const A = (req) => req.account.id;

  admin.get('/status', async (req, res) => {
    const a = A(req);
    const counts = (await query(
      `SELECT (SELECT count(*) FROM units WHERE account_id = $1 AND status IN ('new','taken') AND fired_at IS NOT NULL AND created_at > now() - interval '24 hours') AS open_units,
              (SELECT count(*) FROM products WHERE account_id = $1) AS products,
              (SELECT count(*) FROM employees WHERE account_id = $1 AND kds_access AND active AND device_id IS NULL) AS kds_staff,
              (SELECT count(*) FROM employees WHERE account_id = $1 AND kds_access AND active AND device_id IS NULL AND pin_lookup IS NULL) AS kds_staff_without_pin,
              (SELECT count(*) FROM devices WHERE account_id = $1 AND active) AS devices,
              (SELECT count(*) FROM webhook_log WHERE account_id = $1 AND received_at > now() - interval '1 day') AS webhooks_24h,
              (SELECT count(*) FROM webhook_log WHERE account_id = $1 AND received_at > now() - interval '1 day' AND NOT verified) AS webhooks_unverified_24h`,
      [a])).rows[0];
    const acc = (await query('SELECT poster_token IS NOT NULL AS connected, admin_password IS NOT NULL AS has_password FROM accounts WHERE id = $1', [a])).rows[0];
    const resolver = await resolverFor(a);
    const workshops = (await query('SELECT poster_workshop_id AS id, name FROM workshops WHERE account_id = $1', [a])).rows;
    const spotIds = (await query('SELECT poster_spot_id AS id FROM spots WHERE account_id = $1', [a])).rows.map((r) => r.id);
    const settings = await getSettings(a);
    res.json({
      account: req.account, health: engines.health(a), counts, posterConnected: acc.connected, hasPassword: acc.has_password,
      setupDone: settings.setup_done === true, quickService: settings.quick_service === true, accounting: settings.accounting === 'off' ? 'off' : 'staff',
      webhookUrl: `${config.publicUrl}/webhooks/poster`,
      // Workshops whose products appear on no screen at all.
      unroutedWorkshops: workshops.filter((w) => !resolver(w.id) && !spotIds.some((sid) => resolver(w.id, sid))).map((w) => w.name),
    });
  });

  admin.get('/account', async (req, res) => res.json(req.account));

  // QR codes only for links to this server: a pairing link or the downloads page.
  admin.get('/qr.svg', async (req, res) => {
    const text = String(req.query.text ?? '');
    let ok = false;
    try { const u = new URL(text); ok = ['http:', 'https:'].includes(u.protocol) && (u.origin === new URL(config.publicUrl).origin || u.host === req.get('host')); } catch { ok = false; }
    if (!ok) return res.status(400).json({ error: 'Только ссылки на этот сервер' });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(await QRCode.toString(text, { type: 'svg', margin: 1, width: 240 }));
  });

  // A test order: one portion on every prep station, so the venue can see a
  // card arrive and mark it ready before a single real check is rung up.
  // It is stored as a closed check with a negative Poster id, so the sync
  // engine never looks for it in Poster; finishing it cancels the portions
  // with cancel_ack set, so no report counts them.
  // ---- test orders (admin wizard and the register's screen check) ----------------------
  // One portion per prep station (or the given ones), stored as a closed check with a
  // negative Poster id so the sync engine never looks for it in Poster.
  async function createTestOrder(a, { spotId = null, stationIds = null } = {}) {
    const stations = (await query(
      `SELECT id, name FROM stations WHERE account_id = $1 AND active AND kind = 'prep'
         AND ($2::int IS NULL OR spot_id IS NULL OR spot_id = $2) AND ($3::int[] IS NULL OR id = ANY($3)) ORDER BY id`,
      [a, spotId, stationIds])).rows;
    const out = await tx(async (c) => {
      const posterId = -Math.floor(Date.now() / 1000) * 10 - Math.floor(Math.random() * 10);
      const t = (await c.query(
        `INSERT INTO transactions (account_id, poster_transaction_id, status, table_name, waiter_name, spot_id, comment, opened_at, closed_at, sum_total, payed_sum, products_hash, raw, updated_at)
         VALUES ($1, $2, 2, 'ТЕСТ', 'Проверка', $3, 'Пробный заказ: отметьте его готовым на экране', now(), now(), 0, 0, 'test', '{}'::jsonb, now()) RETURNING id`,
        [a, posterId, spotId])).rows[0];
      const tk = (await c.query('INSERT INTO tickets (account_id, transaction_id, round, created_at) VALUES ($1, $2, 1, now()) RETURNING id', [a, t.id])).rows[0];
      const targets = stations.length ? stations : [{ id: null, name: 'экран' }];
      for (const st of targets) {
        await c.query(
          `INSERT INTO units (account_id, ticket_id, transaction_id, station_id, item_key, poster_product_id, name, modifiers, qty, created_at, fired_at)
           VALUES ($1, $2, $3, $4, $5, 0, $6, NULL, 1, now(), now())`,
          [a, tk.id, t.id, st.id, `test:${st.id ?? 0}`, `Пробный заказ — ${st.name}`]);
      }
      await audit(c, { accountId: a, actor: 'admin', action: 'test_order', transactionId: posterId, details: { stations: targets.map((st) => st.name) } });
      return { id: t.id, stations: targets.map((st) => st.name) };
    });
    notify(a);
    return out;
  }
  async function testOrderStatus(a, id) {
    // Per station: the portion's state and whether any screen of that station has been seen lately.
    const { rows } = await query(
      `SELECT u.name, u.status, s.name AS station,
              EXISTS (SELECT 1 FROM devices d WHERE d.account_id = t.account_id AND d.active AND d.kind = 'screen' AND d.last_seen_at > now() - interval '3 minutes'
                        AND (d.station_id = u.station_id OR d.station_id IS NULL)) AS online
       FROM units u JOIN transactions t ON t.id = u.transaction_id
       LEFT JOIN stations s ON s.id = u.station_id
       WHERE t.id = $1 AND t.account_id = $2 AND t.poster_transaction_id < 0 ORDER BY u.id`, [Number(id), a]);
    if (!rows.length) return null;
    const ready = (u) => u.status === 'ready' || u.status === 'cancelled';
    const withScreen = rows.filter((u) => u.online);
    return { units: rows, done: rows.every(ready), passed: withScreen.length > 0 && withScreen.every(ready) };
  }
  // Finishing cancels the portions with cancel_ack set, so no report counts them.
  async function finishTestOrder(a, id) {
    await query(
      `UPDATE units u SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test', cancel_ack = true, made_then_removed = false,
         ready_at = NULL, ready_by = NULL, taken_at = NULL, taken_by = NULL, rate = NULL
       FROM transactions t WHERE t.id = u.transaction_id AND t.id = $1 AND t.account_id = $2 AND t.poster_transaction_id < 0`,
      [Number(id), a]);
    // Closed as "deleted": the sellers report lists only paid (status 2) checks.
    await query(`UPDATE transactions SET status = 3 WHERE id = $1 AND account_id = $2 AND poster_transaction_id < 0`, [Number(id), a]);
    notify(a);
  }
  admin.post('/test-order', async (req, res) => {
    const spotId = req.body?.spot_id != null && req.body.spot_id !== '' ? idOf(req.body.spot_id, 'spot_id') : null;
    res.json(await createTestOrder(A(req), { spotId }));
  });
  admin.get('/test-order/:id', async (req, res) => {
    const r = await testOrderStatus(A(req), req.params.id);
    if (!r) return res.status(404).json({ error: 'Пробный заказ не найден' });
    res.json(r);
  });
  admin.post('/test-order/:id/finish', async (req, res) => {
    await finishTestOrder(A(req), req.params.id);
    res.json({ ok: true });
  });

  // ---- first-run setup -------------------------------------------------------
  // Venue type: rebuilds the default stations. Allowed only while no order has
  // been through the screens, so nothing already recorded can be lost.
  admin.post('/setup/preset', async (req, res) => {
    const a = A(req);
    const preset = String(req.body?.preset ?? '').trim().toLowerCase();
    if (!PRESETS.includes(preset)) throw new ActionError('Тип заведения: bar, restaurant или fastfood', 400);
    const used = (await query('SELECT 1 FROM units WHERE account_id = $1 LIMIT 1', [a])).rows[0];
    if (used) throw new ActionError('Заказы уже проходили через экраны: станции меняются во вкладке «Станции»', 409);
    // A chain: the stations are made for one Poster spot at a time, named after it.
    const spot = intOrNull(req.body?.spot_id);
    const spotName = spot == null ? null : (await query('SELECT name FROM spots WHERE account_id = $1 AND poster_spot_id = $2', [a, spot])).rows[0]?.name;
    if (spot != null && !spotName) throw new ActionError('Такой точки нет в этом аккаунте Poster', 400);
    await tx(async (c) => {
      await c.query('UPDATE devices SET station_id = NULL WHERE account_id = $1 AND station_id IN (SELECT id FROM stations WHERE account_id = $1 AND spot_id IS NOT DISTINCT FROM $2)', [a, spot]);
      await c.query('DELETE FROM stations WHERE account_id = $1 AND spot_id IS NOT DISTINCT FROM $2', [a, spot]);
      const stations = {
        restaurant: [['Кухня', 'prep', true], ['Бар', 'prep', false], ['Раздача', 'expo', false]],
        fastfood: [['Кухня', 'prep', true], ['Выдача', 'expo', false]],
      }[preset] ?? [['Бар', 'prep', false]];
      const base = Number((await c.query('SELECT COALESCE(max(sort), -1) AS m FROM stations WHERE account_id = $1', [a])).rows[0].m) + 1;
      for (const [i, [name, kind, group]] of stations.entries()) {
        await c.query('INSERT INTO stations (account_id, name, kind, group_items, sort, spot_id) VALUES ($1,$2,$3,$4,$5,$6)',
          [a, spotName ? `${name} · ${spotName}` : name, kind, group, base + i, spot]);
      }
      const accounting = req.body?.accounting === 'staff' ? 'staff' : req.body?.accounting === 'off' ? 'off' : null;
      for (const [k, v] of Object.entries({ maker_title: { restaurant: 'Сотрудник', fastfood: 'Повар' }[preset] ?? 'Бармен', quick_service: preset === 'fastfood', ...(accounting ? { accounting } : {}) })) {
        await c.query(`INSERT INTO settings (account_id, key, value) VALUES ($1, $2, $3)
                       ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value`, [a, k, JSON.stringify(v)]);
      }
      await audit(c, { accountId: a, actor: 'admin', action: 'setup_preset', details: { preset } });
    });
    await stationChanged(a);
    res.json({ ok: true, preset });
  });
  // Give the chosen people screen access and a PIN each. New PINs are shown
  // once in the answer; people who already have one keep it.
  admin.post('/setup/pins', async (req, res) => {
    const a = A(req);
    const ids = [...new Set((req.body?.ids ?? []).map(Number).filter(Number.isInteger))];
    if (!ids.length) throw new ActionError('Отметьте хотя бы одного сотрудника', 400);
    const out = await tx(async (c) => {
      const rows = (await c.query('SELECT id, name, pin_lookup FROM employees WHERE account_id = $1 AND id = ANY($2) ORDER BY name', [a, ids])).rows;
      const taken = new Set((await c.query('SELECT pin_lookup FROM employees WHERE account_id = $1 AND pin_lookup IS NOT NULL', [a])).rows.map((r) => r.pin_lookup));
      const result = [];
      for (const e of rows) {
        let pin = null;
        if (!e.pin_lookup) {
          for (let i = 0; i < 50 && !pin; i++) {
            const candidate = String(crypto.randomInt(1000, 10000));
            const lookup = pinLookup(a, candidate);
            if (!taken.has(lookup)) { taken.add(lookup); pin = candidate; await c.query('UPDATE employees SET pin_lookup = $2 WHERE id = $1', [e.id, lookup]); }
          }
        }
        await c.query('UPDATE employees SET kds_access = true, active = true, updated_at = now() WHERE id = $1', [e.id]);
        result.push({ id: e.id, name: e.name, pin, kept: !pin });
      }
      await audit(c, { accountId: a, actor: 'admin', action: 'setup_pins', details: { ids } });
      return result;
    });
    res.json(out);
  });

  // -- pickup screen link (fast food)
  async function pickupToken(accountId, renew = false) {
    const current = (await getSettings(accountId)).pickup_token;
    if (current && !renew) return current;
    const token = newToken();
    await query(
      `INSERT INTO settings (account_id, key, value) VALUES ($1, 'pickup_token', $2)
       ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [accountId, JSON.stringify(token)]);
    return token;
  }
  admin.get('/pickup', async (req, res) => res.json({ token: await pickupToken(A(req)) }));
  admin.post('/pickup/renew', async (req, res) => {
    const token = await pickupToken(A(req), true);
    await audit(pool, { accountId: A(req), actor: 'admin', action: 'pickup_link_renewed' });
    res.json({ token });
  });
  admin.patch('/account', async (req, res) => {
    const b = req.body ?? {};
    if (b.name) await query('UPDATE accounts SET name = $2, updated_at = now() WHERE id = $1', [A(req), String(b.name)]);
    if (b.password) {
      if (String(b.password).length < 8) throw new ActionError('Пароль — минимум 8 символов', 400);
      await query('UPDATE accounts SET admin_password = $2, updated_at = now() WHERE id = $1', [A(req), await hashPassword(String(b.password))]);
    }
    res.json({ ok: true });
  });

  const EDITABLE = ['setup_done', 'accounting', 'credit_made_then_removed', 'warn_minutes', 'critical_minutes', 'ready_visible_seconds', 'day_start_hour', 'maker_title',
    'release_mode', 'quick_service', 'pickup_minutes', 'aggregators', 'round_merge_sec', 'courses', 'course_auto_fire_min', 'rush_words', 'hide_modifiers', 'shift_positions', 'own_sale_pay', 'poster_shift', 'preorder_lead_min', 'preorder_min_ahead', 'pass_alert_min', 'target_minutes'];
  const withVenue = (s) => ({ ...s, currency: venueCurrency(s), timezone: venueTimeZone(s), aggregators: aggregatorRules(s) });
  // Delivery-service rules from the admin: name, words to look for, badge colour.
  function cleanAggregators(list) {
    if (!Array.isArray(list) || list.length > 12) return null;
    const out = [];
    for (const r of list) {
      const name = String(r?.name ?? '').trim().slice(0, 30);
      const match = String(r?.match ?? '').trim().slice(0, 200);
      const color = String(r?.color ?? '');
      if (!name || !match || !/^#[0-9a-f]{6}$/i.test(color)) return null;
      out.push({ name, match, color });
    }
    return out;
  }
  admin.get('/settings', async (req, res) => res.json(withVenue(await getSettings(A(req)))));
  admin.put('/settings', async (req, res) => {
    if (req.body?.accounting !== undefined && !['staff', 'off'].includes(req.body.accounting)) {
      return res.status(400).json({ error: 'accounting: staff или off' });
    }
    // Back to per-person accounting: the screens' own sessions must not keep marking portions.
    if (req.body?.accounting === 'staff') {
      await query('DELETE FROM kds_sessions WHERE employee_id IN (SELECT id FROM employees WHERE account_id = $1 AND device_id IS NOT NULL)', [A(req)]);
    }
    for (const [k, min, max, label] of [['warn_minutes', 1, 120, 'Жёлтая через: 1–120 минут'], ['critical_minutes', 1, 240, 'Красная через: 1–240 минут'],
      ['ready_visible_seconds', 5, 600, 'Готовые видны: 5–600 секунд'], ['day_start_hour', 0, 12, 'Начало дня: 0–12'], ['pickup_minutes', 1, 240, 'Экран выдачи: 1–240 минут']]) {
      if (req.body?.[k] === undefined) continue;
      const n = Number(req.body[k]);
      if (!Number.isFinite(n) || n < min || n > max) return res.status(400).json({ error: label });
      req.body[k] = Math.round(n);
    }
    if (req.body?.warn_minutes !== undefined && req.body?.critical_minutes !== undefined && req.body.critical_minutes < req.body.warn_minutes) return res.status(400).json({ error: 'Красная не раньше жёлтой' });
    if (req.body?.release_mode !== undefined && !['on_add', 'on_send'].includes(req.body.release_mode)) return res.status(400).json({ error: 'release_mode: on_add или on_send' });
    if (req.body?.maker_title !== undefined) { req.body.maker_title = String(req.body.maker_title).trim().slice(0, 40) || 'Сотрудник'; }
    for (const k of ['quick_service', 'credit_made_then_removed', 'setup_done']) if (req.body?.[k] !== undefined) req.body[k] = req.body[k] === true || req.body[k] === 'true';
    if (req.body?.courses !== undefined) {
      const c = req.body.courses;
      if (typeof c !== 'object' || c === null || Array.isArray(c)) return res.status(400).json({ error: 'courses: объект «категория → номер подачи»' });
      const clean = {};
      for (const [k, v] of Object.entries(c)) {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 9) return res.status(400).json({ error: `Подача для «${k}»: число от 1 до 9` });
        if (n > 1) clean[String(k).slice(0, 120)] = n; // 1 is the default: not stored
      }
      req.body.courses = clean;
    }
    if (req.body?.course_auto_fire_min !== undefined) {
      const n = Number(req.body.course_auto_fire_min);
      if (!Number.isFinite(n) || n < 0 || n > 180) return res.status(400).json({ error: 'Авто-огонь: от 0 до 180 минут' });
      req.body.course_auto_fire_min = Math.round(n);
    }
    if (req.body?.rush_words !== undefined) req.body.rush_words = String(req.body.rush_words).slice(0, 200);
    if (req.body?.hide_modifiers !== undefined) req.body.hide_modifiers = String(req.body.hide_modifiers).slice(0, 500);
    if (req.body?.shift_positions !== undefined) req.body.shift_positions = String(req.body.shift_positions).slice(0, 300);
    if (req.body?.own_sale_pay !== undefined && !['pay', 'none'].includes(req.body.own_sale_pay)) return res.status(400).json({ error: 'own_sale_pay: pay или none' });
    if (req.body?.poster_shift !== undefined) req.body.poster_shift = req.body.poster_shift === true || req.body.poster_shift === 'true';
    for (const [k, max, label] of [['preorder_lead_min', 240, 'Предзаказы: старт за 0–240 минут'], ['preorder_min_ahead', 1440, 'Предзаказ: срок дальше чем 0–1440 минут'], ['pass_alert_min', 60, 'Ждёт выдачи: 0–60 минут'], ['target_minutes', 120, 'Цель выдачи: 0–120 минут']]) {
      if (req.body?.[k] === undefined) continue;
      const n = Number(req.body[k]);
      if (!Number.isFinite(n) || n < 0 || n > max) return res.status(400).json({ error: label });
      req.body[k] = Math.round(n);
    }
    if (req.body?.round_merge_sec !== undefined) {
      const n = Number(req.body.round_merge_sec);
      if (!Number.isFinite(n) || n < 0 || n > 600) return res.status(400).json({ error: 'Объединение позиций: от 0 до 600 секунд' });
      req.body.round_merge_sec = Math.round(n);
    }
    if (req.body?.aggregators !== undefined) {
      const clean = cleanAggregators(req.body.aggregators);
      if (!clean) return res.status(400).json({ error: 'Агрегатор: нужны название, слова для поиска и цвет вида #00AAFF' });
      req.body.aggregators = clean;
    }
    await tx(async (c) => {
      for (const k of EDITABLE) {
        if (req.body?.[k] === undefined) continue;
        await c.query(
          `INSERT INTO settings (account_id, key, value) VALUES ($1,$2,$3)
           ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [A(req), k, JSON.stringify(req.body[k])]);
      }
      await audit(c, { accountId: A(req), actor: 'admin', action: 'settings_changed', details: Object.fromEntries(EDITABLE.filter((k) => req.body?.[k] !== undefined).map((k) => [k, req.body[k]])) });
    });
    notify(A(req));
    res.json(withVenue(await getSettings(A(req))));
  });

  // -- stations
  async function resolverFor(accountId) {
    const stations = (await query('SELECT * FROM stations WHERE account_id = $1', [accountId])).rows;
    const ws = new Map((await query('SELECT * FROM workshops WHERE account_id = $1', [accountId])).rows.map((w) => [w.poster_workshop_id, w.name]));
    return stationResolver(stations, ws);
  }
  const stationChanged = async (accountId) => {
    await engines.get(accountId)?.loadStations();
    notify(accountId);
  };

  admin.get('/stations', async (req, res) => {
    const { rows } = await query('SELECT * FROM stations WHERE account_id = $1 AND active ORDER BY sort, id', [A(req)]);
    res.json(rows.map((r) => ({ ...r, display: { ...STATION_DISPLAY, ...r.display } })));
  });
  admin.get('/stations/display-defaults', (req, res) => res.json(STATION_DISPLAY));
  admin.post('/stations', async (req, res) => {
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    if (!name) throw new ActionError('Укажите название станции', 400);
    const spot = b.spot_id == null || b.spot_id === '' ? null : Number(b.spot_id);
    if (spot !== null && !Number.isInteger(spot)) throw new ActionError('spot_id: номер точки Poster', 400);
    if (b.workshop_ids !== undefined && !(Array.isArray(b.workshop_ids) && b.workshop_ids.every((x) => Number.isInteger(Number(x))))) throw new ActionError('workshop_ids: список номеров цехов', 400);
    const { rows } = await query(
      `INSERT INTO stations (account_id, name, kind, workshop_ids, group_items, sort, spot_id)
       VALUES ($1,$2,$3,$4,$5,(SELECT COALESCE(max(sort),0)+1 FROM stations WHERE account_id = $1), $6) RETURNING *`,
      [A(req), name, b.kind === 'expo' ? 'expo' : 'prep', (b.workshop_ids ?? []).map(Number), !!b.group_items, spot]);
    await stationChanged(A(req));
    res.json(rows[0]);
  });
  admin.patch('/stations/:id', async (req, res) => {
    const b = req.body ?? {};
    const id = idOf(req.params.id);
    // Check everything first: nothing is written when any part of the request is wrong.
    if (b.name !== undefined && !String(b.name).trim()) throw new ActionError('Укажите название станции', 400);
    let display = null;
    if (b.display !== undefined) {
      if (typeof b.display !== 'object' || b.display === null || Array.isArray(b.display)) throw new ActionError('display: ожидается объект', 400);
      display = cleanStationDisplay(b.display);
      const rejected = Object.keys(b.display).filter((k) => !(k in display));
      if (rejected.length) throw new ActionError(`display: недопустимое значение ${rejected.join(', ')}`, 400);
    }
    if (b.spot_id !== undefined && b.spot_id !== null && b.spot_id !== '' && !Number.isInteger(Number(b.spot_id))) throw new ActionError('spot_id: номер точки Poster', 400);
    if (b.workshop_ids !== undefined && !(Array.isArray(b.workshop_ids) && b.workshop_ids.every((x) => Number.isInteger(Number(x))))) throw new ActionError('workshop_ids: список номеров цехов', 400);
    if (b.sort !== undefined && !Number.isInteger(Number(b.sort))) throw new ActionError('sort: целое число', 400);
    const fields = { name: b.name === undefined ? undefined : String(b.name).trim(), workshop_ids: b.workshop_ids?.map(Number), group_items: b.group_items === undefined ? undefined : !!b.group_items,
      sort: b.sort === undefined ? undefined : Number(b.sort),
      spot_id: b.spot_id === undefined ? undefined : (b.spot_id === null || b.spot_id === '' ? null : Number(b.spot_id)) };
    await tx(async (c) => {
      for (const [k, v] of Object.entries(fields)) {
        if (v !== undefined) await c.query(`UPDATE stations SET ${k} = $3 WHERE id = $1 AND account_id = $2`, [id, A(req), v]);
      }
      // Screen behaviour: merged into what is stored, so the admin can change one knob at a time.
      if (display) {
        await c.query(`UPDATE stations SET display = display || $3::jsonb WHERE id = $1 AND account_id = $2`,
          [id, A(req), JSON.stringify(display)]);
      }
    });
    await stationChanged(A(req));
    res.json({ ok: true });
  });
  admin.delete('/stations/:id', async (req, res) => {
    await query('UPDATE stations SET active = false WHERE id = $1 AND account_id = $2', [idOf(req.params.id), A(req)]);
    await query('UPDATE devices SET station_id = NULL WHERE station_id = $1 AND account_id = $2', [idOf(req.params.id), A(req)]);
    await stationChanged(A(req));
    res.json({ ok: true });
  });

  // Poster venues of this account; stations and registers may be tied to one.
  admin.get('/spots', async (req, res) => {
    res.json((await query('SELECT poster_spot_id AS id, name, address FROM spots WHERE account_id = $1 ORDER BY poster_spot_id', [A(req)])).rows);
  });
  // Poster categories in the menu, for the course mapping.
  admin.get('/categories', async (req, res) => {
    res.json((await query(
      `SELECT category_name AS name, count(*)::int AS products FROM products WHERE account_id = $1 AND category_name IS NOT NULL AND NOT hidden
       GROUP BY 1 ORDER BY 1`, [A(req)])).rows);
  });
  admin.get('/workshops', async (req, res) => {
    const resolve = await resolverFor(A(req));
    const rows = (await query('SELECT poster_workshop_id AS id, name FROM workshops WHERE account_id = $1 ORDER BY name', [A(req)])).rows;
    const spotIds = (await query('SELECT poster_spot_id AS id FROM spots WHERE account_id = $1', [A(req)])).rows.map((r) => r.id);
    res.json(rows.map((w) => ({ ...w, station_id: resolve(w.id), by_spot: Object.fromEntries(spotIds.map((sid) => [sid, resolve(w.id, sid)])) })));
  });

  // -- employees
  admin.get('/employees', async (req, res) => {
    res.json((await query(
      `SELECT id, poster_user_id, name, role_name, kds_access, active, pin_lookup IS NOT NULL AS has_pin
       FROM employees WHERE account_id = $1 ORDER BY active DESC, kds_access DESC, name`, [A(req)])).rows);
  });
  admin.post('/employees', async (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) return res.status(400).json({ error: 'Укажите имя' });
    const { rows } = await query(`INSERT INTO employees (account_id, name, kds_access) VALUES ($1, $2, true) RETURNING id`, [A(req), name]);
    res.json(rows[0]);
  });
  admin.patch('/employees/:id', async (req, res) => {
    const id = idOf(req.params.id);
    const a = A(req);
    const b = req.body ?? {};
    await tx(async (c) => {
      const own = (await c.query('SELECT id FROM employees WHERE id = $1 AND account_id = $2', [id, a])).rows[0];
      if (!own) throw new ActionError('Сотрудник не найден', 404);
      if (b.pin !== undefined) {
        if (b.pin === null || b.pin === '') {
          await c.query('UPDATE employees SET pin_lookup = NULL WHERE id = $1', [id]);
        } else {
          if (!/^\d{4}$/.test(String(b.pin))) throw new ActionError('PIN — ровно 4 цифры', 400);
          const lookup = pinLookup(a, b.pin);
          const taken = (await c.query('SELECT id FROM employees WHERE account_id = $1 AND pin_lookup = $2 AND id <> $3', [a, lookup, id])).rows[0];
          if (taken) throw new ActionError('Такой PIN уже у другого сотрудника', 409);
          await c.query('UPDATE employees SET pin_lookup = $2 WHERE id = $1', [id, lookup]);
        }
      }
      for (const k of ['name', 'kds_access', 'active']) {
        if (b[k] !== undefined) await c.query(`UPDATE employees SET ${k} = $2, updated_at = now() WHERE id = $1`, [id, b[k]]);
      }
      if (b.active === false || b.kds_access === false || b.pin !== undefined) await c.query('DELETE FROM kds_sessions WHERE employee_id = $1', [id]);
      await audit(c, { accountId: a, actor: 'admin', action: 'employee_changed', employeeId: id,
        details: { ...b, pin: b.pin === undefined ? undefined : '***' } });
    });
    res.json({ ok: true });
  });

  // -- products & rates
  admin.get('/products', async (req, res) => {
    const resolve = await resolverFor(A(req));
    const rows = (await query(
      `SELECT p.poster_product_id AS id, p.name, p.category_name, p.workshop_id, w.name AS workshop_name, r.rate,
              i.norm_seconds, i.recipe_note, jsonb_array_length(COALESCE(p.recipe, '[]')) AS ingredients,
              fact.median_sec, fact.samples
       FROM products p LEFT JOIN workshops w ON w.account_id = p.account_id AND w.poster_workshop_id = p.workshop_id
       LEFT JOIN product_rates r ON r.account_id = p.account_id AND r.poster_product_id = p.poster_product_id
       LEFT JOIN product_info i ON i.account_id = p.account_id AND i.poster_product_id = p.poster_product_id
       LEFT JOIN LATERAL (
         SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM u.ready_at - u.taken_at)))::int AS median_sec,
                count(*)::int AS samples
         FROM units u WHERE u.account_id = p.account_id AND u.poster_product_id = p.poster_product_id
           AND u.status = 'ready' AND u.ready_at > u.taken_at AND u.ready_at > now() - interval '30 days') fact ON true
       WHERE p.account_id = $1 AND NOT p.hidden ORDER BY p.category_name NULLS LAST, p.name`, [A(req)])).rows;
    const stationId = req.query.station_id ? Number(req.query.station_id) : null;
    res.json(rows.map((p) => ({ ...p, station_id: resolve(p.workshop_id) }))
      .filter((p) => p.station_id && (!stationId || p.station_id === stationId)));
  });
  admin.put('/rates/:productId', async (req, res) => {
    const rate = Number(req.body?.rate);
    if (!(rate >= 0)) return res.status(400).json({ error: 'Ставка должна быть числом ≥ 0' });
    await tx(async (c) => {
      await c.query(
        `INSERT INTO product_rates (account_id, poster_product_id, rate) VALUES ($1, $2, $3)
         ON CONFLICT (account_id, poster_product_id) DO UPDATE SET rate = EXCLUDED.rate, updated_at = now()`,
        [A(req), idOf(req.params.productId, 'product'), rate]);
      await audit(c, { accountId: A(req), actor: 'admin', action: 'rate_changed', details: { productId: idOf(req.params.productId, 'product'), rate } });
    });
    res.json({ ok: true });
  });

  // Piece rate per Poster category: used for products without a rate of their own,
  // and shows in the reports which category the extra pay is for.
  admin.get('/category-rates', async (req, res) => {
    res.json((await query(
      `SELECT c.name, r.rate, c.products FROM (SELECT category_name AS name, count(*)::int AS products FROM products
         WHERE account_id = $1 AND category_name IS NOT NULL AND NOT hidden GROUP BY 1) c
       LEFT JOIN category_rates r ON r.account_id = $1 AND r.category_name = c.name ORDER BY c.name`, [A(req)])).rows);
  });
  admin.put('/category-rates', async (req, res) => {
    const name = String(req.body?.name ?? '').trim().slice(0, 200);
    if (!name) throw new ActionError('Укажите категорию', 400);
    const raw = req.body?.rate;
    await tx(async (c) => {
      if (raw === null || raw === '') await c.query('DELETE FROM category_rates WHERE account_id = $1 AND category_name = $2', [A(req), name]);
      else {
        const rate = Number(raw);
        if (!(rate >= 0)) throw new ActionError('Ставка должна быть числом ≥ 0', 400);
        await c.query(`INSERT INTO category_rates (account_id, category_name, rate) VALUES ($1, $2, $3)
                       ON CONFLICT (account_id, category_name) DO UPDATE SET rate = EXCLUDED.rate, updated_at = now()`, [A(req), name, rate]);
      }
      await audit(c, { accountId: A(req), actor: 'admin', action: 'category_rate_changed', details: { category: name, rate: raw } });
    });
    res.json({ ok: true });
  });

  // Norm (seconds from "taken" to "ready") and the venue's own recipe note.
  admin.put('/products/:productId/info', async (req, res) => {
    const b = req.body ?? {};
    const norm = b.norm_seconds === undefined || b.norm_seconds === null || b.norm_seconds === '' ? null : Number(b.norm_seconds);
    if (norm !== null && !(norm > 0 && norm < 24 * 3600)) throw new ActionError('Норма — число секунд больше нуля', 400);
    await query(
      `INSERT INTO product_info (account_id, poster_product_id, norm_seconds, recipe_note) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, poster_product_id) DO UPDATE SET
         norm_seconds = CASE WHEN $5 THEN EXCLUDED.norm_seconds ELSE product_info.norm_seconds END,
         recipe_note = CASE WHEN $6 THEN EXCLUDED.recipe_note ELSE product_info.recipe_note END, updated_at = now()`,
      [A(req), idOf(req.params.productId, 'product'), norm ?? null, b.recipe_note ?? null, b.norm_seconds !== undefined, b.recipe_note !== undefined]);
    notify(A(req));
    res.json({ ok: true });
  });
  admin.post('/products/norms/suggest', async (req, res) => {
    res.json({ ok: true, updated: await suggestNorms(A(req), { overwrite: !!req.body?.overwrite }) });
  });
  admin.get('/products/:productId/recipe', async (req, res) => {
    const r = await getRecipe(A(req), idOf(req.params.productId, 'product'), engines.get(A(req)));
    if (!r) return res.status(404).json({ error: 'Позиция не найдена' });
    res.json(r);
  });

  // -- "Report a problem": text plus a snapshot of the venue right now, so support
  // sees screens online, sync health and the last errors without asking.
  admin.post('/feedback', async (req, res) => {
    const a = A(req);
    const message = String(req.body?.message ?? '').trim().slice(0, 4000);
    if (message.length < 5) throw new ActionError('Опишите, что случилось: хотя бы несколько слов', 400);
    const kind = req.body?.kind === 'idea' ? 'idea' : 'problem';
    const contact = String(req.body?.contact ?? '').trim().slice(0, 200) || null;
    const recent = (await query(`SELECT count(*)::int AS n FROM feedback WHERE account_id = $1 AND at > now() - interval '1 hour'`, [a])).rows[0].n;
    if (recent >= 20) throw new ActionError('Слишком много сообщений за час. Напишите позже.', 429);
    const devices = (await query(
      `SELECT name, last_seen_at > now() - interval '3 minutes' AS online, last_seen_at FROM devices WHERE account_id = $1 AND active ORDER BY id`, [a])).rows;
    const errors = (await query(`SELECT at, source, message FROM sync_log WHERE account_id = $1 AND level = 'error' ORDER BY at DESC LIMIT 5`, [a])).rows;
    const snapshot = { health: engines.health(a), devices, errors, page: String(req.body?.page ?? '').slice(0, 200), agent: String(req.headers['user-agent'] ?? '').slice(0, 200), app_version: String(req.body?.version ?? '').slice(0, 40) };
    const row = (await query(`INSERT INTO feedback (account_id, kind, message, contact, snapshot) VALUES ($1, $2, $3, $4, $5) RETURNING id, at`, [a, kind, message, contact, snapshot])).rows[0];
    await audit(pool, { accountId: a, actor: 'admin', action: 'feedback', details: { id: row.id, kind } });
    if (telegram && config.telegram.platformChatId) {
      const online = devices.filter((d) => d.online).length;
      const text = `${kind === 'idea' ? '💡' : '🆘'} ${req.account.name}: ${message}${contact ? `\nКонтакт: ${contact}` : ''}\nЭкраны в сети: ${online}/${devices.length}. Poster: ${snapshot.health?.ok ? 'ok' : (snapshot.health?.lastError ?? 'нет связи')}`;
      telegram.send(config.telegram.platformChatId, text).catch((err) => console.error('[feedback] telegram:', err.message));
    }
    res.json({ ok: true, id: row.id, at: row.at });
  });
  admin.get('/feedback', async (req, res) => {
    res.json((await query('SELECT id, at, kind, message, status, note FROM feedback WHERE account_id = $1 ORDER BY at DESC LIMIT 50', [A(req)])).rows);
  });

  // -- Telegram alerts
  admin.get('/telegram', async (req, res) => {
    const acc = (await query('SELECT telegram_chat_id FROM accounts WHERE id = $1', [A(req)])).rows[0];
    res.json({ enabled: !!telegram, linked: !!acc.telegram_chat_id, botUsername: telegram?.username ?? null });
  });
  admin.post('/telegram/link', async (req, res) => {
    if (!telegram) throw new ActionError('Telegram-бот не настроен на сервере', 409);
    const code = await createLinkCode(A(req));
    res.json({ code, url: telegram.username ? `https://t.me/${telegram.username}?start=${code}` : null });
  });
  admin.post('/telegram/unlink', async (req, res) => {
    await query('UPDATE accounts SET telegram_chat_id = NULL WHERE id = $1', [A(req)]);
    res.json({ ok: true });
  });
  admin.post('/telegram/test', async (req, res) => {
    const acc = (await query('SELECT telegram_chat_id, name FROM accounts WHERE id = $1', [A(req)])).rows[0];
    if (!telegram || !acc.telegram_chat_id) throw new ActionError('Telegram не подключён', 409);
    await telegram.send(acc.telegram_chat_id, `🔔 Проверка уведомлений KDS: ${acc.name}. Всё работает.`);
    res.json({ ok: true });
  });

  // -- devices
  admin.get('/devices', async (req, res) => {
    res.json((await query(
      `SELECT d.id, d.name, d.kind, d.station_id, s.name AS station_name, d.active, d.created_at, d.last_seen_at, d.poster_tablet_id, d.spot_id
       FROM devices d LEFT JOIN stations s ON s.id = d.station_id WHERE d.account_id = $1 ORDER BY d.id`, [A(req)])).rows);
  });
  const ownStation = async (accountId, stationId) => {
    if (stationId == null || stationId === '') return null;
    const s = (await query('SELECT id FROM stations WHERE id = $1 AND account_id = $2 AND active', [Number(stationId), accountId])).rows[0];
    if (!s) throw new ActionError('Станция не найдена', 404);
    return s.id;
  };
  // A new screen or register gets both a link (with a token) and a 6-digit
  // code valid for 15 minutes: open the link on the device, or type the code.
  admin.post('/devices', async (req, res) => {
    const token = newToken();
    const kind = req.body?.kind === 'pos' ? 'pos' : 'screen';
    const name = String(req.body?.name ?? '').trim() || (kind === 'pos' ? 'Касса Poster' : 'Экран');
    const stationId = await ownStation(A(req), req.body?.station_id);
    const { rows, code } = await withFreshCode((c) => query(
      `INSERT INTO devices (account_id, name, station_id, token_hash, kind, pair_code, pair_exp, spot_id)
       VALUES ($1,$2,$3,$4,$5,$6, now() + interval '15 minutes', $7) RETURNING id, name, kind`,
      [A(req), name, stationId, hmac(token), kind, c, intOrNull(req.body?.spot_id)]));
    res.json({ ...rows[0], token, pair_code: code });
  });
  // New code for an existing device (a replaced tablet). Pairing with it
  // issues a new token, so the old tablet is disconnected.
  admin.post('/devices/:id/code', async (req, res) => {
    const { rowCount, code } = await withFreshCode((c) => query(
      `UPDATE devices SET pair_code = $3, pair_exp = now() + interval '15 minutes' WHERE id = $1 AND account_id = $2 AND active`,
      [idOf(req.params.id), A(req), c]));
    if (!rowCount) throw new ActionError('Экран не найден', 404);
    res.json({ pair_code: code });
  });
  // Codes are unique across the installation while they live; a clash with a
  // live code is retried with another number, expired codes are swept first.
  async function withFreshCode(run) {
    await query('UPDATE devices SET pair_code = NULL, pair_exp = NULL WHERE pair_exp IS NOT NULL AND pair_exp < now()');
    for (let i = 0; i < 5; i++) {
      const code = newPairCode();
      try { return { ...(await run(code)), code }; } catch (err) { if (err.code !== '23505' || i === 4) throw err; }
    }
    throw new ActionError('Не удалось выдать код, попробуйте ещё раз', 500);
  }
  admin.patch('/devices/:id', async (req, res) => {
    const b = req.body ?? {};
    if (b.station_id !== undefined) {
      const stationId = await ownStation(A(req), b.station_id);
      await query('UPDATE devices SET station_id = $3 WHERE id = $1 AND account_id = $2', [idOf(req.params.id), A(req), stationId]);
    }
    // Which Poster venue this tablet stands in: its board shows that venue only.
    if (b.spot_id !== undefined) {
      if (b.spot_id !== null && b.spot_id !== '' && !Number.isInteger(Number(b.spot_id))) throw new ActionError('spot_id: номер точки Poster', 400);
      await query('UPDATE devices SET spot_id = $3 WHERE id = $1 AND account_id = $2', [idOf(req.params.id), A(req), intOrNull(b.spot_id)]);
    }
    notify(A(req));
    res.json({ ok: true });
  });
  admin.delete('/devices/:id', async (req, res) => {
    await query('UPDATE devices SET active = false WHERE id = $1 AND account_id = $2', [idOf(req.params.id), A(req)]);
    await query('DELETE FROM kds_sessions WHERE device_id IN (SELECT id FROM devices WHERE id = $1 AND account_id = $2)', [idOf(req.params.id), A(req)]);
    res.json({ ok: true });
  });

  // -- reports
  const REPORT_COLUMNS = {
    shifts: [['day', 'День'], ['employee', 'Сотрудник'], ['position', 'Позиция'], ['started', 'Начало'], ['ended', 'Последняя отметка'],
      ['portions', 'Порций'], ['own_portions', 'Из своих чеков'], ['earned', 'Начислено'], ['stations', 'Станции']],
    categories: [['employee', 'Сотрудник'], ['category', 'Категория'], ['positions', 'Позиция в смене'], ['portions', 'Порций'],
      ['own_portions', 'Из своих чеков'], ['rate', 'Ставка'], ['earned', 'Начислено']],
    makers: [['name', 'Сотрудник'], ['positions', 'Позиция в смене'], ['stations', 'Станции'], ['portions', 'Порций сделано'],
      ['own_portions', 'Из своих чеков'], ['others_portions', 'Из чужих чеков'], ['earned', 'Начислено'],
      ['without_rate', 'Порций без ставки'], ['checks', 'Чеков'], ['avg_make_sec', 'Ср. приготовление, сек'],
      ['avg_total_sec', 'Ср. от заказа до готовности, сек'], ['within_norm_pct', 'В норму, %'],
      ['made_then_removed', 'Сделано, затем удалено из чека']],
    sellers: [['name', 'Сотрудник'], ['checks', 'Закрыто чеков'], ['payed', 'Оплачено'], ['total', 'Сумма чеков'],
      ['avg_check', 'Средний чек'], ['kds_portions', 'Порций через KDS']],
    runners: [['name', 'Сотрудник'], ['tickets', 'Выдано заказов'], ['avg_wait_sec', 'Ср. ожидание на раздаче, сек'],
      ['avg_total_sec', 'Ср. от заказа до выдачи, сек']],
    stations: [['name', 'Станция'], ['portions', 'Порций'], ['avg_total_sec', 'Ср. время, сек'], ['p90_total_sec', '90% заказов быстрее, сек'],
      ['earned', 'Начислено'], ['people', 'Сотрудников']],
    hourly: [['hour', 'Час'], ['checks', 'Чеков'], ['portions', 'Порций'], ['avg_total_sec', 'Ср. время, сек'], ['p90_total_sec', '90% быстрее, сек'], ['within_target_pct', 'В цель, %']],
    products: [['name', 'Позиция'], ['station', 'Станция'], ['portions', 'Порций'], ['avg_total_sec', 'Ср. время, сек'],
      ['avg_make_sec', 'Ср. приготовление, сек'], ['norm_sec', 'Норма, сек'], ['within_norm_pct', 'В норму, %'], ['rate', 'Ставка'],
      ['made_then_removed', 'Сделано, затем удалено']],
    details: [['created_at', 'Заказано'], ['ready_at', 'Готово'], ['station', 'Станция'], ['check_id', 'Чек'], ['table_name', 'Стол'],
      ['name', 'Позиция'], ['modifiers', 'Модификатор'], ['sold_by', 'Продал'], ['taken_by', 'Взял'], ['made_by', 'Сделал'],
      ['served_by', 'Выдал'], ['status', 'Статус'], ['made_then_removed', 'Удалено после приготовления'], ['total_sec', 'Время, сек'],
      ['rate', 'Ставка']],
  };
  admin.get('/reports/:kind', async (req, res) => {
    const fn = REPORTS[req.params.kind];
    if (!fn) return res.status(404).json({ error: 'Нет такого отчёта' });
    const { from, to, employee_id: employeeId, station_id: stationId, format, weekday } = req.query;
    const data = await fn({ accountId: A(req), from, to, employeeId, stationId, weekday });
    if (format === 'csv' && REPORT_COLUMNS[req.params.kind]) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.kind}_${from}_${to}.csv"`);
      return res.send(toCsv(data, REPORT_COLUMNS[req.params.kind], venueTimeZone(await getSettings(A(req)))));
    }
    res.json(data);
  });

  // Manual correction, e.g. "Ivan made it but Petr tapped by mistake". Always audited.
  admin.post('/units/:id/reassign', async (req, res) => {
    const id = idOf(req.params.id);
    const a = A(req);
    const employeeId = Number(req.body?.employee_id);
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) return res.status(400).json({ error: 'Укажите причину исправления' });
    await tx(async (c) => {
      const u = (await c.query(
        `SELECT u.id, u.ready_by, t.poster_transaction_id FROM units u JOIN transactions t ON t.id = u.transaction_id
         WHERE u.id = $1 AND u.account_id = $2 FOR UPDATE OF u`, [id, a])).rows[0];
      if (!u || !u.ready_by) throw new ActionError('Позиция ещё не отмечена готовой', 409);
      const emp = (await c.query('SELECT id FROM employees WHERE id = $1 AND account_id = $2', [employeeId, a])).rows[0];
      if (!emp) throw new ActionError('Сотрудник не найден', 404);
      await c.query('UPDATE units SET ready_by = $2 WHERE id = $1', [id, employeeId]);
      await audit(c, { accountId: a, actor: 'admin', action: 'admin_reassign', unitId: id, transactionId: u.poster_transaction_id,
        details: { from: u.ready_by, to: employeeId, reason } });
    });
    res.json({ ok: true });
  });

  // -- sync & diagnostics
  const engineOf = (req) => {
    const e = engines.get(A(req));
    if (!e) throw new ActionError('Poster не подключён', 409);
    return e;
  };
  admin.post('/sync/catalog', async (req, res) => {
    await engineOf(req).syncCatalog();
    res.json({ ok: true });
  });
  admin.post('/sync/backfill', async (req, res) => {
    const from = new Date(req.body?.from);
    const to = new Date(req.body?.to);
    if (Number.isNaN(+from) || Number.isNaN(+to) || to < from || to - from > 93 * 24 * 3600e3) {
      return res.status(400).json({ error: 'Период до 3 месяцев' });
    }
    res.json({ ok: true, checks: await engineOf(req).backfill(from, to) });
  });

  admin.get('/webhooks', async (req, res) => {
    res.json((await query('SELECT * FROM webhook_log WHERE account_id = $1 ORDER BY id DESC LIMIT 100', [A(req)])).rows);
  });
  admin.get('/audit', async (req, res) => {
    res.json((await query(
      `SELECT a.*, e.name AS employee_name, d.name AS device_name, u.name AS unit_name
       FROM audit_log a LEFT JOIN employees e ON e.id = a.employee_id
       LEFT JOIN devices d ON d.id = a.device_id LEFT JOIN units u ON u.id = a.unit_id
       WHERE a.account_id = $1 AND (($2::bigint IS NULL AND $3::bigint IS NULL) OR a.unit_id = $2 OR a.transaction_id = $3)
       ORDER BY a.id DESC LIMIT 300`, [A(req), req.query.unit_id ? idOf(req.query.unit_id, 'unit_id') : null, req.query.check_id ? idOf(req.query.check_id, 'check_id') : null])).rows);
  });

  app.use('/api/admin', admin);

  // ---- Platform owner: all venues of this installation ----------------------------
  app.post('/api/platform/login', (req, res) => {
    const keys = [`ip:${req.ip}`, 'platform'];
    if (!loginAllowed(...keys)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут.' });
    const v = platformLogin(req.body?.password);
    if (!v) { loginFailed(...keys); return res.status(401).json({ error: 'Неверный пароль' }); }
    setSessionCookie(res, 'platform', v);
    res.json({ ok: true });
  });
  const platform = express.Router();
  platform.use(requirePlatform);
  // Everything the platform owner needs at a glance: sync state, screens
  // online, last order, errors in the last day, per venue. A dealer gets the
  // same rows for their own venues only.
  async function accountsOverview(partnerId = null) {
    const { rows } = await query(
      `SELECT a.id, a.name, a.poster_account, a.pos_kind, a.active, a.created_at, a.poster_token IS NOT NULL AS connected, a.partner_id,
         (SELECT p.name FROM partners p WHERE p.id = a.partner_id) AS partner_name,
         (SELECT count(*)::int FROM devices d WHERE d.account_id = a.id AND d.active) AS devices,
         (SELECT count(*)::int FROM devices d WHERE d.account_id = a.id AND d.active AND d.last_seen_at > now() - interval '3 minutes') AS devices_online,
         (SELECT max(d.last_seen_at) FROM devices d WHERE d.account_id = a.id) AS last_screen_at,
         (SELECT count(*)::int FROM units u WHERE u.account_id = a.id AND u.created_at > now() - interval '1 day') AS portions_24h,
         (SELECT max(t.created_at) FROM tickets t WHERE t.account_id = a.id) AS last_order_at,
         (SELECT count(*)::int FROM tickets t WHERE t.account_id = a.id AND t.served_at IS NULL AND t.created_at > now() - interval '1 day') AS open_tickets,
         (SELECT count(*)::int FROM tickets t WHERE t.account_id = a.id AND t.notified_at > now() - interval '1 day') AS notices_24h,
         (SELECT count(*)::int FROM tickets t WHERE t.account_id = a.id AND t.created_at > now() - interval '1 day'
            AND EXISTS (SELECT 1 FROM units u WHERE u.ticket_id = t.id AND u.status = 'ready')
            AND NOT EXISTS (SELECT 1 FROM units u WHERE u.ticket_id = t.id AND u.status IN ('new', 'taken'))) AS ready_tickets_24h,
         (SELECT count(*)::int FROM sync_log l WHERE l.account_id = a.id AND l.level = 'error' AND l.at > now() - interval '1 day') AS errors_24h,
         (SELECT count(*)::int FROM webhook_log w WHERE w.account_id = a.id AND w.received_at > now() - interval '1 day') AS webhooks_24h,
         (SELECT count(*)::int FROM employees e WHERE e.account_id = a.id AND e.active AND e.pin_lookup IS NOT NULL) AS staff_with_pin,
         (SELECT count(*)::int FROM feedback f WHERE f.account_id = a.id AND f.status = 'new') AS feedback_new
       FROM accounts a WHERE ($1::int IS NULL OR a.partner_id = $1) ORDER BY a.id`, [partnerId]);
    return rows.map((r) => ({ ...r, health: engines.health(r.id) }));
  }
  platform.get('/accounts', async (req, res) => res.json(await accountsOverview()));
  // Recent errors: one venue, or every venue when id is "all".
  async function accountLog(accountId, partnerId = null) {
    const { rows } = await query(
      `SELECT l.id, l.account_id, a.name AS account_name, l.at, l.level, l.source, l.message
       FROM sync_log l JOIN accounts a ON a.id = l.account_id
       WHERE ($1::int IS NULL OR l.account_id = $1) AND ($2::int IS NULL OR a.partner_id = $2) ORDER BY l.at DESC LIMIT 200`, [accountId, partnerId]);
    return rows;
  }
  platform.get('/accounts/:id/log', async (req, res) => res.json(await accountLog(req.params.id === 'all' ? null : idOf(req.params.id))));
  // Ask the venue's POS right now: proves the token and shows what it sees.
  async function checkVenue(id, res) {
    const engine = engines.get(id);
    if (!engine) return res.json({ ok: false, error: 'Касса не подключена: нет токена или заведение отключено' });
    const started = Date.now();
    try {
      const [settings, products, workshops] = await Promise.all([
        engine.poster.getSettings?.().catch((e) => ({ error: e.message })) ?? null,
        engine.poster.getProducts(), engine.poster.getWorkshops().catch(() => []),
      ]);
      const open = await engine.poster.getTransactions({ ...engine.window(), status: 1 });
      res.json({ ok: true, ms: Date.now() - started, products: products.length, workshops: workshops.map((w) => w.workshop_name ?? w.name ?? w.workshop_id),
        open_checks: open.length, timezone: settings?.timezones ?? settings?.timezone ?? null, currency: settings?.currency ?? null,
        health: engine.getHealth() });
    } catch (err) {
      logEvent(id, 'error', 'check', err.message);
      res.json({ ok: false, ms: Date.now() - started, error: err.message, health: engine.getHealth() });
    }
  }
  platform.post('/accounts/:id/check', (req, res) => checkVenue(idOf(req.params.id), res));
  platform.post('/accounts', async (req, res) => {
    const b = req.body ?? {};
    if (!String(b.name ?? '').trim()) throw new ActionError('Укажите название', 400);
    const acc = await createAccount({
      name: String(b.name).trim(), posterAccount: b.poster_account ? String(b.poster_account).trim() : null,
      token: b.token || null, password: b.password || null, preset: PRESETS.includes(b.preset) ? b.preset : 'bar',
      posKind: POS_KINDS.includes(b.pos_kind) ? b.pos_kind : 'poster',
    });
    await engines.restart(acc.id);
    res.json(acc);
  });
  platform.patch('/accounts/:id', async (req, res) => {
    const id = idOf(req.params.id);
    const b = req.body ?? {};
    if (b.active !== undefined) await query('UPDATE accounts SET active = $2, updated_at = now() WHERE id = $1', [id, !!b.active]);
    if (b.token) {
      const kind = (await query('SELECT pos_kind FROM accounts WHERE id = $1', [id])).rows[0]?.pos_kind;
      await query('UPDATE accounts SET poster_token = $2, updated_at = now() WHERE id = $1', [id, keyToStore(kind, String(b.token))]);
    }
    if (b.password) await query('UPDATE accounts SET admin_password = $2 WHERE id = $1', [id, await hashPassword(String(b.password))]);
    if (b.partner_id !== undefined) {
      const pid = b.partner_id === null || b.partner_id === '' ? null : idOf(b.partner_id, 'partner_id');
      if (pid && !(await query('SELECT 1 FROM partners WHERE id = $1', [pid])).rowCount) throw new ActionError('Партнёр не найден', 404);
      await query('UPDATE accounts SET partner_id = $2, updated_at = now() WHERE id = $1', [id, pid]);
      await audit(pool, { accountId: id, actor: 'platform', action: 'partner_set', details: { partner_id: pid } });
    }
    await engines.restart(id);
    res.json({ ok: true });
  });
  // -- dealers: who resells and supports which venues
  const partnerRow = (p) => ({ id: p.id, name: p.name, code: p.code, contact: p.contact, active: p.active, created_at: p.created_at, venues: p.venues, signup_url: `${config.publicUrl}/?partner=${p.code}` });
  platform.get('/partners', async (req, res) => {
    const { rows } = await query(`SELECT p.*, (SELECT count(*)::int FROM accounts a WHERE a.partner_id = p.id) AS venues FROM partners p ORDER BY p.id`);
    res.json(rows.map(partnerRow));
  });
  platform.post('/partners', async (req, res) => {
    const b = req.body ?? {};
    const name = String(b.name ?? '').trim();
    const code = String(b.code ?? '').trim().toLowerCase();
    const password = String(b.password ?? '');
    if (!name) throw new ActionError('Укажите название партнёра', 400);
    if (!PARTNER_CODE.test(code)) throw new ActionError('Код: латинские буквы, цифры и дефис, от 2 до 24 знаков', 400);
    if (password.length < 8) throw new ActionError('Пароль партнёра: не короче 8 знаков', 400);
    if ((await query('SELECT 1 FROM partners WHERE code = $1', [code])).rowCount) throw new ActionError('Такой код уже занят', 409);
    const { rows } = await query('INSERT INTO partners (name, code, password, contact) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, code, await hashPassword(password), String(b.contact ?? '').trim().slice(0, 200) || null]);
    res.json(partnerRow({ ...rows[0], venues: 0 }));
  });
  platform.patch('/partners/:id', async (req, res) => {
    const id = idOf(req.params.id, 'partner');
    const b = req.body ?? {};
    if (!(await query('SELECT 1 FROM partners WHERE id = $1', [id])).rowCount) throw new ActionError('Партнёр не найден', 404);
    if (b.active !== undefined) await query('UPDATE partners SET active = $2 WHERE id = $1', [id, !!b.active]);
    if (b.name) await query('UPDATE partners SET name = $2 WHERE id = $1', [id, String(b.name).trim().slice(0, 100)]);
    if (b.contact !== undefined) await query('UPDATE partners SET contact = $2 WHERE id = $1', [id, String(b.contact ?? '').trim().slice(0, 200) || null]);
    if (b.password) {
      if (String(b.password).length < 8) throw new ActionError('Пароль партнёра: не короче 8 знаков', 400);
      await query('UPDATE partners SET password = $2 WHERE id = $1', [id, await hashPassword(String(b.password))]);
    }
    res.json({ ok: true });
  });
  // -- problem reports from venue admin panels
  platform.get('/feedback', async (req, res) => {
    const { rows } = await query(
      `SELECT f.*, a.name AS account_name, a.partner_id FROM feedback f JOIN accounts a ON a.id = f.account_id
       WHERE ($1::text IS NULL OR f.status = $1) ORDER BY f.at DESC LIMIT 200`, [req.query.status === 'new' ? 'new' : null]);
    res.json(rows);
  });
  platform.patch('/feedback/:id', async (req, res) => {
    const id = idOf(req.params.id, 'feedback');
    const b = req.body ?? {};
    const status = b.status === 'done' ? 'done' : b.status === 'new' ? 'new' : null;
    const r = await query(`UPDATE feedback SET status = COALESCE($2, status), note = COALESCE($3, note) WHERE id = $1`,
      [id, status, b.note !== undefined ? String(b.note).slice(0, 2000) : null]);
    if (!r.rowCount) throw new ActionError('Сообщение не найдено', 404);
    res.json({ ok: true });
  });
  // Poster application keys: entered here once, used by OAuth and webhooks.
  platform.get('/settings', (req, res) => res.json(describePlatformSettings()));
  // The error journal and the platform's own Telegram chat.
  platform.get('/errors', async (req, res) => res.json(await listErrors({ resolved: req.query.resolved === '1' })));
  platform.post('/errors/:id/resolve', async (req, res) => res.json({ ok: await resolveError(idOf(req.params.id)) }));
  platform.post('/telegram/code', async (req, res) => {
    if (!telegram || !config.telegram.botToken) throw new ActionError('Сначала введите токен бота Telegram', 400);
    res.json({ ...(await newPlatformTelegramCode()), bot: telegram.username ?? null });
  });
  platform.put('/settings', async (req, res) => {
    const b = req.body ?? {};
    if (b.poster_app_id !== undefined && String(b.poster_app_id).trim() && !/^\d{1,12}$/.test(String(b.poster_app_id).trim())) {
      throw new ActionError('Application Id — это число из аккаунта разработчика Poster', 400);
    }
    await savePlatformSettings({ poster_app_id: b.poster_app_id, poster_app_secret: b.poster_app_secret });
    // the bot token is checked with Telegram before it is kept; the page never sees it again
    if (typeof b.telegram_bot_token === 'string' && b.telegram_bot_token.trim()) {
      const token = b.telegram_bot_token.trim();
      if (!/^\d{5,15}:[A-Za-z0-9_-]{30,}$/.test(token)) throw new ActionError('Это не похоже на токен бота: он выглядит как 123456789:AAE…', 400);
      const me = await fetch(`${config.telegram.apiUrl}/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => null);
      if (!me?.ok) throw new ActionError('Telegram не принял токен. Скопируйте его из @BotFather целиком.', 400);
      await savePlatformSettings({ telegram_bot_token: token });
      if (telegram) telegram.username = me.result?.username ?? null;
    }
    res.json(describePlatformSettings());
  });
  // Build the register app with this server's address and hand it to Poster.
  platform.post('/pos-app/upload', async (req, res) => {
    if (!config.poster.appId || !config.poster.appSecret) throw new ActionError('Сначала сохраните Application Id и Secret приложения Poster', 400);
    const { bytes } = await uploadBundle({ appId: config.poster.appId, appSecret: config.poster.appSecret, kdsUrl: config.publicUrl });
    await savePlatformSettings({ pos_app_uploaded_at: new Date().toISOString() });
    res.json({ ok: true, bytes, uploaded_at: describePlatformSettings().pos_app_uploaded_at });
  });
  // Open a venue's admin panel to help them set it up.
  async function impersonate(req, res, id, actor, partnerId = null) {
    const acc = (await query('SELECT id FROM accounts WHERE id = $1 AND ($2::int IS NULL OR partner_id = $2)', [id, partnerId])).rows[0];
    if (!acc) return res.status(404).json({ error: 'Заведение не найдено' });
    await audit(pool, { accountId: id, actor, action: 'impersonate', details: { ip: req.ip, partner_id: partnerId } });
    setSessionCookie(res, 'admin', await adminSession(id), 3600);
    res.json({ ok: true });
  }
  platform.post('/accounts/:id/impersonate', (req, res) => impersonate(req, res, idOf(req.params.id), 'platform'));
  platform.post('/logout', (req, res) => { setSessionCookie(res, 'platform', 'x', 0); res.json({ ok: true }); });
  app.use('/api/platform', platform);

  // ---- Dealers (partners): their own venues only -------------------------------
  app.post('/api/partner/login', async (req, res) => {
    const code = String(req.body?.code ?? '').trim().toLowerCase();
    const keys = [`ip:${req.ip}`, `partner:${code}`];
    if (!loginAllowed(...keys)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 15 минут.' });
    const v = await partnerLogin(code, req.body?.password);
    if (!v) { loginFailed(...keys); return res.status(401).json({ error: 'Неверный код или пароль' }); }
    setSessionCookie(res, 'partner', v);
    res.json({ ok: true });
  });
  const partner = express.Router();
  partner.use(requirePartner);
  partner.get('/me', (req, res) => res.json({ ...req.partner, signup_url: `${config.publicUrl}/?partner=${req.partner.code}` }));
  partner.get('/accounts', async (req, res) => res.json(await accountsOverview(req.partner.id)));
  const ownVenue = async (req) => {
    const id = idOf(req.params.id);
    if (!(await query('SELECT 1 FROM accounts WHERE id = $1 AND partner_id = $2', [id, req.partner.id])).rowCount) throw new ActionError('Заведение не найдено', 404);
    return id;
  };
  partner.get('/accounts/:id/log', async (req, res) => res.json(await accountLog(req.params.id === 'all' ? null : await ownVenue(req), req.partner.id)));
  partner.post('/accounts/:id/check', async (req, res) => checkVenue(await ownVenue(req), res));
  partner.post('/accounts/:id/impersonate', async (req, res) => impersonate(req, res, idOf(req.params.id), `partner:${req.partner.id}`, req.partner.id));
  partner.get('/feedback', async (req, res) => {
    const { rows } = await query(
      `SELECT f.id, f.account_id, f.at, f.kind, f.message, f.contact, f.status, f.note, a.name AS account_name
       FROM feedback f JOIN accounts a ON a.id = f.account_id WHERE a.partner_id = $1 ORDER BY f.at DESC LIMIT 200`, [req.partner.id]);
    res.json(rows);
  });
  partner.post('/logout', (req, res) => { setSessionCookie(res, 'partner', 'x', 0); res.json({ ok: true }); });
  app.use('/api/partner', partner);

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status ?? 500;
    if (status >= 500) {
      console.error('[http]', err);
      recordError({ source: 'server', accountId: req.account?.id ?? req.device?.account_id ?? null, message: err.message, stack: err.stack,
        context: { path: `${req.method} ${req.baseUrl}${req.route?.path ?? req.path}`, device: req.device?.name ?? null } });
    }
    res.status(status).json({ error: status >= 500 && !err.expose ? 'Внутренняя ошибка сервера' : err.message });
  });

  return app;
}
