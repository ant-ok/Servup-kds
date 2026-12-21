// Short two-page guide in Russian, English and Estonian: setup, devices, everyday work.
// Run from the repo root: node docs/guide-src/quick.mjs [ru|en|et ...]
// Writes docs/Paprika_KDS_quick_<lang>.pdf and copies it to public/guide/paprika-kds-quick-<lang>.pdf.
// Screenshots: quick/<lang>-*.jpg are the catalog screenshots (scripts/marketplace-shots.mjs), scaled down.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { console.error('playwright not installed: npm i --no-save playwright'); process.exit(1); }
const dir = path.dirname(fileURLToPath(import.meta.url));
const k = (s) => `<span class="kbd">${s}</span>`;

const T = {
  ru: {
    title: 'Paprika KDS — короткая инструкция', foot: 'Paprika KDS · короткая инструкция',
    h1: 'Paprika KDS: короткая инструкция',
    sub: 'Экран заказов для кухни, бара и фастфуда. Заказы из Poster сразу на экране станции, готовность обратно в кассу.',
    setup: 'Подключение: около 10 минут',
    steps: [
      ['Установите приложение', 'Админка Poster → «Приложения» → Paprika KDS → «Установить». Откроется админка Paprika KDS с мастером настройки.'],
      ['Ответьте на два вопроса', 'Тип заведения: бар, ресторан или фастфуд. Отметка готовности: «Классический KDS» (одно касание) или «С учётом сотрудников» (PIN из 4 цифр, видно, кто что приготовил).'],
      ['Подключите планшет', `На шаге «Экраны» нажмите «Получить код» у станции. На планшете откройте приложение Paprika KDS (${k('kds.posterpos.ee/downloads/')}) или браузер на ${k('kds.posterpos.ee/kds/')} и введите код. Код действует 15 минут.`],
      ['Проверьте', 'Шаг «Проверка» отправит пробный заказ на все экраны. Касание «Готово» на планшете завершает проверку.'],
    ],
    wiz: 'Шаг «Экраны»: код и QR для планшета. Админка пока только на русском.',
    devices: 'На каких устройствах работает',
    dev: [
      ['Android-планшет', 'Приложение Paprika KDS, Android 5.1 и новее (лучше 9+), экран от 10″. И ТВ-приставки на Android.'],
      ['Компьютер с Windows', 'Windows 10 или 11, приложение Paprika KDS: весь экран, запуск вместе с Windows.'],
      ['iPad и любой браузер', `Safari, Chrome, Edge или Firefox: ${k('kds.posterpos.ee/kds/')}. На iPad: «Поделиться» → «На экран Домой».`],
      ['Телевизор', 'Над раздачей или для гостей: Smart TV с браузером, ТВ-приставка или мини-ПК по HDMI.'],
      ['Без сенсора', 'USB-клавиатура или бамп-бар: клавиши 1–9 закрывают заказ, Backspace возвращает последний.'],
      ['Касса Poster', 'Ничего ставить не нужно: кнопки появляются в той кассе, что уже работает.'],
    ],
    net: 'Нужен интернет (Wi-Fi или кабель). Без связи отметки не теряются и уходят, когда она вернётся.',
    daily: 'Каждый день',
    kitchen: 'Кухня: заказы из зала и доставки, аллергии красным, справа сводка.',
    work: [
      ['Заказ появляется сам', 'Официант пробивает чек в Poster, позиции уходят на экран своего цеха. Кассиру ничего нового делать не нужно.'],
      ['Цвет шапки', 'Серый: всё в порядке. Жёлтый: ждёт дольше обычного. Красный: просрочен. Зелёный: готово.'],
      ['Готово', 'Касание по позиции: она готова. «Всё готово» или касание по шапке: готов весь заказ. Ошиблись: «✓ Сделано» вверху вернёт заказ.'],
      ['Σ Сводка', 'Сколько каких блюд сейчас в работе: удобно ставить партиями.'],
      ['Официант', 'В кассе Poster кнопки «Готовность» (в заказе) и «KDS» (в функциях) и уведомление «Стол 5 готов».'],
    ],
    bar: 'Бар: кто на смене и чьи заказы. Касание по имени показывает только его заказы.',
    pickup: 'Фастфуд: телевизор для гостей, «Готовится» и «Готово — заберите».',
    extra: 'Бар: сотрудник входит в Poster на кассе и сам появляется на экране; если в настройках заданы позиции (Bar, Saal, BarBack), экран спросит, где он сегодня. Фастфуд: номера заказов вместо столов и экран выдачи для гостей.',
    help: `<b>Помощь.</b> Полная инструкция: ${k('kds.posterpos.ee/guide/')}. Кнопка «Сообщить о проблеме» в админке и в ⚙ на планшете: состояние экранов приложится само.`,
  },
  en: {
    title: 'Paprika KDS — quick guide', foot: 'Paprika KDS · quick guide',
    h1: 'Paprika KDS: quick guide',
    sub: 'Kitchen display for kitchens, bars and fast food. Poster orders appear on the station screen at once, and “ready” goes back to the register.',
    setup: 'Setup: about 10 minutes',
    steps: [
      ['Install the app', 'Poster back office → Applications → Paprika KDS → Install. The Paprika KDS admin panel opens with the setup wizard.'],
      ['Answer two questions', 'Venue type: bar, restaurant or fast food. How dishes are marked ready: classic KDS («Классический KDS», one tap) or per person («С учётом сотрудников», a 4-digit PIN, you see who made what).'],
      ['Connect a tablet', `At the Screens step («Экраны») press Get code («Получить код») next to the station. On the tablet open the Paprika KDS app (${k('kds.posterpos.ee/downloads/')}) or a browser at ${k('kds.posterpos.ee/kds/')} and enter the code. The code is valid for 15 minutes.`],
      ['Check it', 'The Check step («Проверка») sends a test order to every screen. Tap “Ready” on the tablet to finish.'],
    ],
    wiz: 'The Screens step: code and QR for the tablet. The admin panel is in Russian for now.',
    devices: 'Which devices it runs on',
    dev: [
      ['Android tablet', 'Paprika KDS app, Android 5.1 or newer (9+ is better), 10″ screen or larger. Android TV boxes too.'],
      ['Windows PC', 'Windows 10 or 11, Paprika KDS app: full screen, starts with Windows.'],
      ['iPad and any browser', `Safari, Chrome, Edge or Firefox: ${k('kds.posterpos.ee/kds/')}. On iPad: Share → Add to Home Screen.`],
      ['TV', 'Above the pass or for guests: a Smart TV with a browser, a TV box or a mini PC over HDMI.'],
      ['No touch screen', 'USB keyboard or bump bar: keys 1–9 close an order, Backspace brings back the last one.'],
      ['Poster register', 'Nothing to install: the buttons appear in the register you already use.'],
    ],
    net: 'Needs internet (Wi-Fi or cable). If the connection drops, taps are kept and sent as soon as it is back.',
    daily: 'Every day',
    kitchen: 'Kitchen: dine-in and delivery orders, allergies in red, the summary on the right.',
    work: [
      ['Orders arrive by themselves', 'The waiter rings up the check in Poster, and the items go to the screen of their workshop. Cashiers do nothing new.'],
      ['Header colour', 'Grey: all fine. Yellow: waiting longer than usual. Red: late. Green: ready.'],
      ['Ready', 'Tap an item: it is ready. “All ready” or a tap on the header: the whole order is ready. A mistake? “✓ Done” at the top brings the order back.'],
      ['Σ Summary', 'How many of each dish are in progress right now, handy for cooking in batches.'],
      ['The waiter', 'In the Poster register: the “Status” button in the order, “KDS” in Functions, and a “Table 5 ready” notice.'],
    ],
    bar: 'Bar: who is on shift and whose orders they are. A tap on a name shows only that person’s orders.',
    pickup: 'Fast food: a TV for guests, “Preparing” and “Ready — please collect”.',
    extra: 'Bar: a bartender signs in to the Poster register and appears on the screen; if positions are set up (Bar, Saal, BarBack), the screen asks where they work today. Fast food: order numbers instead of tables and a pickup screen for guests.',
    help: `<b>Help.</b> Full guide: ${k('kds.posterpos.ee/guide/')}. The “Report a problem” button in the admin panel and under ⚙ on the tablet sends the state of your screens along.`,
  },
  et: {
    title: 'Paprika KDS — lühijuhend', foot: 'Paprika KDS · lühijuhend',
    h1: 'Paprika KDS: lühijuhend',
    sub: 'Tellimuste ekraan köögile, baarile ja kiirtoidule. Posteri tellimused jõuavad kohe jaama ekraanile ja valmisoleku teade läheb tagasi kassasse.',
    setup: 'Ühendamine: umbes 10 minutit',
    steps: [
      ['Paigaldage rakendus', 'Posteri halduspaneel → Rakendused → Paprika KDS → Paigalda. Avaneb Paprika KDS-i halduspaneel koos seadistusabiga.'],
      ['Vastake kahele küsimusele', 'Asutuse tüüp: baar, restoran või kiirtoit. Kuidas valmis märkida: klassikaline KDS («Классический KDS», üks puudutus) või töötajate arvestusega («С учётом сотрудников», 4-kohaline PIN, näha on, kes mida tegi).'],
      ['Ühendage tahvelarvuti', `Sammul Ekraanid («Экраны») vajutage jaama juures „Hangi kood“ («Получить код»). Avage tahvelarvutis rakendus Paprika KDS (${k('kds.posterpos.ee/downloads/')}) või brauseris ${k('kds.posterpos.ee/kds/')} ja sisestage kood. Kood kehtib 15 minutit.`],
      ['Kontrollige', 'Samm Kontroll («Проверка») saadab kõigile ekraanidele proovitellimuse. Puudutage tahvelarvutis „Valmis“ ja kontroll on tehtud.'],
    ],
    wiz: 'Samm „Ekraanid“: kood ja QR tahvelarvuti jaoks. Halduspaneel on praegu vene keeles.',
    devices: 'Millistel seadmetel töötab',
    dev: [
      ['Android-tahvel', 'Rakendus Paprika KDS, Android 5.1 või uuem (parem 9+), ekraan alates 10″. Sobivad ka Androidiga telerikastid.'],
      ['Windowsiga arvuti', 'Windows 10 või 11, rakendus Paprika KDS: täisekraan, käivitub koos Windowsiga.'],
      ['iPad ja mis tahes brauser', `Safari, Chrome, Edge või Firefox: ${k('kds.posterpos.ee/kds/')}. iPadis: „Jaga“ → „Lisa avakuvale“.`],
      ['Teler', 'Väljastuse kohal või külastajatele: brauseriga Smart TV, telerikast või HDMI-ga miniarvuti.'],
      ['Puuteekraanita', 'USB-klaviatuur või bump bar: klahvid 1–9 sulgevad tellimuse, Backspace toob viimase tagasi.'],
      ['Posteri kassa', 'Midagi pole vaja paigaldada: nupud ilmuvad juba töötavasse kassasse.'],
    ],
    net: 'Vaja on internetti (Wi-Fi või kaabel). Kui ühendus katkeb, märkimised ei kao ja saadetakse kohe, kui ühendus taastub.',
    daily: 'Igapäevane töö',
    kitchen: 'Köök: saali- ja kullertellimused, allergiad punasega, paremal kokkuvõte.',
    work: [
      ['Tellimus tuleb ise', 'Ettekandja sisestab tšeki Posterisse ja read lähevad oma tsehhi ekraanile. Kassapidaja ei pea midagi uut tegema.'],
      ['Päise värv', 'Hall: kõik korras. Kollane: ootab tavalisest kauem. Punane: hilineb. Roheline: valmis.'],
      ['Valmis', 'Puudutage rida: see on valmis. „Kõik valmis“ või puudutus päisele: kogu tellimus on valmis. Eksisite? „✓ Tehtud“ üleval toob tellimuse tagasi.'],
      ['Σ Kokkuvõte', 'Mitu iga rooga praegu töös on: mugav teha partiidena.'],
      ['Ettekandja', 'Posteri kassas on nupp „Seis“ tellimuses ja „KDS“ funktsioonides ning teade „Laud 5 on valmis“.'],
    ],
    bar: 'Baar: kes on vahetuses ja kelle tellimused need on. Puudutus nimele näitab ainult selle inimese tellimusi.',
    pickup: 'Kiirtoit: teler külastajatele, „Valmimisel“ ja „Valmis — palun võtke“.',
    extra: 'Baar: töötaja logib kassas Posterisse sisse ja ilmub ise ekraanile; kui seadetes on positsioonid (Bar, Saal, BarBack), küsib ekraan, kus ta täna töötab. Kiirtoit: laudade asemel tellimuste numbrid ja külastajatele väljastusekraan.',
    help: `<b>Abi.</b> Täielik juhend: ${k('kds.posterpos.ee/guide/')}. Nupp „Teata probleemist“ halduspaneelis ja tahvelarvutis ⚙ all saadab kaasa ka ekraanide oleku.`,
  },
};

const html = (l) => {
  const t = T[l];
  return `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><title>${t.title}</title><style>
  @page { size: A4; margin: 14mm 15mm 16mm 15mm; }
  * { box-sizing: border-box; }
  body { font: 10pt/1.4 "Carlito", "DejaVu Sans", sans-serif; color: #1b1f24; margin: 0; }
  header { display: flex; gap: 12pt; align-items: center; margin-bottom: 8pt; }
  header img { width: 46pt; height: 46pt; border-radius: 11pt; }
  h1 { font-size: 21pt; margin: 0; line-height: 1.1; }
  .sub { color: #4b5563; margin: 2pt 0 0; font-size: 11pt; }
  h2 { font-size: 14pt; margin: 8pt 0 5pt; padding-bottom: 3pt; border-bottom: 2px solid #2563eb; color: #0f1b3d; }
  .steps { counter-reset: s; list-style: none; padding: 0; margin: 0 0 6pt; }
  .steps li { counter-increment: s; position: relative; padding-left: 26pt; margin-bottom: 4pt; }
  .steps li::before { content: counter(s); position: absolute; left: 0; top: 0; width: 18pt; height: 18pt; border-radius: 50%; background: #2563eb; color: #fff; font-weight: 700; text-align: center; line-height: 18pt; font-size: 10pt; }
  .steps b { display: block; font-size: 11pt; }
  figure { margin: 6pt 0 8pt; break-inside: avoid; }
  figure img { width: 100%; border: 1px solid #d9dee7; border-radius: 5px; display: block; }
  figcaption { font-size: 9pt; color: #6b7280; margin-top: 3pt; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 9pt; }
  table { width: 100%; border-collapse: collapse; font-size: 9.8pt; margin: 2pt 0 4pt; }
  td { vertical-align: top; padding: 3.5pt 6pt; border-bottom: 1px solid #e3e6eb; }
  td:first-child { font-weight: 700; width: 30%; }
  .kbd { font-family: "DejaVu Sans Mono", monospace; background: #eef0f3; padding: 0 4pt; border-radius: 3px; font-size: 9pt; white-space: nowrap; }
  .muted { color: #6b7280; font-size: 9.5pt; margin: 0; }
  dl { margin: 0; } dt { font-weight: 700; font-size: 10.5pt; margin-top: 3pt; } dd { margin: 0; }
  .box { background: #f3f6fb; border-left: 4px solid #2563eb; padding: 7pt 10pt; margin: 8pt 0 0; border-radius: 4px; }
  .page { break-before: page; }
  </style></head><body>
  <header><img src="quick/logo.png" alt=""><div><h1>${t.h1}</h1><p class="sub">${t.sub}</p></div></header>
  <h2>${t.setup}</h2>
  <ol class="steps">${t.steps.map(([a, b]) => `<li><b>${a}</b>${b}</li>`).join('')}</ol>
  <figure><img src="wiz-2.png" alt="" style="max-height:62mm;width:auto;max-width:100%"><figcaption>${t.wiz}</figcaption></figure>
  <h2>${t.devices}</h2>
  <table>${t.dev.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>
  <p class="muted">${t.net}</p>
  <section class="page">
  <h2 style="margin-top:0">${t.daily}</h2>
  <figure><img src="quick/${l}-1-kitchen.jpg" alt="" style="max-height:84mm;width:auto;max-width:100%"><figcaption>${t.kitchen}</figcaption></figure>
  <dl>${t.work.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
  <div class="two" style="margin-top:8pt">
    <figure><img src="quick/${l}-2-bar.jpg" alt=""><figcaption>${t.bar}</figcaption></figure>
    <figure><img src="quick/${l}-3-pickup.jpg" alt=""><figcaption>${t.pickup}</figcaption></figure>
  </div>
  <p style="margin:0">${t.extra}</p>
  <div class="box">${t.help}</div>
  </section></body></html>`;
};

const langs = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(T);
const browser = await chromium.launch();
for (const l of langs) {
  const file = path.join(dir, `quick-${l}.html`);
  fs.writeFileSync(file, html(l));
  const page = await browser.newPage();
  await page.goto(`file://${file}`, { waitUntil: 'networkidle' });
  const out = path.join(dir, '..', `Paprika_KDS_quick_${l}.pdf`);
  await page.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<div></div>',
    footerTemplate: `<div style="width:100%;font-size:8pt;color:#6b7280;padding:0 15mm;display:flex;justify-content:space-between"><span>${T[l].foot}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>` });
  await page.close();
  fs.unlinkSync(file);
  const pub = path.join(dir, '..', '..', 'public', 'guide', `paprika-kds-quick-${l}.pdf`);
  fs.copyFileSync(out, pub);
  console.log('written', out);
}
await browser.close();
