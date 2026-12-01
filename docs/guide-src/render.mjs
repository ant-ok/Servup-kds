// Renders docs/guide-src/guide.html into docs/Paprika_KDS_инструкция_для_заведения.pdf.
// Run from the repo root: node docs/guide-src/render.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Playwright is not a dependency of the app: `npm i --no-save playwright` (CI has it).
let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.error('playwright not installed: npm i --no-save playwright'); process.exit(1); }

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, '..', 'Paprika_KDS_инструкция_для_заведения.pdf');
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`file://${path.join(dir, 'guide.html')}`, { waitUntil: 'networkidle' });
await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true,
  displayHeaderFooter: true, headerTemplate: '<div></div>',
  footerTemplate: '<div style="width:100%;font-size:8pt;color:#6b7280;padding:0 16mm;display:flex;justify-content:space-between"><span>Paprika KDS · инструкция для заведения</span><span class="pageNumber"></span></div>' });
await browser.close();
console.log('written', out);
