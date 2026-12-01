// Kitchen → waiter: short answers from a station card ("+10 min", "out of X",
// "ask the guest"), the stop list those answers feed, and "dying on the pass":
// orders ready but not served for too long. The register app polls all three.
import { pool, query, audit, getSettings } from './db.js';
import { ActionError } from './units.js';

export const MESSAGE_KINDS = ['delay', 'out', 'ask'];

export async function sendKitchenMessage({ accountId, ticketId, kind, minutes = null, unitId = null, byName = null, deviceId = null }) {
  if (!MESSAGE_KINDS.includes(kind)) throw new ActionError('Неизвестный тип сообщения', 400);
  const tk = (await query(
    `SELECT tk.id, tk.transaction_id, t.spot_id, t.table_name, t.poster_transaction_id
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id WHERE tk.id = $1 AND tk.account_id = $2`, [ticketId, accountId])).rows[0];
  if (!tk) throw new ActionError('Заказ не найден', 404);
  let product = null;
  if (kind === 'out') {
    product = (await query('SELECT poster_product_id AS id, name FROM units WHERE id = $1 AND account_id = $2 AND ticket_id = $3', [unitId, accountId, ticketId])).rows[0];
    if (!product) throw new ActionError('Позиция не найдена', 404);
    await query(
      `INSERT INTO stop_items (account_id, poster_product_id, name, by_name) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, poster_product_id) DO UPDATE SET since = now(), by_name = EXCLUDED.by_name`, [accountId, product.id, product.name, byName]);
  }
  const mins = kind === 'delay' ? Math.min(120, Math.max(1, Number(minutes) || 10)) : null;
  const { rows } = await query(
    `INSERT INTO kitchen_messages (account_id, ticket_id, transaction_id, kind, minutes, product_id, product_name, by_name, device_id, spot_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, at`,
    [accountId, ticketId, tk.transaction_id, kind, mins, product?.id ?? null, product?.name ?? null, byName, deviceId, tk.spot_id]);
  await audit(pool, { accountId, actor: 'device', deviceId, action: `kitchen_${kind}`, transactionId: tk.poster_transaction_id,
    details: { ticket_id: ticketId, minutes: mins, product: product?.name ?? null, by: byName } });
  return { id: rows[0].id, at: rows[0].at, kind, minutes: mins, product: product?.name ?? null };
}

export async function clearStopItem(accountId, productId, byName = null) {
  const r = await query('DELETE FROM stop_items WHERE account_id = $1 AND poster_product_id = $2', [accountId, productId]);
  if (r.rowCount) await audit(pool, { accountId, actor: 'device', action: 'stop_cleared', details: { product_id: productId, by: byName } });
  return !!r.rowCount;
}

export const stopList = async (accountId) =>
  (await query('SELECT poster_product_id AS product_id, name, since, by_name FROM stop_items WHERE account_id = $1 ORDER BY since DESC', [accountId])).rows;

// The register's feed: messages since the last poll, orders dying on the pass, the stop list.
export async function kitchenFeed(accountId, { since, spotId = null }) {
  const s = await getSettings(accountId);
  const alertMin = Math.max(0, Number(s.pass_alert_min ?? 5) || 0);
  const messages = (await query(
    `SELECT m.id, m.ticket_id, m.kind, m.minutes, m.product_name, m.by_name, m.at,
            t.poster_transaction_id AS transaction_id, t.table_name, t.waiter_poster_id, t.waiter_name
     FROM kitchen_messages m JOIN transactions t ON t.id = m.transaction_id
     WHERE m.account_id = $1 AND m.at > $2 AND m.at > now() - interval '15 minutes'
       AND ($3::int IS NULL OR m.spot_id IS NULL OR m.spot_id = $3) ORDER BY m.at`, [accountId, since, spotId])).rows;
  const stale = alertMin ? (await query(
    `SELECT tk.id AS ticket_id, t.poster_transaction_id AS transaction_id, t.table_name, t.waiter_poster_id, t.waiter_name,
            agg.ready_at, floor(EXTRACT(EPOCH FROM (now() - agg.ready_at)) / 60)::int AS waiting_min
     FROM tickets tk JOIN transactions t ON t.id = tk.transaction_id
     JOIN LATERAL (SELECT max(u.ready_at) AS ready_at, count(*) AS total, bool_and(u.status = 'ready') AS all_ready
                   FROM units u WHERE u.ticket_id = tk.id AND u.status <> 'cancelled' AND u.fired_at IS NOT NULL) agg ON agg.total > 0 AND agg.all_ready
     WHERE tk.account_id = $1 AND tk.served_at IS NULL AND agg.ready_at < now() - make_interval(mins => $2)
       AND agg.ready_at > now() - interval '3 hours' AND ($3::int IS NULL OR t.spot_id IS NULL OR t.spot_id = $3)
       AND NOT EXISTS (SELECT 1 FROM units h WHERE h.transaction_id = t.id AND h.fired_at IS NULL AND h.status = 'new')
     ORDER BY agg.ready_at`, [accountId, alertMin, spotId])).rows : [];
  return { messages, stale, stop: await stopList(accountId), passAlertMin: alertMin };
}

// Stop items from a previous business day are gone by the next morning.
export const expireStopItems = () => query(`DELETE FROM stop_items WHERE since < now() - interval '20 hours'`);
