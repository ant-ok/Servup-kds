// Venues (tenants). Creating one also creates its default settings and stations.
import { tx, audit, query } from './db.js';
import { hashPassword } from './auth.js';
import { sealKey, isKey } from './sealed.js';
import { keyToStore, SEALED_KEY_KINDS } from './pos/index.js';

export const DEFAULT_SETTINGS = {
  credit_made_then_removed: true, // pay for a portion made and later removed from the check
  warn_minutes: 5,
  critical_minutes: 10,
  ready_visible_seconds: 60,
  day_start_hour: 6,              // business day boundary for reports (venues work past midnight)
  maker_title: 'Сотрудник',       // what the screen calls people: «Бармен», «Повар»...
  release_mode: 'on_add',         // on_add: as soon as it's on the check; on_send: after "send to workshop" in Poster
  quick_service: false,           // fast food: order numbers instead of tables, checks paid at once, pickup screen for guests
  accounting: 'off',              // off: classic KDS, one tap, no PIN (most venues); staff: who took / who made, PIN per person
  round_merge_sec: 90,
  courses: {},                    // Poster category name -> course number (1..9); unmapped = 1
  course_auto_fire_min: 0,        // 0 = off; otherwise the next course fires N min after the previous ones are ready
  rush_words: 'срочно, rush, vip, kiire, urgent', // words in the check comment that flag a rush order
  hide_modifiers: 'обычная порция, стандарт, без изменений, standard, regular, tavaline, obișnuit', // default options the screen does not show
  preorder_lead_min: 20,          // a check due later than this many minutes ahead waits in the "preorders" lane and starts by itself
  pass_alert_min: 5,              // an order ready but not served for this long is "dying on the pass": the screen and the register nag; 0 = off
  preorder_min_ahead: 90,         // a check due further ahead than this is a preorder; closer ones are cooked at once
  shift_positions: '',            // where people work today, asked at the start of a shift: «Бар 1, Бар 2, Касса»; empty = not asked
  own_sale_pay: 'pay',            // pay: the maker gets the piece rate always; none: not for a portion they rang up themselves
  poster_shift: false,            // who signs in to Poster at a paired register is on the KDS shift at once, no PIN
  target_minutes: 0,              // speed-of-service goal for the hourly report; 0 = not set            // items added to a check within this many seconds of its last card join that card; 0 = every poll is a new card
};

// Per-station screen behaviour; the admin edits it, the screen reads it with the board.
export const STATION_DISPLAY = {
  tap_mode: 'take_ready',   // take_ready: tap = took it, tap again = ready; ready: one tap = ready
  order: 'oldest',          // oldest: by arrival; late_first: overdue orders jump to the front
  quick_first: false,       // inside a card, short-norm items (beer) above long ones (cocktails)
  summary_open: false,      // the "what to cook" column is always open
  columns: 'auto',          // fixed number of card columns, or auto by width
  alert_repeat_min: 0,      // 0 = off; otherwise overdue orders beep again every N minutes
  sound: 'on',              // on | off
  wait_display: 'guest',    // guest: one number, how long the guest waits; norm: also "taken / norm"
  mode: 'cards',            // cards: one card per order; batches: one row per item across orders (fry, grill); split: both
  stagger: true,            // "start in m:ss" on short items so everything in a card is ready together
  photos: false,            // a thumbnail of the dish on every row (new staff)
  overflow_to: 0,           // station id that takes new portions when this one is swamped; 0 = never
  overflow_after: 0,        // ...once this many portions are open here; 0 = never
  taken_view: 'inline',     // a taken portion: inline (stays, marked) | bottom (sinks, grey) | hide (leaves the card) | lane (moves to the taker's column)
  own_first: false,         // a portion rung up by someone on shift at this station is theirs at once
  offer_same: false,        // taking an item offers the same item from other orders
};
export const STATION_DISPLAY_ENUM = { taken_view: ['inline', 'bottom', 'hide', 'lane'], tap_mode: ['take_ready', 'ready'], order: ['oldest', 'late_first'], sound: ['on', 'off'], wait_display: ['guest', 'norm'], columns: ['auto', '2', '3', '4', '5', '6', '7', '8'], mode: ['cards', 'batches', 'split'] };
export function cleanStationDisplay(raw = {}) {
  const out = {};
  for (const [k, def] of Object.entries(STATION_DISPLAY)) {
    const v = raw?.[k];
    if (v === undefined || v === null) continue;
    if (STATION_DISPLAY_ENUM[k]) { if (STATION_DISPLAY_ENUM[k].includes(v)) out[k] = v; }
    else if (typeof def === 'boolean') out[k] = v === true || v === 'true';
    else if (typeof def === 'number') { const n = Number(v); if (Number.isFinite(n) && n >= 0 && (k === 'overflow_to' || n <= 60)) out[k] = Math.round(n); }
  }
  return out;
}

// preset 'bar': one bar screen. 'restaurant': kitchen + bar + expo pass. 'fastfood': kitchen + pickup counter.
export const PRESETS = ['bar', 'restaurant', 'fastfood'];

export async function createAccount({ name, posterAccount = null, token = null, password = null, preset = 'bar', posKind = 'poster' }, client) {
  preset = String(preset ?? 'bar').trim().toLowerCase();
  if (!PRESETS.includes(preset)) throw new Error(`Неизвестный тип заведения «${preset}»: bar, restaurant или fastfood`);
  const run = async (c) => {
    const acc = (await c.query(
      `INSERT INTO accounts (name, poster_account, poster_token, admin_password, pos_kind) VALUES ($1,$2,$3,$4,$5) RETURNING id, name`,
      [name, posterAccount, keyToStore(posKind, token), password ? await hashPassword(password) : null, posKind])).rows[0];
    const settings = { ...DEFAULT_SETTINGS, kds_started_at: new Date().toISOString(),
      maker_title: { restaurant: 'Сотрудник', fastfood: 'Повар' }[preset] ?? 'Бармен',
      quick_service: preset === 'fastfood' };
    for (const [k, v] of Object.entries(settings)) {
      await c.query('INSERT INTO settings (account_id, key, value) VALUES ($1,$2,$3)', [acc.id, k, JSON.stringify(v)]);
    }
    const stations = {
      restaurant: [['Кухня', 'prep', true], ['Бар', 'prep', true], ['Раздача', 'expo', false]],
      fastfood: [['Кухня', 'prep', true], ['Выдача', 'expo', false]],
    }[preset] ?? [['Бар', 'prep', true]];
    for (const [i, [sName, kind, group]] of stations.entries()) {
      await c.query('INSERT INTO stations (account_id, name, kind, group_items, sort) VALUES ($1,$2,$3,$4,$5)',
        [acc.id, sName, kind, group, i]);
    }
    await audit(c, { accountId: acc.id, actor: 'platform', action: 'account_created', details: { preset, posterAccount } });
    return acc;
  };
  return client ? run(client) : tx(run);
}

// Keys of sealed-key POS kinds written before sealing existed are sealed at start;
// run again, it finds nothing to do. Poster tokens are not touched.
export async function sealStoredKeys() {
  const { rows } = await query(`SELECT id, poster_token FROM accounts
     WHERE poster_token IS NOT NULL AND poster_token NOT LIKE 'sealed:v1:%' AND pos_kind = ANY($1)`, [SEALED_KEY_KINDS]);
  for (const r of rows) await query('UPDATE accounts SET poster_token = $2 WHERE id = $1 AND poster_token = $3', [r.id, sealKey(r.poster_token), r.poster_token]);
  return rows.length;
}

// The venue that holds this POS key, or is named by this POS account (single-venue setup from .env).
export async function accountWithKey(key, posterAccount = '') {
  const { rows } = await query('SELECT id, poster_token, poster_account FROM accounts ORDER BY id');
  return rows.find((r) => isKey(r.poster_token, key) || (posterAccount !== '' && r.poster_account === posterAccount))?.id ?? null;
}
