// The heart of the integration. Instead of trusting individual webhook events,
// every time we see a check we compare its *current* contents in Poster with
// the portions already on the KDS and apply the difference. Missed, duplicated
// or out-of-order events therefore can't create phantom or lost orders.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { audit } from '../db.js';
import { modifierList } from '../poster/normalize.js';

// The "send to workshop" count only matters in that release mode; elsewhere it
// is left out so a check fetched with and without history hashes the same.
const hashProducts = (t, withSent) =>
  crypto.createHash('sha1')
    .update(JSON.stringify([t.status, withSent ? t.sentCount ?? null : null, t.products.map((p) => [p.key, p.num, p.modJson, p.histComment]).sort(),
      // courses the waiter chose on a runner: a new runner with courses must reach the units
      Object.entries(t.courses ?? {}).sort()]))
    .digest('hex');

const norm = (s) => String(s ?? '').trim().toLowerCase();

// "срочно" in the check comment flags the order, in whatever words the venue chose.
export function rushWords(settings) {
  return String(settings?.rush_words ?? 'срочно, rush, vip, kiire, urgent').split(',').map((w) => norm(w)).filter(Boolean);
}
// Whole words only: "rush" must not fire on "crushed ice".
export const isRushComment = (comment, settings) => {
  const c = norm(comment);
  if (!c) return false;
  return rushWords(settings).some((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(c));
};
// Course of a product by its Poster category ("Горячее" → 2); 1 when unmapped.
export function courseOf(product, settings) {
  const map = settings?.courses && typeof settings.courses === 'object' ? settings.courses : {};
  const n = Number(map[product?.category ?? ''] ?? 1);
  return Number.isInteger(n) && n >= 1 && n <= 9 ? n : 1;
}

// Which prep station makes products of a Poster workshop:
//  1. a station that lists the workshop explicitly;
//  2. otherwise a station without explicit workshops whose name matches the
//     workshop's ("Кухня" ↔ "Кухня горячая") — works with no setup at all;
//  3. otherwise the first station with no workshops and no name match (catch-all);
//  4. otherwise nobody: the product isn't shown on any screen.
// A station with spot_id serves that Poster venue only; spot_id NULL serves
// every venue of the account. For a check from spot S the candidates are the
// stations of S first, then the shared ones.
export function stationResolver(stations, workshops) {
  const matches = (s, wName) => {
    const a = norm(s.name);
    const b = norm(wName);
    return !!a && !!b && (b.includes(a) || a.includes(b));
  };
  const names = [...workshops.values()];
  const build = (list) => {
    const prep = list.filter((s) => s.kind === 'prep' && s.active).sort((a, b) => a.sort - b.sort || a.id - b.id);
    const claimed = new Map();
    for (const s of prep) for (const w of s.workshop_ids) if (!claimed.has(w)) claimed.set(w, s.id);
    const open = prep.filter((s) => !s.workshop_ids.length);
    const catchAll = open.find((s) => !names.some((n) => matches(s, n)))?.id ?? null;
    return (workshopId) => {
      if (workshopId != null && claimed.has(workshopId)) return claimed.get(workshopId);
      const wName = workshops.get(workshopId);
      return open.find((s) => matches(s, wName))?.id ?? catchAll;
    };
  };
  const shared = build(stations.filter((s) => s.spot_id == null));
  const bySpot = new Map();
  for (const sid of new Set(stations.map((s) => s.spot_id).filter((v) => v != null))) {
    bySpot.set(Number(sid), build(stations.filter((s) => s.spot_id === sid)));
  }
  return (workshopId, spotId = null) => {
    const own = spotId != null ? bySpot.get(Number(spotId)) : null;
    return (own && own(workshopId)) ?? shared(workshopId);
  };
}

// Which lines of the check go to which station, and how many portions of each.
export function desiredUnits(t, { catalog, stationFor, includeUnknown, settings = {} }) {
  const wanted = new Map(); // key -> { productId, stationId, name, modifiers, qtys: [] }
  const unknown = [];
  if (t.status === 3) return { wanted, unknown };

  for (const line of t.products) {
    if (!line.productId || !(line.num > 0)) continue;
    const product = catalog.get(line.productId);
    if (!product && line.workshopId == null) {
      unknown.push(line.productId);
      if (!includeUnknown) continue;
    }
    const stationId = stationFor(line.workshopId ?? product?.workshopId ?? null, t.spotId ?? null);
    if (!stationId) continue;

    // A POS that names a line's add-ons itself (line.addons) is taken at its word;
    // otherwise they are read from the catalog by the line's modification ids.
    const addons = Array.isArray(line.addons) ? line.addons : modifierList(product, line.modJson ?? line.modKey, line.modName);
    const entry = wanted.get(line.key) ?? {
      productId: line.productId,
      stationId,
      name: product?.name ?? line.name ?? `Товар #${line.productId}`,
      addons,
      note: line.comment ?? line.histComment ?? null,
      modifiers: [addons.join(', '), line.comment ?? line.histComment].filter(Boolean).join(' · ') || null,
      // the course the waiter picked on the register wins over the category map
      course: t.courses?.[line.productId] ?? courseOf(product, settings),
      guestNumber: line.guestNumber ?? null,
      qtys: [],
    };
    // Whole portions become separate units; a weighed amount (0.05 l) is one unit.
    if (Number.isInteger(line.num)) for (let i = 0; i < line.num; i++) entry.qtys.push(1);
    else entry.qtys.push(line.num);
    wanted.set(line.key, entry);
  }
  return { wanted, unknown };
}

const CANCEL_PRIORITY = { new: 0, taken: 1, ready: 2 };

export async function reconcileTransaction(client, accountId, t, opts) {
  const { catalog, stationFor, settings, now = new Date(), createUnits = true, includeUnknown = false, force = false,
    historyFallback = false, fetchedAt = null, stations = null } = opts;
  await client.query('SELECT pg_advisory_xact_lock($1, $2)', [accountId, t.id % 2147483647]);

  const hash = hashProducts(t, settings.release_mode === 'on_send');
  const prev = (await client.query(
    'SELECT id, status, products_hash, released_sent, fetched_at, comment, rush FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2', [accountId, t.id],
  )).rows[0];
  // A snapshot fetched before the one already applied is out of date: skip it.
  if (prev?.fetched_at && fetchedAt && fetchedAt < prev.fetched_at) return { changed: false, created: 0, cancelled: 0, unknown: [], stale: true };

  const txId = (await client.query(
    `INSERT INTO transactions (account_id, poster_transaction_id, status, table_name, hall_name, waiter_poster_id, waiter_name,
       spot_id, tablet_id, guests, comment, opened_at, closed_at, sum_total, payed_sum, products_hash, raw, sent_count, fetched_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now())
     ON CONFLICT (account_id, poster_transaction_id) DO UPDATE SET
       status=EXCLUDED.status, table_name=EXCLUDED.table_name, hall_name=COALESCE(EXCLUDED.hall_name, transactions.hall_name),
       waiter_poster_id=EXCLUDED.waiter_poster_id, waiter_name=EXCLUDED.waiter_name, spot_id=EXCLUDED.spot_id,
       tablet_id=COALESCE(EXCLUDED.tablet_id, transactions.tablet_id), sent_count=COALESCE(EXCLUDED.sent_count, transactions.sent_count), guests=EXCLUDED.guests, comment=EXCLUDED.comment,
       opened_at=COALESCE(EXCLUDED.opened_at, transactions.opened_at), closed_at=EXCLUDED.closed_at,
       sum_total=EXCLUDED.sum_total, payed_sum=EXCLUDED.payed_sum, products_hash=COALESCE(EXCLUDED.products_hash, transactions.products_hash),
       raw=EXCLUDED.raw, fetched_at=COALESCE(EXCLUDED.fetched_at, transactions.fetched_at), updated_at=now()
     RETURNING id`,
    // Without units (history load, nightly re-read) no hash is written: a new row
    // stays "unseen" so the next live sync puts it on the screens, while a check
    // that already went through the screens keeps its hash (COALESCE above).
    [accountId, t.id, t.status, t.tableName, t.hallName, t.waiterId, t.waiterName, t.spotId, t.tabletId, t.guests,
     t.comment, t.openedAt, t.closedAt, t.sum, t.payedSum, createUnits ? hash : null, t.raw, t.sentCount, fetchedAt],
  )).rows[0].id;
  // Due time from Poster; a rush word in a new or changed comment flags the order
  // (clearing it from the register wins until the comment changes again).
  const rushNow = (prev?.comment ?? null) !== (t.comment ?? null) && isRushComment(t.comment, settings);
  await client.query(
    `UPDATE transactions SET due_at = $2, rush = rush OR $3, rush_by = CASE WHEN $3 AND NOT rush THEN 'comment' ELSE rush_by END WHERE id = $1`,
    [txId, t.dueAt ?? null, rushNow]);

  if (t.waiterId) {
    await client.query(
      `INSERT INTO employees (account_id, poster_user_id, name) VALUES ($1, $2, $3)
       ON CONFLICT (account_id, poster_user_id) DO NOTHING`,
      [accountId, t.waiterId, t.waiterName ?? `Сотрудник #${t.waiterId}`],
    );
  }

  const result = { changed: false, created: 0, cancelled: 0, unknown: [] };
  if (prev && prev.products_hash === hash && !force) return result;

  const { wanted, unknown } = desiredUnits(t, { catalog, stationFor, includeUnknown, settings });
  result.unknown = unknown;

  const existing = (await client.query(
    `SELECT id, ticket_id, item_key, status, course, fired_at, poster_product_id, modifiers FROM units
     WHERE transaction_id = $1 AND status <> 'cancelled' ORDER BY id FOR UPDATE`, [txId],
  )).rows;
  const byKey = new Map();
  for (const u of existing) byKey.set(u.item_key, [...(byKey.get(u.item_key) ?? []), u]);
  // A runner sent after the lines were punched names their courses: portions still
  // waiting (not fired, not taken) move to the course the waiter chose.
  for (const [productId, course] of Object.entries(t.courses ?? {})) {
    await client.query(
      `UPDATE units SET course = $3 WHERE transaction_id = $1 AND poster_product_id = $2 AND status = 'new' AND fired_at IS NULL AND course <> $3`,
      [txId, Number(productId), course]);
  }
  for (const u of existing) if (t.courses?.[u.poster_product_id] && u.status === 'new' && !u.fired_at) u.course = t.courses[u.poster_product_id];

  // Too-old checks (first launch, backfill) only update reports, never the screen.
  const startedAt = settings.kds_started_at ? new Date(settings.kds_started_at) : null;
  // The age limit keeps old checks off a screen that never showed them; a check
  // already on the screens keeps getting its new items however long it is open.
  const tooOld = (t.openedAt && t.openedAt < new Date(now - config.sync.maxAgeHours * 3600e3) && existing.length === 0)
    || (t.status === 2 && !prev && startedAt && t.closedAt && t.closedAt < startedAt);
  // Release mode "on_send": portions reach the screens only after the waiter
  // presses "send to workshop" in Poster, or once the check is paid (quick
  // service, where nobody presses it). Without history we can't tell: the
  // engine re-fetches the check with history, and as a last resort releases.
  let released = true;
  if (settings.release_mode === 'on_send' && t.status !== 2) {
    if (t.sentCount === null || t.sentCount === undefined) {
      released = historyFallback;
      if (!historyFallback) result.needsHistory = true;
    } else {
      released = t.sentCount > (prev?.released_sent ?? 0);
    }
  }
  // A point of a chain with no screen at all (LIT Magistral) gets no portions: nobody
  // would mark them, and they would only sit in the counts until they expire. A venue
  // that has not connected any screen yet is not filtered, so setup works as before.
  const spotServed = !createUnits || t.spotId == null || (await client.query(
    `SELECT NOT EXISTS (SELECT 1 FROM devices WHERE account_id = $1 AND active AND last_seen_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM devices d LEFT JOIN stations s ON s.id = d.station_id
                    WHERE d.account_id = $1 AND d.active AND d.last_seen_at IS NOT NULL
                      AND (COALESCE(d.spot_id, s.spot_id) IS NULL OR COALESCE(d.spot_id, s.spot_id) = $2)) AS served`,
    [accountId, Number(t.spotId)])).rows[0].served;
  const mayCreate = createUnits && !tooOld && released && spotServed;

  const toCreate = [];
  const toCancel = [];
  for (const key of new Set([...wanted.keys(), ...byKey.keys()])) {
    const want = wanted.get(key);
    const have = byKey.get(key) ?? [];
    // An add-on or a note that reached the history after the line was punched: open portions take it.
    const stale = want ? have.filter((u) => (u.status === 'new' || u.status === 'taken') && (u.modifiers ?? null) !== (want.modifiers ?? null)) : [];
    if (stale.length) {
      await client.query('UPDATE units SET modifiers = $2, addons = $3, note = $4 WHERE id = ANY($1)',
        [stale.map((u) => u.id), want.modifiers, JSON.stringify(want.addons ?? []), want.note ?? null]);
      result.changed = true;
    }
    const diff = (want?.qtys.length ?? 0) - have.length;
    if (diff > 0 && mayCreate) {
      for (const qty of want.qtys.slice(have.length)) toCreate.push({ key, ...want, qty });
    } else if (diff < 0) {
      // Cancel what costs least: untouched portions first, then in-progress, then made.
      const order = [...have].sort((a, b) =>
        CANCEL_PRIORITY[a.status] - CANCEL_PRIORITY[b.status] || Number(b.id) - Number(a.id));
      toCancel.push(...order.slice(0, -diff));
    }
  }

  if (toCreate.length) {
    // The register is polled every few seconds, so a waiter punching items one
    // by one would otherwise get a card per item. Items that arrive while the
    // check's latest card is fresh and still being worked on join that card;
    // only a later addition becomes a new card ("дозаказ").
    const mergeSec = Math.max(0, Number(settings.round_merge_sec ?? 90) || 0);
    let ticket = mergeSec > 0 ? (await client.query(
      `SELECT tk.id, tk.round FROM tickets tk
       WHERE tk.transaction_id = $1 AND tk.served_at IS NULL
         AND tk.created_at > $2::timestamptz - make_interval(secs => $3)
         AND EXISTS (SELECT 1 FROM units u WHERE u.ticket_id = tk.id AND u.status IN ('new', 'taken'))
       ORDER BY tk.round DESC LIMIT 1`, [txId, now, mergeSec],
    )).rows[0] : null;
    const merged = Boolean(ticket);
    if (!ticket) {
      const round = (await client.query(
        'SELECT COALESCE(MAX(round), 0) + 1 AS r FROM tickets WHERE transaction_id = $1', [txId],
      )).rows[0].r;
      const id = (await client.query(
        'INSERT INTO tickets (account_id, transaction_id, round, created_at) VALUES ($1,$2,$3,$4) RETURNING id',
        [accountId, txId, round, now],
      )).rows[0].id;
      ticket = { id, round };
    }
    const { id: ticketId, round } = ticket;
    // Courses: the lowest course in this batch starts now; later ones wait for
    // "fire" (from the register, the pass, a station, or the auto-fire timer).
    // A later course whose earlier courses are already done starts now too.
    // Courses already started on this check, and the lowest course still open
    // (existing portions count too: the main rung 5 s after the starter must wait).
    const firedCourses = new Set(existing.filter((u) => u.fired_at).map((u) => u.course ?? 1));
    const lowest = Math.min(...existing.filter((u) => u.status === 'new' || u.status === 'taken').map((u) => u.course ?? 1), ...toCreate.map((u) => u.course ?? 1));
    // A preorder (due well ahead) waits in its lane and starts by itself at due − lead;
    // once anything on it was started by hand, additions follow the normal course rules.
    // Only a check due further ahead than preorder_min_ahead (90 min by default) is a
    // preorder: a website or courier order due in an hour must be cooked now.
    const leadMs = Math.max(0, Number(settings.preorder_lead_min ?? 20) || 0) * 60000;
    const aheadMs = Math.max(leadMs, (Number(settings.preorder_min_ahead ?? 90) || 0) * 60000);
    const preorder = !!t.dueAt && t.dueAt - now > aheadMs && firedCourses.size === 0;
    // Overflow: a station that already has N open portions hands new ones to its backup.
    const overflowIds = [...new Set(toCreate.map((u) => u.stationId))].filter((id) => {
      const d = stations?.get(id)?.display; return d?.overflow_to > 0 && d?.overflow_after > 0 && stations.has(Number(d.overflow_to));
    });
    const openCounts = new Map(overflowIds.length ? (await client.query(
      `SELECT station_id, count(*)::int AS n FROM units WHERE account_id = $1 AND station_id = ANY($2) AND status IN ('new', 'taken') AND fired_at IS NOT NULL
         AND created_at > now() - interval '24 hours' GROUP BY 1`,
      [accountId, overflowIds])).rows.map((r) => [r.station_id, r.n]) : []);
    // "Own first": a portion rung up by someone on shift at its station is theirs at once.
    // Another person can still take it over from the screen.
    const sellerShift = new Map(); // station id -> { id, position } of the seller on shift there, or null
    const sellerOn = async (stationId) => {
      if (!t.waiterId || !stations?.get(stationId)?.display?.own_first) return null;
      if (!sellerShift.has(stationId)) {
        sellerShift.set(stationId, (await client.query(
          `SELECT e.id, s.position FROM employees e JOIN kds_sessions s ON s.employee_id = e.id JOIN devices d ON d.id = s.device_id
           WHERE e.account_id = $1 AND e.poster_user_id = $2 AND e.active AND s.expires_at > now() AND d.active
             AND (d.station_id = $3 OR d.station_id IS NULL OR s.source = 'poster')
           ORDER BY s.created_at DESC LIMIT 1`, [accountId, Number(t.waiterId), stationId])).rows[0] ?? null);
      }
      return sellerShift.get(stationId);
    };
    for (const u of toCreate) {
      const course = u.course ?? 1;
      // Started course: join it. Lowest open course: start it, unless that course is
      // already sitting held on the check (then the new item waits with the rest).
      const heldHere = existing.some((u) => u.status === 'new' && !u.fired_at && (u.course ?? 1) === course);
      const fire = firedCourses.has(course) || (!preorder && course === lowest && !heldHere);
      const d = stations?.get(u.stationId)?.display;
      if (fire && d?.overflow_to > 0 && d?.overflow_after > 0 && stations.has(Number(d.overflow_to)) && (openCounts.get(u.stationId) ?? 0) >= Number(d.overflow_after)) {
        u.overflowedFrom = u.stationId;
        u.stationId = Number(d.overflow_to);
      } else if (fire) openCounts.set(u.stationId, (openCounts.get(u.stationId) ?? 0) + 1);
      const owner = fire ? await sellerOn(u.stationId) : null;
      await client.query(
        `INSERT INTO units (account_id, ticket_id, transaction_id, station_id, item_key, poster_product_id, name, modifiers, qty, created_at, course, fired_at, guest_number, addons, note,
                            status, taken_by, taken_at, position)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [accountId, ticketId, txId, u.stationId, u.key, u.productId, u.name, u.modifiers, u.qty, now, course, fire ? now : null, u.guestNumber ?? null, JSON.stringify(u.addons ?? []), u.note ?? null,
          owner ? 'taken' : 'new', owner?.id ?? null, owner ? now : null, owner?.position ?? null],
      );
    }
    await audit(client, { accountId, actor: 'poster', action: round === 1 && !merged ? 'order_received' : 'order_added', transactionId: t.id,
      details: { ticketId, round, merged, preorder, items: toCreate.map((u) => u.name), overflowed: toCreate.filter((u) => u.overflowedFrom).map((u) => u.name) } });
    result.created = toCreate.length;
  }

  // The waiter's "send" counter is remembered even when it released nothing new.
  if (t.sentCount != null && released) await client.query('UPDATE transactions SET released_sent = $2 WHERE id = $1', [txId, t.sentCount]);

  for (const u of toCancel) {
    const madeThenRemoved = u.status === 'ready';
    await client.query(
      `UPDATE units SET status='cancelled', cancelled_at=$2, made_then_removed=$3, cancel_reason=$4,
         cancel_ack = $3  -- a made portion needs no attention on the screen
       WHERE id=$1`,
      [u.id, now, madeThenRemoved, t.status === 3 ? 'check_removed' : 'removed_from_check'],
    );
    await audit(client, { accountId, actor: 'poster', action: madeThenRemoved ? 'made_then_removed' : 'unit_cancelled',
      unitId: u.id, transactionId: t.id, details: { previousStatus: u.status } });
  }
  result.cancelled = toCancel.length;

  result.changed = result.created > 0 || result.cancelled > 0;
  return result;
}
