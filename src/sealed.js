// The venue's POS key at rest.
//
// The key opens the venue's POS (a Poster token; for Paprika OS a string with a
// staff PIN), so the database holds it sealed: a copy of the database — the
// nightly one too — gives nobody the key. What opens it is APP_SECRET, which
// lives in .env and never in the database.
//
// APP_SECRET must stay the same for the life of the installation: after a
// change the stored keys no longer open and every venue's key is entered again.
import crypto from 'node:crypto';
import { config } from './config.js';

const MARK = 'sealed:v1:';
const UNREADABLE = 'Ключ кассы не читается: он запечатан другим APP_SECRET. Верните прежний APP_SECRET в .env или введите ключ кассы заведения заново.';

const keys = new Map(); // APP_SECRET → the AES key made from it
function aesKey(secret) {
  if (!keys.has(secret)) keys.set(secret, Buffer.from(crypto.hkdfSync('sha256', String(secret), '', 'kds: POS key at rest', 32)));
  return keys.get(secret);
}

export const isSealed = (stored) => typeof stored === 'string' && stored.startsWith(MARK);

// The key → the text the database keeps. Each sealing gives another text.
export function sealKey(key, secret = config.appSecret) {
  if (key === null || key === undefined || key === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey(secret), iv);
  const body = Buffer.concat([cipher.update(String(key), 'utf8'), cipher.final()]);
  return MARK + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

// What the database keeps → the key. A key stored before sealing existed is read as it is.
export function openKey(stored, secret = config.appSecret) {
  if (!isSealed(stored)) return stored ?? null;
  try {
    const raw = Buffer.from(stored.slice(MARK.length), 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(UNREADABLE);
  }
}

// Is this the key the database keeps? A stored key that does not open is not.
export function isKey(stored, key) {
  try { return stored != null && openKey(stored) === key; } catch { return false; }
}
