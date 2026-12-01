// Poster field names vary a little between methods and API versions, so every
// read goes through here with fallbacks. The raw payload is stored as well.
import { config } from '../config.js';

const first = (obj, ...keys) => {
  for (const k of keys) if (obj?.[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  return undefined;
};

const int = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

// Offset of a time zone at a given instant, in ms (positive east of UTC).
function tzOffsetMs(ts, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts));
  const g = (t) => Number(parts.find((x) => x.type === t).value);
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - ts;
}

// Poster sends either unix time (seconds or ms) or a wall-clock string in the
// venue's own zone ("2026-07-01 10:00:00"); the latter is read in that zone.
export function parseDate(v, timeZone = config.timezone) {
  if (v === undefined || v === null || v === '' || v === '0' || v === 0) return null;
  const n = Number(v);
  if (!Number.isNaN(n)) return new Date(n > 1e12 ? n : n * 1000);
  const str = String(v).trim();
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m && timeZone) {
    const [, y, mo, d, h, mi, sec] = m.map(Number);
    const guess = Date.UTC(y, mo - 1, d, h, mi, sec || 0);
    let off = tzOffsetMs(guess, timeZone);
    off = tzOffsetMs(guess - off, timeZone); // second pass settles a DST edge
    return new Date(guess - off);
  }
  const dt = new Date(str.replace(' ', 'T'));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

const money = (v) => (int(v) === null ? null : Number(v) / config.poster.moneyDivisor);

// A product carries its modification as an id; a dish carries a list [{m, a}]
// in `modification` while the id fields read "0". Skip the empty ids.
export function modificationKey(p) {
  const empty = (v) => v === undefined || v === null || v === '' || v === '0' || v === 0 || v === '[]' || (Array.isArray(v) && !v.length);
  const raw = ['modification_id', 'modificator_id', 'modification'].map((k) => p?.[k]).find((v) => !empty(v));
  if (empty(raw)) return '0';
  return typeof raw === 'string' ? raw : JSON.stringify(raw);
}

export function normalizeProductLine(p) {
  const productId = int(first(p, 'product_id', 'dish_id'));
  // A note typed on one line of the check ("без лука"): the register calls it
  // productComment, the web API has used comment / product_comment.
  const comment = String(first(p, 'comment', 'product_comment', 'productComment', 'item_comment') ?? '').trim() || null;
  return {
    productId,
    modKey: modificationKey(p),
    key: `${productId}:${modificationKey(p)}${comment ? `:${comment}` : ''}`,
    num: Number(first(p, 'num', 'count', 'amount') ?? 1),
    name: first(p, 'product_name', 'name'),
    modName: first(p, 'modificator_name', 'modification_name'),
    comment,
    workshopId: int(first(p, 'workshop', 'workshop_id')),
    // Which guest at the table ordered it (0 = not set).
    guestNumber: int(first(p, 'guestNumber', 'guest_number')) || null,
  };
}

// History of a check (dash.getTransaction with include_history): open, additem,
// changeitemcount, deleteitem, sendtokitchen, print, comment, settable, close...
// null when the payload has no history at all, [] when it is empty.
export function normalizeHistory(t, timeZone = config.timezone) {
  if (!Array.isArray(t?.history)) return null;
  return t.history.map((h) => ({
    type: String(first(h, 'type_history', 'type') ?? ''),
    time: parseDate(first(h, 'time'), timeZone),
    tabletId: int(first(h, 'spot_tablet_id')),
    value: h?.value_text && typeof h.value_text === 'object' ? h.value_text : null,
  }));
}

// Delivery and takeaway: the time the guest expects the order. Poster writes it
// into the check's history ("changedeliveryinfo"). At the moment a takeaway or
// delivery check opens, Poster writes a default there by itself (opening time
// plus two hours on real venues), so an entry written together with the
// opening is never a due time: only one the waiter changed afterwards counts.
export function dueTime(t, history, timeZone = config.timezone) {
  const mode = int(first(t, 'service_mode'));
  if (mode !== 2 && mode !== 3) return null;
  const openedAt = parseDate(first(t, 'date_start', 'date_create'), timeZone);
  const openedMs = openedAt?.getTime() ?? (history ?? []).find((h) => h.type === 'open')?.time?.getTime() ?? null;
  let due = null;
  for (const h of history ?? []) {
    if (h.type !== 'changedeliveryinfo') continue;
    if (openedMs != null && h.time && h.time.getTime() - openedMs < 5000) continue; // Poster's own default at opening
    const d = parseDate(h.value?.deliveryTime ?? h.value?.delivery_time, timeZone);
    if (d) due = d;
  }
  if (!due || (openedAt && due - openedAt < 5 * 60000)) return null;
  return due;
}

// Online orders arrive with a comment Poster's integrations write for them:
// "11:33 Bolt / Freddie T. Bolt integration", "PREORDER 18:19 Bolt / Kristina K.",
// "17:19 App_mobile / Andrei Rõbin". The source and the guest are read out of it;
// a PREORDER time is the due time when the check carries none of its own.
const SOURCE_RE = /^\s*(PREORDER\s+)?(\d{1,2}):(\d{2})\s+([^/]+?)\s*\/\s*(.+?)\s*$/i;
export function orderSource(comment) {
  const m = SOURCE_RE.exec(String(comment ?? ''));
  if (!m) return null;
  // "Kristina K. Bolt integration / (Dish: without tomatoes)": the guest, then whatever the service appended
  const [who, ...rest] = m[5].split(/\s+\/\s+/);
  const client = who.replace(/\s+(bolt|wolt|glovo|foodora|fudy)\s+integration\.?$/i, '').trim();
  const extra = rest.join(' / ').trim() || null;
  return { source: m[4].trim(), client: client || null, preorder: !!m[1], time: `${m[2].padStart(2, '0')}:${m[3]}`, extra };
}
// "PREORDER 18:19 …" → that wall-clock time on the day the check opened (the next day when it is already past).
export function preorderFromComment(comment, openedAt, timeZone = config.timezone) {
  const src = orderSource(comment);
  if (!src?.preorder || !openedAt) return null;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(openedAt);
  let due = parseDate(`${day} ${src.time}:00`, timeZone);
  if (due && due < openedAt) due = new Date(due.getTime() + 86400e3);
  return due;
}

// The course (feed priority) the waiter chose when sending the runner: Poster
// writes it per product into the sendtokitchen history entry. Last word wins.
// product_id → course (1..9); products the waiter never sent are absent.
export function posterCourses(history) {
  const out = {};
  const num = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 9 ? n : null; };
  for (const h of history ?? []) {
    if (h.type !== 'sendtokitchen' || !h.value) continue;
    const whole = num(first(h.value, 'feedPriority', 'feed_priority', 'course'));
    for (const p of Array.isArray(h.value.products) ? h.value.products : []) {
      const id = int(first(p, 'product_id', 'id'));
      const c = num(first(p, 'feedPriority', 'feed_priority', 'course')) ?? whole;
      if (id && c) out[id] = c;
    }
  }
  return out;
}

// What the check's product list leaves out, the history still has: a dish's chosen
// add-ons ("additem" carries modificationData: [{m, a}] while the line shows only a
// combination id) and a note typed on one line ("changeproductcomment"). Last word wins.
export function lineDetails(t) {
  const mods = {}; const comments = {};
  for (const h of Array.isArray(t?.history) ? t.history : []) {
    const type = String(first(h, 'type_history', 'type') ?? '');
    const v = h?.value_text && typeof h.value_text === 'object' ? h.value_text : null;
    const productId = int(first(h, 'value'));
    if (!productId) continue;
    if ((type === 'additem' || type === 'changeitemcount') && Array.isArray(v?.modificationData) && v.modificationData.length) {
      const json = JSON.stringify(v.modificationData.map((m) => ({ m: int(m.m), a: int(m.a) ?? 1 })).filter((m) => m.m));
      mods[`${productId}:${int(first(h, 'value3')) ?? 0}`] = json;
      mods[String(productId)] = json;
    }
    if (type === 'changeproductcomment') {
      let c = String(v?.productComment ?? v?.comment ?? '').trim();
      // Bolt writes "(Dish name: the note)": keep the note
      const m = c.match(/^\((.+?):\s*(.+)\)$/s);
      if (m) c = m[2].trim();
      comments[String(productId)] = c || null;
    }
  }
  return { mods, comments };
}

export function normalizeTransaction(t, { timeZone = config.timezone } = {}) {
  const history = normalizeHistory(t, timeZone);
  const details = lineDetails(t);
  const products = (Array.isArray(t.products) ? t.products : []).map(normalizeProductLine).map((line) => {
    const modJson = line.modKey.startsWith('[') ? null : (details.mods[`${line.productId}:${line.modKey}`] ?? details.mods[String(line.productId)] ?? null);
    return { ...line, modJson, histComment: line.comment ? null : (details.comments[String(line.productId)] ?? null) };
  });
  return {
    id: int(first(t, 'transaction_id', 'id')),
    status: int(first(t, 'status')) ?? 1,
    tableName: first(t, 'table_name', 'table_num') ?? null,
    hallName: first(t, 'hall_name') ?? null,
    waiterId: int(first(t, 'user_id', 'waiter_id')),
    waiterName: first(t, 'name', 'waiter_name', 'user_name') ?? null,
    spotId: int(first(t, 'spot_id')),
    // The check itself has no register; its "open" history entry does.
    tabletId: int(first(t, 'spot_tablet_id', 'tablet_id')) ?? history?.find((h) => h.type === 'open')?.tabletId ?? null,
    guests: int(first(t, 'guests_count', 'guests')),
    comment: first(t, 'transaction_comment', 'comment') ?? null,
    openedAt: parseDate(first(t, 'date_start', 'date_create'), timeZone),
    closedAt: parseDate(first(t, 'date_close'), timeZone),
    sum: money(first(t, 'sum', 'total_sum')),
    payedSum: money(first(t, 'payed_sum')),
    products,
    // How many times the waiter pressed "send to workshop"; null = unknown.
    sentCount: history ? history.filter((h) => h.type === 'sendtokitchen').length : null,
    courses: posterCourses(history),
    serviceMode: int(first(t, 'service_mode')),
    dueAt: dueTime(t, history, timeZone) ?? preorderFromComment(first(t, 'transaction_comment', 'comment'), parseDate(first(t, 'date_start', 'date_create'), timeZone), timeZone),
    raw: t,
  };
}

// Poster "cooking_time". The unit isn't documented in what we could read:
// small values are taken as minutes, larger ones as seconds.
export function cookingSeconds(v) {
  const n = Number(v);
  if (!(n > 0)) return null;
  return Math.round(n <= 60 ? n * 60 : n);
}

export function normalizeCatalogProduct(p) {
  const mods = {};
  // Product variants ("0.3 l / 0.5 l")...
  for (const m of p.modifications ?? []) {
    mods[String(first(m, 'modificator_id', 'id'))] = first(m, 'modificator_name', 'name');
  }
  // ...and dish modifiers ("+ cheese"), referenced from checks as [{ m, a }].
  for (const g of p.group_modifications ?? []) {
    for (const m of g.modifications ?? []) mods[`d${first(m, 'dish_modification_id', 'id')}`] = first(m, 'name');
  }
  return {
    id: int(first(p, 'product_id', 'id')),
    name: first(p, 'product_name', 'name') ?? 'Без названия',
    category: first(p, 'category_name') ?? null,
    workshopId: int(first(p, 'workshop', 'workshop_id')),
    hidden: String(first(p, 'hidden') ?? '0') === '1',
    modifications: mods,
    photo: first(p, 'photo_origin', 'photo') ?? null,
    cookingSeconds: cookingSeconds(first(p, 'cooking_time')),
    description: first(p, 'product_production_description') ?? null,
    // Some API versions already include the tech card in the menu list.
    recipe: Array.isArray(p.ingredients) ? normalizeRecipe(p) : null,
  };
}

const UNITS = { g: 'г', gr: 'г', kg: 'кг', ml: 'мл', l: 'л', p: 'шт', pcs: 'шт', pc: 'шт', шт: 'шт' };

// Tech card from menu.getProduct: [{ name, netto, unit }]. Weights in a
// Poster tech card are per one portion.
export function normalizeRecipe(p) {
  return (Array.isArray(p?.ingredients) ? p.ingredients : []).map((i) => {
    const unitRaw = String(first(i, 'structure_unit', 'ingredient_unit', 'unit') ?? '').toLowerCase();
    return {
      name: first(i, 'ingredient_name', 'name', 'product_name') ?? 'Ингредиент',
      netto: Number(first(i, 'structure_netto', 'netto', 'structure_brutto', 'brutto', 'amount') ?? 0),
      unit: UNITS[unitRaw] ?? unitRaw,
    };
  }).filter((i) => i.netto > 0);
}

// Display name of a check line's modifiers: a product variant id, or a dish's
// JSON list [{"m": id, "a": count}].
// The add-ons of a line, one name each: a product modification by its key, or
// the dish modifications sent as [{m, a}]; the register's own name as a fallback.
export function modifierList(product, modKey, fallback) {
  if (!modKey || modKey === '0') return fallback ? [fallback] : [];
  const mods = product?.modifications ?? {};
  if (mods[modKey]) return [mods[modKey]];
  if (modKey.startsWith('[')) {
    try {
      const names = JSON.parse(modKey).map(({ m, a }) => {
        const name = mods[`d${m}`] ?? mods[String(m)];
        return name ? (Number(a) > 1 ? `${name} ×${a}` : name) : null;
      }).filter(Boolean);
      if (names.length) return names;
    } catch { /* not JSON */ }
  }
  return fallback ? [fallback] : [];
}
export const modifierName = (product, modKey, fallback) => modifierList(product, modKey, fallback).join(', ') || null;
