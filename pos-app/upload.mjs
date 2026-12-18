// Uploads the register bundle to Poster (same request as Poster's official
// boilerplate): sign = md5("application_id:md5(bundle):application_secret").
//   POSTER_APP_ID=… POSTER_APP_SECRET=… KDS_URL=https://kds.example.com node pos-app/upload.mjs
import crypto from 'node:crypto';
import { buildBundle } from './build.mjs';

// Poster's boilerplate uploads to platform.joinposter.com; joinposter.com serves
// the same method and is tried when the first host answers without a reason.
const UPLOAD_URLS = [
  'https://platform.joinposter.com/api/application.uploadPOSPlatformBundle?format=json',
  'https://joinposter.com/api/application.uploadPOSPlatformBundle?format=json',
];
const uploadUrls = () => process.env.POSTER_PLATFORM_UPLOAD_URL?.split(',').filter(Boolean) ?? UPLOAD_URLS;

const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

// Build the bundle for this installation and hand it to Poster. Used by the
// platform page ("Выложить приложение в кассу") and by the CLI below.
export async function uploadBundle({ appId, appSecret, kdsUrl }) {
  if (!appId || !appSecret) throw new Error('Сначала сохраните Application Id и Secret приложения Poster');
  const bundle = buildBundle(kdsUrl);
  let failure; const whys = [];
  for (const url of uploadUrls()) {
    failure = await tryUpload(url, { appId, appSecret, bundle });
    if (failure) whys.push(failure.why);
    // A structured refusal (bad sign, unknown app) is final; a bare failure
    // ("[]", an HTML error page, a dropped connection) is worth the other host.
    if (!failure || failure.final) break;
  }
  if (failure) throw Object.assign(new Error(`Poster не принял файл приложения: ${whys.join('; ')}`), { status: 502, expose: true });
  return { bytes: bundle.length };
}

async function tryUpload(url, { appId, appSecret, bundle }) {
  let res, text;
  try {
    res = await fetch(url, { method: 'POST', body: uploadForm({ appId, appSecret, bundle }), signal: AbortSignal.timeout(30000) });
    text = await res.text();
  } catch (err) {
    return { why: `${new URL(url).host}: ${err.message}` };
  }
  let body = {}; try { body = JSON.parse(text); } catch { body = {}; }
  if (res.ok && !body?.error) return null;
  const err = body?.error && typeof body.error === 'object' ? body.error : {};
  const code = typeof body?.error === 'string' || typeof body?.error === 'number' ? `код ${body.error}` : '';
  const reason = err.message || err.error_message || code;
  const why = `${reason || text.slice(0, 300) || 'пустой ответ'} (HTTP ${res.status}, ${new URL(url).host})`;
  return { why, final: Boolean(reason) };
}

export function uploadForm({ appId, appSecret, bundle }) {
  const form = new FormData();
  form.set('application_id', String(appId));
  form.set('sign', md5(`${appId}:${md5(bundle)}:${appSecret}`));
  form.set('bundle', new Blob([bundle], { type: 'application/javascript' }), 'bundle.js');
  return form;
}

if (process.argv[1]?.endsWith('upload.mjs')) {
  const appId = process.env.POSTER_APP_ID;
  const appSecret = process.env.POSTER_APP_SECRET;
  if (!appId || !appSecret) {
    console.error('Нужны POSTER_APP_ID и POSTER_APP_SECRET (dev.joinposter.com → ваше приложение)');
    process.exit(1);
  }
  try {
    const { bytes } = await uploadBundle({ appId, appSecret, kdsUrl: process.env.KDS_URL ?? process.env.PUBLIC_URL ?? '' });
    console.log(`✓ Бандл загружен в Poster (${bytes} байт)`);
  } catch (err) { console.error(err.message); process.exit(1); }
}
