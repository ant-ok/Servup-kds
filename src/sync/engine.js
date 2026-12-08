// Keeps the KDS in step with Poster through three independent paths:
//  1. webhooks: instant, but may be delayed or lost;
//  2. fast poll of open checks every few seconds: the safety net;
//  3. full poll of today's checks every minute: catches closes and removals.
// All paths feed the same idempotent reconcile, so overlap is harmless.
import { recordError } from '../errors.js';
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { query, tx, getSettings } from '../db.js';
import { posAdapter } from '../pos/index.js';
import { openKey } from '../sealed.js';
import { reconcileTransaction, stationResolver } from './reconcile.js';

export const isTimeZone = (tz) => {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
};
// settings.getAllSettings → currency: an object (the ISO field's name differs between
// Poster versions) or a bare code. Anything that isn't a 3-letter code is ignored.
export function currencyCode(c) {
  const v = typeof c === 'string' ? c : c && (c.currency_code_iso ?? c.code_iso ?? c.iso_code ?? c.currency_code ?? c.code);
  const code = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : null;
}
export const venueCurrency = (settings) => currencyCode(settings.currency) ?? config.currency;

// Per-venue event log for the platform page. The same message from the same
// source is written once a minute at most, so an outage is one line, not a flood.
const recent = new Map();
export function logEvent(accountId, level, source, message) {
  const key = `${accountId}|${source}|${message}`;
  const now = Date.now();
  if (now - (recent.get(key) ?? 0) < 60000) return;
  recent.set(key, now);
  if (level === 'error') recordError({ source: 'sync', accountId, message: `${source}: ${message}` });
  if (recent.size > 500) for (const [k, t] of recent) if (now - t > 60000) recent.delete(k);
  query('INSERT INTO sync_log (account_id, level, source, message) VALUES ($1, $2, $3, $4)',
    [accountId, level, String(source).slice(0, 80), String(message).slice(0, 1000)]).catch(() => {});
}

export const venueTimeZone = (settings) => (settings.timezone && isTimeZone(settings.timezone) ? settings.timezone : config.timezone);

// Syncs one venue.
export class SyncEngine extends EventEmitter {
  constructor({ accountId, poster, adapter = posAdapter('poster') }) {
    super();
    this.accountId = accountId;
    this.poster = poster;     // the POS client (kept under its old name: tests and the fake use it)
    this.adapter = adapter;   // how that POS's data is read
    this.catalog = new Map();
    this.stationFor = () => null;
    this.queue = new Set();
    this.working = false;
    this.missing = new Map();
    this.timeZone = config.timezone; // the venue's own zone once its settings are read // check id → how many times Poster answered "not found"
    this.timers = {};
    this.health = { lastPollOkAt: null, lastFullOkAt: null, lastCatalogAt: null, lastError: null, lastErrorAt: null, lastWebhookAt: null, lastPosEventAt: null, posEvents: 0 };
  }

  async start() {
    this.startedAt = new Date();
    // A webhook can arrive while we are still loading: reconcile waits for the catalog and stations.
    this.ready = (async () => {
      this.timeZone = venueTimeZone(await getSettings(this.accountId));
      await this.loadCatalogFromDb();
    })();
    await this.ready;
    this.syncCatalog().catch(() => {});
    this.loop('open', config.sync.pollOpenMs, () => this.pollOpen());
    this.loop('full', config.sync.pollFullMs, () => this.pollFull());
    this.loop('catalog', config.sync.catalogMs, () => this.syncCatalog());
    this.loop('nightly', 10 * 60000, () => this.maybeNightlyResync());
  }

  stop() {
    Object.values(this.timers).forEach(clearTimeout);
    this.timers = {};
    this.stopped = true;
  }

  // Runs fn every `ms`. While Poster keeps failing the interval doubles up to
  // a minute, so an outage doesn't turn into a flood of requests; the first
  // success brings it straight back. Venues start spread out over the interval.
  loop(name, ms, fn) {
    let failures = 0;
    const tick = async () => {
      if (this.stopped) return;
      try {
        await fn();
        failures = 0;
      } catch (err) {
        failures++;
        this.fail(name, err);
      }
      // A revoked token never heals by polling faster: probe every 10 minutes and say so once.
      const dead = this.health.tokenInvalid;
      const delay = dead ? 10 * 60000 : (failures ? Math.min(ms * 2 ** failures, Math.max(ms, 60000)) : this.pace(name, ms));
      if (!this.stopped) this.timers[name] = setTimeout(tick, delay); // one timer per loop, never a growing list
    };
    this.timers[name] = setTimeout(tick, name === 'catalog' ? ms : Math.floor(Math.random() * Math.min(ms, 3000)));
  }

  // While the register app and the webhooks are delivering (something arrived in the
  // last few minutes), the open-checks poll is only a backstop and slows down;
  // a venue nobody pushes for keeps the fast poll.
  notePush(source = 'pos') {
    this.lastPushAt = Date.now();
    if (source === 'pos') { this.health.lastPosEventAt = new Date().toISOString(); this.health.posEvents = (this.health.posEvents ?? 0) + 1; }
  }
  pace(name, ms) {
    if (name !== 'open') return ms;
    const quiet = Date.now() - (this.lastPushAt ?? 0);
    return quiet < config.sync.pushQuietMs ? Math.max(ms, config.sync.pollPushedMs) : ms;
  }

  fail(where, err) {
    const authError = /access token|unauthori[sz]ed|token/i.test(err.message) && err.retryable === false;
    const was = this.health.tokenInvalid;
    this.health.tokenInvalid = authError ? true : (err.retryable === false ? this.health.tokenInvalid : false);
    this.health.lastError = `${where}: ${err.message}`;
    this.health.lastErrorAt = new Date().toISOString();
    // The same error every few seconds is one line a minute in the console, and one row a minute in the log.
    const key = `${where.replace(/\d+/g, '#')}:${err.message}`;
    const now = Date.now();
    if (!this.lastLogged || this.lastLogged.key !== key || now - this.lastLogged.at > 60000) {
      this.lastLogged = { key, at: now };
      console.error(`[sync ${this.accountId}] ${where}:`, err.message, authError && !was ? '(токен отозван: переподключите заведение через Poster)' : '');
      logEvent(this.accountId, 'error', where, err.message);
    }
    this.emit('health', this.getHealth());
  }

  getHealth() {
    const age = this.health.lastPollOkAt ? Date.now() - new Date(this.health.lastPollOkAt) : Infinity;
    return { ...this.health, ok: age < Math.max(config.sync.pollOpenMs * 5, 20000), queue: this.queue.size,
      // what the open-checks poll is doing right now: fast on its own, or a slow backstop behind pushes
      pollMode: this.pace('open', config.sync.pollOpenMs) > config.sync.pollOpenMs ? 'backstop' : 'fast' };
  }

  async loadCatalogFromDb() {
    const a = this.accountId;
    const { rows } = await query('SELECT * FROM products WHERE account_id = $1', [a]);
    this.catalog = new Map(rows.map((r) => [r.poster_product_id, {
      id: r.poster_product_id, name: r.name, workshopId: r.workshop_id, modifications: r.modifications, category: r.category_name,
    }]));
    await this.loadStations();
  }

  // Called again whenever stations are edited in the admin panel.
  async loadStations() {
    const a = this.accountId;
    const stations = (await query('SELECT * FROM stations WHERE account_id = $1', [a])).rows;
    const workshops = new Map((await query('SELECT * FROM workshops WHERE account_id = $1', [a])).rows
      .map((w) => [w.poster_workshop_id, w.name]));
    this.stationFor = stationResolver(stations, workshops);
    this.stationMeta = new Map(stations.filter((s) => s.active).map((s) => [s.id, s]));
  }

  // Webhooks and polls may ask for a catalog sync at the same time: one in flight per venue.
  syncCatalog() {
    if (!this.catalogSync) this.catalogSync = this.syncCatalogNow().finally(() => { this.catalogSync = null; });
    return this.catalogSync;
  }
  async syncCatalogNow() {
    const [products, workshops, employees, posterSettings, spots] = await Promise.all([
      this.poster.getProducts(),
      this.poster.getWorkshops().catch(() => []),
      this.poster.getEmployees().catch(() => []),
      this.poster.getSettings?.().catch(() => null) ?? null,
      this.poster.getSpots?.().catch(() => []) ?? [],
    ]);
    // The venue's own time zone (settings.getAllSettings → timezones) drives
    // business days in reports; venues can be in different cities and countries,
    // so the currency comes from Poster too.
    const tz = posterSettings?.timezones;
    const venue = { timezone: tz && isTimeZone(tz) ? tz : null, currency: currencyCode(posterSettings?.currency) };
    if (venue.timezone) this.timeZone = venue.timezone;
    for (const [key, value] of Object.entries(venue)) {
      if (!value) continue;
      await query(
        `INSERT INTO settings (account_id, key, value) VALUES ($1, $2, $3)
         ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [this.accountId, key, JSON.stringify(value)]);
    }
    await tx(async (c) => {
      for (const raw of products) {
        const p = this.adapter.normalizeCatalogProduct(raw);
        if (!p.id) continue;
        await c.query(
          `INSERT INTO products (account_id, poster_product_id, name, category_name, workshop_id, modifications, hidden, photo,
             recipe, recipe_fetched_at, cooking_seconds, description, updated_at)
           VALUES ($7,$1,$2,$3,$4,$5,$6,$8,$9, CASE WHEN $9::jsonb IS NULL THEN NULL ELSE now() END, $10, $11, now())
           ON CONFLICT (account_id, poster_product_id) DO UPDATE SET name=EXCLUDED.name, category_name=EXCLUDED.category_name,
             workshop_id=EXCLUDED.workshop_id, modifications=EXCLUDED.modifications, hidden=EXCLUDED.hidden, photo=EXCLUDED.photo,
             cooking_seconds=COALESCE(EXCLUDED.cooking_seconds, products.cooking_seconds),
             description=COALESCE(EXCLUDED.description, products.description),
             recipe=COALESCE(EXCLUDED.recipe, products.recipe),
             recipe_fetched_at=COALESCE(EXCLUDED.recipe_fetched_at, products.recipe_fetched_at), updated_at=now()`,
          [p.id, p.name, p.category, p.workshopId, p.modifications, p.hidden, this.accountId, p.photo,
           p.recipe ? JSON.stringify(p.recipe) : null, p.cookingSeconds, p.description],
        );
      }
      for (const w of workshops) {
        const id = Number(w.workshop_id ?? w.id);
        if (!id) continue;
        await c.query(
          `INSERT INTO workshops (account_id, poster_workshop_id, name) VALUES ($3,$1,$2)
           ON CONFLICT (account_id, poster_workshop_id) DO UPDATE SET name=EXCLUDED.name`,
          [id, w.workshop_name ?? w.name ?? `Цех ${id}`, this.accountId],
        );
      }
      for (const sp of spots) {
        const id = Number(sp.spot_id ?? sp.id);
        if (!id) continue;
        await c.query(
          `INSERT INTO spots (account_id, poster_spot_id, name, address, updated_at) VALUES ($1,$2,$3,$4, now())
           ON CONFLICT (account_id, poster_spot_id) DO UPDATE SET name=EXCLUDED.name, address=EXCLUDED.address, updated_at=now()`,
          [this.accountId, id, String(sp.name ?? sp.spot_name ?? `Точка ${id}`), sp.address ?? sp.spot_adress ?? null],
        );
      }
      for (const e of employees) {
        const id = Number(e.user_id ?? e.id);
        if (!id) continue;
        await c.query(
          `INSERT INTO employees (account_id, poster_user_id, name, role_name) VALUES ($4,$1,$2,$3)
           ON CONFLICT (account_id, poster_user_id) DO UPDATE SET name=EXCLUDED.name, role_name=EXCLUDED.role_name, updated_at=now()`,
          [id, e.name ?? `Сотрудник #${id}`, e.role_name ?? null, this.accountId],
        );
      }
    });
    await this.loadCatalogFromDb();
    this.health.lastCatalogAt = new Date().toISOString();
  }

  // Tech cards are fetched from Poster on first use and refreshed twice a day.
  // Products without a tech card (a bottle of beer) cache an empty recipe.
  // Fetches missing recipes in the background; callers never wait for Poster.
  // A failed product is not retried for 10 minutes.
  ensureRecipes(productIds) {
    if (this.recipeJob) return this.recipeJob;
    this.recipeJob = this.fetchRecipes(productIds).catch(() => {}).finally(() => { this.recipeJob = null; });
    return this.recipeJob;
  }
  async fetchRecipes(productIds) {
    this.recipeFailed ??= new Map();
    const { rows } = await query(
      `SELECT poster_product_id AS id FROM products WHERE account_id = $1 AND poster_product_id = ANY($2)
         AND (recipe_fetched_at IS NULL OR recipe_fetched_at < now() - interval '12 hours')`,
      [this.accountId, productIds]);
    for (const { id } of rows.filter((r) => (this.recipeFailed.get(r.id) ?? 0) < Date.now() - 10 * 60000).slice(0, 20)) {
      try {
        const raw = await this.poster.getProduct(id);
        const p = Array.isArray(raw) ? raw[0] : raw;
        const recipe = this.adapter.normalizeRecipe(p);
        await query(
          `UPDATE products SET recipe = $3, recipe_fetched_at = now(),
             cooking_seconds = COALESCE($4, cooking_seconds), description = COALESCE($5, description)
           WHERE account_id = $1 AND poster_product_id = $2`,
          [this.accountId, id, JSON.stringify(recipe), this.adapter.cookingSeconds(p?.cooking_time), p?.product_production_description || null]);
      } catch (err) {
        this.recipeFailed.set(id, Date.now());
        this.fail(`recipe ${id}`, err);
      }
    }
  }

  // Business days cross midnight, so look at yesterday, today and tomorrow: the
  // dates go out as calendar days, and the venue's day may differ from UTC's.
  window() {
    const now = Date.now();
    return { from: new Date(now - 24 * 3600e3), to: new Date(now + 24 * 3600e3) };
  }

  async pollOpen() {
    const fetchedAt = new Date();
    const list = await this.poster.getTransactions({ ...this.window(), status: 1 });
    // The list answered: Poster is reachable, whatever the per-check queue still has to do.
    this.health.lastPollOkAt = new Date().toISOString();
    await this.applyList(list, fetchedAt);
    await this.recheckMissing(list);
    // Fast food: a check is paid and closed seconds after it's opened, so it may
    // never show up as open. Ask for the closed ones too, but only their ids,
    // and fetch in full just the ones we have never seen.
    if ((await getSettings(this.accountId)).quick_service === true) {
      const closed = await this.poster.getTransactions({ ...this.window(), status: 2, light: true });
      const ids = closed.map((t) => Number(t.transaction_id ?? t.id)).filter(Boolean);
      if (ids.length) {
        const known = new Set((await query(
          // "known" = already put through the screens; a row from a history load has no hash yet
          'SELECT poster_transaction_id AS id FROM transactions WHERE account_id = $1 AND poster_transaction_id = ANY($2) AND products_hash IS NOT NULL',
          [this.accountId, ids])).rows.map((r) => Number(r.id)));
        for (const id of ids) if (!known.has(id)) this.enqueue(id);
        await this.idle();
      }
    }
    this.health.lastPollOkAt = new Date().toISOString();
    this.emit('health', this.getHealth());
  }

  async pollFull() {
    const fetchedAt = new Date();
    const list = await this.poster.getTransactions({ ...this.window(), status: 0 });
    await this.applyList(list, fetchedAt);
    await this.recheckMissing(list);
    this.health.lastFullOkAt = new Date().toISOString();
  }

  // Open on our side but gone from Poster's list of open checks: it was just
  // closed, removed or merged. Fetch it individually right away.
  async recheckMissing(list) {
    const seen = new Set(list.map((t) => Number(t.transaction_id ?? t.id)));
    const { rows } = await query(
      `SELECT poster_transaction_id AS id FROM transactions
       WHERE account_id = $1 AND status = 1 AND opened_at > now() - interval '2 days'`, [this.accountId]);
    for (const r of rows) if (!seen.has(r.id)) this.enqueue(r.id);
    await this.idle();
  }

  async idle() {
    while (this.working || this.queue.size) await new Promise((r) => setTimeout(r, 20));
  }

  async applyList(list, fetchedAt = null) {
    for (const raw of list) {
      const t = this.adapter.normalizeTransaction(raw, { timeZone: this.timeZone });
      if (!t.id) continue;
      if (!Array.isArray(raw.products)) { this.enqueue(t.id); continue; }
      await this.apply(t, { fetchedAt });
    }
  }

  enqueue(id) {
    this.queue.add(Number(id));
    this.drain();
  }

  async drain() {
    if (this.working) return;
    this.working = true;
    try {
      while (this.queue.size) {
        const [id] = this.queue;
        this.queue.delete(id);
        try {
          const fetchedAt = new Date();
          const raw = await this.poster.getTransaction(id);
          if (raw) {
            this.missing.delete(id);
            await this.apply(this.adapter.normalizeTransaction(raw, { timeZone: this.timeZone }), { historyFallback: true, fetchedAt });
          } else {
            await this.gone(id, fetchedAt);
          }
        } catch (err) {
          this.fail(`transaction ${id}`, err);
          // The pollers will pick it up again; no tight retry loop here.
        }
      }
    } finally {
      this.working = false;
    }
  }

  // Poster says the check does not exist (deleted, merged into another one).
  // One "not found" can be a race with a webhook that outran Poster's own
  // storage, so the check is closed as removed on the second miss in a row.
  async gone(id, fetchedAt) {
    const misses = (this.missing.get(id) ?? 0) + 1;
    this.missing.set(id, misses);
    if (misses < 2) return;
    this.missing.delete(id);
    const row = (await query('SELECT raw, status FROM transactions WHERE account_id = $1 AND poster_transaction_id = $2',
      [this.accountId, id])).rows[0];
    if (!row || row.status !== 1) return;
    const t = { ...this.adapter.normalizeTransaction(row.raw ?? { transaction_id: id }, { timeZone: this.timeZone }), id, status: 3, products: [], closedAt: new Date() };
    await this.apply(t, { fetchedAt });
  }

  async apply(t, { createUnits = true, historyFallback = false, fetchedAt = null } = {}) {
    if (this.ready) await this.ready;
    const settings = await getSettings(this.accountId);
    const opts = { settings, createUnits, historyFallback, fetchedAt };
    const run = (extra) => tx((c) => reconcileTransaction(c, this.accountId, t,
      { ...opts, catalog: this.catalog, stationFor: this.stationFor, stations: this.stationMeta, ...extra }));
    let res = await run();
    if (res.unknown.length) {
      // A product created after the last catalog sync: refresh and decide again.
      // If it's still unknown, show it rather than risk losing an order.
      await this.syncCatalog().catch((err) => this.fail('catalog', err));
      res = await run({ includeUnknown: true, force: true });
    }
    // "Send to workshop" mode and the list came without history: fetch this check alone.
    if (res.needsHistory) this.enqueue(t.id);
    if (res.changed) this.emit('changed', { transactionId: t.id, ...res });
    return res;
  }

  // Once a day, at the start of the business day, re-read the last two days of
  // closed checks from Poster. Whatever drifted (a missed close, a refund, an
  // edited check) is corrected before anyone builds a payroll report.
  async maybeNightlyResync(now = new Date()) {
    const s = await getSettings(this.accountId);
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: venueTimeZone(s) }).format(now));
    const last = s.nightly_resync_at ? new Date(s.nightly_resync_at) : null;
    if (hour !== Number(s.day_start_hour ?? 6) || (last && now - last < 20 * 3600e3)) return false;
    const checks = await this.backfill(new Date(now - 2 * 24 * 3600e3), now);
    await query(
      `INSERT INTO settings (account_id, key, value) VALUES ($1, 'nightly_resync_at', $2)
       ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [this.accountId, JSON.stringify(now.toISOString())]);
    this.health.lastNightlyAt = now.toISOString();
    console.log(`[sync ${this.accountId}] nightly resync: ${checks} checks`);
    return true;
  }

  // Pull closed checks for a past period so seller reports are complete.
  async backfill(from, to) {
    let count = 0;
    for (let d = new Date(from); d <= to; d = new Date(+d + 24 * 3600e3)) {
      const list = await this.poster.getTransactions({ from: d, to: d, status: 0 });
      for (const raw of list) {
        if (!Array.isArray(raw.products) || Number(raw.status) === 1) continue;
        await this.apply(this.adapter.normalizeTransaction(raw, { timeZone: this.timeZone }), { createUnits: false });
        count++;
      }
    }
    return count;
  }
}

// All venues of this installation: one SyncEngine per account with a POS token.
export class EngineManager extends EventEmitter {
  // posterFor: test hook that replaces the POS client for every venue.
  constructor({ posterFor = null } = {}) {
    super();
    this.posterFor = posterFor;
    this.engines = new Map();
  }

  async startAll() {
    const { rows } = await query('SELECT id FROM accounts WHERE active AND poster_token IS NOT NULL');
    for (const r of rows) {
      // One venue failing to start must not leave the others without sync.
      try { await this.restart(r.id); } catch (err) { console.error(`[sync] venue ${r.id} did not start: ${err.message}`); logEvent(r.id, 'error', 'start', err.message); }
    }
  }

  // (Re)start after the account was created, reconnected or re-enabled.
  async restart(accountId) {
    // Restarts of one venue run one after another: two at once would leave an orphan engine polling.
    const prev = this.restarting?.get(accountId) ?? Promise.resolve();
    this.restarting ??= new Map();
    const job = prev.catch(() => {}).then(() => this.restartNow(accountId)).finally(() => { if (this.restarting.get(accountId) === job) this.restarting.delete(accountId); });
    this.restarting.set(accountId, job);
    return job;
  }
  async restartNow(accountId) {
    this.engines.get(accountId)?.stop();
    this.engines.delete(accountId);
    const acc = (await query('SELECT poster_token, active, pos_kind FROM accounts WHERE id = $1', [accountId])).rows[0];
    if (!acc?.active || !acc.poster_token) return null;
    // The key is stored sealed. One that no longer opens leaves the venue not connected, and its log says why.
    let key;
    try { key = openKey(acc.poster_token); } catch (err) { logEvent(accountId, 'error', 'start', err.message); return null; }
    const adapter = posAdapter(acc.pos_kind);
    const engine = new SyncEngine({ accountId, poster: (this.posterFor ?? adapter.createClient)(key), adapter });
    engine.on('changed', (e) => this.emit('changed', { accountId, ...e }));
    engine.on('health', (h) => this.emit('health', { accountId, health: h }));
    this.engines.set(accountId, engine);
    await engine.start();
    return engine;
  }

  get(accountId) { return this.engines.get(accountId) ?? null; }

  health(accountId) {
    return this.get(accountId)?.getHealth() ?? { ok: false, lastError: 'Касса не подключена', queue: 0 };
  }

  stopAll() { for (const e of this.engines.values()) e.stop(); }
}
