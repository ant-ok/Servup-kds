// Paprika OS orders in the one shape the sync engine understands.
//
// Two steps, on purpose:
//   slimOrder           the order as the Paprika server sends it → a small "card":
//                       dishes, table, times, source. The guest's name, phone,
//                       address and e-mail stop here: the card is what the KDS
//                       stores (transactions.raw) and nothing else is kept.
//   normalizeTransaction  the card → the engine's transaction.
import crypto from 'node:crypto';

// The Paprika API writes wall-clock times in its own zone, whatever the venue's.
export const API_TIME_ZONE = 'Europe/Tallinn';

// A dish may have no workshop. The till prints such a dish on the kitchen printer with
// no workshops chosen; here it gets a workshop of its own, so the venue picks its station
// and the admin's «Цеха без экрана» warning speaks up when no station takes it.
// The number is far above any workshop the Paprika server will ever number.
export const NO_WORKSHOP_ID = 2000000000;
const NO_WORKSHOP_NAME = { ru: 'Без цеха', et: 'Ilma tsehhita', en: 'No workshop' };
export const noWorkshop = (lang) => ({ id: NO_WORKSHOP_ID, name: NO_WORKSHOP_NAME[lang] ?? NO_WORKSHOP_NAME.en });

const int = (v) => (v === undefined || v === null || v === '' || v === false || Number.isNaN(Number(v)) ? null : Number(v));
const text = (v) => { const s = typeof v === 'string' ? v.trim() : ''; return s || null; };

// A name comes as a string or as { et, ru, en, … }.
export function pick(name, lang = 'et') {
  if (name && typeof name === 'object') return text(name[lang]) ?? text(name.et) ?? text(name.en) ?? Object.values(name).map(text).find(Boolean) ?? null;
  return text(name);
}

function tzOffsetMs(ts, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts));
  const g = (t) => Number(parts.find((x) => x.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - ts;
}
// "2026-12-02 12:30:00" on the API's clock → the instant, as an ISO string.
export function instant(wall, timeZone = API_TIME_ZONE) {
  const m = String(wall ?? '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi, s || 0);
  let off = tzOffsetMs(guess, timeZone);
  off = tzOffsetMs(guess - off, timeZone); // second pass settles a DST edge
  return new Date(guess - off).toISOString();
}

// The live list keeps a cancelled order until staff close it: the kitchen must stop cooking it now.
const statusOf = (slug) => (slug === 'completed' ? 2 : String(slug ?? '').startsWith('cancel') ? 3 : 1);
const SERVICE_MODE = { in_place: 1, takeaway: 2, delivery: 3, bolt_delivery: 3, wolt_delivery: 3 };
const SENT = (line) => line?.cook_status_dish && line.cook_status_dish !== 'new_product';

export function slimOrder(o, { workshopOf = new Map(), lang = 'et' } = {}) {
  const lines = (Array.isArray(o.products) ? o.products : Object.values(o.products ?? {})).filter(SENT);
  const table = text(o.table_name);
  const card = {
    id: int(o.id),
    number: o.number === null || o.number === undefined ? null : String(o.number),
    status: statusOf(o.status?.slug),
    spot_id: int(o.restaurant_id),
    source: text(o.source),
    service_mode: SERVICE_MODE[o.type] ?? (table ? 1 : 2),
    table_name: table,
    guests: int(o.guests),
    waiter_id: int(o.user?.id ?? o.user_id),
    waiter_name: text(o.user?.name),
    comment: text(o.comment),
    code: text(o.aggregator_order_id),
    total: int(o.total),
    preorder: !!(o.pre_order || o.is_pre_order),
    opened_at: instant(o.created_at),
    closed_at: null,
    due_at: instant(o.delivery_datetime),
    // The latest send to the kitchen (unix seconds): it only ever grows, which is all the engine asks of it.
    sent_at: lines.reduce((m, l) => Math.max(m, int(l.time_sent_to_kitchen) ?? 0), 0) || null,
    products: lines.map((l) => {
      const productId = int(l.product_id ?? l.id);
      return {
        product_id: productId,
        name: pick(l.name, lang),
        num: Number(l.quantity ?? 1),
        mods: (Array.isArray(l.groupModifications) ? l.groupModifications : []).map((m) => ({ name: pick(m.name, lang), qty: Number(m.quantity ?? 1) || 1 })).filter((m) => m.name),
        comment: (Array.isArray(l.comments) ? l.comments : []).map(text).filter(Boolean).join(', ') || null,
        workshop_id: int(l.workshop_id) ?? workshopOf.get(productId) ?? NO_WORKSHOP_ID,
        guest: int(l.guest) || null,
        course: int(l.course) || null,
        portion: text(l.portion) ?? (int(l.portion) ? String(l.portion) : null),
      };
    }),
  };
  if (card.status !== 1) card.closed_at = instant(o.time_change_status);
  // An order without a table is known by its number: the screens show it next to the card's title.
  if (!table && card.number) card.client_name = `№${card.number}`;
  return card;
}

// Online channels, named the way the screens already tell them apart by words.
const SOURCE_LABEL = { bolt: 'Bolt', wolt: 'Wolt', web_site: 'Сайт', web: 'Сайт', api_site: 'Сайт', app_mobile: 'App', web_menu: 'QR', kiosk: 'Kiosk' };

const hhmm = (date, timeZone) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);

// The screens read an online order's source, number and note out of one line,
// "12:30 Bolt / №7 ABC-12 / no onion" ("PREORDER 18:19 …" for a pre-order): the
// same line Poster's integrations write. An order with a table, or punched at
// the till, keeps its comment as it is.
function commentOf(card, openedAt, dueAt, timeZone) {
  const label = SOURCE_LABEL[card.source];
  if (!label || card.table_name) return card.comment ?? null;
  const pre = card.preorder && dueAt;
  const at = pre ? dueAt : openedAt;
  if (!at) return card.comment ?? null;
  const who = [card.number ? `№${card.number}` : null, card.code].filter(Boolean).join(' ') || label;
  return `${pre ? 'PREORDER ' : ''}${hhmm(at, timeZone)} ${label} / ${who}${card.comment ? ` / ${card.comment}` : ''}`;
}

const date = (iso) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? d : null; };

function lineOf(p) {
  const addons = (p.mods ?? []).map((m) => (m.qty > 1 ? `${m.name} ×${m.qty}` : m.name));
  // Equal lines are portions of one row; other add-ons, another note, guest, course or portion make another row.
  const extra = [addons.join('+'), p.comment ?? '', p.guest ?? '', p.course ?? '', p.portion ?? ''];
  const sig = extra.some(Boolean) ? crypto.createHash('sha1').update(JSON.stringify(extra)).digest('hex').slice(0, 12) : '0';
  return {
    productId: p.product_id,
    modKey: '0',
    key: `${p.product_id}:${sig}`,
    num: Number(p.num ?? 1),
    name: p.name ?? null,
    modName: addons.join(', ') || null,
    addons,
    modJson: null,
    comment: p.comment ?? null,
    histComment: null,
    workshopId: p.workshop_id ?? null,
    guestNumber: p.guest ?? null,
  };
}

export function normalizeTransaction(card, { timeZone = API_TIME_ZONE } = {}) {
  const openedAt = date(card.opened_at);
  const dueAt = card.service_mode !== 1 ? date(card.due_at) : null;
  const courses = {};
  for (const p of card.products ?? []) if (p.product_id && p.course >= 1 && p.course <= 9) courses[p.product_id] = p.course;
  return {
    id: int(card.id ?? card.transaction_id),
    status: int(card.status) ?? 1,
    tableName: card.table_name ?? null,
    hallName: null,
    waiterId: card.waiter_id ?? null,
    waiterName: card.waiter_name ?? null,
    spotId: card.spot_id ?? null,
    tabletId: null,
    guests: card.guests ?? null,
    comment: commentOf(card, openedAt, dueAt, timeZone),
    openedAt,
    closedAt: date(card.closed_at),
    sum: card.total ?? null,
    payedSum: null,
    products: (card.products ?? []).map(lineOf),
    sentCount: card.sent_at ?? null,
    courses,
    serviceMode: card.service_mode ?? null,
    dueAt,
    raw: card,
  };
}

export function normalizeCatalogProduct(p) {
  return {
    id: int(p.id),
    name: p.name ?? 'Без названия',
    category: p.category ?? null,
    workshopId: p.workshop_id ?? null,
    hidden: !!p.hidden,
    modifications: {},
    photo: p.photo ?? null,
    cookingSeconds: null,
    description: null,
    recipe: null,
  };
}

// Tech cards are not read from Paprika yet: a dish simply has no recipe on the screen.
export const normalizeRecipe = () => [];
export const cookingSeconds = () => null;
