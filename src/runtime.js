// HTTP + WebSocket server around the app. Used by server.js in production and
// by the browser tests, which run the real server in-process.
import http from 'node:http';
import { expireStopItems } from './messages.js';
import { Server } from 'socket.io';
import { query } from './db.js';
import { autoFireCourses } from './units.js';
import { deviceByToken } from './auth.js';
import { createApp } from './app.js';
import { loadPlatformSettings } from './platformSettings.js';

export function createRuntime({ engines, telegram = null, appOptions = {} }) {
  let io;

  // Screens are told "something changed" and re-read their board, so a missed
  // push can never leave them showing a partial state. Batched per venue.
  const pending = new Map();
  const notify = (accountId) => {
    if (pending.has(accountId)) return;
    pending.set(accountId, setTimeout(() => {
      pending.delete(accountId);
      io?.to(`acc:${accountId}`).emit('board');
    }, 100));
  };

  // "Is this screen alive right now?": the register asks, the screen answers over its socket.
  const pings = new Map();
  const pingDevice = (deviceId, timeoutMs = 5000) => new Promise((resolve) => {
    if (!io) return resolve(false);
    const id = `${deviceId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const timer = setTimeout(() => { pings.delete(id); resolve(false); }, timeoutMs);
    pings.set(id, () => { clearTimeout(timer); pings.delete(id); resolve(true); });
    io.to(`dev:${deviceId}`).emit('ping', { id });
  });

  loadPlatformSettings().catch((err) => console.error('[platform] settings:', err.message));
  // "Who is on shift changed" (a Poster sign-in at a register, a closed cash shift):
  // screens re-read their staff at once instead of at their next 15-second check.
  const notifyStaff = (accountId) => io?.to(`acc:${accountId}`).emit('staff');
  const app = createApp({ engines, notify, telegram, pingDevice, notifyStaff, ...appOptions });
  const server = http.createServer(app);
  // Slow or half-open clients must not pile up sockets.
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 65000;

  io = new Server(server, { pingInterval: 10000, pingTimeout: 8000 });
  io.use(async (socket, next) => {
    let device;
    try {
      device = await deviceByToken(socket.handshake.auth?.deviceToken);
    } catch {
      return next(new Error('unavailable')); // database hiccup: the screen retries, it is still paired
    }
    if (!device) return next(new Error('device'));
    socket.data.device = device;
    next();
  });
  io.on('connection', (socket) => {
    const accountId = socket.data.device.account_id;
    socket.join(`acc:${accountId}`);
    socket.join(`dev:${socket.data.device.id}`);
    socket.emit('health', engines.health(accountId));
    socket.on('pong', (m) => { const id = String(m?.id ?? ''); if (!id.startsWith(`${socket.data.device.id}:`)) return; const done = pings.get(id); if (done) done(); });
  });

  const onChanged = (e) => notify(e.accountId);
  const onHealth = (e) => io.to(`acc:${e.accountId}`).emit('health', e.health);
  engines.on('changed', onChanged);
  engines.on('health', onHealth);

  // Housekeeping: idempotency keys, expired sessions, old raw webhooks.
  // Courses that fire by themselves after the previous ones are done.
  const autoFire = setInterval(() => {
    autoFireCourses().then((accounts) => accounts.forEach(notify)).catch((err) => console.error('[auto-fire]', err.message));
  }, 30000);
  const housekeeping = setInterval(() => {
    query(`DELETE FROM applied_ops WHERE created_at < now() - interval '2 days'`).catch(() => {});
    // a day of grace: a shift ended by hand today must stay ended (see posterPresence)
    query(`DELETE FROM kds_sessions WHERE expires_at < now() - interval '1 day'`).catch(() => {});
    query(`DELETE FROM webhook_log WHERE received_at < now() - interval '14 days'`).catch(() => {});
    query(`DELETE FROM sync_log WHERE at < now() - interval '14 days'`).catch(() => {});
    expireStopItems().catch(() => {});
    // A portion nobody marked for a day is not being cooked: close it so counts and
    // summaries stop carrying it (the screens already stopped showing it).
    query(`UPDATE units SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'expired', cancel_ack = true, made_then_removed = false
           WHERE status IN ('new', 'taken') AND created_at < now() - interval '24 hours'`).catch(() => {});
  }, 3600e3);

  const close = async () => {
    clearInterval(housekeeping);
    clearInterval(autoFire);
    for (const t of pending.values()) clearTimeout(t);
    engines.off('changed', onChanged);
    engines.off('health', onHealth);
    io.close();
    await new Promise((r) => server.close(() => r()));
  };

  return { app, server, io, notify, close };
}
