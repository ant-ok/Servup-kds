// KDS inside the Poster register (Poster POS platform).
//
// Adds two buttons to the terminal:
//   • in the order window — "Готовность": how far along this order is, by station;
//   • in "Функции"        — "KDS": the station screen itself, for a bartender at the register.
// And when a check is closed, tells the KDS server at once, so the order shows
// up on the screens without waiting for Poster's webhook or the next poll.
//
// Uses only what Poster's own examples use: Poster.interface.showApplicationIconAt,
// Poster.interface.popup / closePopup, Poster.on(...), Poster.orders.getActive,
// Poster.settings. Rendered into #app-container like the official boilerplate.
(function () {
  'use strict';

  var BUILD_URL = '__KDS_URL__'; // replaced by pos-app/build.mjs
  var P = window.Poster;
  if (!P) return;

  // ---- storage: one connection per Poster account ------------------------
  var settings = P.settings || {};
  var key = 'kds_pos:' + (settings.accountUrl || 'default');
  var memory = {};
  function load() {
    try { return JSON.parse(window.localStorage.getItem(key)) || {}; } catch (e) { return memory[key] || {}; }
  }
  function save(v) {
    memory[key] = v;
    try { window.localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* in-memory only */ }
  }
  var conn = load(); // { url, token, name }

  // ---- language: Poster tells us the terminal's language (settings.lang) ----
  var LANGS = {
    ru: { ready: 'готово', taken: 'готовят', waiting: 'ждёт', connectTitle: 'Подключение к KDS', connectHint: 'В админке KDS откройте «Экраны и кассы» → «+ Касса Poster» и введите код:', kdsAddr: 'Адрес KDS', connect: 'Подключить',
      badUrl: 'Укажите адрес KDS, например https://kds.example.com или http://192.168.1.10', notYet: 'Заказ ещё не на кухне', notYetHint: 'KDS пока не видит этот чек. Обычно он появляется через несколько секунд после пробития (или после «Отправить в цех», если так настроено).',
      served: 'Отдано', allReady: 'Всё готово — можно забирать', readyOf: 'Готово {a} из {b}', dueAt: 'К {t}', rushOff: '★ Срочный — снять', rush: 'Срочно', fireCourse: 'Подавать {n}-ю подачу ({total})', cooking: 'готовят {n}', waitN: 'ждут {n}',
      heldCourse: 'ждёт {n}-й подачи', guest: 'гость {n}', rushTag: 'СРОЧНО', table: 'Стол {t}', check: 'Чек {n}', sinceOrder: '{t} с момента заказа', autoRefresh: 'Обновляется автоматически', register: 'касса', loading: 'Загрузка…',
      readiness: 'Готовность заказа', noLink: 'Нет связи с KDS', noOrder: 'Заказ не выбран', noOrderHint: 'Откройте заказ и нажмите «Готовность» ещё раз.', screensBtn: 'Экраны и что на них слать', unpairBtn: 'Отключить эту кассу от KDS',
      expo: 'Раздача: видит каждый заказ целиком.', noWorkshops: 'Цеха Poster ещё не загрузились', online: 'в сети', offline: 'нет связи', justNow: 'Отвечал только что', lastSeen: 'Последняя связь {t}', never: 'Ещё ни разу не подключался',
      ping: 'Проверить связь', testCard: 'Пробная карточка', screens: 'Экраны', backStation: '← Экран станции', screensHint: 'Каждый планшет показывает цеха, которые у него включены. Цех идёт на один планшет: включите его у другого — у первого он выключится. Два планшета с одинаковыми цехами показывают одно и то же.',
      noScreens: 'Экранов ещё нет. Подключите планшет кодом из админки.', saving: 'Сохраняю…', saved: 'Сохранено, планшет перерисуется сам', pinging: 'Спрашиваю планшет… до 5 секунд', pingOk: '✓ Планшет ответил: связь есть', pingFail: '✗ Планшет не отвечает. Проверьте Wi-Fi и что приложение открыто',
      sendingTest: 'Отправляю пробную карточку…', testDone: '✓ Карточка дошла и отмечена готовой', testTimeout: 'Карточку не отметили за 3 минуты. Она останется на экране, отметьте её позже', testWait: 'Карточка «ТЕСТ» на экране: отметьте её готовым ({s} с)',
      screensTitle: 'Экраны KDS', unpairAsk: 'Отключить эту кассу от KDS?', iconOrder: 'Готовность', iconFunctions: 'KDS', orderN: 'Заказ {n}', isReady: '{what} готов', kitchenTitle: 'Кухня: {what}', kDelay: 'будет позже на {n} мин', kOut: 'закончилось: {p}', kAsk: 'кухня просит уточнить у гостя', staleTitle: '{what} ждёт выдачи', staleMsg: 'Готово уже {n} мин, заберите', stopHead: 'Закончилось сегодня', stopClear: 'вернуть', stopNone: 'Всё в наличии', allReadyMsg: 'Все позиции готовы, можно забирать', locale: 'ru-RU' },
    ro: { ready: 'gata', taken: 'se pregătește', waiting: 'așteaptă', connectTitle: 'Conectare la KDS', connectHint: 'În panoul KDS deschideți «Ecrane și case» → «+ Casă Poster» și introduceți codul:', kdsAddr: 'Adresa KDS', connect: 'Conectează',
      badUrl: 'Indicați adresa KDS, de ex. https://kds.example.com sau http://192.168.1.10', notYet: 'Comanda nu e încă în bucătărie', notYetHint: 'KDS nu vede încă acest bon. De obicei apare la câteva secunde după deschidere (sau după «Trimite în secție», dacă e configurat așa).',
      served: 'Servit', allReady: 'Totul e gata — se poate ridica', readyOf: 'Gata {a} din {b}', dueAt: 'La {t}', rushOff: '★ Urgent — anulează', rush: 'Urgent', fireCourse: 'Servește felul {n} ({total})', cooking: 'se pregătesc {n}', waitN: 'așteaptă {n}',
      heldCourse: 'așteaptă felul {n}', guest: 'oaspete {n}', rushTag: 'URGENT', table: 'Masa {t}', check: 'Bon {n}', sinceOrder: '{t} de la comandă', autoRefresh: 'Se actualizează automat', register: 'casa', loading: 'Se încarcă…',
      readiness: 'Starea comenzii', noLink: 'Fără conexiune cu KDS', noOrder: 'Nicio comandă selectată', noOrderHint: 'Deschideți comanda și apăsați din nou «Stare».', screensBtn: 'Ecrane și ce se trimite pe ele', unpairBtn: 'Deconectează această casă de la KDS',
      expo: 'Servire: vede fiecare comandă în întregime.', noWorkshops: 'Secțiile Poster nu s-au încărcat încă', online: 'online', offline: 'fără conexiune', justNow: 'A răspuns chiar acum', lastSeen: 'Ultima conexiune {t}', never: 'Nu s-a conectat niciodată',
      ping: 'Verifică conexiunea', testCard: 'Card de probă', screens: 'Ecrane', backStation: '← Ecranul stației', screensHint: 'Fiecare tabletă arată secțiile care sunt pornite pe ea. O secție merge pe o singură tabletă: porniți-o pe alta și pe prima se va opri. Două tablete cu aceleași secții arată același lucru.',
      noScreens: 'Nu există încă ecrane. Conectați o tabletă cu codul din panoul de administrare.', saving: 'Se salvează…', saved: 'Salvat, tableta se va redesena singură', pinging: 'Întreb tableta… până la 5 secunde', pingOk: '✓ Tableta a răspuns: conexiunea există', pingFail: '✗ Tableta nu răspunde. Verificați Wi-Fi și că aplicația e deschisă',
      sendingTest: 'Trimit cardul de probă…', testDone: '✓ Cardul a ajuns și a fost marcat gata', testTimeout: 'Cardul nu a fost marcat în 3 minute. Rămâne pe ecran, marcați-l mai târziu', testWait: 'Cardul «TEST» e pe ecran: marcați-l gata ({s} s)',
      screensTitle: 'Ecrane KDS', unpairAsk: 'Deconectez această casă de la KDS?', iconOrder: 'Stare', iconFunctions: 'KDS', orderN: 'Comanda {n}', isReady: '{what} e gata', kitchenTitle: 'Bucătăria: {what}', kDelay: 'întârzie {n} min', kOut: 's-a terminat: {p}', kAsk: 'bucătăria cere să întrebați oaspetele', staleTitle: '{what} așteaptă servirea', staleMsg: 'Gata de {n} min, ridicați', stopHead: 'S-a terminat azi', stopClear: 'readu', stopNone: 'Totul e disponibil', allReadyMsg: 'Toate pozițiile sunt gata, se poate ridica', locale: 'ro-RO' },
    et: { ready: 'valmis', taken: 'valmistamisel', waiting: 'ootab', connectTitle: 'Ühendamine KDS-iga', connectHint: 'Avage KDS-i halduses «Ekraanid ja kassad» → «+ Poster kassa» ja sisestage kood:', kdsAddr: 'KDS-i aadress', connect: 'Ühenda',
      badUrl: 'Sisestage KDS-i aadress, nt https://kds.example.com või http://192.168.1.10', notYet: 'Tellimus pole veel köögis', notYetHint: 'KDS ei näe seda tšekki veel. Tavaliselt ilmub see mõne sekundi jooksul pärast löömist (või pärast «Saada tsehhi», kui nii on seadistatud).',
      served: 'Väljastatud', allReady: 'Kõik valmis — võib ära viia', readyOf: 'Valmis {a}/{b}', dueAt: 'Kell {t}', rushOff: '★ Kiire — eemalda', rush: 'Kiire', fireCourse: 'Serveeri {n}. käik ({total})', cooking: 'valmistamisel {n}', waitN: 'ootab {n}',
      heldCourse: 'ootab {n}. käiku', guest: 'külaline {n}', rushTag: 'KIIRE', table: 'Laud {t}', check: 'Tšekk {n}', sinceOrder: '{t} tellimusest', autoRefresh: 'Uueneb automaatselt', register: 'kassa', loading: 'Laadin…',
      readiness: 'Tellimuse seis', noLink: 'Ühendus KDS-iga puudub', noOrder: 'Tellimus pole valitud', noOrderHint: 'Avage tellimus ja vajutage uuesti «Seis».', screensBtn: 'Ekraanid ja mis neile läheb', unpairBtn: 'Ühenda see kassa KDS-ist lahti',
      expo: 'Väljastus: näeb iga tellimust tervikuna.', noWorkshops: 'Posteri tsehhid pole veel laaditud', online: 'võrgus', offline: 'ühendus puudub', justNow: 'Vastas just praegu', lastSeen: 'Viimati ühenduses {t}', never: 'Pole kordagi ühendunud',
      ping: 'Kontrolli ühendust', testCard: 'Proovikaart', screens: 'Ekraanid', backStation: '← Jaama ekraan', screensHint: 'Iga tahvel näitab tsehhe, mis on sellel sisse lülitatud. Tsehh läheb ühele tahvlile: lülitage see teisel sisse ja esimesel lülitub see välja. Kaks samade tsehhidega tahvlit näitavad sama.',
      noScreens: 'Ekraane veel pole. Ühendage tahvel halduse koodiga.', saving: 'Salvestan…', saved: 'Salvestatud, tahvel joonistab end ise ümber', pinging: 'Küsin tahvlilt… kuni 5 sekundit', pingOk: '✓ Tahvel vastas: ühendus on olemas', pingFail: '✗ Tahvel ei vasta. Kontrollige WiFi-t ja et rakendus oleks avatud',
      sendingTest: 'Saadan proovikaardi…', testDone: '✓ Kaart jõudis kohale ja märgiti valmis', testTimeout: 'Kaarti ei märgitud 3 minuti jooksul. See jääb ekraanile, märkige see hiljem', testWait: 'Kaart «TEST» on ekraanil: märkige see valmis ({s} s)',
      screensTitle: 'KDS-i ekraanid', unpairAsk: 'Ühendan selle kassa KDS-ist lahti?', iconOrder: 'Seis', iconFunctions: 'KDS', orderN: 'Tellimus {n}', isReady: '{what} on valmis', kitchenTitle: 'Köök: {what}', kDelay: 'hilineb {n} min', kOut: 'otsas: {p}', kAsk: 'köök palub külaliselt üle küsida', staleTitle: '{what} ootab väljastamist', staleMsg: 'Valmis juba {n} min, viige ära', stopHead: 'Täna otsas', stopClear: 'tagasi müüki', stopNone: 'Kõik on saadaval', allReadyMsg: 'Kõik read on valmis, võib ära viia', locale: 'et-EE' },
    en: { ready: 'ready', taken: 'cooking', waiting: 'waiting', connectTitle: 'Connect to KDS', connectHint: 'In the KDS admin open «Screens and registers» → «+ Poster register» and enter the code:', kdsAddr: 'KDS address', connect: 'Connect',
      badUrl: 'Enter the KDS address, e.g. https://kds.example.com or http://192.168.1.10', notYet: 'Order not in the kitchen yet', notYetHint: 'KDS does not see this check yet. It usually appears a few seconds after ringing up (or after «Send to kitchen», if set up that way).',
      served: 'Served', allReady: 'All ready — can be picked up', readyOf: 'Ready {a} of {b}', dueAt: 'Due {t}', rushOff: '★ Rush — remove', rush: 'Rush', fireCourse: 'Fire course {n} ({total})', cooking: 'cooking {n}', waitN: 'waiting {n}',
      heldCourse: 'waiting for course {n}', guest: 'guest {n}', rushTag: 'RUSH', table: 'Table {t}', check: 'Check {n}', sinceOrder: '{t} since the order', autoRefresh: 'Updates automatically', register: 'register', loading: 'Loading…',
      readiness: 'Order status', noLink: 'No connection to KDS', noOrder: 'No order selected', noOrderHint: 'Open an order and press «Status» again.', screensBtn: 'Screens and what goes to them', unpairBtn: 'Disconnect this register from KDS',
      expo: 'Pass: sees every order in full.', noWorkshops: 'Poster workshops not loaded yet', online: 'online', offline: 'offline', justNow: 'Answered just now', lastSeen: 'Last seen {t}', never: 'Never connected',
      ping: 'Check link', testCard: 'Test card', screens: 'Screens', backStation: '← Station screen', screensHint: 'Each tablet shows the workshops enabled on it. A workshop goes to one tablet: enable it on another and the first one drops it. Two tablets with the same workshops show the same thing.',
      noScreens: 'No screens yet. Pair a tablet with a code from the admin panel.', saving: 'Saving…', saved: 'Saved, the tablet redraws itself', pinging: 'Asking the tablet… up to 5 seconds', pingOk: '✓ Tablet answered: link is fine', pingFail: '✗ Tablet does not answer. Check Wi-Fi and that the app is open',
      sendingTest: 'Sending a test card…', testDone: '✓ Card arrived and was marked ready', testTimeout: 'Card not marked within 3 minutes. It stays on the screen, mark it later', testWait: 'Card «TEST» is on the screen: mark it ready ({s} s)',
      screensTitle: 'KDS screens', unpairAsk: 'Disconnect this register from KDS?', iconOrder: 'Status', iconFunctions: 'KDS', orderN: 'Order {n}', isReady: '{what} ready', kitchenTitle: 'Kitchen: {what}', kDelay: '{n} min late', kOut: 'out of: {p}', kAsk: 'the kitchen asks you to check with the guest', staleTitle: '{what} is waiting on the pass', staleMsg: 'Ready for {n} min, please collect', stopHead: 'Out today', stopClear: 'put back', stopNone: 'Everything available', allReadyMsg: 'All items are ready, can be picked up', locale: 'en-GB' }
  };
  // Estonian also arrives as 'ee' (the country code). A language we don't have falls back to
  // English, not Russian: an Estonian or Latvian register must not speak Russian.
  var lang = String(settings.lang || settings.language || (window.navigator && window.navigator.language) || '').toLowerCase().slice(0, 2);
  if (lang === 'ee') lang = 'et';
  if (lang === 'ua') lang = 'ru';
  var L = LANGS[lang] || LANGS.en;
  function t(key, vars) {
    var str = L[key] || LANGS.en[key] || key;
    return str.replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] !== undefined ? vars[k] : m; });
  }
  var kdsUrl = function () { return (conn.url || (BUILD_URL.indexOf('__') === 0 ? '' : BUILD_URL)).replace(/\/+$/, ''); };

  // ---- HTTP to the KDS server (device token, no cookies) ------------------
  function request(method, path, body) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 8000) : null;
    return fetch(kdsUrl() + path, {
      method: method,
      headers: { 'content-type': 'application/json', 'x-device-token': conn.token || '' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl ? ctrl.signal : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || ('HTTP ' + res.status));
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return data;
      });
    }).then(function (data) { if (timer) clearTimeout(timer); return data; }, function (err) { if (timer) clearTimeout(timer); throw err; });
  }
  // Errors of this app go to the KDS error journal. Lost network and HTTP answers
  // are not bugs and stay quiet; the same message is sent once, twenty at most.
  var reported = {}; var reportedN = 0;
  function report(err, where) {
    try {
      var msg = String((err && err.message) || err || '').slice(0, 500);
      if (!msg || reported[msg] || reportedN >= 20 || !kdsUrl()) return;
      if (err && (err.status || err.name === 'AbortError' || /Failed to fetch|NetworkError|Load failed|aborted/i.test(msg))) return;
      reported[msg] = true; reportedN++;
      fetch(kdsUrl() + '/api/client-errors', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-token': conn.token || '' },
        body: JSON.stringify({ source: 'pos', message: msg, stack: err && err.stack ? String(err.stack).slice(0, 3000) : null, where: where || null,
          page: 'Poster ' + ((P.settings && P.settings.accountUrl) || '') + ' / касса ' + ((P.settings && P.settings.spotTabletId) || '') }) })['catch'](function () {});
    } catch (e) { /* the reporter must not throw */ }
  }
  window.__kdsPosReport = report;
  function guard(fn, where) { return function () { try { return fn.apply(this, arguments); } catch (e) { report(e, where); } }; }
  var quiet = function (where) { return function (err) { report(err, where); }; };
  // ES5 webviews: no Object.assign.
  function extend(target, src) { for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k]; return target; }

  // ---- rendering ---------------------------------------------------------------
  var css = [
    '.kdsp{font:15px/1.35 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;color:#1b1f24;padding:4px 2px}',
    '.kdsp h2{font-size:20px;margin:0 0 4px}.kdsp .muted{color:#6b7380;font-size:13px}',
    '.kdsp .st{margin:10px 0;padding:10px 12px;border:1px solid #e3e6eb;border-radius:10px}',
    '.kdsp .row{display:flex;justify-content:space-between;align-items:center;gap:8px}',
    '.kdsp .bar{height:8px;background:#eef0f3;border-radius:6px;overflow:hidden;margin-top:6px}',
    '.kdsp .bar i{display:block;height:100%;background:#16a34a}',
    '.kdsp .big{font-size:28px;font-weight:700}.kdsp .ok{color:#16a34a}.kdsp .wait{color:#b45309}',
    '.kdsp ul{list-style:none;margin:8px 0 0;padding:0}.kdsp li{padding:4px 0;border-top:1px solid #f1f2f4;display:flex;justify-content:space-between;gap:8px}',
    '.kdsp li small{color:#6b7380}.kdsp .s-ready{color:#16a34a}.kdsp .s-taken{color:#7c3aed}.kdsp .s-new{color:#b45309}',
    '.kdsp input{font:inherit;font-size:28px;letter-spacing:8px;text-align:center;width:100%;padding:8px;border:1px solid #d6dae0;border-radius:8px;box-sizing:border-box}',
    '.kdsp input.url{font-size:14px;letter-spacing:0;text-align:left}',
    '.kdsp button{font:inherit;padding:10px 14px;border:0;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer}',
    '.kdsp button.link{background:none;color:#6b7380;padding:4px}.kdsp .err{color:#dc2626;min-height:18px}',
    '.kdsp iframe{width:100%;border:0;border-radius:8px;background:#111418}',
    '.kdsp .scr{margin:10px 0;padding:10px 12px;border:1px solid #e3e6eb;border-radius:10px}',
    '.kdsp .scr .row b{font-size:17px}.kdsp .pill{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;background:#eef0f3;color:#6b7380}',
    '.kdsp .pill.on{background:#dcfce7;color:#16a34a}.kdsp .pill.off{background:#fee2e2;color:#dc2626}',
    '.kdsp .sw{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
    '.kdsp .sw label{display:flex;align-items:center;gap:6px;padding:8px 12px;border:1px solid #d6dae0;border-radius:999px;cursor:pointer;font-size:15px}',
    '.kdsp .sw label.on{background:#2563eb;color:#fff;border-color:#2563eb}.kdsp .sw input{display:none}',
    '.kdsp .acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.kdsp button.light{background:#e8eefc;color:#2563eb;padding:8px 12px}',
    '.kdsp .res{font-size:13px;min-height:18px;margin-top:6px}',
    '.kdsp button.rushon{background:#dc2626}.kdsp button.fire{background:#b45309}.kdsp .rushtag{color:#dc2626;font-size:14px;letter-spacing:.08em}',
    '.kdsp .stop{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:14px;line-height:1.7}',
    '.kdsp .stop .chip{display:inline-block;background:#fff;border:1px solid #fecaca;border-radius:999px;padding:1px 8px;margin:2px 4px 2px 0}.kdsp .stop button.link{display:inline;width:auto;padding:0 2px;margin:0;color:#2563eb;font-size:13px}',
  ].join('');

  function root() {
    var el = document.getElementById('app-container');
    if (!el) {
      el = document.createElement('div');
      el.id = 'app-container';
      document.body.appendChild(el);
    }
    if (!document.getElementById('kdsp-style')) {
      var st = document.createElement('style');
      st.id = 'kdsp-style';
      st.textContent = css;
      document.head.appendChild(st);
    }
    return el;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
  }
  function mmss(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2);
  }
  var STATUS = { ready: t('ready'), taken: t('taken'), new: t('waiting') };

  // ---- state of the open window ---------------------------------------------------
  var timer = null;
  var gen = 0; // bumps on every open/close so a late promise never starts a stale poll
  function stop() { gen++; if (timer) { clearInterval(timer); timer = null; } }
  P.on('afterPopupClosed', guard(stop, 'afterPopupClosed'));

  // Poster resizes the frame of an open popup but not the area our app draws in: the
  // board opened right after the 420x420 pairing window stayed a small box in a big
  // frame (estoniademo, 7 Dec). A popup that has to grow is closed and opened anew.
  var shownPopup = null;
  P.on('afterPopupClosed', function () { shownPopup = null; });
  function openPopup(opts, then) {
    var grow = shownPopup && (opts.width > shownPopup.width + 20 || opts.height > shownPopup.height + 20);
    var show = function () { shownPopup = opts; P.interface.popup(opts); if (then) then(); };
    if (grow && P.interface.closePopup) {
      try { P.interface.closePopup(); } catch (e) { /* older register */ }
      shownPopup = null;
      setTimeout(show, 80);
      return;
    }
    show();
  }

  // ---- pairing -------------------------------------------------------------------------
  function showPairing(then) {
    stop();
    var el = root();
    el.innerHTML = '<form class="kdsp" id="kdsp-pair">'
      + '<h2>' + t('connectTitle') + '</h2>'
      + '<p class="muted">' + t('connectHint') + '</p>'
      + '<input id="kdsp-code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code">'
      + '<p class="muted">' + t('kdsAddr') + '</p><input class="url" id="kdsp-url" value="' + esc(kdsUrl()) + '" placeholder="https://kds.example.com">'
      + '<p class="err" id="kdsp-err"></p><button type="submit">' + t('connect') + '</button></form>';
    openPopup({ width: 420, height: 420, title: 'KDS' });
    document.getElementById('kdsp-pair').onsubmit = function (e) {
      e.preventDefault();
      var url = document.getElementById('kdsp-url').value.trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s/]+/.test(url)) {
        document.getElementById('kdsp-err').textContent = t('badUrl');
        return;
      }
      conn = { url: url, token: '' };
      request('POST', '/api/pair', { code: document.getElementById('kdsp-code').value, tablet: settings.spotTabletId, spot: settings.spotId })
        .then(function (data) {
          conn = { url: url, token: data.token, name: data.device && data.device.name };
          save(conn);
          then();
        })
        .catch(function (err) { document.getElementById('kdsp-err').textContent = err.message; });
    };
  }

  function handleAuthError(err, retry) {
    if (err.status === 401 && err.code === 'device') {
      conn = { url: conn.url };
      save(conn);
      showPairing(retry);
      return true;
    }
    return false;
  }

  // ---- order readiness ------------------------------------------------------------------
  function orderHints(order) {
    order = order || {};
    var ids = [order.serverId, order.transactionId, order.transaction_id, order.id].filter(function (x) { return x != null && x !== ''; });
    var table = order.tableName || (order.table && order.table.name) || order.table_name || null;
    return { ids: ids, table: table };
  }

  function renderStatus(data, order) {
    var el = root();
    if (!data.found) {
      el.innerHTML = '<div class="kdsp"><h2>' + t('notYet') + '</h2>'
        + '<p class="muted">' + t('notYetHint') + '</p></div>';
      return;
    }
    var head = data.served ? '<span class="big ok">' + t('served') + (data.servedBy ? ': ' + esc(data.servedBy) : '') + '</span>'
      : data.allReady ? '<span class="big ok">' + t('allReady') + '</span>'
        : '<span class="big wait">' + t('readyOf', { a: data.ready, b: data.total }) + '</span>';
    var check = data.check || {};
    var due = check.dueAt ? '<div class="muted">' + t('dueAt', { t: new Date(check.dueAt).toLocaleTimeString(L.locale, { hour: '2-digit', minute: '2-digit' }) }) + '</div>' : '';
    var rushBtn = '<button class="' + (check.rush ? 'rushon' : 'light') + '" id="kdsp-rush">' + (check.rush ? t('rushOff') : t('rush')) + '</button>';
    var courses = (data.courses || []).filter(function (c) { return !c.fired; }).map(function (c) {
      return '<button class="fire" data-fire="' + c.course + '">' + t('fireCourse', { n: c.course, total: c.total }) + '</button>';
    }).join(' ');
    var stations = data.stations.map(function (s) {
      var pct = s.total ? Math.round((s.ready / s.total) * 100) : 0;
      return '<div class="st"><div class="row"><b>' + esc(s.name) + '</b><span>' + s.ready + '/' + s.total
        + (s.taken ? ' · ' + t('cooking', { n: s.taken }) : '') + (s.waiting ? ' · ' + t('waitN', { n: s.waiting }) : '') + '</span></div>'
        + '<div class="bar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');
    var units = data.units.map(function (u) {
      var who = u.status === 'ready' ? u.readyBy : u.status === 'taken' ? u.takenBy : '';
      var st = u.held ? t('heldCourse', { n: u.course }) : STATUS[u.status];
      return '<li><span>' + esc(u.name) + (u.modifiers ? ' <small>' + esc(u.modifiers) + '</small>' : '') + (u.guest ? ' <small>' + t('guest', { n: u.guest }) + '</small>' : '') + '</span>'
        + '<span class="' + (u.held ? 'muted' : 's-' + u.status) + '">' + st + (who ? ' · ' + esc(who) : '') + '</span></li>';
    }).join('');
    el.innerHTML = '<div class="kdsp"><div id="kdsp-stop"></div>'
      + '<div class="row"><h2>' + (check.rush ? '<span class="rushtag">' + t('rushTag') + '</span> ' : '') + (check.table ? t('table', { t: esc(check.table) }) : t('check', { n: esc(check.id) })) + '</h2>'
      + '<span class="muted">' + t('sinceOrder', { t: mmss(data.waitingSec) }) + '</span></div>'
      + due + head + stations + '<ul>' + units + '</ul>'
      + '<div class="acts">' + rushBtn + ' ' + courses + '</div>'
      + '<p class="muted">' + t('autoRefresh') + '</p></div>';
    renderStopBanner();
    var hints = orderHints(order);
    var body = { ids: hints.ids, table: hints.table, tablet: settings.spotTabletId };
    var rb = document.getElementById('kdsp-rush');
    if (rb) rb.onclick = function () {
      rb.disabled = true;
      activeUser().then(function (u) {
        return request('POST', '/api/pos/rush', extend({ rush: !check.rush, by: u ? u.name : t('register') }, body));
      }).catch(function (err) { rb.disabled = false; alert(err.message); });
    };
    var fires = el.querySelectorAll('[data-fire]');
    for (var i = 0; i < fires.length; i++) {
      fires[i].onclick = function (e) {
        e.target.disabled = true;
        request('POST', '/api/pos/fire', extend({ course: Number(e.target.getAttribute('data-fire')) }, body))
          .catch(function (err) { e.target.disabled = false; alert(err.message); });
      };
    }
  }

  function showOrderStatus() {
    stop();
    root().innerHTML = '<div class="kdsp"><p class="muted">' + t('loading') + '</p></div>';
    openPopup({ width: 460, height: 560, title: t('readiness') });
    var myGen = gen;
    P.orders.getActive().then(function (res) {
      if (myGen !== gen) return; // the window was closed before Poster answered
      var order = res && res.order;
      var hints = orderHints(order);
      // Nudge the server: re-read this check from Poster right now.
      if (hints.ids.length) request('POST', '/api/pos/event', { type: 'opened', ids: hints.ids }).catch(quiet('push opened'));
      var refresh = function () {
        var q = '?ids=' + encodeURIComponent(hints.ids.join(',')) + (hints.table ? '&table=' + encodeURIComponent(hints.table) : '')
          + (settings.spotTabletId != null ? '&tablet=' + encodeURIComponent(settings.spotTabletId) : '');
        return request('GET', '/api/pos/order-status' + q)
          .then(function (data) { renderStatus(data, order); })
          .catch(function (err) {
            if (handleAuthError(err, showOrderStatus)) return;
            root().innerHTML = '<div class="kdsp"><h2>' + t('noLink') + '</h2><p class="muted">' + esc(err.message) + '</p></div>';
          });
      };
      refresh();
      timer = setInterval(refresh, 3000);
    }).catch(function (err) {
      root().innerHTML = '<div class="kdsp"><h2>' + t('noOrder') + '</h2><p class="muted">' + t('noOrderHint')
        + (err && err.message ? ' (' + esc(err.message) + ')' : '') + '</p></div>';
    });
  }

  // ---- the station screen inside the register ---------------------------------------------
  // The popup takes almost the whole register screen: the board needs width.
  function popupSize() {
    var sw = (window.screen && window.screen.availWidth) || 1280;
    var sh = (window.screen && window.screen.availHeight) || 800;
    return { width: Math.max(700, Math.min(1500, sw - 60)), height: Math.max(480, Math.min(950, sh - 120)) };
  }
  function activeUser() {
    try {
      return Promise.resolve(P.users && P.users.getActiveUser ? P.users.getActiveUser() : null)
        .then(function (u) { return u && u.id ? { id: u.id, name: u.name || '' } : null; })
        .catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function showBoard() {
    stop();
    var size = popupSize();
    root().innerHTML = '<div class="kdsp"><p class="muted">' + t('loading') + '</p></div>';
    openPopup({ width: size.width, height: size.height, title: 'KDS' }, function () { activeUser().then(function (user) {
      var src = kdsUrl() + '/kds/?embed=1#pair=' + encodeURIComponent(conn.token)
        + (user ? '&uid=' + encodeURIComponent(user.id) + '&uname=' + encodeURIComponent(user.name) : '');
      root().innerHTML = '<div class="kdsp"><iframe id="kdsp-frame" style="height:' + (size.height - 70) + 'px" allow="autoplay"'
        + ' src="' + esc(src) + '"></iframe>'
        + '<div class="row"><span class="muted">' + esc(conn.name || '') + (user ? ' \u00b7 ' + esc(user.name) : '') + '</span>'
        + '<span><button class="link" id="kdsp-screens">' + t('screensBtn') + '</button>'
        + '<button class="link" id="kdsp-unpair">' + t('unpairBtn') + '</button></span></div></div>';
      wireUnpair();
      document.getElementById('kdsp-screens').onclick = showScreens;
    }); });
  }

  // ---- screens of this venue: switches per workshop, a link check, a test card -------------
  // The register thinks in tablets: for each one, which Poster workshops it shows.
  var scrState = { screens: [], busy: {} };
  function renderScreens() {
    var el = root();
    var list = scrState.screens.map(function (d) {
      var sw = d.expo ? '<p class="muted">' + t('expo') + '</p>'
        : '<div class="sw">' + d.workshops.map(function (w) {
          return '<label class="' + (w.on ? 'on' : '') + '"><input type="checkbox" data-dev="' + d.id + '" data-ws="' + w.id + '"' + (w.on ? ' checked' : '') + '>' + esc(w.name) + '</label>';
        }).join('') + (d.workshops.length ? '' : '<span class="muted">' + t('noWorkshops') + '</span>') + '</div>';
      return '<div class="scr" data-scr="' + d.id + '"><div class="row"><b>' + esc(d.name) + '</b>'
        + '<span class="pill ' + (d.online ? 'on' : 'off') + '">' + (d.online ? t('online') : t('offline')) + '</span></div>'
        + '<div class="muted">' + (d.online ? t('justNow') : d.last_seen_at ? t('lastSeen', { t: new Date(d.last_seen_at).toLocaleString(L.locale, { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) }) : t('never')) + '</div>'
        + sw
        + '<div class="acts"><button class="light" data-ping="' + d.id + '">' + t('ping') + '</button><button class="light" data-test="' + d.id + '">' + t('testCard') + '</button></div>'
        + '<div class="res" id="kdsp-res-' + d.id + '"></div></div>';
    }).join('');
    el.innerHTML = '<div class="kdsp"><div id="kdsp-stop"></div><div class="row"><h2>' + t('screens') + '</h2><button class="link" id="kdsp-back">' + t('backStation') + '</button></div>'
      + '<p class="muted">' + t('screensHint') + '</p>'
      + (list || '<p class="muted">' + t('noScreens') + '</p>') + '</div>';
    document.getElementById('kdsp-back').onclick = showBoard;
    renderStopBanner();
    var inputs = el.querySelectorAll('input[data-dev]');
    for (var i = 0; i < inputs.length; i++) {
      inputs[i].onchange = function (e) {
        var dev = e.target.getAttribute('data-dev');
        var box = el.querySelector('.scr[data-scr="' + dev + '"]');
        var ids = [];
        var all = box.querySelectorAll('input[data-dev]');
        for (var k = 0; k < all.length; k++) if (all[k].checked) ids.push(Number(all[k].getAttribute('data-ws')));
        setRes(dev, t('saving'), '');
        request('PUT', '/api/pos/screens/' + dev + '/workshops', { workshop_ids: ids })
          .then(function (data) { scrState.screens = data.screens; renderScreens(); setRes(dev, t('saved'), 'ok'); })
          .catch(function (err) { if (!handleAuthError(err, showScreens)) setRes(dev, err.message, 'err'); });
      };
    }
    var pings = el.querySelectorAll('[data-ping]');
    for (var j = 0; j < pings.length; j++) {
      pings[j].onclick = function (e) {
        var dev = e.target.getAttribute('data-ping');
        setRes(dev, t('pinging'), '');
        request('POST', '/api/pos/screens/' + dev + '/ping', {})
          .then(function (r) { setRes(dev, r.answered ? t('pingOk') : t('pingFail'), r.answered ? 'ok' : 'err'); return loadScreens(); })
          .catch(function (err) { if (!handleAuthError(err, showScreens)) setRes(dev, err.message, 'err'); });
      };
    }
    var tests = el.querySelectorAll('[data-test]');
    for (var m = 0; m < tests.length; m++) {
      tests[m].onclick = function (e) {
        var dev = e.target.getAttribute('data-test');
        setRes(dev, t('sendingTest'), '');
        request('POST', '/api/pos/screens/' + dev + '/test', {})
          .then(function (r) { watchTest(dev, r.id, 0); })
          .catch(function (err) { if (!handleAuthError(err, showScreens)) setRes(dev, err.message, 'err'); });
      };
    }
  }
  function setRes(dev, text, cls) {
    var r = document.getElementById('kdsp-res-' + dev);
    if (r) { r.textContent = text; r.className = 'res ' + (cls === 'ok' ? 'ok' : cls === 'err' ? 'err' : 'muted'); }
  }
  function watchTest(dev, id, n) {
    request('GET', '/api/pos/test-order/' + id).then(function (r) {
      if (r.done) { setRes(dev, t('testDone'), 'ok'); return request('POST', '/api/pos/test-order/' + id + '/finish', {}); }
      if (n > 60) { setRes(dev, t('testTimeout'), 'err'); return; }
      setRes(dev, t('testWait', { s: n * 3 }), '');
      setTimeout(function () { watchTest(dev, id, n + 1); }, 3000);
    }).catch(function (err) { setRes(dev, err.message, 'err'); });
  }
  function loadScreens() {
    return request('GET', '/api/pos/screens').then(function (data) {
      // keep result lines while re-rendering
      var keep = {};
      scrState.screens.forEach(function (d) { var r = document.getElementById('kdsp-res-' + d.id); if (r) keep[d.id] = [r.textContent, r.className]; });
      scrState.screens = data.screens;
      renderScreens();
      Object.keys(keep).forEach(function (id) { var r = document.getElementById('kdsp-res-' + id); if (r) { r.textContent = keep[id][0]; r.className = keep[id][1]; } });
    });
  }
  function showScreens() {
    stop();
    root().innerHTML = '<div class="kdsp"><p class="muted">' + t('loading') + '</p></div>';
    openPopup({ width: 560, height: 700, title: t('screensTitle') });
    loadScreens().catch(function (err) {
      if (handleAuthError(err, showScreens)) return;
      root().innerHTML = '<div class="kdsp"><h2>' + t('noLink') + '</h2><p class="muted">' + esc(err.message) + '</p></div>';
    });
    timer = setInterval(function () { loadScreens().catch(function (err) { handleAuthError(err, showScreens); }); }, 15000);
  }
  function wireUnpair() {
    document.getElementById('kdsp-unpair').onclick = function () {
      if (!window.confirm(t('unpairAsk'))) return;
      conn = { url: conn.url };
      save(conn);
      P.interface.closePopup();
    };
  }

  // ---- wiring ---------------------------------------------------------------------------------
  P.interface.showApplicationIconAt({ order: t('iconOrder'), functions: t('iconFunctions') });

  P.on('applicationIconClicked', guard(function (data) {
    var place = data && data.place;
    var open = place === 'order' ? showOrderStatus : showBoard;
    if (!conn.token || !kdsUrl()) return showPairing(open);
    open();
  }, 'applicationIconClicked'));

  // "Table 5 is ready": every portion of an order marked ready on the screens
  // becomes a Poster notification on this register, addressed to the waiter.
  // The cursor always reaches a minute back: a portion marked ready in a transaction
  // that commits just after our query still has an earlier time, and would be skipped
  // for good with an exact cursor. Repeats are dropped by key below.
  var OVERLAP_MS = 60000;
  var readySince = new Date(Date.now() - OVERLAP_MS).toISOString();
  // ticket + the time it became ready: an order taken back and finished again is a new notice
  var notified = {};
  var notifiedMsg = {};
  var staleAt = {};
  var stopList = [];
  var whatOf = function (ev) { return ev.table_name ? t('table', { t: ev.table_name }) : t('orderN', { n: String(ev.transaction_id).slice(-3) }); };
  function show(opts, ev) {
    if (ev && ev.waiter_poster_id) opts.waiter = ev.waiter_poster_id;
    try { P.interface.showNotification(opts); } catch (e) { /* older register */ }
  }
  function pollReady() {
    if (!conn.token || !kdsUrl() || !(P.interface && P.interface.showNotification)) return;
    request('GET', '/api/pos/ready-events?since=' + encodeURIComponent(readySince)).then(function (r) {
      var serverNow = r.now ? new Date(r.now).getTime() : Date.now();
      readySince = new Date(serverNow - OVERLAP_MS).toISOString();
      // forget keys older than an hour: the feed never goes back that far
      for (var k in notified) if (serverNow - notified[k] > 3600000) delete notified[k];
      var shown = [];
      (r.events || []).forEach(function (ev) {
        var key = ev.ticket_id + '@' + ev.ready_at;
        if (notified[key]) return;
        notified[key] = serverNow;
        show({ title: t('isReady', { what: whatOf(ev) }), message: t('allReadyMsg') + (ev.waiter_name ? ' (' + ev.waiter_name + ')' : '') }, ev);
        shown.push(ev.ticket_id);
      });
      // tell the server which notices this register showed
      if (shown.length) request('POST', '/api/pos/notified', { ticket_ids: shown }).catch(quiet('notified'));
      // the kitchen's answers: a delay, an item that ran out, a question for the guest
      (r.messages || []).forEach(function (m) {
        if (notifiedMsg[m.id]) return;
        notifiedMsg[m.id] = true;
        var text = m.kind === 'delay' ? t('kDelay', { n: m.minutes }) : m.kind === 'out' ? t('kOut', { p: m.product_name || '' }) : t('kAsk');
        show({ title: t('kitchenTitle', { what: whatOf(m) }), message: text + (m.by_name ? ' (' + m.by_name + ')' : '') }, m);
      });
      // dying on the pass: nag again every pass_alert_min until the order is taken
      var every = Math.max(1, Number(r.passAlertMin) || 5) * 60000;
      (r.stale || []).forEach(function (ev) {
        var last = staleAt[ev.ticket_id] || 0;
        if (Date.now() - last < every) return;
        staleAt[ev.ticket_id] = Date.now();
        show({ title: t('staleTitle', { what: whatOf(ev) }), message: t('staleMsg', { n: ev.waiting_min }) }, ev);
      });
      stopList = r.stop || [];
      renderStopBanner();
    }).catch(quiet('ready-events'));
  }
  // "Out today" at the top of our windows, with a button to put an item back on sale.
  function renderStopBanner() {
    var el = document.getElementById('kdsp-stop');
    if (!el) return;
    el.innerHTML = stopList.length
      ? '<div class="stop"><b>' + t('stopHead') + ':</b> ' + stopList.map(function (i) {
        return '<span class="chip">' + esc(i.name) + ' <button class="link" data-unstop="' + i.product_id + '">' + t('stopClear') + '</button></span>';
      }).join(' ') + '</div>' : '';
    Array.prototype.forEach.call(el.querySelectorAll('[data-unstop]'), function (b) {
      b.onclick = function () {
        request('POST', '/api/pos/stop/' + b.getAttribute('data-unstop') + '/clear', {}).then(function () {
          stopList = stopList.filter(function (i) { return String(i.product_id) !== b.getAttribute('data-unstop'); });
          renderStopBanner();
        }).catch(function () {});
      };
    });
  }
  setInterval(guard(pollReady, 'pollReady'), window.__kdsPollMs || 10000);

  // Who is signed in to Poster here: with the venue's «Poster sign-in = on shift» they
  // appear on the KDS screens at once, no PIN. Sent now and every 30 seconds.
  // Only the id and the name go out: Poster's user object also carries the PIN.
  // fresh: a real sign-in (PIN, a user switch, a new cash shift), not the 30-second repeat:
  // only that brings back someone whose shift was ended today on a screen.
  function presenceOf(u, fresh) {
    if (!conn.token || !kdsUrl() || !u || !u.id || shiftIsClosed()) return;
    var body = { poster_user_id: u.id, name: u.name || '' };
    if (fresh) body.fresh = true;
    request('POST', '/api/pos/presence', body).catch(quiet('presence'));
  }
  // After the cash shift is closed the user may still be signed in: the repeat must not
  // put them back. Until the next shift opens (or 10 hours at most, if that event is missed).
  var CLOSED_FOR = 10 * 3600 * 1000;
  function shiftIsClosed() { return !!conn.shiftClosedAt && Date.now() - conn.shiftClosedAt < (CLOSED_FOR || 36000000); }
  function sendPresence() {
    if (!conn.token || !kdsUrl() || shiftIsClosed()) return;
    activeUser().then(presenceOf);
  }
  setTimeout(guard(sendPresence, 'presence'), 1500);
  setInterval(guard(sendPresence, 'presence'), window.__kdsPresenceMs || 30000);
  // A PIN sign-in or a quick switch of the user: on the screens at once, not in up to 30 s.
  P.on('userLogin', guard(function (data) { presenceOf(data && data.user, true); }, 'userLogin'));
  // Signing out of the register keeps the person on shift; the closed cash shift ends it.
  P.on('shiftClose', guard(function () {
    conn.shiftClosedAt = Date.now(); save(conn);
    if (conn.token && kdsUrl()) request('POST', '/api/pos/shift-close', {}).catch(quiet('shiftClose'));
  }, 'shiftClose'));
  P.on('shiftOpen', guard(function () {
    delete conn.shiftClosedAt; save(conn);
    if (conn.token && kdsUrl()) activeUser().then(function (u) { presenceOf(u, true); });
  }, 'shiftOpen'));

  // Every change to an open order on this register goes straight to the server:
  // the screens see a new line within a second, the polling is only a backstop.
  var pendingPush = {};
  function pushOrder(data) {
    if (!conn.token) return;
    var hints = orderHints(data && (data.order || data));
    var key = String(hints.ids[0] || hints.table || 'order');
    clearTimeout(pendingPush[key]);
    pendingPush[key] = setTimeout(function () {
      delete pendingPush[key];
      request('POST', '/api/pos/event', { type: 'changed', ids: hints.ids, table: hints.table }).catch(quiet('push changed'));
    }, 1000);
  }
  P.on('orderOpen', guard(pushOrder, 'orderOpen'));
  P.on('orderProductChange', guard(pushOrder, 'orderProductChange'));

  // A closed check is the moment an order must reach the bar in quick service.
  P.on('afterOrderClose', guard(function (data) {
    if (!conn.token) return;
    var hints = orderHints(data && (data.order || data));
    request('POST', '/api/pos/event', { type: 'closed', ids: hints.ids }).catch(quiet('push closed'));
  }, 'afterOrderClose'));

  window.__kdsPos = { version: 2, connection: function () { return conn; }, showScreens: showScreens }; // for support and tests
}());
