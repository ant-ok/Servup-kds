// Platform-wide settings kept in the database and mirrored into `config` at
// start and on every save, so the OAuth and webhook code keeps reading
// config.poster.appId / appSecret as before. .env values are the fallback.
import crypto from 'node:crypto';
import { config } from './config.js';
import { query } from './db.js';

const KEYS = { poster_app_id: ['poster', 'appId'], poster_app_secret: ['poster', 'appSecret'], telegram_platform_chat_id: ['telegram', 'platformChatId'], telegram_bot_token: ['telegram', 'botToken'] };
export const stamp = {}; // pos_app_uploaded_at and the like: plain values, not config
const fromEnv = { poster_app_id: config.poster.appId, poster_app_secret: config.poster.appSecret, telegram_platform_chat_id: config.telegram.platformChatId, telegram_bot_token: config.telegram.botToken };

export async function loadPlatformSettings() {
  const { rows } = await query('SELECT key, value FROM platform_settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  for (const [key, [section, field]] of Object.entries(KEYS)) config[section][field] = stored[key] ?? fromEnv[key] ?? '';
  stamp.pos_app_uploaded_at = stored.pos_app_uploaded_at ?? null;
}

export async function savePlatformSettings(values) {
  for (const [key, raw] of Object.entries(values)) {
    if (!(key in KEYS || key === 'pos_app_uploaded_at') || raw === undefined) continue;
    const value = String(raw).trim();
    if (value) {
      await query(`INSERT INTO platform_settings (key, value) VALUES ($1, $2)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, value]);
    } else {
      await query('DELETE FROM platform_settings WHERE key = $1', [key]);
    }
  }
  await loadPlatformSettings();
}

// The platform's own Telegram chat: the owner gets a code on the platform page and
// sends it to the bot; every venue alert and every new error then lands there.
export async function newPlatformTelegramCode() {
  const code = String(crypto.randomInt(100000, 1000000));
  await query(`INSERT INTO platform_settings (key, value) VALUES ('telegram_platform_code', $1)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [code]);
  return { code, expires_in_min: 15 };
}
export async function linkPlatformTelegram(code, chatId) {
  const { rows } = await query(`DELETE FROM platform_settings WHERE key = 'telegram_platform_code' AND value = $1 AND updated_at > now() - interval '15 minutes' RETURNING key`, [code]);
  if (!rows.length) return false;
  await savePlatformSettings({ telegram_platform_chat_id: chatId });
  return true;
}

// What the platform page may see: ids in full, secrets only as "set".
export function describePlatformSettings() {
  return {
    telegram_linked: !!config.telegram.platformChatId,
    telegram_bot: !!config.telegram.botToken,
    poster_app_id: config.poster.appId || '',
    poster_app_secret_set: !!config.poster.appSecret,
    oauth_enabled: !!config.poster.appId && !!config.poster.appSecret,
    pos_app_uploaded_at: stamp.pos_app_uploaded_at ?? null,
    urls: {
      redirect: `${config.publicUrl}/auth/poster/callback`,
      connect: `${config.publicUrl}/auth/poster/start`,
      manage: `${config.publicUrl}/auth/poster/manage/`,
      webhook: `${config.publicUrl}/webhooks/poster`,
    },
  };
}
