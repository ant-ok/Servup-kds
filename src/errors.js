// The error journal. Every error, wherever it happens, becomes one row per kind:
// a fingerprint of where it came from and what it says, numbers and ids stripped,
// so "check 433493 not found" and "check 433494 not found" are the same row with
// count 2. A new kind, or a resolved one that comes back, goes to the platform's
// Telegram chat, at most once per kind in 30 minutes and 20 messages an hour.
import crypto from 'node:crypto';
import { query } from './db.js';
import { config } from './config.js';

const SOURCES = new Set(['server', 'sync', 'screen', 'admin', 'platform', 'partner', 'pickup', 'pos', 'site', 'downloads']);
// Noise a browser throws that says nothing about our code.
const NOISE = /ResizeObserver loop|Non-Error promise rejection captured|chrome-extension:|moz-extension:|safari-extension:/i;

let sendAlert = null; // (text) => Promise, set by the server once Telegram is up
export const setErrorAlerts = (fn) => { sendAlert = fn; };

const shape = (msg) => String(msg ?? '').replace(/\b[0-9a-f]{8,}\b/gi, '#').replace(/\d+/g, '0').replace(/\s+/g, ' ').trim().slice(0, 300);
// the first frame of our own code says where; line numbers move with every release, so they are left out
const whereOf = (stack) => (String(stack ?? '').split('\n').map((l) => l.trim()).find((l) => /^at |@/.test(l) && !/node_modules|node:internal/.test(l)) ?? '')
  .replace(/:\d+(:\d+)?\)?$/, '').replace(/\?.*$/, '').slice(0, 200);
export const fingerprintOf = ({ source, accountId, message, stack }) =>
  crypto.createHash('sha1').update([source, accountId ?? '', shape(message), whereOf(stack)].join('|')).digest('hex');

const alertedAt = new Map();
let hourStart = 0; let hourCount = 0;
function alertAllowed(fp) {
  const now = Date.now();
  if (now - hourStart > 3600e3) { hourStart = now; hourCount = 0; }
  if (hourCount >= 20 || now - (alertedAt.get(fp) ?? 0) < 30 * 60e3) return false;
  alertedAt.set(fp, now); hourCount++;
  if (alertedAt.size > 2000) for (const [k, t] of alertedAt) if (now - t > 30 * 60e3) alertedAt.delete(k);
  return true;
}

export async function recordError({ source, accountId = null, message, stack = null, context = null }) {
  try {
    if (!SOURCES.has(source)) source = 'site';
    const text = String(message ?? '').slice(0, 1000) || 'Ошибка без текста';
    if (NOISE.test(text) || NOISE.test(String(stack ?? ''))) return null;
    const fp = fingerprintOf({ source, accountId, message: text, stack });
    const { rows } = await query(
      `INSERT INTO error_log (fingerprint, source, account_id, message, stack, context)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (fingerprint) DO UPDATE SET count = error_log.count + 1, last_at = now(), message = EXCLUDED.message,
         stack = COALESCE(EXCLUDED.stack, error_log.stack), context = EXCLUDED.context, resolved_at = NULL
       RETURNING id, count, (xmax = 0) AS inserted,
         (SELECT resolved_at FROM error_log e WHERE e.fingerprint = $1) AS was_resolved`,
      [fp, source, accountId, text, stack ? String(stack).slice(0, 4000) : null, context ? JSON.stringify(context).slice(0, 4000) : null]);
    const r = rows[0];
    if ((r.inserted || r.was_resolved) && sendAlert && alertAllowed(fp)) {
      const venue = accountId ? (await query('SELECT name FROM accounts WHERE id = $1', [accountId])).rows[0]?.name : null;
      const where = context?.page || context?.path || context?.device || '';
      sendAlert(`🐞 ${r.inserted ? 'Новая ошибка' : 'Ошибка вернулась'} · ${source}${venue ? ` · ${venue}` : ''}${where ? ` · ${String(where).slice(0, 80)}` : ''}\n${text.slice(0, 300)}`)
        .catch((err) => console.error('[errors] telegram:', err.message));
    }
    return r;
  } catch (err) {
    // the journal must never break what it watches
    console.error('[errors] could not record:', err.message, '| original:', String(message).slice(0, 200));
    return null;
  }
}

export async function listErrors({ resolved = false, limit = 200 } = {}) {
  return (await query(
    `SELECT e.id, e.source, e.account_id, a.name AS venue, e.message, e.stack, e.context, e.count, e.first_at, e.last_at, e.resolved_at
     FROM error_log e LEFT JOIN accounts a ON a.id = e.account_id
     WHERE ($1::boolean OR e.resolved_at IS NULL) ORDER BY e.last_at DESC LIMIT $2`, [resolved, Math.min(500, limit)])).rows;
}

export const resolveError = async (id) => (await query('UPDATE error_log SET resolved_at = now() WHERE id = $1 RETURNING id', [id])).rowCount > 0;

// Resolved rows go after a month, anything after three.
export const pruneErrors = () => query(`DELETE FROM error_log WHERE (resolved_at IS NOT NULL AND last_at < now() - interval '30 days') OR last_at < now() - interval '90 days'`);

export const errorAlertTarget = () => config.telegram.platformChatId || null;
