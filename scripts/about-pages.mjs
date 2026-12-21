// Description pages for the Poster catalog: kds.posterpos.ee/about/ru/, /about/en/, /about/et/.
// Built from docs/marketplace/listing-<lang>.md, so the catalog text and the page never drift apart.
// Run from the repo root after changing a listing: node scripts/about-pages.mjs
// Screenshots: public/about/img/<lang>-*.jpg (scaled from docs/marketplace/screenshots/<lang>/).
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

// "## Heading" sections of a listing file
function sections(file) {
  const out = {}; let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^## (.+)/);
    if (m) { cur = m[1].trim(); out[cur] = []; continue; }
    if (cur && !line.startsWith('>')) out[cur].push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n').trim()]));
}
// The marketing description: a lead paragraph, "**Title.** text" paragraphs and one "**Title**" + bullets block.
function blocks(text) {
  const res = { lead: '', parts: [], features: null };
  let pending = '';
  for (const para of text.split(/\n\s*\n/)) {
    const p = para.trim();
    const bullets = p.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
    const head = p.match(/^\*\*(.+?)\*\*\s*([\s\S]*)$/);
    if (bullets.length) res.features = { title: head ? head[1] : pending, items: bullets };
    else if (!res.lead) res.lead = p;
    else if (head && !head[2].trim()) pending = head[1]; // "**Features**" on its own line, the list follows
    else if (head) res.parts.push({ title: head[1].replace(/\.$/, ''), text: head[2].trim() });
  }
  return res;
}

const L = {
  ru: {
    file: 'listing-ru.md', short: 'Короткое описание (одна строка)', long: 'Маркетинговое описание', locale: 'ru',
    title: 'Paprika KDS: экран заказов для кухни и бара',
    guide: 'Инструкция', video: 'Смотреть видео', videoH: 'Видео: подключение и работа', videoNote: 'Полторы минуты: мастер настройки, кухня, бар, фастфуд, отчёты.',
    shots: 'Как это выглядит', install: 'Установить в Poster', installNote: 'Админка Poster → «Приложения» → Paprika KDS → «Установить».',
    caps: { '1-kitchen': 'Кухня: заказы из зала, Bolt Food и Wolt, аллергии красным, сводка «всего приготовить».', '2-bar': 'Бар: кто на смене и с какой позицией, заказы по людям.', '3-pickup': 'Фастфуд: телевизор выдачи для гостей.', '4-admin-home': 'Мастер настройки в админке внутри Poster.', '5-admin-reports': 'Отчёт: кто сколько приготовил и как быстро.' },
    help: 'Помощь: кнопка «Сообщить о проблеме» в админке и на планшете.', devicesLink: 'Приложения для Android и Windows',
  },
  en: {
    file: 'listing-en.md', short: 'Short description (one line)', long: 'Marketing description', locale: 'en',
    title: 'Paprika KDS: order screen for kitchen and bar',
    guide: 'Guide', video: 'Watch the video', videoH: 'Video: setup and everyday work', videoNote: 'A minute and a half: setup wizard, kitchen, bar, fast food, reports. Captions in Russian.',
    shots: 'What it looks like', install: 'Install in Poster', installNote: 'Poster back office → Applications → Paprika KDS → Install.',
    caps: { '1-kitchen': 'Kitchen: dine-in, Bolt Food and Wolt orders, allergies in red, the “to make” summary.', '2-bar': 'Bar: who is on shift and at which position, orders by person.', '3-pickup': 'Fast food: the pickup TV for guests.' },
    help: 'Help: the “Report a problem” button in the admin panel and on the tablet.', devicesLink: 'Apps for Android and Windows',
  },
  et: {
    file: 'listing-et.md', short: 'Lühikirjeldus (üks rida)', long: 'Turunduskirjeldus', locale: 'et',
    title: 'Paprika KDS: tellimuste ekraan köögile ja baarile',
    guide: 'Juhend', video: 'Vaata videot', videoH: 'Video: ühendamine ja igapäevane töö', videoNote: 'Poolteist minutit: seadistusabi, köök, baar, kiirtoit, aruanded. Subtiitrid vene keeles.',
    shots: 'Kuidas see välja näeb', install: 'Paigalda Posteris', installNote: 'Posteri halduspaneel → Rakendused → Paprika KDS → Paigalda.',
    caps: { '1-kitchen': 'Köök: saali-, Bolt Foodi ja Wolti tellimused, allergiad punasega, kokkuvõte „kokku valmistada“.', '2-bar': 'Baar: kes on vahetuses ja millisel positsioonil, tellimused inimeste kaupa.', '3-pickup': 'Kiirtoit: väljastuse teler külastajatele.' },
    help: 'Abi: nupp „Teata probleemist“ halduspaneelis ja tahvelarvutis.', devicesLink: 'Rakendused Androidile ja Windowsile',
  },
};
const NAMES = { ru: 'Русский', en: 'English', et: 'Eesti' };

const css = `
  :root { color-scheme: light dark; --bg: #f5f7fa; --ink: #1b1f24; --mute: #5b6573; --card: #fff; --line: #e3e6eb; --acc: #F0502F; --blue: #2f6bff; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0A0D12; --ink: #E8ECF2; --mute: #8A94A3; --card: #11161D; --line: #1F2630; --blue: #8ab4ff; } }
  * { box-sizing: border-box; min-width: 0; }
  body { margin: 0; font: 17px/1.55 -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 0 20px; }
  nav { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 0; flex-wrap: wrap; }
  nav .brand { display: flex; align-items: center; gap: 10px; font-weight: 750; font-size: 19px; color: inherit; text-decoration: none; }
  nav .brand img { width: 36px; height: 36px; border-radius: 9px; }
  nav .langs a { color: var(--mute); text-decoration: none; margin-left: 14px; font-weight: 600; font-size: 15px; }
  nav .langs a[aria-current] { color: var(--ink); }
  .hero { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 36px; align-items: center; padding: 28px 0 40px; }
  h1 { font-size: clamp(32px, 4.4vw, 48px); line-height: 1.08; margin: 0 0 14px; letter-spacing: -.02em; }
  .lead { font-size: 19px; color: var(--mute); margin: 0 0 22px; }
  .btn { display: inline-block; padding: 12px 20px; border-radius: 10px; background: var(--acc); color: #fff; font-weight: 700; text-decoration: none; margin: 0 8px 8px 0; }
  .btn.light { background: var(--card); color: var(--ink); border: 1px solid var(--line); }
  .shot { width: 100%; display: block; border-radius: 12px; border: 1px solid var(--line); box-shadow: 0 14px 40px rgba(0,0,0,.18); }
  section { padding: 34px 0; border-top: 1px solid var(--line); }
  h2 { font-size: 28px; margin: 0 0 14px; letter-spacing: -.01em; }
  .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 22px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 20px 22px; }
  .card h3 { margin: 0 0 6px; font-size: 19px; } .card p { margin: 0; color: var(--mute); }
  ul.feat { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr)); gap: 12px 26px; }
  ul.feat li { padding-left: 26px; position: relative; }
  ul.feat li::before { content: ""; position: absolute; left: 2px; top: 9px; width: 12px; height: 7px; border-left: 3px solid #2EBD72; border-bottom: 3px solid #2EBD72; transform: rotate(-45deg); }
  figure { margin: 0; } figcaption { color: var(--mute); font-size: 15px; margin-top: 8px; }
  .gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); gap: 24px; }
  video { width: 100%; border-radius: 12px; display: block; background: #000; }
  footer { padding: 26px 0 50px; color: var(--mute); font-size: 15px; border-top: 1px solid var(--line); }
  footer a, .muted a { color: var(--blue); }
  @media (max-width: 820px) { .hero { grid-template-columns: 1fr; } }`;

function page(lang) {
  const t = L[lang];
  const s = sections(path.join(root, 'docs/marketplace', t.file));
  const b = blocks(s[t.long]);
  const shots = fs.readdirSync(path.join(root, 'public/about/img')).filter((f) => f.startsWith(`${lang}-`)).sort();
  const first = shots[0];
  const howTo = b.parts.find((p, i) => i === b.parts.length - 2) ?? null; // "How to connect"
  const runsOn = b.parts.at(-1);
  const problem = b.parts[0];
  return `<!doctype html>
<html lang="${t.locale}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(t.title)}</title>
  <meta name="description" content="${esc(s[t.short])}">
  <meta property="og:title" content="${esc(t.title)}">
  <meta property="og:description" content="${esc(s[t.short])}">
  <meta property="og:image" content="https://kds.posterpos.ee/about/img/${first}">
  ${Object.keys(L).map((l) => `<link rel="alternate" hreflang="${l}" href="/about/${l}/">`).join('\n  ')}
  <script src="/err.js"></script>
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <style>${css}
  </style>
</head>
<body>
<div class="wrap">
  <nav><a class="brand" href="/about/${lang}/"><img src="../img/logo.png" alt="">Paprika KDS</a>
    <span class="langs">${Object.keys(L).map((l) => `<a href="../${l}/" hreflang="${l}"${l === lang ? ' aria-current="page"' : ''}>${NAMES[l]}</a>`).join('')}</span></nav>
  <div class="hero">
    <div>
      <h1>${esc(t.title)}</h1>
      <p class="lead">${esc(s[t.short])}</p>
      <a class="btn" href="#video">${esc(t.video)}</a><a class="btn light" href="/guide/">${esc(t.guide)}</a>
    </div>
    <img class="shot" src="../img/${first}" alt="${esc(t.caps['1-kitchen'] ?? '')}">
  </div>
  <section>
    <p style="font-size:20px;margin:0 0 18px">${inline(b.lead)}</p>
    ${problem ? `<div class="card"><h3>${inline(problem.title)}</h3><p>${inline(problem.text)}</p></div>` : ''}
  </section>
  ${b.features ? `<section><h2>${inline(b.features.title)}</h2><ul class="feat">${b.features.items.map((i) => `<li>${inline(i)}</li>`).join('')}</ul></section>` : ''}
  <section><h2>${esc(t.shots)}</h2><div class="gallery">
    ${shots.slice(1).map((f) => { const key = f.slice(lang.length + 1, -4); return `<figure><img class="shot" loading="lazy" src="../img/${f}" alt=""><figcaption>${esc(t.caps[key] ?? '')}</figcaption></figure>`; }).join('\n    ')}
  </div></section>
  <section id="video"><h2>${esc(t.videoH)}</h2>
    <video controls preload="none" playsinline poster="../img/video-poster.jpg" src="../paprika-kds-demo-ru.mp4"></video>
    <p class="muted" style="color:var(--mute);margin:10px 0 0">${esc(t.videoNote)}</p></section>
  <section><div class="two">
    ${howTo ? `<div class="card"><h3>${inline(howTo.title)}</h3><p>${inline(howTo.text)}</p><p style="margin-top:10px">${esc(t.installNote)}</p></div>` : ''}
    ${runsOn ? `<div class="card"><h3>${inline(runsOn.title)}</h3><p>${inline(runsOn.text)}</p><p style="margin-top:10px" class="muted"><a href="/downloads/">${esc(t.devicesLink)}</a></p></div>` : ''}
  </div></section>
</div>
<footer><div class="wrap">Paprika KDS · <a href="https://kds.posterpos.ee">kds.posterpos.ee</a> · <a href="/guide/">${esc(t.guide)}</a> · ${esc(t.help)}</div></footer>
</body>
</html>
`;
}

for (const lang of Object.keys(L)) {
  const dir = path.join(root, 'public/about', lang);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), page(lang));
  console.log('written', path.relative(root, dir));
}
// /about/ itself: the visitor's language, Russian by default
fs.writeFileSync(path.join(root, 'public/about/index.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Paprika KDS</title>
<script>{ const l = (navigator.languages || [navigator.language || '']).map((x) => x.slice(0, 2)).find((x) => ['ru', 'en', 'et'].includes(x)) || 'ru'; location.replace(l + '/'); }</script>
</head><body style="font:17px/1.5 system-ui,sans-serif;padding:24px"><a href="ru/">Русский</a> · <a href="en/">English</a> · <a href="et/">Eesti</a></body></html>
`);
