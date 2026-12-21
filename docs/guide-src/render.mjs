// Renders docs/guide-src/guide.html into docs/Paprika_KDS_инструкция_для_заведения.pdf.
// Run from the repo root: node docs/guide-src/render.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// Playwright is not a dependency of the app: `npm i --no-save playwright` (CI has it).
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.error('playwright not installed: npm i --no-save playwright'); process.exit(1); }

// Usage: node docs/guide-src/render.mjs [guide|guide-en|guide-et|guide-ro|checklist|checklist-ro]
// Guides are also copied to public/guide/ (kds.posterpos.ee/guide/) under ASCII names.
const dir = path.dirname(fileURLToPath(import.meta.url));
const OUT = {
  guide: 'Paprika_KDS_инструкция_для_заведения.pdf', 'guide-ro': 'Paprika_KDS_ghid_pentru_local.pdf',
  'guide-en': 'Paprika_KDS_venue_guide.pdf', 'guide-et': 'Paprika_KDS_juhend_asutusele.pdf',
  checklist: 'Paprika_KDS_чек-лист_теста.pdf', 'checklist-ro': 'Paprika_KDS_lista_de_verificare.pdf',
};
const name = process.argv[2] || 'guide';
if (!OUT[name]) { console.error('unknown document:', name, 'expected one of', Object.keys(OUT).join(', ')); process.exit(1); }
const FOOT = { guide: 'Paprika KDS · инструкция для заведения', 'guide-ro': 'Paprika KDS · ghid pentru local', 'guide-en': 'Paprika KDS · venue guide',
  'guide-et': 'Paprika KDS · juhend asutusele', checklist: 'Paprika KDS · чек-лист теста', 'checklist-ro': 'Paprika KDS · lista de verificare' };
const PUBLIC = { guide: 'ru', 'guide-en': 'en', 'guide-et': 'et', 'guide-ro': 'ro' };
const out = path.join(dir, '..', OUT[name]);
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`file://${path.join(dir, `${name}.html`)}`, { waitUntil: 'networkidle' });
await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true,
  displayHeaderFooter: true, headerTemplate: '<div></div>',
  footerTemplate: `<div style="width:100%;font-size:8pt;color:#6b7280;padding:0 16mm;display:flex;justify-content:space-between"><span>${FOOT[name]}</span><span class="pageNumber"></span></div>` });
await browser.close();
console.log('written', out);
if (PUBLIC[name]) {
  const pub = path.join(dir, '..', '..', 'public', 'guide', `paprika-kds-guide-${PUBLIC[name]}.pdf`);
  fs.mkdirSync(path.dirname(pub), { recursive: true });
  fs.copyFileSync(out, pub);
  console.log('copied', pub);
}
