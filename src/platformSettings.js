// Platform-wide settings kept in the database and mirrored into `config` at
// start and on every save, so the OAuth and webhook code keeps reading
// config.poster.appId / appSecret as before. .env values are the fallback.
import { config } from './config.js';
import { query } from './db.js';

const KEYS = { poster_app_id: ['poster', 'appId'], poster_app_secret: ['poster', 'appSecret'] };
const fromEnv = { poster_app_id: config.poster.appId, poster_app_secret: config.poster.appSecret };

export async function loadPlatformSettings() {
  const { rows } = await query('SELECT key, value FROM platform_settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  for (const [key, [section, field]] of Object.entries(KEYS)) config[section][field] = stored[key] ?? fromEnv[key] ?? '';
}

export async function savePlatformSettings(values) {
  for (const [key, raw] of Object.entries(values)) {
    if (!(key in KEYS) || raw === undefined) continue;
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

// What the platform page may see: ids in full, secrets only as "set".
export function describePlatformSettings() {
  return {
    poster_app_id: config.poster.appId || '',
    poster_app_secret_set: !!config.poster.appSecret,
    oauth_enabled: !!config.poster.appId && !!config.poster.appSecret,
    urls: {
      redirect: `${config.publicUrl}/auth/poster/callback`,
      connect: `${config.publicUrl}/auth/poster/start`,
      manage: `${config.publicUrl}/auth/poster/manage/`,
      webhook: `${config.publicUrl}/webhooks/poster`,
    },
  };
}
