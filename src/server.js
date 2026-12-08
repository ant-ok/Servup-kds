import { config } from './config.js';
import { migrate, query, pool } from './db.js';
import { createAccount, sealStoredKeys, accountWithKey } from './accounts.js';
import { EngineManager } from './sync/engine.js';
import { createTelegram, startBotPolling, AlertMonitor } from './alerts.js';
import { createRuntime } from './runtime.js';
import { recordError, setErrorAlerts, pruneErrors } from './errors.js';

if (process.env.ALLOW_INSECURE_DEV !== '1' && (config.appSecret === 'change-me-please' || config.appSecret.length < 24 || config.platformPassword === 'platform' || config.platformPassword.length < 8)) {
  console.error('[kds] Задайте APP_SECRET и PLATFORM_PASSWORD в .env перед запуском');
  process.exit(1);
}

// Last-resort guards. A stray rejected promise is logged; an uncaught
// exception leaves the process in an unknown state, so it exits and Docker
// restarts it (restart: always) within seconds.
// Both also go to the error journal; the crash waits up to two seconds for it.
process.on('unhandledRejection', (err) => {
  console.error('[kds] unhandled rejection:', err);
  recordError({ source: 'server', message: `unhandled rejection: ${err?.message ?? err}`, stack: err?.stack });
});
process.on('uncaughtException', async (err) => {
  console.error('[kds] uncaught exception, restarting:', err);
  await Promise.race([recordError({ source: 'server', message: `crash: ${err?.message ?? err}`, stack: err?.stack }), new Promise((r) => setTimeout(r, 2000))]);
  process.exit(1);
});

// After a power cut the database may come up later than the app: wait for it
// instead of crash-looping.
for (let attempt = 1; ; attempt++) {
  try {
    await query('SELECT 1');
    break;
  } catch (err) {
    if (attempt >= 60) throw err;
    console.log(`[kds] база данных недоступна (${err.message}), повтор через 2 с…`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
await migrate();
// POS keys are kept sealed; the ones written by an earlier version are sealed now.
const sealedNow = await sealStoredKeys();
if (sealedNow) console.log(`[kds] ключи касс запечатаны в базе: ${sealedNow}`);

// Single-venue setup straight from .env: the first start creates the account.
if (config.poster.bootstrapToken) {
  if (!(await accountWithKey(config.poster.bootstrapToken, config.poster.bootstrapAccount))) {
    const acc = await createAccount({
      name: config.poster.bootstrapAccount || 'Моё заведение', posterAccount: config.poster.bootstrapAccount || null,
      token: config.poster.bootstrapToken, password: config.poster.bootstrapAdminPassword || null,
      preset: config.poster.bootstrapPreset,
    });
    console.log(`[kds] создано заведение #${acc.id} из POSTER_TOKEN (вход в админку: «${config.poster.bootstrapAccount || acc.id}»)`);
  }
}

const engines = new EngineManager();

// Telegram alerts. The bot token comes from .env or from the platform page and is
// read on every call, so the bot starts as soon as a token is entered.
const telegram = createTelegram({ token: () => config.telegram.botToken });
{
  startBotPolling(telegram, { onError: (err) => console.error('[telegram]', err.message) });
  const monitor = new AlertMonitor({ engines, send: telegram.send });
  // new errors go to the platform chat once it is linked on the platform page
  setErrorAlerts((text) => (config.telegram.platformChatId && telegram.enabled() ? telegram.send(config.telegram.platformChatId, text) : Promise.resolve()));
  setInterval(() => monitor.check().catch((err) => console.error('[alerts]', err.message)), 60000);
}

setInterval(() => pruneErrors().catch((err) => console.error('[errors] prune:', err.message)), 3600e3);

const runtime = createRuntime({ engines, telegram });
runtime.server.listen(config.port, async () => {
  console.log(`[kds] ${config.publicUrl}  (экран: /kds/, админка: /admin/, платформа: /platform/)`);
  try { await engines.startAll(); } catch (err) { console.error('[kds] engines failed to start:', err.message); process.exit(1); }
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  engines.stopAll();
  await Promise.race([runtime.close(), new Promise((r) => setTimeout(r, 5000))]);
  await pool.end().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
