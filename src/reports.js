// Payroll and accountability reports for one venue. Periods are business days:
// with day_start_hour = 6 the "27 October" report covers 27 Oct 06:00 – 28 Oct 06:00.
// Every report takes { accountId, from, to, stationId?, employeeId? }.
import { config } from './config.js';
import { query, getSettings } from './db.js';
import { venueTimeZone } from './sync/engine.js';

async function period({ accountId, from, to }) {
  const realDate = (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v ?? '')) return false; const d = new Date(`${v}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; };
  if (!realDate(from) || !realDate(to)) {
    throw Object.assign(new Error('Укажите период: from и to в формате ГГГГ-ММ-ДД'), { status: 400 });
  }
  if (from > to) throw Object.assign(new Error('Начало периода позже конца'), { status: 400 });
  if ((new Date(to) - new Date(from)) / 86400e3 > 370) throw Object.assign(new Error('Период не больше года'), { status: 400 });
  const s = await getSettings(accountId);
  const h = Number(s.day_start_hour ?? 6);
  const { rows } = await query(
    `SELECT (($1::date + make_interval(hours => $3)) AT TIME ZONE $4) AS a,
            (($2::date + 1 + make_interval(hours => $3)) AT TIME ZONE $4) AS b`,
    [from, to, h, venueTimeZone(s)]);
  return { a: rows[0].a, b: rows[0].b, creditRemoved: s.credit_made_then_removed !== false };
}

const station = (v) => {
  if (v === undefined || v === null || v === '') return null;
  if (!/^\d+$/.test(String(v))) throw Object.assign(new Error('Неверный идентификатор'), { status: 400 });
  return Number(v);
};

// A portion counts for its maker if it was made and is still on a check,
// or (by default) if it was made and the waiter removed it afterwards.
const CREDITED = `(u.status = 'ready' OR (u.made_then_removed AND $4))`;

export async function makers(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT e.id, e.name,
        count(*) FILTER (WHERE ${CREDITED})                              AS portions,
        COALESCE(sum(u.rate) FILTER (WHERE ${CREDITED}), 0)              AS earned,
        count(*) FILTER (WHERE ${CREDITED} AND u.rate IS NULL)           AS without_rate,
        count(*) FILTER (WHERE u.made_then_removed)                      AS made_then_removed,
        round(avg(extract(epoch FROM u.ready_at - u.taken_at)) FILTER (WHERE ${CREDITED}))   AS avg_make_sec,
        round(avg(extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) FILTER (WHERE ${CREDITED})) AS avg_total_sec,
        count(DISTINCT u.transaction_id) FILTER (WHERE ${CREDITED})      AS checks,
        count(*) FILTER (WHERE ${CREDITED} AND u.own_sale)               AS own_portions,
        count(*) FILTER (WHERE ${CREDITED} AND NOT COALESCE(u.own_sale, false)) AS others_portions,
        string_agg(DISTINCT u.position, ', ')                            AS positions,
        string_agg(DISTINCT s.name, ', ')                                AS stations,
        round(100.0 * count(*) FILTER (WHERE ${CREDITED} AND u.ready_at - u.taken_at <= make_interval(secs => pi.norm_seconds))
              / NULLIF(count(*) FILTER (WHERE ${CREDITED} AND pi.norm_seconds IS NOT NULL), 0)) AS within_norm_pct
     FROM units u JOIN employees e ON e.id = u.ready_by LEFT JOIN stations s ON s.id = u.station_id
     LEFT JOIN product_info pi0 ON pi0.account_id = u.account_id AND pi0.poster_product_id = u.poster_product_id
     LEFT JOIN products pr ON pr.account_id = u.account_id AND pr.poster_product_id = u.poster_product_id
     CROSS JOIN LATERAL (SELECT COALESCE(pi0.norm_seconds, pr.cooking_seconds) AS norm_seconds) pi
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.ready_at >= $2 AND u.ready_at < $3 AND ($5::int IS NULL OR u.station_id = $5)
     GROUP BY e.id, e.name ORDER BY earned DESC, portions DESC`,
    [q.accountId, p.a, p.b, p.creditRemoved, station(q.stationId)]);
  return rows;
}

export async function sellers(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT COALESCE(e.id, 0) AS id, COALESCE(e.name, t.waiter_name, 'Без сотрудника') AS name,
        count(*)                          AS checks,
        COALESCE(sum(t.payed_sum), 0)     AS payed,
        COALESCE(sum(t.sum_total), 0)     AS total,
        round(avg(t.payed_sum), 2)        AS avg_check,
        COALESCE(sum(k.portions), 0)      AS kds_portions
     FROM transactions t
     LEFT JOIN employees e ON e.account_id = t.account_id AND e.poster_user_id = t.waiter_poster_id
     LEFT JOIN LATERAL (SELECT count(*) AS portions FROM units u
                        WHERE u.transaction_id = t.id AND u.status <> 'cancelled'
                          AND ($4::int IS NULL OR u.station_id = $4)) k ON true
     WHERE t.account_id = $1 AND t.poster_transaction_id > 0 AND t.status = 2 AND t.closed_at >= $2 AND t.closed_at < $3
     GROUP BY 1, 2 ORDER BY payed DESC`, [q.accountId, p.a, p.b, station(q.stationId)]);
  return rows;
}

// Who handed orders out at the pass, and how long finished food waited there.
export async function runners(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT e.id, e.name, count(*) AS tickets,
        round(avg(extract(epoch FROM tk.served_at - r.last_ready)) FILTER (WHERE r.last_ready <= tk.served_at)) AS avg_wait_sec,
        round(avg(extract(epoch FROM tk.served_at - tk.created_at))) AS avg_total_sec
     FROM tickets tk JOIN employees e ON e.id = tk.served_by
     JOIN LATERAL (SELECT max(u.ready_at) AS last_ready FROM units u WHERE u.ticket_id = tk.id) r ON true
     WHERE tk.account_id = $1 AND tk.served_at >= $2 AND tk.served_at < $3
     GROUP BY e.id, e.name ORDER BY tickets DESC`, [q.accountId, p.a, p.b]);
  return rows;
}

export async function stations(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT s.id, s.name,
        count(*) FILTER (WHERE ${CREDITED})                                                     AS portions,
        round(avg(extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) FILTER (WHERE ${CREDITED}))   AS avg_total_sec,
        round(percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at)))
              FILTER (WHERE ${CREDITED}))                                                       AS p90_total_sec,
        COALESCE(sum(u.rate) FILTER (WHERE ${CREDITED}), 0)                                     AS earned,
        count(DISTINCT u.ready_by)                                                              AS people
     FROM units u JOIN stations s ON s.id = u.station_id
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.ready_at >= $2 AND u.ready_at < $3 AND ($5::int IS NULL OR u.station_id = $5)
     GROUP BY s.id, s.name ORDER BY s.name`, [q.accountId, p.a, p.b, p.creditRemoved, station(q.stationId)]);
  return rows;
}

export async function products(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT u.poster_product_id AS product_id, u.name, s.name AS station,
        count(*) FILTER (WHERE ${CREDITED})                                                     AS portions,
        round(avg(extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) FILTER (WHERE ${CREDITED}))   AS avg_total_sec,
        count(*) FILTER (WHERE u.made_then_removed)                                            AS made_then_removed,
        max(u.rate)                                                                            AS rate,
        max(pi.norm_seconds)                                                                   AS norm_sec,
        round(avg(extract(epoch FROM u.ready_at - u.taken_at)) FILTER (WHERE ${CREDITED}))     AS avg_make_sec,
        round(100.0 * count(*) FILTER (WHERE ${CREDITED} AND u.ready_at - u.taken_at <= make_interval(secs => pi.norm_seconds))
              / NULLIF(count(*) FILTER (WHERE ${CREDITED} AND pi.norm_seconds IS NOT NULL), 0))        AS within_norm_pct
     FROM units u LEFT JOIN stations s ON s.id = u.station_id
     LEFT JOIN product_info pi0 ON pi0.account_id = u.account_id AND pi0.poster_product_id = u.poster_product_id
     LEFT JOIN products pr ON pr.account_id = u.account_id AND pr.poster_product_id = u.poster_product_id
     CROSS JOIN LATERAL (SELECT COALESCE(pi0.norm_seconds, pr.cooking_seconds) AS norm_seconds) pi
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.ready_at >= $2 AND u.ready_at < $3 AND ($5::int IS NULL OR u.station_id = $5)
     GROUP BY 1, 2, 3 ORDER BY portions DESC`, [q.accountId, p.a, p.b, p.creditRemoved, station(q.stationId)]);
  return rows;
}

// Every portion with who sold it, who took it, who made it and who served it.
export async function details(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT u.id, u.created_at, u.taken_at, u.ready_at, u.cancelled_at, u.status, u.made_then_removed,
        u.name, u.modifiers, u.qty, u.rate, s.name AS station, t.poster_transaction_id AS check_id, t.table_name,
        t.waiter_name AS sold_by, tb.name AS taken_by, rb.name AS made_by, sb.name AS served_by,
        round(extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) AS total_sec
     FROM units u
     JOIN transactions t ON t.id = u.transaction_id
     JOIN tickets tk ON tk.id = u.ticket_id
     LEFT JOIN stations s ON s.id = u.station_id
     LEFT JOIN employees tb ON tb.id = u.taken_by
     LEFT JOIN employees rb ON rb.id = u.ready_by
     LEFT JOIN employees sb ON sb.id = tk.served_by
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.created_at >= $2 AND u.created_at < $3
       AND ($4::int IS NULL OR u.ready_by = $4 OR u.taken_by = $4) AND ($5::int IS NULL OR u.station_id = $5)
     ORDER BY u.created_at, u.id`,
    [q.accountId, p.a, p.b, q.employeeId ? Number(q.employeeId) : null, station(q.stationId)]);
  return rows;
}

// Things the owner should look at: portions made then removed from the check,
// portions never marked ready, portions picked up from someone else, manual fixes.
export async function anomalies(q) {
  const p = await period(q);
  const args = [q.accountId, p.a, p.b];
  const removed = (await query(
    `SELECT u.id, u.name, s.name AS station, u.ready_at, u.cancelled_at, rb.name AS made_by, t.waiter_name AS sold_by,
        t.table_name, t.poster_transaction_id AS check_id
     FROM units u JOIN transactions t ON t.id = u.transaction_id
     LEFT JOIN stations s ON s.id = u.station_id LEFT JOIN employees rb ON rb.id = u.ready_by
     WHERE u.account_id = $1 AND u.made_then_removed AND u.cancelled_at >= $2 AND u.cancelled_at < $3 ORDER BY u.cancelled_at`,
    args)).rows;
  const unfinished = (await query(
    `SELECT u.id, u.name, s.name AS station, u.status, u.created_at, tb.name AS taken_by, t.table_name, t.poster_transaction_id AS check_id
     FROM units u JOIN transactions t ON t.id = u.transaction_id
     LEFT JOIN stations s ON s.id = u.station_id LEFT JOIN employees tb ON tb.id = u.taken_by
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.status IN ('new','taken') AND u.fired_at IS NOT NULL AND u.created_at >= $2 AND u.created_at < $3
       AND u.fired_at < now() - interval '30 minutes' ORDER BY u.created_at`, args)).rows;
  const intercepted = (await query(
    `SELECT a.at, a.action, a.unit_id, u.name, e.name AS by_name, prev.name AS from_name
     FROM audit_log a JOIN units u ON u.id = a.unit_id
     JOIN employees e ON e.id = a.employee_id
     LEFT JOIN employees prev ON prev.id = (a.details->>'prevTakenBy')::int
     WHERE a.account_id = $1 AND a.details ? 'prevTakenBy' AND a.at >= $2 AND a.at < $3 ORDER BY a.at`, args)).rows;
  const corrections = (await query(
    `SELECT a.at, a.unit_id, a.details FROM audit_log a
     WHERE a.account_id = $1 AND a.action = 'admin_reassign' AND a.at >= $2 AND a.at < $3 ORDER BY a.at`, args)).rows;
  return { removed, unfinished, intercepted, corrections };
}

// Speed of service by hour of the day (venue time): how many portions, how long
// the guest waited, and the share within the venue's target.
export async function hourly(q) {
  const p = await period(q);
  const s = await getSettings(q.accountId);
  const target = Number(s.target_minutes ?? 0) || null;
  const { rows } = await query(
    `SELECT extract(hour FROM COALESCE(u.fired_at, u.created_at) AT TIME ZONE $6)::int AS hour,
        count(*) FILTER (WHERE ${CREDITED})                                                                       AS portions,
        count(DISTINCT u.transaction_id)                                                                          AS checks,
        round(avg(extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) FILTER (WHERE ${CREDITED}))   AS avg_total_sec,
        round(percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM u.ready_at - COALESCE(u.fired_at, u.created_at))) FILTER (WHERE ${CREDITED})) AS p90_total_sec,
        CASE WHEN $7::int IS NULL THEN NULL ELSE round(100.0 * count(*) FILTER (WHERE ${CREDITED} AND u.ready_at - COALESCE(u.fired_at, u.created_at) <= make_interval(mins => $7))
             / NULLIF(count(*) FILTER (WHERE ${CREDITED}), 0)) END                                                  AS within_target_pct
     FROM units u
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.ready_at >= $2 AND u.ready_at < $3 AND ($5::int IS NULL OR u.station_id = $5)
     GROUP BY 1 ORDER BY 1`, [q.accountId, p.a, p.b, p.creditRemoved, station(q.stationId), venueTimeZone(s), target]);
  return rows.map((r) => ({ ...r, target_minutes: target }));
}

// Prep list: for one weekday, how many portions of each item usually go out by
// each hour, averaged over the weeks in the period (default: the last 8 weeks).
export async function prep(q) {
  const s = await getSettings(q.accountId);
  const tz = venueTimeZone(s);
  const wd = q.weekday === undefined || q.weekday === '' ? null : Number(q.weekday);
  if (wd !== null && !(Number.isInteger(wd) && wd >= 0 && wd <= 6)) throw Object.assign(new Error('weekday: 0 (воскресенье) … 6'), { status: 400 });
  const p = await period({ accountId: q.accountId, from: q.from ?? new Date(Date.now() - 56 * 86400e3).toISOString().slice(0, 10), to: q.to ?? new Date().toISOString().slice(0, 10) });
  const { rows } = await query(
    `WITH made AS (
       SELECT u.name, u.poster_product_id AS product_id, s.name AS station,
              (COALESCE(u.fired_at, u.created_at) AT TIME ZONE $4) AS lt
       FROM units u LEFT JOIN stations s ON s.id = u.station_id
       WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.status = 'ready' AND u.ready_at >= $2 AND u.ready_at < $3 AND ($6::int IS NULL OR u.station_id = $6)),
     days AS (SELECT count(DISTINCT lt::date) AS n FROM made WHERE $5::int IS NULL OR extract(dow FROM lt)::int = $5)
     SELECT name, product_id, station, extract(hour FROM lt)::int AS hour, count(*)::int AS portions, (SELECT n FROM days)::int AS days
     FROM made WHERE $5::int IS NULL OR extract(dow FROM lt)::int = $5
     GROUP BY 1, 2, 3, 4 ORDER BY 1, 4`, [q.accountId, p.a, p.b, tz, wd, station(q.stationId)]);
  const items = new Map();
  for (const r of rows) {
    const it = items.get(r.name) ?? { name: r.name, product_id: r.product_id, station: r.station, days: r.days, total: 0, by_hour: {} };
    const avg = r.days ? r.portions / r.days : 0;
    it.by_hour[r.hour] = Math.round(avg * 10) / 10;
    it.total += avg;
    items.set(r.name, it);
  }
  return [...items.values()].map((it) => ({ ...it, total: Math.round(it.total * 10) / 10 })).sort((a, b) => b.total - a.total);
}

// Extra pay by Poster category: who made how much of what, and what it earned.
// A portion made from one's own check shows separately (no rate when the venue
// pays for its own sales once).
export async function categories(q) {
  const p = await period(q);
  const { rows } = await query(
    `SELECT e.name AS employee, COALESCE(pr.category_name, '—') AS category, string_agg(DISTINCT u.position, ', ') AS positions,
        count(*) AS portions, count(*) FILTER (WHERE u.own_sale) AS own_portions,
        COALESCE(sum(u.rate), 0) AS earned, max(u.rate) FILTER (WHERE NOT COALESCE(u.own_sale, false)) AS rate
     FROM units u JOIN employees e ON e.id = u.ready_by
     LEFT JOIN products pr ON pr.account_id = u.account_id AND pr.poster_product_id = u.poster_product_id
     WHERE u.account_id = $1 AND u.poster_product_id <> 0 AND u.ready_at >= $2 AND u.ready_at < $3 AND ${CREDITED} AND ($5::int IS NULL OR u.station_id = $5)
     GROUP BY 1, 2 ORDER BY 1, earned DESC, portions DESC`,
    [q.accountId, p.a, p.b, p.creditRemoved, station(q.stationId)]);
  return rows;
}

export const REPORTS = { makers, sellers, runners, stations, products, details, anomalies, hourly, prep, categories };

// CSV for Excel in Russian locale: ';' separator and a BOM so Cyrillic opens correctly.
export function toCsv(rows, columns, timeZone = config.timezone) {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) v = v.toLocaleString('ru-RU', { timeZone });
    // pg hands back count()/sum()/round() as strings: they are numbers for Excel too.
    const numeric = typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v));
    let s = numeric ? String(v).replace('.', ',') : String(v);
    if (!numeric && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map(([, title]) => esc(title)).join(';');
  return '﻿' + [head, ...rows.map((r) => columns.map(([k]) => esc(r[k])).join(';'))].join('\r\n');
}
