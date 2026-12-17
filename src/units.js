// What staff do on the screens. Each unit is one portion; whoever marks it
// "ready" gets the credit and the piece rate in force at that moment.
import { config } from './config.js';
import { STATION_DISPLAY } from './accounts.js';
import { tx, query, audit, getSettings } from './db.js';
import { venueTimeZone } from './sync/engine.js';
import { orderSource } from './poster/normalize.js';
import { hmac, newToken, pinLookup } from './auth.js';

export class ActionError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

// A screen's own sign-in (classic KDS) lives as long as the screen is used: a month,
// renewed on every action. People sign in for a shift (KDS_SESSION_HOURS).
const SCREEN_SESSION_HOURS = 24 * 30;
async function openSession(c, emp, device, action = 'shift_login', position = null, hours = config.kds.sessionHours) {
  const token = newToken();
  await c.query(
    `INSERT INTO kds_sessions (token_hash, employee_id, device_id, expires_at, position)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)`,
    [hmac(token), emp.id, device.id, hours, position],
  );
  await audit(c, { accountId: device.account_id, actor: 'employee', employeeId: emp.id, deviceId: device.id, action, details: position ? { position } : null });
  return { token, employee: { id: emp.id, name: emp.name, position } };
}

// ---- Poster sign-in = on the KDS shift (setting poster_shift) ---------------------------------
// The paired register says who is signed in to Poster there. That person is on shift
// until the next business day starts (or until they end it on a screen); every screen
// of the venue gets its own sign-in for them, no PIN.
const nextDayStart = (tz, hour) => `(${dayStartSql(tz, hour)} + interval '1 day')`;
// `fresh`: the register saw a real sign-in (PIN, a switch of the user, a new cash shift),
// not the 30-second repeat. Only a fresh sign-in brings back someone whose shift was ended
// today by hand (long press on a screen) or by closing the cash shift.
export async function posterPresence(device, { posterUserId, name, fresh = false }) {
  const s = await getSettings(device.account_id);
  if (!s.poster_shift || s.accounting === 'off' || device.kind !== 'pos') return { on: false };
  const uid = Number(posterUserId);
  if (!Number.isInteger(uid) || uid <= 0) throw new ActionError('Нет пользователя кассы', 400);
  return tx(async (c) => {
    let emp = (await c.query('SELECT id, name, active, kds_access FROM employees WHERE account_id = $1 AND poster_user_id = $2', [device.account_id, uid])).rows[0];
    if (!emp) {
      emp = (await c.query(`INSERT INTO employees (account_id, poster_user_id, name, kds_access) VALUES ($1, $2, $3, true) RETURNING id, name, active, kds_access`,
        [device.account_id, uid, String(name || `Сотрудник #${uid}`).slice(0, 80)])).rows[0];
    }
    // «KDS access» off in the admin: a cashier or a manager at the register stays off the screens
    if (!emp.active || !emp.kds_access) return { on: false };
    const tz = venueTimeZone(s); const hour = Number(s.day_start_hour ?? 6);
    // a live sign-in is renewed up to the end of the business day, never past it
    const kept = await c.query(`UPDATE kds_sessions SET expires_at = ${nextDayStart('$3', '$4')}
      WHERE employee_id = $1 AND device_id = $2 AND source = 'poster' AND expires_at > now() RETURNING token_hash`, [emp.id, device.id, tz, hour]);
    if (!kept.rowCount) {
      if (!fresh) {
        // ended today before the business day was over: by hand or by the closed cash shift
        const ended = (await c.query(`SELECT 1 FROM kds_sessions WHERE employee_id = $1 AND source = 'poster'
          AND expires_at <= now() AND expires_at > ${dayStartSql('$2', '$3')} LIMIT 1`, [emp.id, tz, hour])).rowCount;
        if (ended) return { on: false, ended: true };
      }
      await c.query(`INSERT INTO kds_sessions (token_hash, employee_id, device_id, expires_at, source) VALUES ($1, $2, $3, ${nextDayStart('$4', '$5')}, 'poster')`,
        [hmac(newToken()), emp.id, device.id, tz, hour]);
      await audit(c, { accountId: device.account_id, actor: 'employee', employeeId: emp.id, deviceId: device.id, action: 'poster_shift' });
    }
    return { on: true, employee: { id: emp.id, name: emp.name }, started: !kept.rowCount };
  });
}

// For a screen: who is on shift through Poster, with a sign-in of this screen for each
// one it has not got yet, and who of those it has is no longer on shift.
export async function shiftStaff(device, have = []) {
  const s = await getSettings(device.account_id);
  const known = new Set((Array.isArray(have) ? have : []).map(Number).filter(Number.isInteger));
  if (!s.poster_shift || s.accounting === 'off' || device.kind === 'pos') return { staff: [], gone: [...known] };
  return tx(async (c) => {
    const present = (await c.query(
      `SELECT e.id, e.name, max(p.expires_at) AS until FROM kds_sessions p JOIN employees e ON e.id = p.employee_id JOIN devices rd ON rd.id = p.device_id
       WHERE e.account_id = $1 AND p.source = 'poster' AND p.expires_at > now() AND e.active AND rd.active
         AND ($2::int IS NULL OR rd.spot_id IS NULL OR rd.spot_id = $2)
       GROUP BY e.id, e.name ORDER BY min(p.created_at)`, [device.account_id, device.spot_id ?? null])).rows;
    const staff = [];
    for (const p of present) {
      // the screen already has them with a live sign-in of its own (from Poster or a PIN)
      const live = known.has(p.id) && (await c.query(
        `SELECT 1 FROM kds_sessions WHERE employee_id = $1 AND device_id = $2 AND source IS DISTINCT FROM 'poster' AND expires_at > now() LIMIT 1`,
        [p.id, device.id])).rowCount;
      if (live) { staff.push({ id: p.id, name: p.name }); continue; }
      const token = newToken();
      // the position picked earlier today (another screen, a reload, Poster sign-in again) is kept:
      // the journal keeps every pick, sign-ins come and go
      const position = (await c.query(
        `SELECT details->>'position' AS position FROM audit_log WHERE account_id = $1 AND employee_id = $2 AND action = 'shift_position'
           AND at >= ${dayStartSql('$3', '$4')} ORDER BY at DESC LIMIT 1`,
        [device.account_id, p.id, venueTimeZone(s), Number(s.day_start_hour ?? 6)])).rows[0]?.position ?? null;
      await c.query(`INSERT INTO kds_sessions (token_hash, employee_id, device_id, expires_at, source, position) VALUES ($1, $2, $3, $4, 'auto', $5)`,
        [hmac(token), p.id, device.id, p.until, position]);
      staff.push({ id: p.id, name: p.name, token, position });
    }
    const ids = new Set(present.map((p) => p.id));
    return { staff, gone: [...known].filter((id) => !ids.has(id)) };
  });
}

// Ending the shift on a screen ends the Poster presence too (it comes back if they sign in to Poster again).
export async function endPosterShift(accountId, employeeId) {
  // closed, not deleted: the register's 30-second repeat must not put them back today
  await query(`UPDATE kds_sessions s SET expires_at = now() FROM employees e WHERE e.id = s.employee_id AND e.account_id = $1
    AND s.employee_id = $2 AND s.source = 'poster' AND s.expires_at > now()`, [accountId, Number(employeeId)]);
  // the screens' sign-ins are closed, not deleted: today's position stays for the next sign-in
  await query(`UPDATE kds_sessions s SET expires_at = least(s.expires_at, now()) FROM employees e
    WHERE e.id = s.employee_id AND e.account_id = $1 AND s.employee_id = $2 AND s.source = 'auto'`, [accountId, Number(employeeId)]);
}

// The cash shift of a register is closed in Poster: everyone who came on shift through
// this register leaves the screens (unless they are still signed in at another register).
// Signing out of the register, or switching the user, keeps them: only the closed cash
// shift, ending it on a screen or the end of the business day take them off.
export async function closeRegisterShift(device) {
  if (device.kind !== 'pos') return { closed: [] };
  return tx(async (c) => {
    const gone = (await c.query(`UPDATE kds_sessions SET expires_at = now() WHERE device_id = $1 AND source = 'poster' AND expires_at > now() RETURNING employee_id`, [device.id])).rows.map((r) => r.employee_id);
    const ids = [...new Set(gone)];
    if (!ids.length) return { closed: [] };
    const off = (await c.query(
      `SELECT id FROM employees e WHERE e.id = ANY($1::int[]) AND NOT EXISTS (
         SELECT 1 FROM kds_sessions p WHERE p.employee_id = e.id AND p.source = 'poster' AND p.expires_at > now())`, [ids])).rows.map((r) => r.id);
    if (off.length) {
      await c.query(`UPDATE kds_sessions SET expires_at = least(expires_at, now()) WHERE employee_id = ANY($1::int[]) AND source = 'auto'`, [off]);
    }
    await audit(c, { accountId: device.account_id, actor: 'pos', deviceId: device.id, action: 'poster_shift_closed', details: { employees: off } });
    return { closed: off };
  });
}

// Where a person works today, picked at the start of the shift (or changed later).
export async function setSessionPosition(token, accountId, position) {
  const p = position == null ? null : String(position).trim().slice(0, 40) || null;
  return tx(async (c) => {
    const { rows } = await c.query(
      `UPDATE kds_sessions s SET position = $3 FROM employees e
       WHERE s.token_hash = $1 AND e.id = s.employee_id AND e.account_id = $2 AND s.expires_at > now() RETURNING e.id, e.name, s.device_id`,
      [hmac(token ?? ''), accountId, p]);
    if (!rows.length) throw new ActionError('Смена не найдена — войдите по PIN заново', 401);
    await audit(c, { accountId, actor: 'employee', employeeId: rows[0].id, deviceId: rows[0].device_id, action: 'shift_position', details: { position: p } });
    return { employee: { id: rows[0].id, name: rows[0].name, position: p } };
  });
}

export async function startSession(pin, device) {
  return tx(async (c) => {
    const emp = (await c.query(
      'SELECT id, name FROM employees WHERE account_id = $1 AND pin_lookup = $2 AND active AND kds_access',
      [device.account_id, pinLookup(device.account_id, pin)],
    )).rows[0];
    if (!emp) return null;
    return openSession(c, emp, device);
  });
}

// Classic KDS: the screen itself is the maker. One technical employee per
// device ("Экран: Кухня"), created on first use; allowed only when the venue
// keeps no per-person accounting.
export async function startDeviceSession(device) {
  const settings = await getSettings(device.account_id);
  if (settings.accounting !== 'off') throw new ActionError('В этом заведении вход по PIN', 403);
  return tx(async (c) => {
    let emp = (await c.query('SELECT id, name FROM employees WHERE account_id = $1 AND device_id = $2', [device.account_id, device.id])).rows[0];
    if (!emp) {
      emp = (await c.query(
        `INSERT INTO employees (account_id, name, role_name, kds_access, device_id) VALUES ($1, $2, 'screen', true, $3) RETURNING id, name`,
        [device.account_id, `Экран: ${device.name}`.slice(0, 80), device.id])).rows[0];
    }
    return openSession(c, emp, device, 'screen_login', null, SCREEN_SESSION_HOURS);
  });
}

// Inside the Poster register the cashier is already signed in to Poster: the
// paired register vouches for them, so no PIN. The employee comes from the
// Poster user id (synced from Poster) or is created from the name given.
export async function startPosSession({ posterUserId, name }, device) {
  if (device.kind !== 'pos') throw new ActionError('Вход без PIN только из кассы Poster', 403);
  const uid = Number(posterUserId);
  if (!Number.isInteger(uid) || uid <= 0) throw new ActionError('Нет пользователя кассы', 400);
  return tx(async (c) => {
    let emp = (await c.query('SELECT id, name, active FROM employees WHERE account_id = $1 AND poster_user_id = $2', [device.account_id, uid])).rows[0];
    if (!emp) {
      emp = (await c.query(
        `INSERT INTO employees (account_id, poster_user_id, name, kds_access) VALUES ($1, $2, $3, true) RETURNING id, name, active`,
        [device.account_id, uid, String(name || `Сотрудник #${uid}`).slice(0, 80)])).rows[0];
    } else {
      await c.query('UPDATE employees SET kds_access = true, updated_at = now() WHERE id = $1 AND NOT kds_access', [emp.id]);
    }
    if (!emp.active) throw new ActionError('Сотрудник отключён в админке KDS', 403);
    return openSession(c, emp, device, 'pos_login');
  });
}

export async function endSession(token) {
  await query('DELETE FROM kds_sessions WHERE token_hash = $1', [hmac(token ?? '')]);
}

async function sessionEmployee(c, token, accountId) {
  const row = (await c.query(
    `SELECT e.id, e.name, e.device_id, s.position FROM kds_sessions s JOIN employees e ON e.id = s.employee_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND e.active AND e.account_id = $2`, [hmac(token ?? ''), accountId],
  )).rows[0];
  if (!row) throw new ActionError('Смена не найдена — войдите по PIN заново', 401);
  if (row.device_id != null && (await getSettings(accountId)).accounting !== 'off') {
    throw new ActionError('Смена не найдена — войдите по PIN заново', 401); // a screen's own session, but the venue now wants people
  }
  // a screen working day and night keeps its sign-in
  if (row.device_id != null) await c.query(`UPDATE kds_sessions SET expires_at = now() + make_interval(hours => $2) WHERE token_hash = $1`, [hmac(token ?? ''), SCREEN_SESSION_HOURS]);
  return { id: row.id, name: row.name, position: row.position ?? null };
}

const ACTIONS = {
  // new -> taken (by me). Taking someone else's portion needs `force`.
  async take(c, u, emp, { force }) {
    if (u.status === 'taken' && u.taken_by === emp.id) return false;
    if (u.status === 'taken' && !force) throw new ActionError('Уже взято другим сотрудником', 409);
    if (u.status !== 'new' && u.status !== 'taken') return false;
    await c.query(`UPDATE units SET status='taken', taken_by=$2, taken_at=now(), fired_at=COALESCE(fired_at, now()), position=COALESCE($3, position) WHERE id=$1`, [u.id, emp.id, emp.position ?? null]);
    return u.status === 'taken' ? { prevTakenBy: u.taken_by } : true;
  },
  // new|taken -> ready. Credit goes to whoever marks it ready.
  async ready(c, u, emp) {
    if (u.status !== 'new' && u.status !== 'taken') return false;
    // The rate: the product's own, else its Poster category's. A portion the maker rang up
    // themselves gets none when the venue pays for its own sales once (own_sale_pay = none).
    await c.query(
      `WITH own AS (SELECT EXISTS (SELECT 1 FROM transactions t JOIN employees se ON se.account_id = t.account_id AND se.poster_user_id = t.waiter_poster_id
                                   WHERE t.id = (SELECT transaction_id FROM units WHERE id = $1) AND se.id = $2) AS yes)
       UPDATE units SET status='ready', ready_by=$2, ready_at=now(), fired_at=COALESCE(fired_at, now()),
         taken_by=COALESCE(taken_by, $2), taken_at=COALESCE(taken_at, now()), position=COALESCE($3, position),
         own_sale=(SELECT yes FROM own),
         rate=CASE WHEN (SELECT yes FROM own) AND $4 THEN 0 ELSE COALESCE(
           (SELECT rate FROM product_rates r WHERE r.account_id = units.account_id AND r.poster_product_id = units.poster_product_id),
           (SELECT cr.rate FROM category_rates cr JOIN products p ON p.account_id = cr.account_id AND p.category_name = cr.category_name
            WHERE cr.account_id = units.account_id AND p.poster_product_id = units.poster_product_id)) END
       WHERE id=$1`, [u.id, emp.id, emp.position ?? null, emp.ownSaleUnpaid === true]);
    return u.status === 'taken' && u.taken_by !== emp.id ? { prevTakenBy: u.taken_by } : true;
  },
  // taken -> new: "I can't do it, give it back".
  async release(c, u) {
    if (u.status !== 'taken') return false;
    await c.query(`UPDATE units SET status='new', taken_by=NULL, taken_at=NULL WHERE id=$1`, [u.id]);
    return true;
  },
  // ready -> taken, only by the same person and only shortly after.
  async undo(c, u, emp) {
    if (u.status !== 'ready') return false;
    if (u.ready_by !== emp.id) throw new ActionError('Отменить отметку может только тот, кто её поставил', 403);
    if (Date.now() - new Date(u.ready_at) > config.kds.undoWindowSec * 1000) {
      throw new ActionError('Время на отмену вышло — обратитесь к администратору', 403);
    }
    await c.query(`UPDATE units SET status='taken', ready_by=NULL, ready_at=NULL, rate=NULL WHERE id=$1`, [u.id]);
    return true;
  },
};

// Runs fn once per op_id: a retried tap (bad Wi-Fi) returns the first result.
// The claim is one INSERT, so two copies of the same tap arriving together
// cannot both run; the second waits for the first and reads its result.
async function once(c, opId, accountId, fn) {
  if (!opId || typeof opId !== 'string' || opId.length > 80) throw new ActionError('Нет op_id', 400);
  const claimed = (await c.query(
    'INSERT INTO applied_ops (op_id, account_id, result) VALUES ($1, $2, $3) ON CONFLICT (op_id) DO NOTHING RETURNING op_id',
    [opId, accountId, null])).rows[0];
  if (!claimed) {
    const done = (await c.query('SELECT result, account_id FROM applied_ops WHERE op_id = $1', [opId])).rows[0];
    if (!done || done.account_id !== accountId) throw new ActionError('Этот op_id уже использован', 409);
    return done.result;
  }
  const result = await fn();
  await c.query('UPDATE applied_ops SET result = $2 WHERE op_id = $1', [opId, result]);
  return result;
}

export async function applyAction({ opId, token, action, unitIds, force = false, device }) {
  if (!ACTIONS[action]) throw new ActionError('Неизвестное действие', 400);
  if (!Array.isArray(unitIds) || !unitIds.length) throw new ActionError('Не выбраны позиции', 400);
  const accountId = device.account_id;

  const ownSaleUnpaid = action === 'ready' && (await getSettings(accountId)).own_sale_pay === 'none';
  return tx((c) => once(c, opId, accountId, async () => {
    const emp = { ...(await sessionEmployee(c, token, accountId)), ownSaleUnpaid };
    const units = (await c.query(
      'SELECT * FROM units WHERE id = ANY($1::bigint[]) AND account_id = $2 ORDER BY id FOR UPDATE', [unitIds, accountId],
    )).rows;
    if (units.length !== new Set(unitIds.map(String)).size) throw new ActionError('Позиция не найдена', 404);
    const checks = new Map((await c.query(
      'SELECT id, poster_transaction_id FROM transactions WHERE id = ANY($1)', [[...new Set(units.map((u) => u.transaction_id))]],
    )).rows.map((r) => [r.id, r.poster_transaction_id]));

    let changed = 0;
    for (const u of units) {
      if (u.status === 'cancelled') continue;
      const r = await ACTIONS[action](c, u, emp, { force });
      if (!r) continue;
      changed++;
      await audit(c, { accountId, actor: 'employee', employeeId: emp.id, deviceId: device.id, action,
        unitId: u.id, transactionId: checks.get(u.transaction_id), details: typeof r === 'object' ? r : null });
    }
    return { ok: true, changed, employee: { id: emp.id, name: emp.name, position: emp.position } };
  }));
}

// Expo: the order was handed to the guest (or undo that).
export async function serveTicket({ opId, token, ticketId, undo = false, device }) {
  const accountId = device.account_id;
  return tx((c) => once(c, opId, accountId, async () => {
    const emp = await sessionEmployee(c, token, accountId);
    const t = (await c.query(
      `SELECT tk.*, t.poster_transaction_id FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
       WHERE tk.id = $1 AND tk.account_id = $2 FOR UPDATE OF tk`, [ticketId, accountId])).rows[0];
    if (!t) throw new ActionError('Заказ не найден', 404);
    if (undo) {
      if (!t.served_at) return { ok: true, changed: 0 };
      if (Date.now() - new Date(t.served_at) > config.kds.undoWindowSec * 1000) throw new ActionError('Время на отмену вышло', 403);
      await c.query('UPDATE tickets SET served_at = NULL, served_by = NULL WHERE id = $1', [ticketId]);
    } else {
      if (t.served_at) return { ok: true, changed: 0 };
      await c.query('UPDATE tickets SET served_at = now(), served_by = $2 WHERE id = $1', [ticketId, emp.id]);
    }
    await audit(c, { accountId, actor: 'employee', employeeId: emp.id, deviceId: device.id,
      action: undo ? 'unserved' : 'served', transactionId: t.poster_transaction_id, details: { ticketId } });
    return { ok: true, changed: 1, employee: emp };
  }));
}

// The station saw the cancellation; the card can leave its screen.
export async function dismissTicket(ticketId, device) {
  return tx(async (c) => {
    const { rowCount } = await c.query(
      `UPDATE units SET cancel_ack = true
       WHERE ticket_id = $1 AND account_id = $2 AND status = 'cancelled' AND NOT cancel_ack
         AND ($3::int IS NULL OR station_id = $3)`, [ticketId, device.account_id, device.station_id]);
    if (rowCount) await audit(c, { accountId: device.account_id, actor: 'device', deviceId: device.id, action: 'ticket_dismissed', details: { ticketId } });
    return rowCount > 0;
  });
}

// Delivery services (Wolt, Bolt Food…) reach Poster through integrations that leave
// no "source" field on the check, only traces: the comment ("Wolt #A1B2"), the
// employee the integration rings orders under, the client's name, the hall or table.
// The venue lists the words to look for; the first rule that matches tags the order.
export const DEFAULT_AGGREGATORS = [
  { name: 'Wolt', match: 'wolt', color: '#009DE0' },
  { name: 'Bolt Food', match: 'bolt', color: '#34D186' },
  { name: 'Glovo', match: 'glovo', color: '#FFC244' },
  { name: 'Foodora', match: 'foodora', color: '#DF1B6F' },
  { name: 'Fudy', match: 'fudy', color: '#FF6B35' },
  { name: 'Сайт / App', match: 'app_mobile, app, сайт, site, web', color: '#8B5CF6' },
];
export const aggregatorRules = (settings) => (Array.isArray(settings.aggregators) ? settings.aggregators : DEFAULT_AGGREGATORS);
// Which delivery service or online channel a check came from, plus the guest's
// name and the source word when Poster's integration wrote them into the comment.
export function aggregatorOf(t, rules) {
  const src = orderSource(t.comment);
  const hay = [t.comment, t.waiter_name, t.table_name, t.hall_name, t.client_name].filter(Boolean).join(' ').toLowerCase();
  const extra = src ? { client: src.client ?? t.client_name ?? null, source: src.source, extra: src.extra ?? null } : null;
  if (!hay) return null;
  // a parsed source word is matched on its own first, so "App_mobile" is not caught by a wider word later
  const words = (r) => String(r.match ?? '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (src) {
    const r = rules.find((r) => words(r).some((w) => src.source.toLowerCase().includes(w)));
    if (r) return { name: r.name, color: r.color, ...extra };
  }
  for (const r of rules) {
    if (words(r).some((w) => hay.includes(w))) return { name: r.name, color: r.color, ...extra };
  }
  return null;
}
const CLIENT_NAME = `NULLIF(trim(concat_ws(' ', t.raw->>'client_firstname', t.raw->>'client_lastname', t.raw->>'client_name')), '') AS client_name`;

const TICKET_FIELDS = `tk.id, tk.round, tk.created_at, tk.served_at, tk.served_by, sb.name AS served_by_name,
  t.poster_transaction_id AS transaction_id, t.id AS tx_id, t.table_name, t.hall_name, t.waiter_name, t.guests, t.comment,
  t.status AS check_status, t.tablet_id, t.rush, t.rush_by, t.due_at, tk.notified_at,
  (SELECT se.id FROM employees se WHERE se.account_id = t.account_id AND se.poster_user_id = t.waiter_poster_id LIMIT 1) AS seller_id,
  (SELECT jsonb_build_object('kind', m.kind, 'minutes', m.minutes, 'product', m.product_name, 'at', m.at) FROM kitchen_messages m
     WHERE m.ticket_id = tk.id AND m.at > now() - interval '2 hours' ORDER BY m.at DESC LIMIT 1) AS last_message,
  CASE WHEN t.raw->>'service_mode' ~ '^[0-9]+$' THEN (t.raw->>'service_mode')::int END AS service_mode, ${CLIENT_NAME}`;

async function unitsFor(ticketIds, stationId) {
  if (!ticketIds.length) return [];
  return (await query(
    `SELECT u.id, u.ticket_id, u.station_id, s.name AS station_name, u.item_key, u.name, u.modifiers, u.addons, u.note, u.qty, u.status,
            u.created_at, u.taken_at, u.ready_at, u.cancelled_at, u.cancel_ack, u.made_then_removed, u.course, u.fired_at, u.guest_number,
            u.taken_by, tb.name AS taken_by_name, u.ready_by, rb.name AS ready_by_name, u.position, u.own_sale,
            u.poster_product_id AS product_id, COALESCE(pi.norm_seconds, pr.cooking_seconds) AS norm_seconds,
            (jsonb_array_length(COALESCE(pr.recipe, '[]')) > 0 OR COALESCE(pr.photo, '') <> '' OR COALESCE(pi.recipe_note, '') <> '' OR COALESCE(pr.description, '') <> '') AS has_info,
            CASE WHEN pr.photo IS NULL OR pr.photo = '' THEN NULL WHEN pr.photo ~ '^https?://' THEN pr.photo
                 WHEN a.poster_account IS NULL THEN NULL ELSE 'https://' || a.poster_account || '.joinposter.com' || CASE WHEN left(pr.photo, 1) = '/' THEN '' ELSE '/' END || pr.photo END AS photo
     FROM units u LEFT JOIN stations s ON s.id = u.station_id
     JOIN accounts a ON a.id = u.account_id
     LEFT JOIN product_info pi ON pi.account_id = u.account_id AND pi.poster_product_id = u.poster_product_id
     LEFT JOIN products pr ON pr.account_id = u.account_id AND pr.poster_product_id = u.poster_product_id
     LEFT JOIN employees tb ON tb.id = u.taken_by LEFT JOIN employees rb ON rb.id = u.ready_by
     WHERE u.ticket_id = ANY($1) AND ($2::int IS NULL OR u.station_id = $2) ORDER BY u.id`,
    [ticketIds, stationId])).rows;
}

function attach(tickets, units) {
  const byTicket = new Map(tickets.map((t) => [t.id, { ...t, units: [] }]));
  for (const u of units) byTicket.get(u.ticket_id)?.units.push(u);
  return [...byTicket.values()];
}

// The start of the venue's current business day (day_start_hour in its time zone),
// as SQL over two parameters: the time zone and the hour.
export const dayStartSql = (tz, hour) => `(date_trunc('day', now() AT TIME ZONE ${tz} - make_interval(hours => ${hour})) + make_interval(hours => ${hour})) AT TIME ZONE ${tz}`;
// A card whose check was closed in Poster before today's business day began leaves the
// screens: after a lost connection or a forgotten order the kitchen does not open the
// day with a wall of red cards that were paid for long ago. Nothing is changed in the
// data: reports still show those portions as never marked.
export const closedBeforeToday = (t, tz, hour) => `(${t}.closed_at IS NOT NULL AND ${t}.closed_at < ${dayStartSql(tz, hour)})`;

// A prep station sees its own portions: open ones, unseen cancellations,
// and for a short while what it has just finished. stationId null = all stations.
export async function getPrepBoard(accountId, stationId, spotId = null) {
  const s = await getSettings(accountId);
  const tickets = (await query(
    `SELECT ${TICKET_FIELDS}, (agg.open_cnt = 0 AND agg.unacked = 0) AS done
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
     LEFT JOIN employees sb ON sb.id = tk.served_by
     JOIN LATERAL (
       SELECT count(*) FILTER (WHERE u.status IN ('new','taken')) AS open_cnt,
              count(*) FILTER (WHERE u.status = 'cancelled' AND NOT u.cancel_ack) AS unacked,
              max(u.ready_at) AS last_ready, count(*) AS total
       FROM units u WHERE u.ticket_id = tk.id AND ($2::int IS NULL OR u.station_id = $2)) agg ON agg.total > 0
     WHERE tk.account_id = $1 AND tk.created_at > now() - interval '24 hours'
       AND ($4::int IS NULL OR t.spot_id IS NULL OR t.spot_id = $4)
       AND (agg.open_cnt > 0 OR agg.unacked > 0 OR agg.last_ready > now() - make_interval(secs => $3))
       AND NOT ${closedBeforeToday('t', '$5', '$6')}
     ORDER BY tk.created_at, tk.id`, [accountId, stationId, Number(s.ready_visible_seconds ?? 60), spotId, venueTimeZone(s), Number(s.day_start_hour ?? 6)])).rows;
  return attach(tickets, await unitsFor(tickets.map((t) => t.id), stationId));
}

// The pass sees every order not yet handed out, with the state of each station.
export async function getExpoBoard(accountId, spotId = null) {
  const s = await getSettings(accountId);
  const tickets = (await query(
    `SELECT ${TICKET_FIELDS}, (tk.served_at IS NOT NULL) AS done
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
     LEFT JOIN employees sb ON sb.id = tk.served_by
     WHERE tk.account_id = $1 AND tk.created_at > now() - make_interval(hours => $2) AND ($3::int IS NULL OR t.spot_id IS NULL OR t.spot_id = $3)
       AND EXISTS (SELECT 1 FROM units u WHERE u.ticket_id = tk.id AND u.status <> 'cancelled')
       AND (tk.served_at IS NULL OR tk.served_at > now() - make_interval(secs => $4))
       AND NOT ${closedBeforeToday('t', '$5', '$6')}
     ORDER BY tk.created_at, tk.id`, [accountId, config.sync.maxAgeHours, spotId, Number(s.ready_visible_seconds ?? 60), venueTimeZone(s), Number(s.day_start_hour ?? 6)])).rows;
  return attach(tickets, await unitsFor(tickets.map((t) => t.id), null));
}

// Pickup screen for guests (fast food): orders still cooking and orders ready
// to collect. A ready order stays up until it is handed out at the pickup
// counter, or for pickup_minutes when the venue has no pickup screen.
export async function getPickupBoard(accountId) {
  const s = await getSettings(accountId);
  const { rows } = await query(
    `SELECT t.poster_transaction_id AS transaction_id, tk.created_at, t.comment, t.waiter_name, t.table_name, t.hall_name,
            ${CLIENT_NAME}, bool_and(u.status = 'ready') AS ready, max(u.ready_at) AS ready_at
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
     JOIN units u ON u.ticket_id = tk.id AND u.status <> 'cancelled'
     WHERE tk.account_id = $1 AND tk.served_at IS NULL AND tk.created_at > now() - interval '3 hours'
     GROUP BY t.id, tk.id
     ORDER BY tk.created_at`, [accountId]);
  const keep = Number(s.pickup_minutes ?? 10) * 60e3;
  const byCheck = new Map();
  // A check with several rounds is ready only when every round is.
  for (const r of rows) {
    const c = byCheck.get(r.transaction_id)
      ?? { number: orderNumber(r.transaction_id), ready: true, readyAt: null, aggregator: aggregatorOf(r, aggregatorRules(s)) };
    c.ready &&= r.ready;
    if (r.ready_at && (!c.readyAt || r.ready_at > c.readyAt)) c.readyAt = r.ready_at;
    byCheck.set(r.transaction_id, c);
  }
  const all = [...byCheck.values()].filter((c) => !c.ready || Date.now() - new Date(c.readyAt) < keep);
  return {
    preparing: all.filter((c) => !c.ready).map((c) => c.number),
    ready: all.filter((c) => c.ready).sort((a, b) => new Date(b.readyAt) - new Date(a.readyAt)).map((c) => c.number),
    // number → delivery service, so couriers find their orders on the TV
    tags: Object.fromEntries(all.filter((c) => c.aggregator).map((c) => [c.number, c.aggregator])),
  };
}

// The archive of what this screen finished since the business day began: a
// prep station lists cards whose portions here are all made, the pass lists
// what it handed out. Newest first, capped so a busy day stays light.
// day: 0 = this business day, 1 = yesterday … 6 (a week back): the screen's archive.
export async function getDoneList(device, limit = 200, day = 0) {
  const back = Math.min(6, Math.max(0, Math.floor(Number(day) || 0)));
  const s = await getSettings(device.account_id);
  const station = device.station_id
    ? (await query('SELECT id, kind, spot_id FROM stations WHERE id = $1 AND account_id = $2', [device.station_id, device.account_id])).rows[0]
    : null;
  const spotId = station?.spot_id ?? device.spot_id ?? null;
  const dayStart = `(${dayStartSql('$5', '$6')} - make_interval(days => $7))`;
  const dayEnd = `(${dayStartSql('$5', '$6')} - make_interval(days => $7 - 1))`;
  const args = [device.account_id, station?.kind === 'expo' ? null : (station?.id ?? null), spotId, Math.min(500, Math.max(1, limit)),
    venueTimeZone(s), Number(s.day_start_hour ?? 6), back];
  const tickets = station?.kind === 'expo'
    ? (await query(
      `SELECT ${TICKET_FIELDS}, true AS done, tk.served_at AS done_at
       FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
       LEFT JOIN employees sb ON sb.id = tk.served_by
       WHERE tk.account_id = $1 AND tk.served_at IS NOT NULL AND tk.served_at >= ${dayStart} AND tk.served_at < ${dayEnd}
         AND ($2::int IS NULL) AND ($3::int IS NULL OR t.spot_id = $3)
       ORDER BY tk.served_at DESC LIMIT $4`, args)).rows
    : (await query(
      `SELECT ${TICKET_FIELDS}, true AS done, agg.last_ready AS done_at
       FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
       LEFT JOIN employees sb ON sb.id = tk.served_by
       JOIN LATERAL (
         SELECT count(*) FILTER (WHERE u.status IN ('new','taken')) AS open_cnt,
                count(*) FILTER (WHERE u.status = 'ready') AS ready_cnt, max(u.ready_at) AS last_ready
         FROM units u WHERE u.ticket_id = tk.id AND ($2::int IS NULL OR u.station_id = $2)) agg
         ON agg.open_cnt = 0 AND agg.ready_cnt > 0
       WHERE tk.account_id = $1 AND tk.created_at > ${dayStart} - interval '12 hours' AND agg.last_ready >= ${dayStart} AND agg.last_ready < ${dayEnd}
         AND ($3::int IS NULL OR t.spot_id = $3)
       ORDER BY agg.last_ready DESC LIMIT $4`, args)).rows;
  for (const t of tickets) t.aggregator = aggregatorOf(t, aggregatorRules(s));
  return { tickets: attach(tickets, await unitsFor(tickets.map((t) => t.id), station?.kind === 'expo' ? null : (station?.id ?? null))) };
}

// Courses: "fire" the held portions of a course (or the next held course when
// none is given). Anyone at a screen, the pass or the register may do it.
export async function fireCourse({ accountId, transactionId, course = null, actor = 'screen', deviceId = null }) {
  return tx(async (c) => {
    const next = course ?? (await c.query(
      `SELECT min(course) AS c FROM units WHERE account_id = $1 AND transaction_id = $2 AND fired_at IS NULL AND status = 'new'`,
      [accountId, transactionId])).rows[0].c;
    if (next == null) return { fired: 0, course: null };
    const { rowCount } = await c.query(
      `UPDATE units SET fired_at = now() WHERE account_id = $1 AND transaction_id = $2 AND course = $3 AND fired_at IS NULL AND status = 'new'`,
      [accountId, transactionId, Number(next)]);
    const posterId = (await c.query('SELECT poster_transaction_id FROM transactions WHERE id = $1 AND account_id = $2', [transactionId, accountId])).rows[0]?.poster_transaction_id;
    await audit(c, { accountId, actor, deviceId, action: 'course_fired', transactionId: posterId, details: { course: Number(next), portions: rowCount } });
    return { fired: rowCount, course: Number(next) };
  });
}

// Rush: the order jumps to the front on every station, with a red badge.
export async function setRush({ accountId, transactionId, rush, by = null, deviceId = null }) {
  return tx(async (c) => {
    const { rows } = await c.query(
      `UPDATE transactions SET rush = $3, rush_by = CASE WHEN $3 THEN $4 ELSE NULL END WHERE id = $1 AND account_id = $2 RETURNING poster_transaction_id`,
      [transactionId, accountId, !!rush, by]);
    if (!rows[0]) throw new ActionError('Заказ не найден', 404);
    await audit(c, { accountId, actor: by ? 'pos' : 'screen', deviceId, action: rush ? 'rush_on' : 'rush_off', transactionId: rows[0].poster_transaction_id, details: { by } });
    return { ok: true, rush: !!rush };
  });
}

// Auto-fire: (1) a venue with course_auto_fire_min starts the next held course
// N minutes after the previous courses were all ready; (2) a preorder starts by
// itself at due − preorder_lead_min. A check still waiting for its start is
// never touched by (1).
export async function autoFireCourses() {
  const lead = `COALESCE((SELECT (value #>> '{}')::int FROM settings s WHERE s.account_id = t.account_id AND s.key = 'preorder_lead_min' AND (value #>> '{}') ~ '^[0-9]+$'), 20)`;
  const waiting = `(t.due_at IS NOT NULL AND t.due_at - make_interval(mins => ${lead}) > now())`;
  const courses = await query(
    `WITH acc AS (
       SELECT account_id, (value #>> '{}')::int AS mins FROM settings
       WHERE key = 'course_auto_fire_min' AND (value #>> '{}') ~ '^[0-9]+$' AND (value #>> '{}')::int > 0)
     UPDATE units u SET fired_at = now() FROM acc, transactions t
     WHERE u.account_id = acc.account_id AND t.id = u.transaction_id AND u.fired_at IS NULL AND u.status = 'new' AND NOT ${waiting}
       AND u.course = (SELECT min(h.course) FROM units h WHERE h.transaction_id = u.transaction_id AND h.fired_at IS NULL AND h.status = 'new')
       AND NOT EXISTS (SELECT 1 FROM units p WHERE p.transaction_id = u.transaction_id AND p.course < u.course AND p.status IN ('new', 'taken'))
       AND COALESCE((SELECT max(p.ready_at) FROM units p WHERE p.transaction_id = u.transaction_id AND p.course < u.course AND p.status = 'ready'), u.created_at)
           < now() - make_interval(mins => acc.mins)
     RETURNING u.account_id`);
  const preorders = await query(
    `UPDATE units u SET fired_at = now() FROM transactions t
     WHERE t.id = u.transaction_id AND u.fired_at IS NULL AND u.status = 'new' AND t.due_at IS NOT NULL
       AND t.due_at - make_interval(mins => ${lead}) <= now()
       AND u.course <= COALESCE((SELECT min(f.course) FROM units f WHERE f.transaction_id = u.transaction_id AND f.fired_at IS NOT NULL AND f.status <> 'cancelled'),
                                (SELECT min(h.course) FROM units h WHERE h.transaction_id = u.transaction_id AND h.status <> 'cancelled'))
     RETURNING u.account_id`);
  return [...new Set([...courses.rows, ...preorders.rows].map((r) => r.account_id))];
}

// Move a portion to another station (the bar is swamped, the kitchen takes the lemonade).
export async function transferUnit({ accountId, unitId, stationId, deviceId = null }) {
  return tx(async (c) => {
    const st = (await c.query(`SELECT id, name, spot_id FROM stations WHERE id = $1 AND account_id = $2 AND active AND kind = 'prep'`, [stationId, accountId])).rows[0];
    if (!st) throw new ActionError('Станция не найдена', 404);
    const u0 = (await c.query(`SELECT u.id, t.spot_id FROM units u JOIN transactions t ON t.id = u.transaction_id WHERE u.id = $1 AND u.account_id = $2`, [unitId, accountId])).rows[0];
    if (!u0) throw new ActionError('Порция не найдена', 404);
    // A station bound to another venue of the chain would make the portion vanish from every screen.
    if (st.spot_id != null && u0.spot_id != null && Number(st.spot_id) !== Number(u0.spot_id)) throw new ActionError('Эта станция принадлежит другому заведению', 409);
    const { rows } = await c.query(
      `UPDATE units SET station_id = $3 WHERE id = $1 AND account_id = $2 AND status IN ('new', 'taken') RETURNING id, name, transaction_id`,
      [unitId, accountId, st.id]);
    if (!rows[0]) throw new ActionError('Порция уже готова или отменена', 409);
    const posterId = (await c.query('SELECT poster_transaction_id FROM transactions WHERE id = $1', [rows[0].transaction_id])).rows[0]?.poster_transaction_id;
    await audit(c, { accountId, actor: 'screen', deviceId, action: 'unit_transferred', unitId: rows[0].id, transactionId: posterId, details: { to: st.name } });
    return { ok: true, station: st.name };
  });
}

// Orders whose every portion is ready since a moment: the register tells the waiter.
export async function readyEvents(accountId, { since, spotId = null }) {
  const { rows } = await query(
    `SELECT tk.id AS ticket_id, t.poster_transaction_id AS transaction_id, t.table_name, t.waiter_poster_id, t.waiter_name, t.spot_id,
            agg.ready_at, agg.total
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
     JOIN LATERAL (SELECT max(u.ready_at) AS ready_at, count(*) AS total,
                          bool_and(u.status = 'ready') AS all_ready
                   FROM units u WHERE u.ticket_id = tk.id AND u.status <> 'cancelled' AND u.fired_at IS NOT NULL) agg ON agg.total > 0 AND agg.all_ready
     WHERE tk.account_id = $1 AND tk.served_at IS NULL AND agg.ready_at > $2 AND agg.ready_at > now() - interval '15 minutes'
       AND ($3::int IS NULL OR t.spot_id IS NULL OR t.spot_id = $3)
       AND NOT EXISTS (SELECT 1 FROM units h WHERE h.transaction_id = t.id AND h.fired_at IS NULL AND h.status = 'new')
     ORDER BY agg.ready_at`, [accountId, since, spotId]);
  return rows;
}

// What the guest hears and sees: the last three digits of the Poster check.
export const orderNumber = (transactionId) => String(Number(transactionId) % 1000).padStart(3, '0');

export async function getBoard(device) {
  const station = device.station_id
    ? (await query('SELECT id, name, kind, group_items, display, spot_id FROM stations WHERE id = $1 AND account_id = $2', [device.station_id, device.account_id])).rows[0]
    : null;
  // A station of one spot shows that spot; a device "all stations" of one spot likewise.
  const spotId = station?.spot_id ?? device.spot_id ?? null;
  const tickets = station?.kind === 'expo'
    ? await getExpoBoard(device.account_id, spotId)
    : await getPrepBoard(device.account_id, station?.id ?? null, spotId);
  const settings = await getSettings(device.account_id);
  const quickService = settings.quick_service === true;
  for (const t of tickets) t.aggregator = aggregatorOf(t, aggregatorRules(settings));
  const st = station ?? { id: null, name: 'Все станции', kind: 'prep', group_items: false, display: {} };
  st.display = { ...STATION_DISPLAY, ...st.display };
  // The stop list rides along so every screen shows what the kitchen has run out of.
  const stop = (await query('SELECT poster_product_id AS product_id, name, since FROM stop_items WHERE account_id = $1 ORDER BY since DESC', [device.account_id])).rows;
  return { station: st, tickets, quickService, stop };
}
