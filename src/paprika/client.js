// Paprika OS (the Paprika till and its online channels) as a POS source.
//
// The Paprika server keeps a change feed of a venue's open orders: "everything
// after cursor N". The client signs in as a staff member of the account (its
// name and a PIN), follows that feed, and hands the engine the list of open
// orders it asks for every few seconds. No webhooks: the feed loses nothing.
//
// A venue is connected with one string:
//   https://ACCOUNT:PIN@beta.api.paprika-digital.com/?venues=1,5&lang=et
import { slimOrder, pick, noWorkshop, NO_WORKSHOP_ID, API_TIME_ZONE } from './normalize.js';

export class PaprikaError extends Error {
  constructor(message, { method, retryable, status } = {}) {
    super(message);
    this.method = method;
    this.retryable = retryable;
    this.status = status;
  }
}

const TIMEOUT_MS = 20000;
const FEED_PAGE = 100;                    // the feed's own maximum
const REFRESH_BEFORE_MS = 5 * 60000;      // trade the token this long before it runs out
const AUTH_RETRY_MS = 10 * 60000;         // after a refused PIN: the server counts tries, so wait
const WORKSHOPS_MAX_AGE_MS = 60000;       // a dish nobody knows re-reads the workshops at most this often
const CLOSED_KEEP_MS = 30 * 60000;

export function parseConnection(token) {
  const bad = (why) => new PaprikaError(`Paprika: ${why}. Строка подключения: https://АККАУНТ:PIN@сервер`, { retryable: false });
  let u;
  try { u = new URL(String(token ?? '').trim()); } catch { throw bad('строка подключения не читается'); }
  const account = decodeURIComponent(u.username);
  const pin = decodeURIComponent(u.password);
  if (!account || !pin) throw bad('в строке подключения нет аккаунта или PIN');
  const nodeHost = u.searchParams.get('node') ?? u.host.replace(/(^|\.)api\./, '$1node.');
  const venues = (u.searchParams.get('venues') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return {
    api: `${u.protocol}//${u.host}`,
    node: `${u.protocol}//${nodeHost}`,
    account,
    pin,
    venues: venues.length ? venues : null,
    lang: u.searchParams.get('lang') || 'et',
    tz: u.searchParams.get('tz') || API_TIME_ZONE,
  };
}

// One client per venue account. `fetch` and `now` are given in tests.
export function createPaprikaClient(token, { fetch: fetchFn = globalThis.fetch, now = () => Date.now() } = {}) {
  const conn = parseConnection(token);
  let session = null;            // { token, expiresAt }
  let authRefused = null;        // { error, until }
  let venues = null;             // [{ id, name, slug }]
  let workshopOf = new Map();    // product id → workshop id
  let workshops = [];
  let workshopsAt = 0;
  let cursor = null;
  let feedRead = false;
  const live = new Map();        // order id → card, as the feed has it now
  const closedOnce = [];         // cards of orders that just left the live list: handed to the engine once
  const closed = new Map();      // order id → { card, at }: what a closed order looked like, for a while

  async function http(method, url, { headers = {}, body } = {}) {
    let res;
    try {
      res = await fetchFn(url, { method, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new PaprikaError(`Paprika: нет связи (${err.message})`, { method: url, retryable: true });
    }
    if (res.status >= 500 || res.status === 429) throw new PaprikaError(`Paprika: HTTP ${res.status}`, { method: url, retryable: true, status: res.status });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }

  async function signIn() {
    if (authRefused && now() < authRefused.until) throw authRefused.error;
    const { status, data } = await http('POST', `${conn.api}/api/v2/auth/user/loginApp`, { body: { user_name: conn.account, password: conn.pin } });
    if (status !== 200 || !data?.access_token) {
      const error = new PaprikaError(`Paprika: unauthorized — аккаунт «${conn.account}» или PIN не подходят`, { method: 'loginApp', retryable: false, status });
      authRefused = { error, until: now() + AUTH_RETRY_MS };
      throw error;
    }
    authRefused = null;
    session = { token: data.access_token, expiresAt: now() + (Number(data.expires_in) || 3600) * 1000 };
  }

  async function refresh() {
    const { status, data } = await http('POST', `${conn.api}/api/v2/auth/user/refresh`, { headers: { authorization: `Bearer ${session.token}` } }).catch(() => ({ status: 0 }));
    if (status === 200 && data?.access_token) session = { token: data.access_token, expiresAt: now() + (Number(data.expires_in) || 3600) * 1000 };
    else session = null;
  }

  // One trade or sign-in at a time: calls that find no session together wait for the same one.
  let entering = null;
  function getSession() {
    if (session && now() <= session.expiresAt - REFRESH_BEFORE_MS) return session;
    entering ??= (async () => {
      if (session) await refresh();
      if (!session) await signIn();
      return session;
    })().finally(() => { entering = null; });
    return entering;
  }

  // A signed-in call to the monolith. A token that ran out is replaced once and the call repeated.
  async function api(path, { query } = {}) {
    const url = new URL(`${conn.api}/api/v2/${path}`);
    for (const [k, v] of query ?? []) url.searchParams.append(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const used = (await getSession()).token;
      const { status, data } = await http('GET', url, { headers: { authorization: `Bearer ${used}`, 'domain-slug': conn.account } });
      // Refused: drop this token (unless another call already replaced it) and try once more.
      if (status === 401 && attempt === 0) { if (session?.token === used) session = null; continue; }
      if (status === 404) return null;
      if (status !== 200) throw new PaprikaError(`Paprika: ${data?.message || `HTTP ${status}`} (${path})`, { method: path, retryable: false, status });
      return data;
    }
  }

  async function loadVenues() {
    const me = await api('auth/user/me');
    const all = (me?.restaurants ?? []).map((r) => ({ id: Number(r.id), name: String(r.name ?? `#${r.id}`), slug: r.slug ?? null }));
    venues = conn.venues ? all.filter((r) => conn.venues.includes(r.id)) : all;
    if (!venues.length) throw new PaprikaError('Paprika: у аккаунта нет заведений из строки подключения', { retryable: false });
    return venues;
  }
  let loadingVenues = null;
  const getVenues = async () => venues ?? (loadingVenues ??= loadVenues().finally(() => { loadingVenues = null; }));

  // Which workshop cooks which dish: the till's workshop list names its dishes.
  // A dish none of them names has no workshop: it goes under «no workshop», last on the list.
  async function loadWorkshops() {
    const list = (await api('till/workshops'))?.data ?? [];
    workshops = [...list.map((w) => ({ id: Number(w.id), name: String(w.name ?? `Цех ${w.id}`) })), noWorkshop(conn.lang)];
    workshopOf = new Map(list.flatMap((w) => (Array.isArray(w.product_ids) ? w.product_ids : []).map((id) => [Number(id), Number(w.id)])));
    workshopsAt = now();
    return workshops;
  }

  const slim = (order) => slimOrder(order, { workshopOf, lang: conn.lang });
  const sentProductIds = (order) => (Array.isArray(order.products) ? order.products : Object.values(order.products ?? {}))
    .filter((l) => l?.cook_status_dish && l.cook_status_dish !== 'new_product').map((l) => Number(l.product_id ?? l.id));

  // The closed order as it ended: paid and done (2), or cancelled, folded into another, removed (3).
  async function fetchClosed(id) {
    const order = (await api(`till/orders/${id}`))?.data;
    if (!order) return null;
    const card = slim(order);
    if (card.status !== 2) card.status = 3;
    closed.set(card.id, { card, at: now() });
    return card;
  }

  // One read of the feed at a time: the cursor and the lists belong to it.
  let reading = null;
  function readFeed() {
    reading ??= readFeedNow().finally(() => { reading = null; });
    return reading;
  }
  async function readFeedNow() {
    const ids = (await getVenues()).map((v) => v.id);
    if (!workshopsAt) await loadWorkshops();
    const goneIds = new Set();
    let listFrom = null;
    for (;;) {
      const query = [...ids.map((id) => ['restaurant_ids[]', id]), ['limit', FEED_PAGE]];
      if (cursor !== null) query.push(['after', cursor]);
      if (cursor !== null && listFrom !== null) query.push(['list_from', listFrom]);
      const r = await api('orders/changes', { query });
      if (!r || r.enabled === false) {
        throw new PaprikaError('Paprika: лента заказов не включена для этого аккаунта (на сервере Paprika: ORDER_CHANGE_FEED_DOMAINS)', { method: 'orders/changes', retryable: false });
      }
      if (r.reset) { live.clear(); goneIds.clear(); }
      const orders = Array.isArray(r.orders) ? r.orders : [];
      // A dish created after the workshops were read: read them again, but not on every poll.
      if (now() - workshopsAt > WORKSHOPS_MAX_AGE_MS && orders.some((o) => sentProductIds(o).some((id) => !workshopOf.has(id)))) await loadWorkshops();
      for (const o of orders) { const card = slim(o); if (card.id) { live.set(card.id, card); goneIds.delete(card.id); } }
      for (const id of r.gone ?? []) { live.delete(Number(id)); goneIds.add(Number(id)); }
      cursor = r.cursor ?? cursor;
      listFrom = r.list_from ?? null;
      if (!r.more) break;
    }
    feedRead = true;
    for (const id of goneIds) {
      const card = await fetchClosed(id);
      if (card) closedOnce.push(card);
    }
    for (const [id, c] of closed) if (now() - c.at > CLOSED_KEEP_MS) closed.delete(id);
  }

  // The engine asks for a day either side of now; an order open for longer than that is not on its list.
  const inWindow = (card, from) => !from || !card.opened_at || new Date(card.opened_at) >= from;

  async function menuOf(venue) {
    const { status, data } = await http('GET', `${conn.node}/panel/getCategoryProducts`,
      { headers: { 'domain-slug': conn.account, 'restaurant-id': String(venue.id), 'restaurant-slug': venue.slug ?? '' } });
    if (status !== 200) throw new PaprikaError(`Paprika: меню не читается (HTTP ${status})`, { method: 'getCategoryProducts', retryable: status >= 500 });
    return data?.data?.categories ?? [];
  }

  return {
    // status 1: open orders, plus — once — every order that closed since the last call, as it ended:
    //   the kitchen may still be cooking an order paid at the counter.
    // status 2 (light): the ids of orders that closed lately.
    // status 0: open orders.
    async getTransactions({ from, status = 0 } = {}) {
      await readFeed();
      if (status === 2) return [...closed.values()].filter((c) => c.card.status === 2 && inWindow(c.card, from)).map((c) => ({ id: c.card.id, status: 2 }));
      const list = [...live.values()].filter((c) => inWindow(c, from));
      return status === 1 ? [...list, ...closedOnce.splice(0)] : list;
    },
    async getTransaction(id) {
      if (!feedRead) await readFeed();
      return live.get(Number(id)) ?? closed.get(Number(id))?.card ?? fetchClosed(Number(id));
    },
    // The menu of every venue with each dish's workshop. A dish the menu does not
    // show is left out: its order line still names it and its workshop.
    async getProducts() {
      await loadWorkshops();
      const out = new Map();
      const walk = (cats) => {
        for (const c of cats ?? []) {
          for (const p of c.products ?? []) {
            const id = Number(p.id);
            if (!id || out.has(id)) continue;
            out.set(id, { id, name: pick(p.name, conn.lang), category: pick(c.name, conn.lang), workshop_id: workshopOf.get(id) ?? NO_WORKSHOP_ID,
              photo: p.image_webp_url || p.image_mob_webp_url || null, hidden: !!p.is_disabled });
          }
          walk(c.childrens);
        }
      };
      for (const v of await getVenues()) walk(await menuOf(v));
      return [...out.values()];
    },
    getProduct: async () => ({ ingredients: [] }),
    getWorkshops: async () => loadWorkshops(),
    getSpots: async () => (await loadVenues()).map((v) => ({ id: v.id, name: v.name })),
    async getEmployees() {
      const out = new Map();
      for (const v of await getVenues()) {
        for (const e of (await api('till/staff', { query: [['restaurant_id', v.id]] }))?.data ?? []) {
          if (!out.has(Number(e.id))) out.set(Number(e.id), { id: Number(e.id), name: String(e.name ?? `Сотрудник #${e.id}`), role_name: e.position_name ?? null });
        }
      }
      return [...out.values()];
    },
    // The currency is left to the installation's own setting.
    getSettings: async () => ({ timezones: conn.tz }),
  };
}
