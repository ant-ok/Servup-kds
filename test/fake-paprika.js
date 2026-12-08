// In-memory stand-in for a Paprika OS account: the staff API of the monolith
// (sign-in, the orders' change feed, one order, workshops, staff) and the menu
// of the Node service, answered through a fetch() the Paprika client is given.
// Orders carry the guest's name, phone and address, as the real feed does.
const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body, text: async () => JSON.stringify(body) });

const STATUSES = {
  new: { id: 1, slug: 'new' }, in_progress: { id: 2, slug: 'in_progress' }, completed: { id: 5, slug: 'completed' },
  cancel: { id: 6, slug: 'cancel' }, cancel_completed: { id: 7, slug: 'cancel_completed' },
};

export class FakePaprika {
  constructor() {
    this.api = 'https://api.fake';
    this.node = 'https://node.fake';
    this.account = 'demo';
    this.pin = '4321';
    this.feedEnabled = true;
    this.restaurants = [{ id: 1, name: 'Mr Burger', slug: 'mr-burger' }];
    this.workshops = [{ id: 1, name: 'Bar', product_ids: [52] }, { id: 2, name: 'Kitchen', product_ids: [20, 21] }];
    this.staff = { 1: [{ id: 33, name: 'Anna', position_name: 'Manager', on_duty: true }, { id: 7, name: 'Johanna', position_name: null, on_duty: false }] };
    this.menu = [
      { id: 10, name: { et: 'Joogid', ru: 'Напитки' }, products: [
        { id: 52, name: { et: 'Cappuccino', ru: 'Капучино' }, image_webp_url: 'https://cdn.fake/52.jpeg', is_disabled: false, groupModifications: [] }] },
      { id: 11, name: { et: 'Burgerid', ru: 'Бургеры' }, products: [
        { id: 20, name: { et: 'Burger', ru: 'Бургер' }, image_webp_url: '', is_disabled: false, groupModifications: [] }],
        childrens: [{ id: 12, name: { et: 'Lisandid', ru: 'Гарниры' }, products: [
          { id: 21, name: { et: 'Friikartulid', ru: 'Картофель фри' }, image_webp_url: '', is_disabled: true, groupModifications: [] }] }] },
    ];
    this.orders = new Map();
    this.changes = [];      // [{ seq, id }]
    this.seq = 100;
    this.nextId = 5000;
    this.nextLine = 1;
    this.tokens = new Set();
    this.tokenNo = 0;
    this.calls = [];        // every request: { method, path, query, headers, body }
    this.logins = 0;
    this.clock = () => '2026-12-02 13:00:00'; // the API's wall clock when an order changes status
    this.fetch = (url, init) => this.handle(url, init);
  }

  connection(extra = '') { return `https://${this.account}:${this.pin}@api.fake/?node=node.fake${extra}`; }

  // ---- what the venue does -------------------------------------------------
  line({ product_id = 20, name = 'Burger', quantity = 1, sent = true, mods = [], comments = [], guest = null, course = null, portion = null, sentAt = null } = {}) {
    const n = this.nextLine++;
    return {
      id: product_id, product_id, name, product_cart_id: `uuid-${n}`, quantity, portion, guest, course, comments,
      groupModifications: mods.map((m) => ({ id: m.id ?? 1, name: typeof m === 'string' ? { et: m, ru: m } : m.name, price: 0, quantity: m.quantity ?? 1 })),
      cook_status_dish: sent ? 'sent_to_kitchen' : 'new_product',
      time_sent_to_kitchen: sent ? (sentAt ?? 1796186429) : 0, cart_value_id: n,
    };
  }

  order({ source = 'till', type = 'in_place', table_name = false, status = 'in_progress', lines = [this.line()], created_at = '2026-12-02 12:30:00',
    delivery_datetime = null, pre_order = false, comment = null, guests = 1, restaurant_id = 1, user = { id: 33, name: 'Anna', email: 'anna@example.com' },
    aggregator_order_id = false, number = null } = {}) {
    const id = this.nextId++;
    this.orders.set(id, {
      id, number: number ?? String(id % 100), name: 'Kristina Kask', phone: '+37255512345', address: 'Pikk 1, Tallinn',
      delivery_address: 'Pikk 1-2, Tallinn', customer_id: 15, customer: { id: 15, full_name: 'Kristina Kask', email: 'k@example.com', phone: '+37255512345' },
      pre_order, is_pre_order: pre_order, delivery_datetime, source, guests, user_id: user?.id ?? null, user, restaurant_id,
      table_id: table_name ? 3 : null, table_name, total: 12.5, status_id: STATUSES[status].id, status: { ...STATUSES[status] }, comment, cook_comments: null,
      type, created_at, time_change_status: created_at, aggregator_order_id, combine_or_split: false, lines, live: true,
    });
    this.touch(id);
    return id;
  }

  touch(id) { this.changes.push({ seq: ++this.seq, id }); }
  edit(id, fn) { fn(this.orders.get(id)); this.touch(id); }
  setStatus(id, status, { live = true } = {}) {
    const o = this.orders.get(id);
    o.status = { ...STATUSES[status] }; o.status_id = o.status.id; o.live = live; o.time_change_status = this.clock();
    this.touch(id);
  }
  complete(id) { this.setStatus(id, 'completed', { live: false }); }
  cancel(id) { this.setStatus(id, 'cancel'); }
  remove(id) { this.orders.get(id).deleted = true; this.orders.get(id).live = false; this.touch(id); }
  expireTokens() { this.tokens.clear(); }

  // ---- the API ---------------------------------------------------------------
  shape(o, { asList = false } = {}) {
    const { lines, live, deleted, ...rest } = o;
    const products = asList ? lines : Object.fromEntries(lines.map((l) => [`cart_item_id_${l.cart_value_id}`, l]));
    return { ...rest, products };
  }

  issue() { const t = `tok-${++this.tokenNo}`; this.tokens.add(t); return { access_token: t, token_type: 'bearer', expires_in: 3600 }; }

  async handle(url, init = {}) {
    const u = new URL(String(url));
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : null;
    const path = u.pathname;
    this.calls.push({ method, origin: u.origin, path, query: u.searchParams, headers, body });

    if (u.origin === this.node) {
      if (path === '/panel/getCategoryProducts') {
        if (headers['domain-slug'] !== this.account || !headers['restaurant-slug']) return json(200, { data: { categories: [] }, status: true });
        return json(200, { data: { categories: this.menu }, status: true, message: 'success' });
      }
      return json(404, {});
    }
    if (u.origin !== this.api) return json(404, {});

    if (path === '/api/v2/auth/user/loginApp') {
      this.logins++;
      if (body?.user_name !== this.account || String(body?.password) !== this.pin) return json(401, { message: 'Wrong password' });
      return json(200, this.issue());
    }
    const token = String(headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    if (path === '/api/v2/auth/user/refresh') {
      if (!this.tokens.has(token)) return json(401, { message: 'Unauthenticated.' });
      this.tokens.delete(token);
      return json(200, this.issue());
    }
    if (!this.tokens.has(token)) return json(401, { message: 'Unauthenticated.' });

    if (path === '/api/v2/auth/user/me') {
      return json(200, { user: { id: 99, name: 'KDS', domain_slug: this.account }, restaurants: this.restaurants, account: { slug: this.account, till: true }, message: 'success' });
    }
    if (path === '/api/v2/till/workshops') return json(200, { data: this.workshops, status: 'success', message: '' });
    if (path === '/api/v2/till/staff') {
      const rid = Number(u.searchParams.get('restaurant_id'));
      if (!rid) return json(422, { message: 'restaurant_id required' });
      return json(200, { data: this.staff[rid] ?? [], status: 'success', message: '' });
    }
    const one = path.match(/^\/api\/v2\/till\/orders\/(\d+)$/);
    if (one) {
      const o = this.orders.get(Number(one[1]));
      if (!o || o.deleted) return json(404, { status: 'error', code: 'not_found' });
      return json(200, { data: this.shape(o, { asList: true }), status: 'success', message: '' });
    }
    if (path === '/api/v2/orders/changes') return json(200, this.feed(u.searchParams));
    return json(404, {});
  }

  feed(q) {
    const empty = { cursor: null, reset: false, more: false, list_from: null, orders: [], gone: [], message: 'success' };
    if (!this.feedEnabled) return { enabled: false, ...empty };
    const venues = q.getAll('restaurant_ids[]').map(Number);
    const limit = Number(q.get('limit') ?? 30);
    const after = q.get('after') === null ? null : Number(q.get('after'));
    const mine = (o) => venues.includes(o.restaurant_id);
    const listFrom = q.get('list_from') === null ? null : Number(q.get('list_from'));
    // The first read, or a cursor the server no longer keeps: the live list in portions.
    if (after === null || this.forceReset || listFrom !== null) {
      const reset = listFrom === null;
      if (reset) { this.forceReset = false; this.listCursor = this.seq; }
      const live = [...this.orders.values()].filter((o) => o.live && mine(o)).sort((a, b) => a.id - b.id).filter((o) => listFrom === null || o.id > listFrom);
      const page = live.slice(0, limit);
      const more = live.length > page.length;
      return { enabled: true, ...empty, cursor: this.listCursor, reset, more, list_from: more ? page[page.length - 1].id : null, orders: page.map((o) => this.shape(o)) };
    }
    const ids = [...new Set(this.changes.filter((c) => c.seq > after).map((c) => c.id))];
    const changed = ids.map((id) => this.orders.get(id)).filter(mine);
    return { enabled: true, ...empty, cursor: this.seq,
      orders: changed.filter((o) => o.live).map((o) => this.shape(o)), gone: changed.filter((o) => !o.live).map((o) => o.id) };
  }
}
