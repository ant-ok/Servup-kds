'use strict';
// Station screen. Plain JS, no build step: runs on any tablet, phone or TV browser.

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---- theme: dark (default, for dim kitchens), light, or the device's own setting. Per screen. ----
const lightQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
function applyTheme() {
  const pick = store.get('kds_theme', 'dark');
  const theme = pick === 'auto' ? (lightQuery?.matches ? 'light' : 'dark') : (pick === 'light' ? 'light' : 'dark');
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'light' ? '#EEF1F5' : '#0A0D12');
}
applyTheme();
lightQuery?.addEventListener?.('change', applyTheme);

const EMBED_PARAM = new URLSearchParams(location.search).has('embed');
// ---- device pairing: admin gives a link /kds/#pair=TOKEN ----------------
const hashParams = new URLSearchParams(location.hash.slice(1));
const pair = hashParams.get('pair');
// Inside the Poster register: the cashier is already signed in to Poster, the
// register passes who they are, and the screen signs them in without a PIN.
const posUser = EMBED_PARAM && hashParams.get('uid') ? { id: hashParams.get('uid'), name: hashParams.get('uname') ?? '' } : null;
if (pair) { store.set('kds_device', pair); history.replaceState(null, '', location.pathname + location.search); }
// Inside the Poster register the frame may be denied storage: the link's token still works for this load.
const deviceToken = store.get('kds_device', null) ?? pair ?? null;
// ?embed=1: shown inside the Poster register — no fullscreen, starts at once.
const EMBED = EMBED_PARAM;
if (EMBED) document.documentElement.classList.add('embed');

// ---- language: every device chooses its own (Estonian kitchens, Russian bars, trainees) ----
const LANGS = {
  ru: { positionAsk: '{name}, где вы сегодня работаете?', positionNone: 'Без позиции', whoOnly: 'Заказы: {name}', whoAll: 'Все заказы', whoHidden: 'Все заказы (+{n})', sameAsk: 'Взять ещё «{what}» ×{n} из других заказов ({where})?', takenByAsk: '«{what}» взял(а) {name}. Что сделать?', takeOver: 'Взять себе ({me})', readyAsMe: 'Отметить готовым ({me})', lanesEmpty: 'Взятых нет', takeWho: 'Кто берёт {what}?', madeWho: 'Кто приготовил {what}?', madeRest: 'Кто приготовил остальные ({n})?', made: 'Кто приготовил?',
    tookOther: 'Взял {name}. Отметить готовым от имени «{me}»?', back: 'Вернуть {what} в работу?', ready: 'Готово', allReady: 'Всё готово ({n})',
    served: 'Отдано', cancelledRemove: 'Позиции отменены — убрать', orderCancelled: 'Заказ отменён — убрать', took: 'взял: {name}', readyBy: 'готово: {name}', readyOf: 'готово {a}/{b}',
    cancel: 'ОТМЕНА', waits: 'ждёт', table: 'Стол {t}', check: 'Чек {n}', order: '№ {n}', addition: 'ДОЗАКАЗ', inWork: 'в работе', overdue: 'просрочено',
    next: 'Следующий', more: 'ещё {n} ↓', belowNew: 'Новый заказ ниже: {what} ↓', belowMany: 'Новых заказов ниже: {n} ↓', reportBtn: 'Сообщить о проблеме', reportTitle: 'Что не так?', rep_noOrder: 'Заказ не пришёл на экран', rep_cantMark: 'Не могу отметить готовое', rep_slow: 'Экран тормозит или виснет', rep_other: 'Другое', reportSent: 'Отправлено. Мы посмотрим.', msgBtn: 'Официанту', msgTitle: '{what}: что передать официанту?', msgDelay: 'Будет позже на {n} мин', msgOut: 'Закончилось…', msgAsk: 'Уточнить у гостя', msgOutWhich: 'Что закончилось?', msgSent: 'Передано официанту', tagDelay: '+{n} мин', tagOut: 'нет: {p}', tagAsk: 'вопрос гостю', stop: 'Стоп', stopClearAsk: 'Вернуть «{p}» в продажу?', waitingPass: 'ждёт выдачи {t}', avgWait: 'ждут в среднем', oldest: 'дольше всех', noOrders: 'Заказов нет', online: 'Касса: онлайн', offline: 'Нет связи с сервером', posDown: 'Нет связи с кассой',
    waitingSync: 'Ожидание синхронизации…', unsent: 'не отправлено: {n}', serveWho: 'Кто отдаёт {what}?', notReady: 'Ещё не готово: {list}. Всё равно отметить «отдано»?',
    touchSound: 'Коснитесь экрана, чтобы включить звук', undoLate: 'Время на отмену вышло — обратитесь к администратору', onlyOwner: 'Отметку поставил(а) {name}: вернуть в работу может только он(а)',
    notYours: 'Отметки здесь поставили не те, кто сейчас на смене', backBoard: 'Вернуть заказ {what} в работу?', backPass: 'Вернуть заказ {what} на раздачу?', backPassWho: 'Кто возвращает {what} на раздачу?',
    inHall: 'В зале', takeaway: 'С собой', delivery: 'Доставка', summary: 'Σ Сводка', staff: '+ {t}', other: 'Другой сотрудник — по PIN', cancelBtn: 'Отмена', pin: 'Введите свой PIN',
    scale: 'Масштаб', lang: 'Язык', holdToEnd: 'Чтобы завершить смену, удерживайте имя', endShift: 'Завершить смену: {name}?', guestWaits: 'ждёт {t}', paid: 'оплачен', guests: 'гостей {n}', register: 'касса {n}', changed: 'ИЗМЕНЁН',
    yes: 'Да', no: 'Нет', tabItems: 'Позиции', tabIngredients: 'Ингредиенты', sumTotal: 'Всего к приготовлению: {n}', sumDone: 'Всё приготовлено', inWorkN: 'в работе: {n}', noRecipeData: 'Нет данных техкарт для открытых позиций.', noRecipeFor: 'Без техкарты в Poster: {list}', noRecipe: 'В Poster нет техкарты для этой позиции.', tech: 'Технология (из Poster)', venueNote: 'Заметка заведения', norm: 'Норма приготовления: {t}', startShift: 'Нажмите, чтобы начать смену', start: 'Начать', connect: 'Подключить', unpaired: 'Экран не подключён.<br>Введите код из админки (раздел «Экраны»):', connecting: 'Подключение…', recipe: 'Рецептура',
    settingsTitle: 'Настройки экрана', textSize: 'Размер текста', theme: 'Тема', themeDark: 'Тёмная', themeLight: 'Светлая', themeAuto: 'Как на устройстве', soundHere: 'Звук на этом экране', on: 'Вкл', off: 'Выкл', forget: 'Отключить этот экран', forgetAsk: 'Отключить этот экран от KDS? Понадобится новый код из админки.', infoStation: 'Станция', infoVenue: 'Заведение', infoDevice: 'Экран', infoServer: 'Сервер', infoVersion: 'Версия', tone: 'Сигнал нового заказа', volume: 'Громкость', quiet: 'Тихо', normal: 'Средне', loud: 'Громко',
    tone_chime: 'Динь-дон', tone_bell: 'Колокольчик', tone_ding: 'Короткий', tone_triple: 'Тройной', tone_low: 'Низкий', tone_horn: 'Гудок',
    doneOpen: '✓ Сделано', dayToday: 'Сегодня', dayYesterday: 'Вчера', dayBefore: 'Позавчера', allPeople: 'Все', archiveTitle: 'Архив: {n}', doneSum: 'Заказов {n} · порций {p} · в среднем {avg}', doneUndoLate: 'Вернуть в работу можно только сегодняшний заказ', doneTitle: 'Сделано за смену: {n}', doneSearch: 'Поиск: стол, номер заказа, позиция, сотрудник', doneEmpty: 'За эту смену ещё ничего не сделано', doneIn: 'за {t}', doneNone: 'Ничего не найдено', doneServed: 'отдал(а): {name}', doneMade: 'приготовил(а): {name}', pingMsg: '✓ Связь с кассой есть: экран на связи',
    rush: 'СРОЧНО', rushAsk: 'Пометить {what} как срочный? Он встанет первым на всех станциях.', rushOff: 'Снять срочность с {what}?', rushOnBtn: 'Срочно: первым на всех станциях', rushOffBtn: 'Снять срочность', holdForRush: 'Удерживайте шапку карточки, чтобы пометить заказ срочным',
    courseN: 'Подача {n}', held: 'ждёт огня', fire: 'Огонь: подача {n}', fireAsk: 'Дать огонь на подачу {n} для {what}?', startIn: 'старт через {t}', startNow: 'начинай', due: 'к {t}', dueLate: 'опоздание {t}', guest: 'гость {n}',
    batchOne: 'Сделал 1', batchAll: 'Все ({n})', batchFor: 'для: {list}', batchEmpty: 'Готовить нечего',
    preorders: 'Предзаказы', startsAt: 'старт {t}', startNowBtn: 'Начать сейчас', startNowAsk: 'Начать готовить {what} сейчас?', itemsN: 'позиций: {n}',
    transferAsk: 'Передать {what} на другую станцию?', transferTo: 'Куда передать {what}?', transferred: 'Передано: {station}', holdForTransfer: 'Удерживайте строку, чтобы передать позицию на другую станцию', guestHead: 'Гость {n}', emptyHint: 'Подключено: {venue} · {station}. Пробейте чек на кассе или отправьте пробный заказ из админки (Обзор → Мастер настройки → Проверка).', doneBackList: '← К списку', doneUndo: 'Вернуть в работу', doneUndoPass: 'Вернуть на раздачу', doneAt: 'готово {t}', takenAt: 'взял {t}', servedAt: 'отдано {t}', openedAt: 'пробит {t}', notifiedAt: 'официант уведомлён {t}' },
  et: { positionAsk: '{name}, kus sa täna töötad?', positionNone: 'Ilma kohata', whoOnly: 'Tellimused: {name}', whoAll: 'Kõik tellimused', whoHidden: 'Kõik tellimused (+{n})', sameAsk: 'Võtta veel «{what}» ×{n} teistest tellimustest ({where})?', takenByAsk: '«{what}» võttis {name}. Mida teha?', takeOver: 'Võta endale ({me})', readyAsMe: 'Märgi valmis ({me})', lanesEmpty: 'Võetuid pole', takeWho: 'Kes võtab {what}?', madeWho: 'Kes valmistas {what}?', madeRest: 'Kes valmistas ülejäänud ({n})?', made: 'Kes valmistas?',
    tookOther: '{name} võttis. Märkida valmis «{me}» nimel?', back: 'Panna {what} tagasi töösse?', ready: 'Valmis', allReady: 'Kõik valmis ({n})',
    served: 'Väljastatud', cancelledRemove: 'Read tühistatud — eemalda', orderCancelled: 'Tellimus tühistatud — eemalda', took: 'võttis: {name}', readyBy: 'valmis: {name}', readyOf: 'valmis {a}/{b}',
    cancel: 'TÜHISTATUD', waits: 'ootab', table: 'Laud {t}', check: 'Tšekk {n}', order: 'Nr {n}', addition: 'LISATELLIMUS', inWork: 'töös', overdue: 'hilinenud',
    next: 'Järgmine', more: 'veel {n} ↓', belowNew: 'Uus tellimus allpool: {what} ↓', belowMany: 'Uusi tellimusi allpool: {n} ↓', reportBtn: 'Teata probleemist', reportTitle: 'Mis on valesti?', rep_noOrder: 'Tellimus ei jõudnud ekraanile', rep_cantMark: 'Ei saa valmis märkida', rep_slow: 'Ekraan on aeglane või hangub', rep_other: 'Muu', reportSent: 'Saadetud. Vaatame üle.', msgBtn: 'Kelnerile', msgTitle: '{what}: mida kelnerile öelda?', msgDelay: 'Hilineb {n} min', msgOut: 'Otsas…', msgAsk: 'Küsi külaliselt', msgOutWhich: 'Mis on otsas?', msgSent: 'Kelnerile edastatud', tagDelay: '+{n} min', tagOut: 'otsas: {p}', tagAsk: 'küsimus külalisele', stop: 'Stopp', stopClearAsk: 'Panna «{p}» tagasi müüki?', waitingPass: 'ootab väljastust {t}', avgWait: 'ootavad keskmiselt', oldest: 'kõige kauem', noOrders: 'Tellimusi pole', online: 'Kassa: ühendatud', offline: 'Serveriga pole ühendust', posDown: 'Kassaga pole ühendust',
    waitingSync: 'Ootan sünkroonimist…', unsent: 'saatmata: {n}', serveWho: 'Kes väljastab {what}?', notReady: 'Pole veel valmis: {list}. Märkida ikkagi väljastatuks?',
    touchSound: 'Puuduta ekraani, et heli sisse lülitada', undoLate: 'Tühistamise aeg on läbi — pöördu administraatori poole', onlyOwner: 'Märke tegi {name}: tagasi saab võtta ainult tema',
    notYours: 'Märked tegid need, kes praegu vahetuses pole', backBoard: 'Panna tellimus {what} tagasi töösse?', backPass: 'Panna tellimus {what} tagasi väljastusse?', backPassWho: 'Kes paneb {what} tagasi väljastusse?',
    inHall: 'Saalis', takeaway: 'Kaasa', delivery: 'Kuller', summary: 'Σ Kokkuvõte', staff: '+ {t}', other: 'Teine töötaja — PIN-iga', cancelBtn: 'Loobu', pin: 'Sisesta oma PIN',
    scale: 'Suurus', lang: 'Keel', holdToEnd: 'Vahetuse lõpetamiseks hoia nime all', endShift: 'Lõpetada vahetus: {name}?', guestWaits: 'ootab {t}', paid: 'makstud', guests: 'külalisi {n}', register: 'kassa {n}', changed: 'MUUDETUD',
    yes: 'Jah', no: 'Ei', tabItems: 'Read', tabIngredients: 'Koostisosad', sumTotal: 'Kokku valmistada: {n}', sumDone: 'Kõik valmis', inWorkN: 'töös: {n}', noRecipeData: 'Avatud ridadel pole tehnoloogilisi kaarte.', noRecipeFor: 'Posteris kaardita: {list}', noRecipe: 'Posteris pole sellel real tehnoloogilist kaarti.', tech: 'Tehnoloogia (Posterist)', venueNote: 'Asutuse märkus', norm: 'Valmistamise norm: {t}', startShift: 'Vajuta, et vahetust alustada', start: 'Alusta', connect: 'Ühenda', unpaired: 'Ekraan pole ühendatud.<br>Sisesta kood halduspaneelist (jaotis «Ekraanid»):', connecting: 'Ühendamine…', recipe: 'Retsept',
    settingsTitle: 'Ekraani seaded', textSize: 'Teksti suurus', theme: 'Teema', themeDark: 'Tume', themeLight: 'Hele', themeAuto: 'Nagu seadmes', soundHere: 'Heli sellel ekraanil', on: 'Sees', off: 'Väljas', forget: 'Ühenda see ekraan lahti', forgetAsk: 'Ühendada see ekraan KDS-ist lahti? Vaja läheb uut koodi halduspaneelist.', infoStation: 'Jaam', infoVenue: 'Asutus', infoDevice: 'Ekraan', infoServer: 'Server', infoVersion: 'Versioon', tone: 'Uue tellimuse signaal', volume: 'Helitugevus', quiet: 'Vaikne', normal: 'Keskmine', loud: 'Vali',
    tone_chime: 'Kõll-kõll', tone_bell: 'Kelluke', tone_ding: 'Lühike', tone_triple: 'Kolmekordne', tone_low: 'Madal', tone_horn: 'Pasun',
    doneOpen: '✓ Tehtud', dayToday: 'Täna', dayYesterday: 'Eile', dayBefore: 'Üleeile', allPeople: 'Kõik', archiveTitle: 'Arhiiv: {n}', doneSum: 'Tellimusi {n} · portsjoneid {p} · keskmiselt {avg}', doneUndoLate: 'Tööle saab tagasi panna ainult tänase tellimuse', doneTitle: 'Vahetuses tehtud: {n}', doneSearch: 'Otsi: laud, tellimuse nr, rida, töötaja', doneEmpty: 'Selles vahetuses pole veel midagi tehtud', doneIn: '{t} jooksul', doneNone: 'Midagi ei leitud', doneServed: 'väljastas: {name}', doneMade: 'valmistas: {name}', pingMsg: '✓ Ühendus kassaga on olemas: ekraan vastab',
    rush: 'KIIRE', rushAsk: 'Märkida {what} kiireks? See tõuseb kõigil jaamadel esimeseks.', rushOff: 'Võtta {what} kiire märge maha?', rushOnBtn: 'Kiire: kõigil jaamadel esimeseks', rushOffBtn: 'Võta kiire maha', holdForRush: 'Hoia kaardi päist all, et tellimus kiireks märkida',
    courseN: 'Käik {n}', held: 'ootab käsku', fire: 'Anna käik {n}', fireAsk: 'Anda käik {n} tellimusele {what}?', startIn: 'alusta {t} pärast', startNow: 'alusta', due: 'kell {t}', dueLate: 'hilinemine {t}', guest: 'külaline {n}',
    batchOne: 'Tegin 1', batchAll: 'Kõik ({n})', batchFor: 'tellimused: {list}', batchEmpty: 'Pole midagi valmistada',
    preorders: 'Ettetellimused', startsAt: 'algus {t}', startNowBtn: 'Alusta kohe', startNowAsk: 'Alustada {what} valmistamist kohe?', itemsN: 'ridu: {n}',
    transferAsk: 'Anda {what} teisele jaamale?', transferTo: 'Kuhu anda {what}?', transferred: 'Antud: {station}', holdForTransfer: 'Hoia rida all, et anda see teisele jaamale', guestHead: 'Külaline {n}', emptyHint: 'Ühendatud: {venue} · {station}. Sisesta tšekk kassas või saada halduspaneelist proovitellimus (Ülevaade → Seadistusabi → Kontroll).', doneBackList: '← Nimekirja', doneUndo: 'Tagasi töösse', doneUndoPass: 'Tagasi väljastusse', doneAt: 'valmis {t}', takenAt: 'võttis {t}', servedAt: 'väljastatud {t}', openedAt: 'sisestatud {t}', notifiedAt: 'kelnerile teatatud {t}' },
  en: {  positionAsk: '{name}, where do you work today?', positionNone: 'No position', whoOnly: 'Orders: {name}', whoAll: 'All orders', whoHidden: 'All orders (+{n})', sameAsk: 'Take {n} more «{what}» from other orders ({where})?', takenByAsk: '{name} took «{what}». What to do?', takeOver: 'Take it ({me})', readyAsMe: 'Mark ready ({me})', lanesEmpty: 'Nothing taken', takeWho: 'Who takes {what}?', madeWho: 'Who made {what}?', madeRest: 'Who made the rest ({n})?', made: 'Who made it?',
    tookOther: '{name} took it. Mark ready as "{me}"?', back: 'Put {what} back in progress?', ready: 'Ready', allReady: 'All ready ({n})',
    served: 'Served', cancelledRemove: 'Items cancelled — dismiss', orderCancelled: 'Order cancelled — dismiss', took: 'took: {name}', readyBy: 'ready: {name}', readyOf: 'ready {a}/{b}',
    cancel: 'CANCELLED', waits: 'waiting', table: 'Table {t}', check: 'Check {n}', order: '# {n}', addition: 'ADD-ON', inWork: 'in progress', overdue: 'overdue',
    next: 'Next', more: '{n} more ↓', belowNew: 'New order below: {what} ↓', belowMany: 'New orders below: {n} ↓', reportBtn: 'Report a problem', reportTitle: 'What is wrong?', rep_noOrder: 'An order did not reach the screen', rep_cantMark: 'Cannot mark as ready', rep_slow: 'The screen is slow or freezes', rep_other: 'Something else', reportSent: 'Sent. We will look into it.', msgBtn: 'To waiter', msgTitle: '{what}: what to tell the waiter?', msgDelay: '{n} min late', msgOut: 'Out of…', msgAsk: 'Ask the guest', msgOutWhich: 'What is out?', msgSent: 'Sent to the waiter', tagDelay: '+{n} min', tagOut: 'out: {p}', tagAsk: 'ask guest', stop: 'Stop', stopClearAsk: 'Put «{p}» back on sale?', waitingPass: 'on the pass {t}', avgWait: 'avg wait', oldest: 'longest', noOrders: 'No orders', online: 'POS: online', offline: 'No connection to server', posDown: 'No connection to POS',
    waitingSync: 'Waiting for sync…', unsent: 'unsent: {n}', serveWho: 'Who serves {what}?', notReady: 'Not ready yet: {list}. Mark as served anyway?',
    touchSound: 'Touch the screen to enable sound', undoLate: 'Undo window has passed — ask a manager', onlyOwner: 'Marked by {name}: only they can undo it',
    notYours: 'These marks belong to people not on shift here', backBoard: 'Put order {what} back in progress?', backPass: 'Put order {what} back on the pass?', backPassWho: 'Who puts {what} back on the pass?',
    inHall: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery', summary: 'Σ Summary', staff: '+ {t}', other: 'Someone else — by PIN', cancelBtn: 'Cancel', pin: 'Enter your PIN',
    scale: 'Size', lang: 'Language', holdToEnd: 'Hold a name to end their shift', endShift: 'End shift: {name}?', guestWaits: 'waiting {t}', paid: 'paid', guests: '{n} guests', register: 'register {n}', changed: 'CHANGED',
    yes: 'Yes', no: 'No', tabItems: 'Items', tabIngredients: 'Ingredients', sumTotal: 'Total to make: {n}', sumDone: 'All made', inWorkN: 'in progress: {n}', noRecipeData: 'No recipe data for the open items.', noRecipeFor: 'No recipe in Poster: {list}', noRecipe: 'Poster has no recipe for this item.', tech: 'Method (from Poster)', venueNote: 'Venue note', norm: 'Time norm: {t}', startShift: 'Tap to start the shift', start: 'Start', connect: 'Connect', unpaired: 'Screen not paired.<br>Enter the code from the admin panel («Screens»):', connecting: 'Connecting…', recipe: 'Recipe',
    settingsTitle: 'Screen settings', textSize: 'Text size', theme: 'Theme', themeDark: 'Dark', themeLight: 'Light', themeAuto: 'Match device', soundHere: 'Sound on this screen', on: 'On', off: 'Off', forget: 'Disconnect this screen', forgetAsk: 'Disconnect this screen from KDS? You will need a new code from the admin panel.', infoStation: 'Station', infoVenue: 'Venue', infoDevice: 'Screen', infoServer: 'Server', infoVersion: 'Version', tone: 'New order sound', volume: 'Volume', quiet: 'Quiet', normal: 'Normal', loud: 'Loud',
    tone_chime: 'Chime', tone_bell: 'Bell', tone_ding: 'Short', tone_triple: 'Triple', tone_low: 'Low', tone_horn: 'Horn',
    doneOpen: '✓ Done', dayToday: 'Today', dayYesterday: 'Yesterday', dayBefore: 'Day before', allPeople: 'All', archiveTitle: 'Archive: {n}', doneSum: 'Orders {n} · portions {p} · avg {avg}', doneUndoLate: 'Only today’s orders can go back to work', doneTitle: 'Done this shift: {n}', doneSearch: 'Search: table, order no., item, person', doneEmpty: 'Nothing done yet this shift', doneIn: 'in {t}', doneNone: 'Nothing found', doneServed: 'served by {name}', doneMade: 'made by {name}', pingMsg: '✓ Link to the register is fine: this screen answers',
    rush: 'RUSH', rushAsk: 'Mark {what} as rush? It goes first on every station.', rushOff: 'Remove rush from {what}?', rushOnBtn: 'Rush: first on every station', rushOffBtn: 'Remove rush', holdForRush: 'Hold the card header to mark the order as rush',
    courseN: 'Course {n}', held: 'waiting to fire', fire: 'Fire course {n}', fireAsk: 'Fire course {n} for {what}?', startIn: 'start in {t}', startNow: 'start now', due: 'due {t}', dueLate: 'late by {t}', guest: 'guest {n}',
    batchOne: 'Made 1', batchAll: 'All ({n})', batchFor: 'for: {list}', batchEmpty: 'Nothing to make',
    preorders: 'Scheduled', startsAt: 'starts {t}', startNowBtn: 'Start now', startNowAsk: 'Start {what} now?', itemsN: 'items: {n}',
    transferAsk: 'Hand {what} to another station?', transferTo: 'Where to send {what}?', transferred: 'Sent to {station}', holdForTransfer: 'Hold a row to hand it to another station', guestHead: 'Guest {n}', emptyHint: 'Connected: {venue} · {station}. Ring up a check at the POS or send a test order from the admin panel (Overview → Setup wizard → Check).', doneBackList: '← Back to list', doneUndo: 'Put back in progress', doneUndoPass: 'Back to the pass', doneAt: 'ready {t}', takenAt: 'taken {t}', servedAt: 'served {t}', openedAt: 'rung up {t}', notifiedAt: 'waiter notified {t}' },
  ro: {  positionAsk: '{name}, unde lucrezi azi?', positionNone: 'Fără post', whoOnly: 'Comenzi: {name}', whoAll: 'Toate comenzile', whoHidden: 'Toate comenzile (+{n})', sameAsk: 'Iei încă «{what}» ×{n} din alte comenzi ({where})?', takenByAsk: '«{what}» a luat {name}. Ce facem?', takeOver: 'Iau eu ({me})', readyAsMe: 'Marchez gata ({me})', lanesEmpty: 'Nimic luat', takeWho: 'Cine ia {what}?', madeWho: 'Cine a pregătit {what}?', madeRest: 'Cine a pregătit restul ({n})?', made: 'Cine a pregătit?',
    tookOther: '{name} a luat. Marchez gata în numele «{me}»?', back: 'Readuc {what} în lucru?', ready: 'Gata', allReady: 'Totul gata ({n})',
    served: 'Servit', cancelledRemove: 'Poziții anulate — elimină', orderCancelled: 'Comandă anulată — elimină', took: 'a luat: {name}', readyBy: 'gata: {name}', readyOf: 'gata {a}/{b}',
    cancel: 'ANULAT', waits: 'așteaptă', table: 'Masa {t}', check: 'Bon {n}', order: 'Nr. {n}', addition: 'ADAOS', inWork: 'în lucru', overdue: 'întârziat',
    next: 'Următorul', more: 'încă {n} ↓', belowNew: 'Comandă nouă mai jos: {what} ↓', belowMany: 'Comenzi noi mai jos: {n} ↓', reportBtn: 'Raportează o problemă', reportTitle: 'Ce nu merge?', rep_noOrder: 'Comanda nu a ajuns pe ecran', rep_cantMark: 'Nu pot marca gata', rep_slow: 'Ecranul e lent sau se blochează', rep_other: 'Altceva', reportSent: 'Trimis. Ne uităm.', msgBtn: 'Chelnerului', msgTitle: '{what}: ce transmitem chelnerului?', msgDelay: 'Întârzie {n} min', msgOut: 'S-a terminat…', msgAsk: 'Întreabă oaspetele', msgOutWhich: 'Ce s-a terminat?', msgSent: 'Transmis chelnerului', tagDelay: '+{n} min', tagOut: 'lipsă: {p}', tagAsk: 'întrebare oaspete', stop: 'Stop', stopClearAsk: 'Readuc «{p}» în vânzare?', waitingPass: 'așteaptă servirea {t}', avgWait: 'așteaptă în medie', oldest: 'cel mai mult', noOrders: 'Nu sunt comenzi', online: 'Casa: online', offline: 'Fără conexiune cu serverul', posDown: 'Fără conexiune cu casa',
    waitingSync: 'Se așteaptă sincronizarea…', unsent: 'netrimise: {n}', serveWho: 'Cine servește {what}?', notReady: 'Încă nu e gata: {list}. Marchez oricum «servit»?',
    touchSound: 'Atingeți ecranul pentru a porni sunetul', undoLate: 'Timpul pentru anulare a expirat — adresați-vă administratorului', onlyOwner: 'Marcat de {name}: doar el/ea poate readuce în lucru',
    notYours: 'Marcajele de aici au fost puse de cei care nu sunt acum în tură', backBoard: 'Readuc comanda {what} în lucru?', backPass: 'Readuc comanda {what} la servire?', backPassWho: 'Cine readuce {what} la servire?',
    inHall: 'În sală', takeaway: 'La pachet', delivery: 'Livrare', summary: 'Σ Sumar', staff: '+ {t}', other: 'Alt angajat — cu PIN', cancelBtn: 'Anulează', pin: 'Introduceți PIN-ul',
    scale: 'Mărime', lang: 'Limba', holdToEnd: 'Pentru a încheia tura, țineți apăsat pe nume', endShift: 'Închei tura: {name}?', guestWaits: 'așteaptă {t}', paid: 'plătit', guests: 'oaspeți {n}', register: 'casa {n}', changed: 'MODIFICAT',
    yes: 'Da', no: 'Nu', tabItems: 'Poziții', tabIngredients: 'Ingrediente', sumTotal: 'Total de pregătit: {n}', sumDone: 'Totul e pregătit', inWorkN: 'în lucru: {n}', noRecipeData: 'Nu există fișe tehnologice pentru pozițiile deschise.', noRecipeFor: 'Fără fișă în Poster: {list}', noRecipe: 'Poster nu are fișă tehnologică pentru această poziție.', tech: 'Tehnologie (din Poster)', venueNote: 'Notă a localului', norm: 'Normă de preparare: {t}', startShift: 'Apăsați pentru a începe tura', start: 'Începe', connect: 'Conectează', unpaired: 'Ecranul nu este conectat.<br>Introduceți codul din panoul de administrare (secțiunea «Ecrane»):', connecting: 'Conectare…', recipe: 'Rețetă',
    settingsTitle: 'Setările ecranului', textSize: 'Mărimea textului', theme: 'Temă', themeDark: 'Întunecată', themeLight: 'Luminoasă', themeAuto: 'Ca pe dispozitiv', soundHere: 'Sunet pe acest ecran', on: 'Pornit', off: 'Oprit', forget: 'Deconectează acest ecran', forgetAsk: 'Deconectez acest ecran de la KDS? Va fi nevoie de un cod nou din panoul de administrare.', infoStation: 'Stație', infoVenue: 'Local', infoDevice: 'Ecran', infoServer: 'Server', infoVersion: 'Versiune', tone: 'Semnal comandă nouă', volume: 'Volum', quiet: 'Încet', normal: 'Mediu', loud: 'Tare',
    tone_chime: 'Ding-dong', tone_bell: 'Clopoțel', tone_ding: 'Scurt', tone_triple: 'Triplu', tone_low: 'Jos', tone_horn: 'Claxon',
    doneOpen: '✓ Făcute', dayToday: 'Azi', dayYesterday: 'Ieri', dayBefore: 'Alaltăieri', allPeople: 'Toți', archiveTitle: 'Arhivă: {n}', doneSum: 'Comenzi {n} · porții {p} · în medie {avg}', doneUndoLate: 'Doar comenzile de azi pot fi readuse în lucru', doneTitle: 'Făcute în tură: {n}', doneSearch: 'Caută: masă, nr. comandă, poziție, angajat', doneEmpty: 'În această tură nu s-a făcut încă nimic', doneIn: 'în {t}', doneNone: 'Nimic găsit', doneServed: 'a servit: {name}', doneMade: 'a pregătit: {name}', pingMsg: '✓ Legătura cu casa există: ecranul răspunde',
    rush: 'URGENT', rushAsk: 'Marchez {what} ca urgent? Va trece primul pe toate stațiile.', rushOff: 'Scot urgența de pe {what}?', rushOnBtn: 'Urgent: primul pe toate stațiile', rushOffBtn: 'Scot urgența', holdForRush: 'Țineți apăsat antetul cardului pentru a marca comanda urgentă',
    courseN: 'Felul {n}', held: 'așteaptă comanda', fire: 'Dă drumul: felul {n}', fireAsk: 'Dau drumul felului {n} pentru {what}?', startIn: 'start peste {t}', startNow: 'începe', due: 'la {t}', dueLate: 'întârziere {t}', guest: 'oaspete {n}',
    batchOne: 'Am făcut 1', batchAll: 'Toate ({n})', batchFor: 'pentru: {list}', batchEmpty: 'Nimic de pregătit',
    preorders: 'Precomenzi', startsAt: 'start {t}', startNowBtn: 'Începe acum', startNowAsk: 'Încep să pregătesc {what} acum?', itemsN: 'poziții: {n}',
    transferAsk: 'Transfer {what} la altă stație?', transferTo: 'Unde transfer {what}?', transferred: 'Transferat: {station}', holdForTransfer: 'Țineți apăsat rândul pentru a transfera poziția la altă stație', guestHead: 'Oaspete {n}', emptyHint: 'Conectat: {venue} · {station}. Deschideți un bon la casă sau trimiteți o comandă de probă din panoul de administrare (Prezentare → Asistent de configurare → Verificare).', doneBackList: '← La listă', doneUndo: 'Readu în lucru', doneUndoPass: 'Readu la servire', doneAt: 'gata {t}', takenAt: 'luat {t}', servedAt: 'servit {t}', openedAt: 'deschis {t}', notifiedAt: 'chelner anunțat {t}' },
};
// Russian until the device chooses otherwise: the venue's staff pick the language on each screen.
const browserLang = String(navigator.language || '').slice(0, 2).toLowerCase();
let lang = store.get('kds_lang', null) || (LANGS[browserLang] ? browserLang : 'ru');
if (!LANGS[lang]) lang = 'ru';
const t = (key, vars = {}) => (LANGS[lang][key] ?? LANGS.ru[key] ?? key).replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m));

const state = {
  tickets: [],
  summaryOpen: store.get('kds_summary', false),
  summaryForced: false,
  overdueCount: 0,
  summaryTab: 'items',
  summary: null,
  filterKey: null,
  filterWho: null,         // employee id: show only this person's orders
  station: { name: '', kind: 'prep', group_items: false },
  serverOffset: 0,          // server clock - local clock
  settings: { warnMinutes: 5, criticalMinutes: 10, undoWindowSec: 300, makerTitle: 'Сотрудник' },
  staff: store.get('kds_staff', []),        // [{ id, name, token }]
  current: store.get('kds_current', null),  // employee id
  queue: store.get('kds_queue', []),        // actions not yet confirmed by the server
  seen: new Set(),
  flash: new Set(),         // tickets whose change should flash this render
  lastOverdueBeep: 0,
  lastStaleBeep: 0,
  stop: [],
  lastTouchAt: Date.now(), // a finger on the screen: no auto-scroll, no reload while someone works
  unseenBelow: new Set(),  // fresh cards that landed below the fold and were not shown yet
  compactAt: 0,            // how many cards were open when the compact view switched on
  hiddenSince: 0,
  errors: [],              // script errors on this tablet, reported to the server
  autoScrollAt: 0,
  online: false,
  health: null,
  started: false,
};

// ---- API ----------------------------------------------------------------
async function api(path, body) {
  const res = await fetch(`/api/kds${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-device-token': deviceToken ?? '' },
    body: body ? JSON.stringify(body) : undefined,
    // One hung request must not freeze the queue of taps or the board.
    signal: AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, code: data.code });
  return data;
}

function toast(msg, kind = 'error') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 3500);
}

// ---- sounds: a cook listens more than looks. Three tones you can tell apart ----
// new order: two rising notes · cancellation or change: low double buzz · overdue: single long note.
let audio;
// The "new order" tone is chosen per tablet (a bar next to a kitchen wants to
// tell its own screen by ear); cancel / overdue / delivery stay distinct.
// Each note: [frequency, start, length, wave].
const TONES = {
  chime: { name: 'Динь-дон', notes: [[660, 0, 0.18], [880, 0.18, 0.3]] },
  bell: { name: 'Колокольчик', notes: [[1320, 0, 0.5, 'sine'], [1980, 0, 0.35, 'sine']] },
  ding: { name: 'Короткий', notes: [[987, 0, 0.14]] },
  triple: { name: 'Тройной', notes: [[784, 0, 0.1], [784, 0.14, 0.1], [784, 0.28, 0.18]] },
  low: { name: 'Низкий', notes: [[330, 0, 0.25], [440, 0.22, 0.35]] },
  horn: { name: 'Гудок', notes: [[392, 0, 0.5, 'square']] },
};
const SOUNDS = {
  cancel: [[220, 0, 0.18], [220, 0.26, 0.18]],
  overdue: [[520, 0, 0.6]],
  delivery: [[880, 0, 0.12], [880, 0.16, 0.12], [880, 0.32, 0.12]],
};
const VOLUMES = { quiet: 0.08, normal: 0.25, loud: 0.6 };
function play(kind, { force = false } = {}) {
  if (!audio) return;
  if (!force && (state.station.display?.sound === 'off' || store.get('kds_sound', 'on') === 'off')) return;
  const notes = kind === 'new' ? (TONES[store.get('kds_tone', 'chime')] ?? TONES.chime).notes : (SOUNDS[kind] ?? TONES.chime.notes);
  const vol = VOLUMES[store.get('kds_volume', 'normal')] ?? VOLUMES.normal;
  for (const [f, at, len, wave = 'sine'] of notes) {
    const o = audio.createOscillator(); const g = audio.createGain();
    o.type = wave;
    o.frequency.value = f;
    g.gain.setValueAtTime(vol, audio.currentTime + at);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + at + len);
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + at); o.stop(audio.currentTime + at + len);
  }
}
const beep = () => play('new');

// ---- board loading --------------------------------------------------------
let loading = null;
async function loadBoard() {
  if (loading) return loading;
  loading = (async () => {
    try {
      const data = await api('/board');
      // A new version was deployed: reload. Unsent taps survive in localStorage.
      if (data.version) {
        // ... but only while nobody works on it: no unsent taps, and no finger on the screen for two minutes.
        if (state.version && data.version !== state.version && !state.queue.length && store.get('kds_device', null)
          && (Date.now() - state.lastTouchAt > 120000 || !state.tickets.some((t) => !t.done))) return location.reload();
        state.version ??= data.version;
      }
      state.lastBoardOkAt = Date.now();
      state.serverOffset = new Date(data.serverTime) - Date.now();
      state.health = data.health;
      const fresh = data.tickets.filter((t) => !t.done && !state.seen.has(t.id));
      // Something a cook may already be making was cancelled or changed: that must be loud.
      const prevUnits = new Map(state.tickets.flatMap((t) => t.units.map((u) => [u.id, u])));
      const changedTickets = new Set();
      for (const tk of data.tickets) for (const u of tk.units) {
        const p = prevUnits.get(u.id);
        if (p && u.status === 'cancelled' && p.status !== 'cancelled') changedTickets.add(tk.id);
        if (p && u.modifiers !== p.modifiers) changedTickets.add(tk.id);
      }
      // A line added to a card that is already on the screen (items punched one by one).
      const grown = new Set();
      if (prevUnits.size) for (const tk of data.tickets) {
        if (!state.seen.has(tk.id) || tk.done) continue;
        if (tk.units.some((u) => !prevUnits.has(u.id) && u.status !== 'cancelled')) grown.add(tk.id);
      }
      if (state.seen.size && (fresh.length || grown.size)) play(fresh.some((t) => t.aggregator) ? 'delivery' : 'new');
      if (state.seen.size) for (const t of fresh) state.unseenBelow.add(t.id);
      if (prevUnits.size && [...changedTickets].some((id) => !grown.has(id))) play('cancel');
      for (const id of grown) changedTickets.add(id);
      state.flash = changedTickets;
      data.tickets.forEach((t) => state.seen.add(t.id));
      state.tickets = data.tickets;
      state.station = data.station;
      state.quickService = data.quickService === true;
      state.stop = data.stop ?? [];
      // "Summary always open" is the venue's choice, not the device's: follow the flag both ways.
      const forced = data.station?.display?.summary_open === true;
      if (forced !== state.summaryForced) { state.summaryForced = forced; state.summaryOpen = forced || store.get('kds_summary', false); if (!state.summaryOpen) state.filterKey = null; renderSummary(); }
      if (state.summaryOpen) loadSummary();
      state.online = true;
      render();
    } catch (err) {
      state.online = false;
      if (err.code === 'device') return showUnpaired();
      renderStatus();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// ---- staff on shift ---------------------------------------------------------
const currentStaff = () => state.staff.find((s) => s.id === state.current) ?? null;
function saveStaff() { store.set('kds_staff', state.staff); store.set('kds_current', state.current); }
function dropStaff(id) {
  state.staff = state.staff.filter((s) => s.id !== id);
  if (state.filterWho === id) { state.filterWho = null; render(); }
  if (state.current === id) state.current = state.staff[0]?.id ?? null;
  saveStaff();
  renderStaff();
}

// Every person has a colour of their own: on the chip, on what they took, on the order they rang up.
const personColor = (id) => (id ? `hsl(${(Number(id) * 137) % 360} 70% 62%)` : 'var(--muted)');
function renderStaff() {
  const el = $('staff');
  el.innerHTML = '';
  for (const s of state.staff) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.style.setProperty('--pc', personColor(s.id));
    b.textContent = s.position ? `${s.name} · ${s.position}` : s.name;
    // a tap shows only this person's orders (rang up, took or made); tap again for all.
    // Where they work is asked once at the start of the shift, not changed here.
    if (state.filterWho === s.id) b.classList.add('on');
    b.onclick = () => {
      if (b.dataset.held) { delete b.dataset.held; return; }
      state.filterWho = state.filterWho === s.id ? null : s.id;
      if (state.filterWho) toast(t('whoOnly', { name: s.name }), 'info');
      renderStaff(); render();
    };
    let hold;
    b.onpointerdown = () => { hold = setTimeout(async () => {
      b.dataset.held = '1';
      if (await confirmBox(t('endShift', { name: s.name }))) {
        api('/logout', { token: s.token, ...(s.auto ? { poster_shift_of: s.id } : {}) }).catch(() => {});
        dropStaff(s.id);
      }
      setTimeout(() => delete b.dataset.held, 400);
    }, 800); };
    b.onpointerup = b.onpointerleave = b.onpointercancel = () => clearTimeout(hold);
    el.appendChild(b);
  }
  if (state.filterWho) {
    const all = document.createElement('button');
    all.className = 'chip who-all';
    all.id = 'whoAll';
    all.textContent = `✕ ${t('whoAll')}`;
    all.onclick = () => { state.filterWho = null; renderStaff(); render(); };
    el.appendChild(all);
  }
}

let pinResolve;
// «Poster sign-in = on shift»: whoever signed in to Poster at a register appears here
// with a sign-in of this screen, and leaves when their Poster shift is over.
// One at a time: a push and the 15-second check must not both sign the same person in.
let shiftSyncing = null;
function syncShiftStaff() {
  if (!shiftSyncing) shiftSyncing = syncShiftStaffNow().finally(() => { shiftSyncing = null; });
  return shiftSyncing;
}
async function syncShiftStaffNow() {
  if (CLASSIC() || !state.settings.posterShift) return;
  let r;
  // everyone the screen has, PIN sign-ins too: the server then hands out no second sign-in
  // for them, and a new one only where this screen's own has run out
  try { r = await api('/shift-staff', { have: state.staff.map((x) => x.id) }); } catch { return; }
  let changed = false;
  for (const p of r.staff ?? []) {
    if (!p.token) continue;
    const had = state.staff.find((x) => x.id === p.id);
    if (had) { had.token = p.token; changed = true; continue; }
    state.staff.push({ id: p.id, name: p.name, token: p.token, auto: true, position: p.position ?? null, askedPos: !!p.position });
    if (!state.current) state.current = p.id;
    changed = true;
  }
  for (const id of r.gone ?? []) {
    if (state.staff.some((x) => x.id === id && x.auto)) {
      state.staff = state.staff.filter((x) => !(x.id === id && x.auto)); changed = true;
      if (state.filterWho === id) { state.filterWho = null; render(); }
    }
  }
  if (changed) { if (!state.staff.some((x) => x.id === state.current)) state.current = state.staff[0]?.id ?? null; saveStaff(); renderStaff(); }
  askPendingPositions();
}
// Where they work today: the venue's list, asked once at the start of the shift.
async function askPosition(entry) {
  const positions = state.settings.shiftPositions ?? [];
  entry.askedPos = true; saveStaff();
  if (!positions.length || entry.position) return;
  const pick = await pickOption(t('positionAsk', { name: entry.name }), [...positions.map((p) => ({ id: p, name: p })), { id: '', name: t('positionNone') }]);
  if (pick?.id && state.staff.includes(entry)) {
    try { await api('/position', { token: entry.token, position: pick.id }); entry.position = pick.id; saveStaff(); renderStaff(); } catch (err) { toast(err.message); }
  }
}
// People who came from a Poster sign-in are asked one after another, never over another question.
let posAsking = false;
async function askPendingPositions() {
  if (posAsking || !$('picker').classList.contains('hidden') || !$('pinpad').classList.contains('hidden')) return;
  const next = state.staff.find((x) => x.auto && !x.position && !x.askedPos);
  if (!next) return;
  posAsking = true;
  try { await askPosition(next); } finally { posAsking = false; }
  askPendingPositions();
}
setInterval(() => { if (state.started) syncShiftStaff(); }, 15000);

// Classic KDS: the screen signs in as itself. Also used when that sign-in has expired
// or was refused, so a classic screen never asks anybody for a PIN.
async function screenLogin() {
  if (!CLASSIC() || posUser) return null;
  try {
    const sess = await api('/device-login', {});
    state.staff = [{ id: sess.employee.id, name: sess.employee.name, token: sess.token, screen: true }];
    state.current = sess.employee.id;
    saveStaff(); renderStaff();
    return state.staff[0];
  } catch (err) { toast(err.message); return null; }
}
function askPin() {
  return new Promise((resolve) => {
    pinResolve = resolve;
    pinValue = '';
    $('pinError').textContent = '';
    drawPin();
    $('pinpad').classList.remove('hidden');
  });
}
let pinValue = '';
const PIN_LEN = 4;
function drawPin() { $('pinDots').innerHTML = '<span></span>'.repeat(pinValue.length); }
function buildPinPad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'];
  for (const k of keys) {
    const b = document.createElement('button');
    b.textContent = k;
    b.onclick = async () => {
      if (k === '⌫') pinValue = pinValue.slice(0, -1);
      else if (k === 'OK') return submitPin();
      else if (pinValue.length < PIN_LEN) pinValue += k;
      drawPin();
      // a PIN is exactly four digits: the fourth one signs in by itself
      if (k !== '⌫' && pinValue.length === PIN_LEN) submitPin();
    };
    $('pinGrid').appendChild(b);
  }
  $('pinCancel').onclick = () => { $('pinpad').classList.add('hidden'); pinResolve?.(null); };
}
let pinBusy = false;
async function submitPin() {
  if (pinValue.length < PIN_LEN || pinBusy) return;
  pinBusy = true;
  try { await submitPinNow(); } finally { pinBusy = false; }
}
async function submitPinNow() {
  try {
    const s = await api('/login', { pin: pinValue });
    const entry = { id: s.employee.id, name: s.employee.name, token: s.token, position: null };
    state.staff = [...state.staff.filter((x) => x.id !== s.employee.id), entry];
    state.current = s.employee.id;
    saveStaff();
    renderStaff();
    $('pinpad').classList.add('hidden');
    posAsking = true;
    try { await askPosition(entry); } finally { posAsking = false; }
    pinResolve?.(s.employee.id);
  } catch (err) {
    pinValue = '';
    drawPin();
    $('pinError').textContent = err.message;
  }
}

async function ensureStaff() {
  if (currentStaff()) return currentStaff();
  await askPin();
  return currentStaff();
}

// Who is doing this? Nobody on shift: PIN. The person the portion belongs to is
// on shift here, or only one person is: no question. Otherwise pick a name.
async function pickStaff(title, preferId = null) {
  if (!state.staff.length && CLASSIC() && !posUser) return screenLogin();
  if (!state.staff.length) { await askPin(); return currentStaff(); }
  const preferred = state.staff.find((s) => s.id === preferId);
  if (preferred) return preferred;
  if (state.staff.length === 1) return state.staff[0];
  return new Promise((resolve) => {
    $('pickTitle').textContent = title;
    const grid = $('pickGrid');
    grid.innerHTML = '';
    const done = (v) => { $('picker').classList.add('hidden'); resolve(v); };
    for (const s of state.staff) {
      const b = document.createElement('button');
      b.innerHTML = `<span class="av">${esc(s.name.slice(0, 1))}</span>${esc(s.name)}`;
      b.onclick = () => done(s);
      grid.appendChild(b);
    }
    $('pickOther').textContent = t('other'); $('pickCancel').textContent = t('cancelBtn');
    $('pickOther').onclick = async () => { $('picker').classList.add('hidden'); const id = await askPin(); resolve(id ? currentStaff() : null); };
    $('pickCancel').onclick = () => done(null);
    $('picker').classList.remove('hidden');
  });
}

// Pick one of a few options (a station to hand a portion to) in the same overlay.
function pickOption(title, options) {
  return new Promise((resolve) => {
    $('pickTitle').textContent = title;
    const grid = $('pickGrid');
    grid.innerHTML = '';
    const done = (v) => { $('picker').classList.add('hidden'); $('pickOther').classList.remove('hidden'); resolve(v); };
    for (const o of options) {
      const b = document.createElement('button');
      b.className = 'opt'; b.textContent = o.name;
      b.onclick = () => done(o);
      grid.appendChild(b);
    }
    $('pickOther').classList.add('hidden');
    $('pickCancel').textContent = t('cancelBtn');
    $('pickCancel').onclick = () => done(null);
    $('picker').classList.remove('hidden');
  });
}
// A card's answer to the waiter: a delay, an item that ran out, a question for the guest.
async function onMessage(tk) {
  const what = ticketTitle(tk);
  const o = await pickOption(t('msgTitle', { what }), [
    { kind: 'delay', minutes: 5, name: t('msgDelay', { n: 5 }) }, { kind: 'delay', minutes: 10, name: t('msgDelay', { n: 10 }) }, { kind: 'delay', minutes: 15, name: t('msgDelay', { n: 15 }) },
    { kind: 'out', name: t('msgOut') }, { kind: 'ask', name: t('msgAsk') }]);
  if (!o) return;
  let unitId = null;
  if (o.kind === 'out') {
    const seen = new Set();
    const items = tk.units.filter((u) => u.status !== 'cancelled' && !seen.has(u.product_id) && seen.add(u.product_id)).map((u) => ({ name: u.name, id: u.id }));
    const pick = items.length === 1 ? items[0] : await pickOption(t('msgOutWhich'), items);
    if (!pick) return;
    unitId = pick.id;
  }
  try {
    await api(`/tickets/${tk.id}/message`, { kind: o.kind, minutes: o.minutes ?? null, unit_id: unitId, by: currentStaff()?.name ?? state.station?.name });
    toast(t('msgSent'), 'info');
    loadBoard();
  } catch (e) { toast(e.message); }
}
// The stop list in the strip: tap a chip to put the item back on sale.
async function onStopClear(item) {
  if (!(await confirmBox(t('stopClearAsk', { p: item.name })))) return;
  api(`/stop/${item.product_id}/clear`, { by: currentStaff()?.name ?? state.station?.name }).then(loadBoard).catch((e) => toast(e.message));
}
const lastMessageTag = (tk) => {
  const m = tk.last_message; if (!m) return '';
  const text = m.kind === 'delay' ? t('tagDelay', { n: m.minutes }) : m.kind === 'out' ? t('tagOut', { p: m.product ?? '' }) : t('tagAsk');
  return `<span class="badge msg">✉ ${esc(text)}</span>`;
};
async function onTransfer(group) {
  const u = group[0];
  const others = (state.stations ?? []).filter((s) => s.id !== state.station.id);
  if (!others.length || !isOpen(u)) return;
  const what = `«${u.name}»${group.length > 1 ? ` ×${group.length}` : ''}`;
  const to = await pickOption(t('transferTo', { what }), others);
  if (!to) return;
  try {
    for (const x of group) await api(`/units/${x.id}/transfer`, { station_id: to.id });
    toast(t('transferred', { station: to.name }), 'info');
    loadBoard();
  } catch (e) { toast(e.message); }
}

// ---- confirm dialog -----------------------------------------------------------
function confirmBox(text) {
  return new Promise((resolve) => {
    $('confirmText').textContent = text;
    $('confirm').classList.remove('hidden');
    const done = (v) => { $('confirm').classList.add('hidden'); resolve(v); };
    $('confirmYes').onclick = () => done(true);
    $('confirmNo').onclick = () => done(false);
  });
}

// ---- actions: queued with an op id, applied once even if retried ------------
// The card changes the moment it is tapped (optimistic); the server's answer
// is reconciled on the next board load. No waiting for the network.
function applyLocally(path, body, who) {
  const now = new Date(Date.now() + state.serverOffset).toISOString();
  const m = path.match(/^\/tickets\/(\d+)\/serve$/);
  if (m) {
    const tk = state.tickets.find((x) => x.id === Number(m[1]));
    if (!tk) return;
    if (body.undo) { tk.served_at = null; tk.served_by = null; tk.served_by_name = null; tk.done = false; }
    else { tk.served_at = now; tk.served_by = who.id; tk.served_by_name = who.name; tk.done = true; }
    return;
  }
  if (path !== '/action') return;
  const ids = new Set(body.unit_ids ?? []);
  for (const tk of state.tickets) {
    let touched = false;
    for (const u of tk.units) {
      if (!ids.has(u.id)) continue;
      touched = true;
      if (body.action === 'take') { u.status = 'taken'; u.taken_by = who.id; u.taken_by_name = who.name; u.taken_at = now; }
      else if (body.action === 'ready') { u.status = 'ready'; u.ready_by = who.id; u.ready_by_name = who.name; u.ready_at = now; if (!u.taken_by) { u.taken_by = who.id; u.taken_by_name = who.name; u.taken_at = now; } }
      else if (body.action === 'undo') { u.status = u.taken_by ? 'taken' : 'new'; u.ready_by = null; u.ready_by_name = null; u.ready_at = null; }
    }
    if (touched && state.station.kind !== 'expo') {
      tk.done = tk.units.every((u) => u.status === 'ready' || u.status === 'cancelled') && !tk.units.some((u) => u.status === 'cancelled' && !u.cancel_ack);
    }
  }
}
function enqueueOp(path, body, who = currentStaff()) {
  state.queue.push({ path, staffId: who.id,
    body: { op_id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`, token: who.token, ...body } });
  store.set('kds_queue', state.queue);
  applyLocally(path, body, who);
  render();
  flush();
}
const enqueue = (action, unitIds, who) => enqueueOp('/action', { action, unit_ids: unitIds }, who);

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (state.queue.length) {
      const op = state.queue[0];
      try {
        await api(op.path ?? '/action', op.body ?? op);
      } catch (err) {
        if (!err.status || err.status >= 500) { state.online = false; renderStatus(); break; } // network: keep and retry
        if (err.status === 401) {
          const was = state.staff.find((x) => x.id === op.staffId);
          dropStaff(op.staffId);
          // the screen's own sign-in ran out: sign in again and send the same tap
          if (was?.screen) {
            const me = await screenLogin();
            if (me) { op.staffId = me.id; if (op.body) op.body.token = me.token; store.set('kds_queue', state.queue); continue; }
          }
        }
        toast(err.message);
      }
      state.queue.shift();
      store.set('kds_queue', state.queue);
    }
  } finally {
    flushing = false;
    loadBoard();
  }
}
setInterval(() => state.queue.length && flush(), 3000);

const pendingUnits = () => new Set(state.queue.flatMap((q) => q.body?.unit_ids ?? []));
const isOpen = (u) => u.status === 'new' || u.status === 'taken';
// A held course is open but not yet to be made: it waits for "fire".
const isHeld = (u) => u.status === 'new' && !u.fired_at;
const isActive = (u) => isOpen(u) && !isHeld(u);

// A row is one portion, or on kitchens with grouping on, several identical
// portions in the same state ("Бургер ×4"). A tap acts on the whole row.
async function onRowTap(group) {
  const u = group[0];
  const ids = group.map((x) => x.id);
  const what = `«${u.name}»${group.length > 1 ? ` ×${group.length}` : ''}`;
  if (u.status === 'cancelled') return;
  if (CLASSIC()) {
    const me = currentStaff() ?? await screenLogin();
    if (!me) return toast(t('offline'));
    if (u.status === 'ready') {
      const age = (Date.now() + state.serverOffset - new Date(u.ready_at)) / 1000;
      if (age > state.settings.undoWindowSec) return toast(t('undoLate'));
      return enqueue('undo', ids, me);
    }
    return enqueue('ready', ids, me);
  }
  if (u.status === 'new') {
    // Fry, drinks: one tap is "ready". Long dishes: first tap is "took it".
    if (state.station.display?.tap_mode === 'ready') {
      const who = await pickStaff(t('madeWho', { what }));
      if (who) { enqueue('ready', ids, who); offerSame(group, 'ready', who); }
      return;
    }
    const who = await pickStaff(t('takeWho', { what }));
    if (who) { enqueue('take', ids, who); offerSame(group, 'take', who); }
    return;
  }
  if (u.status === 'taken') {
    // Ready goes to whoever took it, without a question. On a station where orders go
    // to whoever rang them up (own_first) anyone on shift may pick themselves instead:
    // then they take it over or mark it ready as theirs.
    const askAnyone = state.station.display?.own_first && state.staff.length > 1;
    const who = await pickStaff(t('madeWho', { what }), askAnyone ? null : u.taken_by);
    if (!who) return;
    if (who.id !== u.taken_by) {
      const o = await pickOption(t('takenByAsk', { what, name: u.taken_by_name }), [{ id: 'take', name: t('takeOver', { me: who.name }) }, { id: 'ready', name: t('readyAsMe', { me: who.name }) }]);
      if (o?.id === 'take') enqueueOp('/action', { action: 'take', unit_ids: ids, force: true }, who);
      else if (o?.id === 'ready') enqueue('ready', ids, who);
      return;
    }
    enqueue('ready', ids, who);
    return;
  }
  if (u.status === 'ready') {
    const who = state.staff.find((s) => s.id === u.ready_by);
    if (!who) return toast(t('onlyOwner', { name: u.ready_by_name }), 'info');
    const age = (Date.now() + state.serverOffset - new Date(u.ready_at)) / 1000;
    if (age > state.settings.undoWindowSec) return toast(t('undoLate'));
    if (await confirmBox(t('back', { what }))) enqueue('undo', ids, who);
  }
}

// The taker's column (station option taken_view = lane): what each person has taken,
// in their colour; a tap marks it ready as theirs.
function renderLanes(active) {
  const el = $('lanes');
  if (!el) return;
  if (!active) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const byTaker = new Map();
  for (const tk of active) for (const g of groupUnits(tk.units)) {
    const u = g[0];
    if (u.status !== 'taken') continue;
    if (!byTaker.has(u.taken_by)) byTaker.set(u.taken_by, { id: u.taken_by, name: u.taken_by_name, position: u.position, rows: [] });
    byTaker.get(u.taken_by).rows.push({ tk, g });
  }
  el.classList.remove('hidden');
  el.innerHTML = byTaker.size ? '' : `<p class="lanes-empty">${esc(t('lanesEmpty'))}</p>`;
  for (const lane of byTaker.values()) {
    const sec = document.createElement('section');
    sec.className = 'lane';
    sec.style.setProperty('--pc', personColor(lane.id));
    sec.innerHTML = `<h3>${esc(lane.name ?? '')}${lane.position ? `<small>${esc(lane.position)}</small>` : ''}<b>${lane.rows.reduce((n, r) => n + r.g.length, 0)}</b></h3>`;
    for (const { tk, g } of lane.rows) {
      const u = g[0];
      const b = document.createElement('button');
      b.className = 'lane-row';
      b.innerHTML = `<span class="nm">${g.length > 1 ? `<span class="count">${g.length}×</span>` : ''}${esc(u.name)}</span>${modChips(u)}<small>${esc(ticketTitle(tk))}</small>`;
      // same as a taken row on a card: ready as the taker's, or (own_first) a mate takes it over
      b.onclick = () => onRowTap(g);
      sec.appendChild(b);
    }
    el.appendChild(sec);
  }
}

// Taking a drink offers the same drink from the other orders (station option offer_same).
async function offerSame(group, action, who) {
  if (!state.station.display?.offer_same) return;
  const ids = new Set(group.map((x) => x.id));
  const others = [];
  for (const tk of state.tickets) for (const u of tk.units) {
    if (!ids.has(u.id) && u.item_key === group[0].item_key && u.status === 'new' && isActive(u)) others.push([tk, u]);
  }
  if (!others.length) return;
  const where = [...new Set(others.map(([tk]) => ticketTitle(tk)))].slice(0, 4).join(', ');
  if (await confirmBox(t('sameAsk', { what: group[0].name, n: others.length, where }))) enqueue(action, others.map(([, u]) => u.id), who);
}

// Taken portions go to whoever took them (if they're on shift here);
// everything else to the person picked once for the whole card.
async function onAllReady(tk, { skipTaken = false } = {}) {
  // with taken portions moved off the card (hide / lane) the card closes only what it shows
  const open = tk.units.filter((u) => isActive(u) && !(skipTaken && u.status === 'taken'));
  const byTaker = new Map();
  const rest = [];
  for (const u of open) {
    const taker = u.status === 'taken' && state.staff.find((s) => s.id === u.taken_by);
    if (taker) byTaker.set(taker, [...(byTaker.get(taker) ?? []), u.id]);
    else rest.push(u.id);
  }
  if (rest.length) {
    const who = await pickStaff(rest.length === open.length ? t('made') : t('madeRest', { n: rest.length }));
    if (!who) return;
    byTaker.set(who, [...(byTaker.get(who) ?? []), ...rest]);
  }
  for (const [who, ids] of byTaker) enqueue('ready', ids, who);
}

async function onFire(tk, course) {
  if (!(await confirmBox(t('fireAsk', { n: course, what: ticketTitle(tk) })))) return;
  api(`/transactions/${tk.tx_id}/fire`, { course }).then(loadBoard).catch((e) => toast(e.message));
}

// Batch mode (fry, grill): one row per item across all orders, oldest first.
// "Made 1" marks the oldest portion ready, "All" the whole row.
function renderBatches(active, board = $('board')) {
  const rows = new Map();
  for (const tk of active) {
    for (const u of tk.units) {
      if (!isActive(u)) continue;
      // a portion with a guest's note is its own row: the note must not read as the whole batch's
      const key = u.note ? `${u.item_key}|${u.note}` : u.item_key;
      const r = rows.get(key) ?? { key, name: u.name, modifiers: u.modifiers, product_id: u.product_id, units: [], tickets: new Map(), oldest: u.created_at };
      r.units.push(u);
      r.tickets.set(tk.id, { title: ticketTitle(tk), n: (r.tickets.get(tk.id)?.n ?? 0) + 1, rush: tk.rush });
      if (u.created_at < r.oldest) r.oldest = u.created_at;
      rows.set(key, r);
    }
  }
  const hasRush = (r) => [...r.tickets.values()].some((x) => x.rush);
  const list = [...rows.values()].sort((a, b) => (hasRush(b) ? 1 : 0) - (hasRush(a) ? 1 : 0) || new Date(a.oldest) - new Date(b.oldest));
  if (!list.length) { board.innerHTML = `<div class="batch-empty">${esc(t('batchEmpty'))}</div>`; return; }
  const mark = async (units) => {
    const ids = units.map((u) => u.id);
    const who = CLASSIC() ? currentStaff() : await pickStaff(t('madeWho', { what: `«${units[0].name}»${ids.length > 1 ? ` ×${ids.length}` : ''}` }));
    if (!who) return toast(t('offline'));
    enqueue('ready', ids, who);
  };
  for (const r of list) {
    const row = document.createElement('article');
    const units = [...r.units].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    const rush = [...r.tickets.values()].some((x) => x.rush);
    row.className = `batch${rush ? ' rush' : ''}`;
    row.dataset.created = r.oldest;
    row.innerHTML = `<div class="b-n">${units.length}</div>
      <div class="b-body"><div class="b-name">${esc(r.name)}</div>${(() => { const lines = addonsOf(units[0]).map(modLine).join(''); const notes = noteLine(units[0]); return lines || notes ? `<div class="mods">${lines}${notes}</div>` : ''; })()}
        <div class="b-for">${rush ? `<span class="badge rush">${t('rush')}</span> ` : ''}${esc(t('batchFor', { list: [...r.tickets.values()].map((x) => `${x.title}${x.n > 1 ? ` ×${x.n}` : ''}`).join(', ') }))}</div></div>
      <span class="timer"></span>
      <div class="b-act"><button class="one">${esc(t('batchOne'))}</button>${units.length > 1 ? `<button class="all secondary">${esc(t('batchAll', { n: units.length }))}</button>` : ''}</div>`;
    row.querySelector('.one').onclick = () => mark([units[0]]);
    row.querySelector('.all')?.addEventListener('click', () => mark(units));
    board.appendChild(row);
  }
}

// The preorders lane: due time, what, when it starts by itself, "start now".
function renderPreLane(pre) {
  let lane = $('preLane');
  if (!pre.length) { lane?.remove(); return; }
  if (!lane) { lane = document.createElement('section'); lane.id = 'preLane'; lane.className = 'pre-lane'; $('board').after(lane); }
  const lead = Number(state.settings.preorderLeadMin ?? 20) * 60000;
  lane.innerHTML = `<h3>${esc(t('preorders'))} · ${pre.length}</h3>` + [...pre].sort((a, b) => new Date(a.due_at) - new Date(b.due_at)).map((tk) => {
    const n = tk.units.filter(isHeld).length;
    const who = tk.aggregator ? `${logoFor(tk.aggregator)} ` : '';
    return `<div class="pre-row" data-id="${tk.id}"><b>${esc(t('due', { t: hhmm(tk.due_at) }))}</b><span>${who}${esc(ticketTitle(tk))}${tk.rush ? ` <span class="badge rush">${t('rush')}</span>` : ''} · ${esc(t('itemsN', { n }))}</span>
      <span class="muted">${esc(t('startsAt', { t: hhmm(new Date(new Date(tk.due_at) - lead).toISOString()) }))}</span><button data-start="${tk.id}">${esc(t('startNowBtn'))}</button></div>`;
  }).join('');
  lane.querySelectorAll('[data-start]').forEach((b) => {
    b.onclick = async () => {
      const tk = pre.find((x) => String(x.id) === b.dataset.start);
      if (tk && await confirmBox(t('startNowAsk', { what: ticketTitle(tk) }))) api(`/transactions/${tk.tx_id}/fire`, {}).then(loadBoard).catch((e) => toast(e.message));
    };
  });
}

async function onServe(tk) {
  const waiting = tk.units.filter((u) => u.status !== 'ready' && u.status !== 'cancelled' && !isHeld(u));
  if (waiting.length && !(await confirmBox(t('notReady', { list: waiting.map((u) => u.name).join(', ') })))) return;
  const who = await pickStaff(t('serveWho', { what: ticketTitle(tk) }));
  if (who) enqueueOp(`/tickets/${tk.id}/serve`, {}, who);
}

// ---- side summary: how much to make in total ------------------------------------
async function loadSummary() {
  try {
    state.summary = await api('/summary');
    renderSummary();
  } catch { /* the board shows connection state */ }
}

function renderSummary() {
  $('summary').classList.toggle('hidden', !state.summaryOpen);
  $('summaryBtn').classList.toggle('active', state.summaryOpen);
  if (!state.summaryOpen || !state.summary) return;
  const s = state.summary;
  document.querySelectorAll('[data-st]').forEach((b) => b.classList.toggle('active', b.dataset.st === state.summaryTab));
  $('sumTotal').textContent = s.total ? t('sumTotal', { n: s.total }) : t('sumDone');
  const body = $('sumBody');
  body.innerHTML = '';
  if (state.summaryTab === 'items') {
    for (const i of s.items) {
      const b = document.createElement('button');
      b.className = `sum-row${state.filterKey === i.item_key ? ' active' : ''}`;
      b.innerHTML = `<span class="n">${i.portions}</span><span class="t">${esc(i.name)}${i.modifiers ? `<small>${esc(i.modifiers)}</small>` : ''}${i.taken ? `<em>${esc(t('inWorkN', { n: i.taken }))}</em>` : ''}</span>`;
      // Tap: highlight the orders that contain this item.
      b.onclick = () => { state.filterKey = state.filterKey === i.item_key ? null : i.item_key; render(); renderSummary(); };
      body.appendChild(b);
    }
  } else {
    for (const i of s.ingredients) {
      const row = document.createElement('div');
      row.className = 'sum-row';
      row.innerHTML = `<span class="n" style="min-width:90px;font-size:20px">${Number(i.amount).toLocaleString('ru-RU')} ${esc(i.unit)}</span><span class="t">${esc(i.name)}</span>`;
      body.appendChild(row);
    }
    if (!s.ingredients.length) body.innerHTML = `<p class="sum-note">${esc(t('noRecipeData'))}</p>`;
    if (s.withoutRecipe.length) body.insertAdjacentHTML('beforeend', `<p class="sum-note">${esc(t('noRecipeFor', { list: s.withoutRecipe.join(', ') }))}</p>`);
  }
}

function toggleSummary(open = !state.summaryOpen) {
  state.summaryOpen = open;
  if (!state.summaryForced) store.set('kds_summary', open);
  if (!open) state.filterKey = null;
  renderSummary();
  render();
  if (open) loadSummary();
}

// ---- recipe ----------------------------------------------------------------------
async function openRecipe(productId, portions) {
  try {
    const r = await api(`/recipe/${productId}`);
    $('recipeName').textContent = portions > 1 ? `${r.name} × ${portions}` : r.name;
    const photo = $('recipePhoto');
    photo.classList.toggle('hidden', !r.photo);
    if (r.photo) { photo.src = r.photo; photo.onerror = () => photo.classList.add('hidden'); }
    const rows = r.ingredients.map((i) => {
      const amount = Math.round(i.netto * portions * 100) / 100;
      return `<tr><td>${esc(i.name)}</td><td class="amt">${amount.toLocaleString('ru-RU')} ${esc(i.unit)}</td></tr>`;
    }).join('');
    $('recipeBody').innerHTML = `
      ${rows ? `<table>${rows}</table>` : `<p class="recipe-meta">${esc(t('noRecipe'))}</p>`}
      ${r.description ? `<p class="recipe-meta">${esc(t('tech'))}</p><div class="recipe-note">${esc(r.description)}</div>` : ''}
      ${r.note ? `<p class="recipe-meta">${esc(t('venueNote'))}</p><div class="recipe-note">${esc(r.note)}</div>` : ''}
      ${r.normSeconds ? `<p class="recipe-meta">${esc(t('norm', { t: fmt(r.normSeconds) }))}</p>` : ''}`;
    $('recipe').classList.remove('hidden');
  } catch (err) {
    toast(err.message);
  }
}

// ---- rendering ------------------------------------------------------------------
const fmt = (sec) => {
  sec = Math.max(0, Math.floor(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Comments that must not be missed.
// Russian, English and Estonian: guests write notes in the language of the venue.
const ALERT = /аллерг|allerg|непереносим|intoleran|talumatu|без глютен|gluten|gluteen|без лактоз|lactose|laktoos|орех|\bnuts?\b|peanut|pähkl|pähkel/i;
// A line's add-ons, one per line under the dish, read top to bottom like a checklist:
// "+ Cheddar ×2" for an addition, "− WITHOUT ONION" in red for a removal. The guest's
// note comes last on its own line, red when it is about an allergy. The pass gets the
// short form: one grey line, what is on the plate. Older rows carry only the joined text.
const MINUS = /^\s*(без|-|−|no |not |without|ilma|fără|ei )/i;
const hiddenMod = (m) => (state.settings.hideModifiers ?? []).includes(m.replace(/\s*×\d+$/, '').trim().toLowerCase());
const addonsOf = (u) => (Array.isArray(u.addons) ? u.addons : u.modifiers && !u.note ? [u.modifiers] : []).filter((m) => !hiddenMod(m));
function modLine(m) {
  const [, name, qty] = m.match(/^(.*?)(?:\s*×(\d+))?$/s);
  const minus = MINUS.test(name);
  return `<span class="mod${minus ? ' minus' : ''}"><i>${minus ? '−' : '+'}</i>${esc(name.replace(/^\s*[-−]\s*/, ''))}${qty ? `<b>×${qty}</b>` : ''}</span>`;
}
const noteLine = (u) => (u.note ? `<span class="note${ALERT.test(u.note) ? ' alert' : ''}">${esc(u.note)}</span>` : '');
function modChips(u, expo = false) {
  const addons = addonsOf(u);
  if (expo) {
    const short = addons.length ? `<span class="mods short">${addons.map((m) => `<span${MINUS.test(m) ? ' class="minus"' : ''}>${esc(m)}</span>`).join(', ')}</span>` : '';
    return short + noteLine(u);
  }
  const lines = addons.map(modLine).join('');
  const note = noteLine(u);
  return lines || note ? `<span class="mods">${lines}${note}</span>` : '';
}

function groupUnits(list) {
  // Bars: beer (40 s) above cocktails (3 min), so the waiter can carry the quick ones at once.
  if (state.station.display?.quick_first) list = [...list].sort((a, b) => (a.norm_seconds ?? 1e9) - (b.norm_seconds ?? 1e9));
  if (!state.station.group_items) return list.map((u) => [u]);
  const groups = new Map();
  for (const u of list) {
    const k = [u.item_key, u.status, u.taken_by, u.ready_by, u.qty, isHeld(u) ? 'held' : '', u.guest_number ?? ''].join('|');
    groups.set(k, [...(groups.get(k) ?? []), u]);
  }
  return [...groups.values()];
}

function unitRow(group, opts = {}) {
  const { expo } = opts;
  const u = group[0];
  const pend = pendingUnits();
  const li = document.createElement('li');
  const held = isHeld(u);
  li.className = `unit ${u.status}${held ? ' held' : ''}${u.taken_by === state.current ? ' mine' : ''}${group.some((x) => pend.has(x.id)) ? ' pending' : ''}`;
  const who = u.status === 'ready' ? t('readyBy', { name: u.ready_by_name }) : u.status === 'taken' ? t('took', { name: u.taken_by_name })
    : u.status === 'cancelled' ? t('cancel') : held ? `${t('courseN', { n: u.course })} · ${t('held')}` : (expo ? t('waits') : '');
  const n = group.length * (Number(u.qty) || 1);
  const qty = '';
  const count = n > 1 ? `<span class="count">${n}×</span>` : '';
  const station = expo && opts.stationLabel !== false && u.station_name ? `<span class="station">${esc(u.station_name)}</span>` : '';
  const mod = modChips(u, expo);
  // "norm" mode shows the per-portion timer against the norm; "guest" mode keeps one number on the card.
  const timer = u.status === 'taken' && u.taken_at && state.station.display?.wait_display === 'norm'
    ? `<span class="rtimer" data-taken="${esc(u.taken_at)}" data-norm="${u.norm_seconds ?? ''}"></span>` : '';
  if (state.filterKey && u.item_key === state.filterKey) li.classList.add('hl');
  const guest = u.guest_number ? `<span class="guest">${esc(t('guest', { n: u.guest_number }))}</span>` : '';
  // "start in m:ss": a short item waits so that it is ready together with the longest one in the card.
  const startIn = !expo && !held && u.status === 'new' && group.startAt ? `<span class="start-in" data-start="${esc(group.startAt)}"></span>` : '';
  const whoId = u.status === 'ready' ? u.ready_by : u.status === 'taken' ? u.taken_by : null;
  const meta = `${who && !(CLASSIC() && u.status !== 'cancelled' && !held) ? `<span class="who${whoId ? ' person' : ''}" style="--pc:${personColor(whoId)}">${esc(who)}${u.position && whoId ? ` · ${esc(u.position)}` : ''}</span>` : ''}${startIn}${timer}${guest}${station}`;
  const thumb = state.station.display?.photos && u.photo ? `<img class="thumb" src="${esc(u.photo)}" alt="" loading="lazy">` : '';
  li.innerHTML = `<span class="box"></span>${thumb}<span class="name">${count}<span class="nm">${esc(u.name)}${qty}</span>${mod}${meta ? `<span class="umeta">${meta}</span>` : ''}</span>${u.has_info ? `<button class="info has" title="${esc(t('recipe'))}" aria-label="${esc(t('recipe'))}">i</button>` : ''}`;
  // Hold a row: hand the portion to another station (the bar is swamped).
  if (!expo && isOpen(u) && (state.stations ?? []).length > 1) {
    let hold;
    li.onpointerdown = (e) => {
      if (e.target.closest('.info')) return;
      hold = setTimeout(async () => {
        if (!li.isConnected) return; // the board was redrawn under the finger
        li.dataset.held = '1';
        try { await onTransfer(group); } finally { setTimeout(() => delete li.dataset.held, 400); }
      }, 700);
    };
    li.onpointerup = li.onpointerleave = li.onpointercancel = () => clearTimeout(hold);
  }
  li.querySelector('.info')?.addEventListener('click', (e) => { e.stopPropagation(); openRecipe(u.product_id, group.length * Number(u.qty || 1)); });
  if (!expo && !held) li.onclick = () => { if (li.dataset.held) { delete li.dataset.held; return; } onRowTap(group); };
  return li;
}

const SERVICE = () => ({ 1: t('inHall'), 2: t('takeaway'), 3: t('delivery') });
// Delivery-service badge in its brand colour; dark or light text by brightness.
function aggBadge(a) {
  if (!a || !/^#[0-9a-f]{6}$/i.test(a.color)) return '';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(a.color.slice(i, i + 2), 16));
  const ink = 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#0A0D12' : '#FFFFFF';
  return `<span class="badge agg" style="background:${a.color};border-color:${a.color};color:${ink}">${esc(a.name)}</span>`;
}
// Wordmark badges for the delivery services and the venue's own site or app, drawn
// inline so they show with no internet. Chosen by the rule's name.
const LOGO_INK = { glovo: '#1B1B1B' };
function logoFor(a) {
  if (!a) return '';
  const n = String(a.name).toLowerCase();
  const key = ['wolt', 'bolt', 'glovo', 'foodora', 'fudy'].find((k) => n.includes(k)) || (/app|сайт|site|web|онлайн|online/.test(n) ? 'app' : null);
  if (!key) return '';
  const color = /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : '#4C8DFF';
  const ink = LOGO_INK[key] ?? '#FFFFFF';
  const word = { wolt: 'wolt', bolt: 'bolt', glovo: 'glovo', foodora: 'foodora', fudy: 'fudy', app: 'APP' }[key];
  const w = key === 'foodora' ? 92 : key === 'app' ? 64 : 68;
  const phone = key === 'app' ? `<rect x="9" y="5" width="11" height="18" rx="2.5" fill="none" stroke="${ink}" stroke-width="2"/><circle cx="14.5" cy="20" r="1.2" fill="${ink}"/>` : '';
  const x = key === 'app' ? 26 : 8;
  return `<svg class="logo" viewBox="0 0 ${w} 28" aria-label="${esc(a.name)}"><rect width="${w}" height="28" rx="7" fill="${color}"/>${phone}<text x="${x}" y="20" font-family="system-ui, Arial, sans-serif" font-weight="800" font-size="${key === 'app' ? 15 : 18}" letter-spacing="-.5" fill="${ink}">${word}</text></svg>`;
}
// The source strip under the header: logo, service name, the guest, the due time.
function sourceStrip(tk) {
  const a = tk.aggregator;
  if (!a) return '';
  // the title names the guest; the service is its wordmark next to the title (or a name badge without one)
  return `<span class="src">${logoFor(a) || aggBadge(a) || `<span class="badge">${esc(a.name)}</span>`}</span>`;
}
// A comment that is only the integration's "11:33 Bolt / Name" line is shown as the strip, not twice.
const SOURCE_LINE = /^\s*(PREORDER\s+)?\d{1,2}:\d{2}\s+[^/]+?\s*\/\s*.+?\s*$/i;
const commentHtml = (tk) => {
  if (!tk.comment) return '';
  let text = tk.comment;
  if (tk.aggregator?.source && SOURCE_LINE.test(tk.comment)) {
    // the integration line is the strip; what the service appended after it ("(Dish: no tomatoes)")
    // stays, unless a line of the card already shows that note
    const extra = tk.aggregator.extra;
    if (!extra) return '';
    const note = extra.replace(/^\((.+?):\s*(.+)\)$/s, '$2');
    if ((tk.units ?? []).some((u) => u.modifiers && (u.modifiers.includes(note) || note.includes(u.modifiers)))) return '';
    text = extra.replace(/^\((.+)\)$/s, '$1');
  }
  return `<div class="comment${ALERT.test(text) ? ' alert' : ''}">${ALERT.test(text) ? '⚠ ' : ''}${esc(text)}</div>`;
};
const orderNo = (t) => String(Number(t.transaction_id) % 1000).padStart(3, '0');
function ticketTitle(tk) {
  if (tk.aggregator && !tk.table_name) return tk.aggregator.client || tk.aggregator.name;
  if (state.quickService) return t('order', { n: orderNo(tk) });
  return tk.table_name ? t('table', { t: tk.table_name }) : t('check', { n: tk.transaction_id });
}
const CLASSIC = () => state.settings.accounting === 'off';
// Put a finished card back in progress: the pass asks who takes it back, a
// prep station gives everyone on shift here their own marks back.
async function undoDone(tk, expo = state.station?.kind === 'expo') {
  if (expo) {
    const who = await pickStaff(t('backPassWho', { what: ticketTitle(tk) }), tk.served_by);
    if (who && await confirmBox(t('backPass', { what: ticketTitle(tk) }))) { enqueueOp(`/tickets/${tk.id}/serve`, { undo: true }, who); return true; }
    return false;
  }
  // Undo only your own marks, and only inside the undo window: everyone on shift here gets theirs back.
  const now = Date.now() + state.serverOffset;
  const marks = new Map();
  let late = 0;
  for (const u of tk.units.filter((x) => x.status === 'ready')) {
    const who = state.staff.find((s) => s.id === u.ready_by);
    if (!who) continue;
    if ((now - new Date(u.ready_at)) / 1000 > state.settings.undoWindowSec) { late++; continue; }
    marks.set(who, [...(marks.get(who) ?? []), u.id]);
  }
  if (!marks.size) { toast(t(late ? 'undoLate' : 'notYours'), 'info'); return false; }
  if (CLASSIC() || await confirmBox(t('backBoard', { what: ticketTitle(tk) }))) { for (const [who, ids] of marks) enqueue('undo', ids, who); return true; }
  return false;
}

// ---- archive of what this screen finished since the business day began ---------------------------
let doneCache = [];
const doneSheetOpen = () => !$('doneSheet').classList.contains('hidden');
async function openDone() {
  $('doneTitle').textContent = t('doneTitle', { n: '…' });
  $('doneSearch').placeholder = t('doneSearch');
  $('doneList').innerHTML = '';
  doneDay = 0; doneWho = null;
  closeDoneCard();
  renderDoneTools();
  $('doneSheet').classList.remove('hidden');
  await refreshDone();
  if (window.matchMedia?.('(pointer: fine)').matches) $('doneSearch').focus({ preventScroll: true });
}
// The archive of the screen: a business day (today, yesterday, the day before), a filter
// by person, a search, the day's totals, orders grouped by hour.
let doneDay = 0;
let doneWho = null;
async function refreshDone() {
  if (!doneSheetOpen()) return;
  const day = doneDay;
  let list;
  try { list = (await api(`/done?day=${day}`)).tickets; } catch (e) { toast(e.message); return; }
  if (day !== doneDay) return; // another day was chosen meanwhile
  doneCache = list;
  renderDone();
}
function renderDoneTools() {
  const days = $('doneDays');
  days.innerHTML = [t('dayToday'), t('dayYesterday'), t('dayBefore')].map((label, i) => `<button class="${i === doneDay ? 'on' : ''}" data-day="${i}">${esc(label)}</button>`).join('');
  days.querySelectorAll('[data-day]').forEach((b) => { b.onclick = () => { doneDay = Number(b.dataset.day); doneWho = null; doneCache = []; closeDoneCard(); renderDoneTools(); renderDone(); refreshDone(); }; });
}
const hhmm = (iso) => new Date(iso).toLocaleTimeString(lang === 'en' ? 'en-GB' : lang === 'et' ? 'et-EE' : 'ru-RU', { hour: '2-digit', minute: '2-digit' });
function renderDone() {
  const q = $('doneSearch').value.trim().toLowerCase();
  $('doneTitle').textContent = doneDay ? t('archiveTitle', { n: doneCache.length }) : t('doneTitle', { n: doneCache.length });
  const list = $('doneList');
  list.innerHTML = '';
  const expo = state.station?.kind === 'expo';
  // people of the day: who made (the pass: who served), each in their colour
  const people = new Map();
  for (const tk of doneCache) {
    if (expo) { if (tk.served_by) people.set(tk.served_by, tk.served_by_name); continue; }
    for (const u of tk.units) if (u.ready_by && u.status === 'ready') people.set(u.ready_by, u.ready_by_name);
  }
  const pe = $('donePeople');
  pe.innerHTML = people.size > 1 && !CLASSIC() ? [`<button class="${doneWho ? '' : 'on'}" data-who="">${esc(t('allPeople'))}</button>`,
    ...[...people].map(([id, name]) => `<button class="${doneWho === id ? 'on' : ''}" data-who="${id}" style="--pc:${personColor(id)}">${esc(name ?? '')}</button>`)].join('') : '';
  pe.querySelectorAll('[data-who]').forEach((b) => { b.onclick = () => { doneWho = b.dataset.who ? Number(b.dataset.who) : null; renderDone(); }; });
  const mine = (tk) => !doneWho || (expo ? tk.served_by === doneWho : tk.units.some((u) => u.ready_by === doneWho));
  const rows = doneCache.filter((tk) => mine(tk) && (!q || [ticketTitle(tk), tk.table_name, String(tk.transaction_id), orderNo(tk), tk.client_name, tk.waiter_name, tk.served_by_name,
    ...tk.units.map((u) => `${u.name} ${u.modifiers ?? ''} ${u.ready_by_name ?? ''} ${u.taken_by_name ?? ''}`)].some((x) => String(x ?? '').toLowerCase().includes(q))));
  // the totals of what is shown
  const portions = rows.reduce((n, tk) => n + tk.units.filter((u) => u.status === 'ready' && (!doneWho || expo || u.ready_by === doneWho)).length, 0);
  const secs = rows.map((tk) => (tk.done_at ? (new Date(tk.done_at) - new Date(tk.created_at)) / 1000 : 0)).filter((x) => x > 0);
  $('doneSum').textContent = rows.length ? t('doneSum', { n: rows.length, p: portions, avg: fmt(secs.reduce((a, b) => a + b, 0) / Math.max(1, secs.length)) }) : '';
  if (!rows.length) { list.innerHTML = `<div class="done-empty">${esc(t(doneCache.length ? 'doneNone' : 'doneEmpty'))}</div>`; return; }
  let hour = null;
  for (const tk of rows) {
    const h = tk.done_at ? hhmm(tk.done_at).slice(0, 2) : null;
    if (h !== hour) { hour = h; if (h) list.insertAdjacentHTML('beforeend', `<div class="done-hour">${esc(h)}:00</div>`); }
    const b = document.createElement('button');
    b.className = 'done-row';
    const live = tk.units.filter((u) => u.status !== 'cancelled');
    const makers = [...new Map(live.filter((u) => u.ready_by).map((u) => [u.ready_by, u.ready_by_name])).entries()];
    const who = expo ? (tk.served_by_name ? `<span class="person" style="--pc:${personColor(tk.served_by)}">${esc(tk.served_by_name)}</span>` : '')
      : (makers.length && !CLASSIC() ? makers.map(([id, name]) => `<span class="person" style="--pc:${personColor(id)}">${esc(name ?? '')}</span>`).join(' ') : '');
    const tookSec = tk.done_at ? (new Date(tk.done_at) - new Date(tk.created_at)) / 1000 : 0;
    const took = tookSec > 0 ? fmt(tookSec) : '';
    // Portions are stored one per row; the archive reads better as "2× Мохито".
    const groups = new Map();
    for (const u of tk.units) {
      const k = `${u.status === 'cancelled' ? 'x' : 'ok'}|${u.name}|${u.modifiers ?? ''}`;
      const g = groups.get(k) ?? { ...u, qty: 0 };
      g.qty += Number(u.qty) || 1;
      groups.set(k, g);
    }
    const items = [...groups.values()].map((u) => u.status === 'cancelled'
      ? `<s>${u.qty > 1 ? `${u.qty}× ` : ''}${esc(u.name)}</s>`
      : `<b>${u.qty > 1 ? `${u.qty}× ` : ''}${esc(u.name)}</b>${u.modifiers ? ` <i>${esc(u.modifiers)}</i>` : ''}`).join(' · ');
    b.innerHTML = `<span class="when">${tk.done_at ? hhmm(tk.done_at) : ''}${took ? `<small>${esc(t('doneIn', { t: took }))}</small>` : ''}</span>
      <span class="ttl">${esc(ticketTitle(tk))}${tk.round > 1 ? ` · ${esc(t('addition'))}` : ''}${tk.aggregator ? ` · ${esc(tk.aggregator.name)}` : ''}${tk.waiter_name && !expo ? ` <span class="seller" style="--pc:${personColor(tk.seller_id)}">${esc(tk.waiter_name)}</span>` : ''}</span>
      <span class="who">${who}</span>
      <span class="items">${items}</span>`;
    b.onclick = () => showDoneCard(tk);
    list.appendChild(b);
  }
}

// The full card of a finished order: every portion with who made it and when,
// the recipe button, and one big button to put it back in progress.
let doneShown = null;
function showDoneCard(tk) {
  doneShown = tk;
  const expo = state.station?.kind === 'expo';
  $('doneList').classList.add('hidden'); $('doneSearch').classList.add('hidden');
  $('doneCard').classList.remove('hidden');
  $('doneBackList').textContent = t('doneBackList');
  $('doneUndo').textContent = t(expo ? 'doneUndoPass' : 'doneUndo');
  const live = tk.units.filter((u) => u.status !== 'cancelled');
  const meta = [
    state.quickService && tk.table_name ? t('table', { t: tk.table_name }) : null,
    t('check', { n: tk.transaction_id }), tk.waiter_name || null, tk.tablet_id ? t('register', { n: tk.tablet_id }) : null,
    tk.hall_name || null, !state.quickService && tk.guests ? t('guests', { n: tk.guests }) : null,
    t('openedAt', { t: hhmm(tk.created_at) }), tk.done_at ? t(expo ? 'servedAt' : 'doneAt', { t: hhmm(tk.done_at) }) : null,
    tk.notified_at ? t('notifiedAt', { t: hhmm(tk.notified_at) }) : null,
  ].filter(Boolean).map(esc).join(' · ');
  const art = $('doneTicket');
  art.innerHTML = `<div class="t-head">
      <div class="t-row"><span class="table">${esc(ticketTitle(tk))}${sourceStrip(tk)}${tk.round > 1 ? `<span class="badge">${t('addition')}</span>` : ''}${state.quickService && SERVICE()[tk.service_mode] && !tk.aggregator ? `<span class="badge svc s${tk.service_mode}">${SERVICE()[tk.service_mode]}</span>` : ''}</span>
        <span class="timer">${esc(t('doneIn', { t: fmt(Math.max(0, (new Date(tk.done_at ?? tk.created_at) - new Date(tk.created_at)) / 1000)) }))}</span></div>
      <div class="meta">${meta}</div></div>
    ${commentHtml(tk)}
    <ul class="units"></ul>`;
  const ul = art.querySelector('ul');
  const grouped = new Map();
  for (const u of tk.units) {
    const k = [u.status, u.name, u.modifiers ?? '', u.ready_by ?? '', u.ready_at ? hhmm(u.ready_at) : ''].join('|');
    const g = grouped.get(k);
    if (g) g.qty = (Number(g.qty) || 1) + (Number(u.qty) || 1); else grouped.set(k, { ...u, qty: Number(u.qty) || 1 });
  }
  for (const u of grouped.values()) {
    const li = document.createElement('li');
    li.className = `unit ${u.status}`;
    const took = u.taken_by && u.taken_by !== u.ready_by && !CLASSIC() ? `${t('took', { name: u.taken_by_name })} · ` : '';
    const who = u.status === 'ready' && u.ready_by_name && !CLASSIC() ? `${took}${t('readyBy', { name: u.ready_by_name })}${u.position ? ` · ${u.position}` : ''}` : u.status === 'cancelled' ? t('cancel') : '';
    const when = u.status === 'ready' && u.ready_at ? `<span class="when">${esc(u.taken_at && u.taken_at !== u.ready_at && !CLASSIC() ? `${t('takenAt', { t: hhmm(u.taken_at) })} · ` : '')}${esc(t('doneAt', { t: hhmm(u.ready_at) }))}</span>` : '';
    const station = expo && u.station_name ? `<span class="station">${esc(u.station_name)}</span>` : '';
    const mod = modChips(u);
    const n = Number(u.qty) || 1;
    li.innerHTML = `<span class="box">${u.status === 'ready' ? '✓' : ''}</span><span class="name">${n > 1 ? `<span class="count">${n}×</span>` : ''}<span class="nm">${esc(u.name)}</span>${mod}<span class="umeta">${who ? `<span class="who${u.ready_by ? ' person' : ''}" style="--pc:${personColor(u.ready_by)}">${esc(who)}</span>` : ''}${when}${station}</span></span>${u.has_info ? `<button class="info has" title="${esc(t('recipe'))}" aria-label="${esc(t('recipe'))}">i</button>` : ''}`;
    li.querySelector('.info')?.addEventListener('click', (e) => { e.stopPropagation(); openRecipe(u.product_id, n); });
    ul.appendChild(li);
  }
  $('doneUndo').disabled = !live.length || doneDay > 0;
  $('doneUndo').title = doneDay > 0 ? t('doneUndoLate') : '';
}
function closeDoneCard() {
  doneShown = null;
  $('doneCard').classList.add('hidden');
  $('doneList').classList.remove('hidden'); $('doneSearch').classList.remove('hidden');
}
$('doneBackList').onclick = closeDoneCard;
$('doneUndo').onclick = async () => {
  if (!doneShown) return;
  if (!(await undoDone(doneShown, state.station?.kind === 'expo'))) return;
  closeDoneCard();
  $('doneSheet').classList.add('hidden');
  loadBoard();
};
$('doneOpen').onclick = openDone;
$('doneClose').onclick = () => $('doneSheet').classList.add('hidden');
$('doneSheet').onclick = (e) => { if (e.target.id === 'doneSheet') $('doneSheet').classList.add('hidden'); };
$('doneSearch').oninput = renderDone;

const ageSec = (tk) => (Date.now() + state.serverOffset - new Date(tk.created_at)) / 1000;
const isOverdue = (tk) => (tk.due_at ? new Date(tk.due_at) - (Date.now() + state.serverOffset) < 0 : ageSec(tk) >= state.settings.criticalMinutes * 60);

function render() {
  renderStatus();
  const expo = state.station.kind === 'expo';
  $('stationName').textContent = state.station.name;
  const board = $('board');
  const d = state.station.display ?? {};
  let active = state.tickets.filter((tk) => !tk.done);
  const done = state.tickets.filter((tk) => tk.done);
  // Rush first. A delivery with a due time takes the place of an order placed
  // (due − critical minutes) ago. Then overdue first if the venue wants it, else arrival.
  const slot = (tk) => (tk.due_at ? new Date(tk.due_at) - state.settings.criticalMinutes * 60000 : new Date(tk.created_at));
  active = [...active].sort((a, b) => (b.rush ? 1 : 0) - (a.rush ? 1 : 0)
    || (d.order === 'late_first' ? (isOverdue(b) ? 1 : 0) - (isOverdue(a) ? 1 : 0) : 0)
    || slot(a) - slot(b) || a.id - b.id);
  // Preorders: everything still waiting for its start sits in its own lane.
  const isPre = (tk) => tk.due_at && tk.units.some(isHeld) && tk.units.every((u) => isHeld(u) || u.status === 'cancelled');
  const pre = active.filter(isPre);
  active = active.filter((tk) => !isPre(tk));
  // One person's orders only: what they rang up, took or made.
  if (state.filterWho) {
    const who = state.filterWho;
    const mine = (tk) => tk.seller_id === who || tk.units.some((u) => u.taken_by === who || u.ready_by === who);
    const before = active.length + pre.length;
    active = active.filter(mine);
    pre.splice(0, pre.length, ...pre.filter(mine));
    const all = $('whoAll');
    const hidden = before - active.length - pre.length;
    if (all) all.textContent = `✕ ${hidden ? t('whoHidden', { n: hidden }) : t('whoAll')}`;
  }
  renderStrip(active);

  board.innerHTML = '';
  board.classList.toggle('batches', !expo && d.mode === 'batches');
  board.classList.toggle('split', !expo && d.mode === 'split');
  if (!expo && d.mode === 'batches') {
    const rows = document.createElement('div'); rows.className = 'rows'; board.appendChild(rows);
    renderBatches(active, rows);
  } else {
  let cards;
  if (!expo && d.mode === 'split') {
    cards = document.createElement('div'); cards.className = 'split-left';
    const right = document.createElement('div'); right.className = 'split-right';
    board.append(cards, right);
    renderBatches(active, right);
  } else {
    cards = document.createElement('div'); cards.className = 'cards'; board.appendChild(cards);
  }
  // Fixed columns when the venue chose a number; otherwise as many as fit the width.
  cards.style.gridTemplateColumns = d.columns && d.columns !== 'auto' ? `repeat(${Number(d.columns)}, minmax(0, 1fr))` : '';
  // A taken portion, by the station's choice: stays (inline), sinks grey (bottom),
  // leaves the card (hide) or moves to the taker's column (lane).
  // 'hide' left a taken portion nowhere to be marked: it goes to the taker's column now.
  // On a phone the columns do not fit: taken portions stay on the card there.
  let takenView = expo ? 'inline' : (d.taken_view ?? 'inline');
  if (takenView === 'hide') takenView = 'lane';
  if (takenView === 'lane' && window.matchMedia?.('(max-width: 600px)').matches) takenView = 'inline';
  const takenAway = takenView === 'hide' || takenView === 'lane';
  renderLanes(takenView === 'lane' ? active : null);
  for (const tk of active) {
    if (takenAway && !tk.units.some((u) => (isActive(u) && u.status !== 'taken') || isHeld(u) || (u.status === 'cancelled' && !u.cancel_ack))) continue;
    const open = tk.units.filter(isActive);
    const heldUnits = tk.units.filter(isHeld);
    const live = tk.units.filter((u) => u.status !== 'cancelled');
    const readyCnt = live.filter((u) => u.status === 'ready').length;
    const card = document.createElement('article');
    card.className = `ticket svc${tk.service_mode || 1}${tk.rush ? ' rush' : ''}`;
    if (tk.aggregator?.color) card.style.setProperty('--stripe', tk.aggregator.color);
    card.dataset.created = tk.created_at;
    card.dataset.tid = String(tk.id);
    if (tk.due_at) card.dataset.due = tk.due_at;
    if (expo && live.length && readyCnt === live.length) {
      card.classList.add('all-ready');
      // "dying on the pass": everything is ready, nobody takes it
      const readyAt = live.map((u) => u.ready_at).filter(Boolean).sort().at(-1);
      if (readyAt) card.dataset.readyAt = readyAt;
    }
    if (state.flash.has(tk.id)) card.classList.add('flash');
    if (takenView === 'bottom') card.classList.add('taken-bottom');
    if (state.filterKey && !tk.units.some((u) => u.item_key === state.filterKey && isOpen(u))) card.classList.add('dim');
    else if (!open.length && !heldUnits.length && !expo) card.classList.add('cancelled');
    // Header: what the cook reads from across the kitchen. Check number, register and
    // hall go to a quiet footer; the waiter, service type and guests stay up top.
    const svc = SERVICE()[tk.service_mode];
    const metaBits = [
      tk.due_at ? `<b class="due">${esc(t('due', { t: hhmm(tk.due_at) }))}</b>` : null,
      lastMessageTag(tk),
      state.quickService && tk.table_name ? esc(t('table', { t: tk.table_name })) : null,
      tk.aggregator ? sourceStrip(tk) : null,
      !tk.aggregator && svc && (state.quickService || Number(tk.service_mode) > 1) ? `<span class="badge svc s${tk.service_mode}">${esc(svc)}</span>` : null,
      tk.aggregator ? null : tk.waiter_name ? `<span class="waiter${tk.seller_id ? ' seller' : ''}" style="--pc:${personColor(tk.seller_id)}">${esc(tk.waiter_name)}</span>` : null,
      !tk.aggregator && tk.client_name ? esc(tk.client_name) : null,
      !state.quickService && tk.guests ? esc(t('guests', { n: tk.guests })) : null,
      expo ? esc(t('readyOf', { a: readyCnt, b: live.length })) : null,
    ].filter(Boolean);
    card.innerHTML = `
      <div class="t-head">
        <div class="t-row"><span class="table"><span class="idx"></span>${esc(ticketTitle(tk))}${tk.rush ? `<span class="badge rush">${t('rush')}</span>` : ''}${tk.round > 1 ? `<span class="badge">${t('addition')}</span>` : ''}${state.flash.has(tk.id) ? `<span class="badge chg">${t('changed')}</span>` : ''}</span>
          <span class="timer"></span></div>
        ${metaBits.length ? `<div class="meta">${metaBits.join('<span class="sep">·</span>')}</div>` : ''}
      </div>
      ${commentHtml(tk)}
      <ul class="units"></ul>
      <div class="t-actions"></div>`;
    const ul = card.querySelector('.units');
    let groups = groupUnits(expo ? live : tk.units);
    if (takenAway) groups = groups.filter((g) => g[0].status !== 'taken');
    else if (takenView === 'bottom') {
      const rank = (g) => (g[0].status === 'taken' ? 1 : g[0].status === 'ready' ? 2 : 0);
      groups = groups.map((g, i) => [g, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([g]) => g);
    }
    // Stagger: the longest open item starts now; shorter ones start later so all finish together.
    if (!expo && d.stagger !== false) {
      const timed = groups.filter((g) => isActive(g[0]) && g[0].norm_seconds > 0);
      const longest = Math.max(0, ...timed.map((g) => Number(g[0].norm_seconds)));
      for (const g of timed.filter((x) => x[0].status === 'new')) {
        const gap = longest - Number(g[0].norm_seconds);
        if (gap >= 120) g.startAt = new Date(new Date(g[0].fired_at ?? g[0].created_at).getTime() + gap * 1000).toISOString();
      }
    }
    // Guests: when the waiter numbered them, rows are grouped under "Гость 1 / Гость 2".
    const byGuest = groups.some((g) => g[0].guest_number);
    // The pass: rows under one header per station, the station still cooking first;
    // what is ready sinks to the bottom of its group, what the pass waits for is on top.
    const stationNames = new Set(groups.map((g) => g[0].station_name ?? ''));
    const byStation = expo && !byGuest && stationNames.size > 1;
    const isReady = (g) => g[0].status === 'ready';
    const stationDone = (name) => groups.filter((g) => (g[0].station_name ?? '') === name).every(isReady);
    const ordered = byGuest ? [...groups].sort((a, b) => (a[0].guest_number ?? 99) - (b[0].guest_number ?? 99))
      : byStation ? [...groups].sort((a, b) => Number(stationDone(a[0].station_name ?? '')) - Number(stationDone(b[0].station_name ?? ''))
        || String(a[0].station_name ?? '').localeCompare(String(b[0].station_name ?? '')) || Number(isReady(a)) - Number(isReady(b)))
      : expo ? [...groups].sort((a, b) => Number(isReady(a)) - Number(isReady(b))) : groups;
    let lastGuest = null; let lastStation = null;
    for (const g of ordered) {
      if (byGuest && g[0].guest_number && g[0].guest_number !== lastGuest) {
        lastGuest = g[0].guest_number;
        ul.insertAdjacentHTML('beforeend', `<li class="guest-head">${esc(t('guestHead', { n: lastGuest }))}</li>`);
      }
      if (byStation && (g[0].station_name ?? '') !== lastStation) {
        lastStation = g[0].station_name ?? '';
        ul.insertAdjacentHTML('beforeend', `<li class="guest-head station-head${stationDone(lastStation) ? ' st-ready' : ''}">${esc(lastStation)}</li>`);
      }
      ul.appendChild(unitRow(g, { expo, stationLabel: expo && stationNames.size > 1 && !byStation }));
    }
    // Classic KDS: the whole header is the "bump" target, like a bump bar key.
    const head = card.querySelector('.t-head');
    if (CLASSIC() && !expo && open.length) head.onclick = () => { if (!head.dataset.held) onAllReady(tk); };
    // Hold the header: flag the order as rush (or clear it).
    let hold;
    // the finger may lift on a redrawn card, so the release is caught on the window
    head.onpointerdown = () => {
      const cancel = () => { clearTimeout(hold); window.removeEventListener('pointerup', cancel); window.removeEventListener('pointercancel', cancel); };
      window.addEventListener('pointerup', cancel); window.addEventListener('pointercancel', cancel);
      hold = setTimeout(async () => {
      cancel();
      head.dataset.held = '1';
      const what = ticketTitle(tk);
      // the header's menu: tell the waiter something, or flag the order as rush
      const pick = await pickOption(what, [{ id: 'msg', name: t('msgBtn') }, { id: 'rush', name: t(tk.rush ? 'rushOffBtn' : 'rushOnBtn') }]);
      if (pick?.id === 'msg') onMessage(tk);
      else if (pick?.id === 'rush') api(`/transactions/${tk.tx_id}/rush`, { rush: !tk.rush }).then(loadBoard).catch((e) => toast(e.message));
      setTimeout(() => delete head.dataset.held, 400);
    }, 700); };
    head.onpointerleave = () => clearTimeout(hold);

    const actions = card.querySelector('.t-actions');
    const b = document.createElement('button');
    const nextCourse = heldUnits.length ? Math.min(...heldUnits.map((u) => u.course)) : null;
    if (expo) {
      b.textContent = t('served');
      b.className = readyCnt === live.length ? 'primary' : 'secondary';
      b.onclick = () => onServe(tk);
    } else if (open.length) {
      const shown = takenAway ? open.filter((u) => u.status !== 'taken') : open;
      b.textContent = shown.length > 1 ? t('allReady', { n: shown.length }) : t('ready');
      b.onclick = () => onAllReady(tk, { skipTaken: takenAway });
    } else if (nextCourse) {
      b.textContent = t('fire', { n: nextCourse });
      b.className = 'fire';
      b.onclick = () => onFire(tk, nextCourse);
    } else {
      b.className = 'dismiss';
      b.textContent = live.length ? t('cancelledRemove') : t('orderCancelled');
      b.onclick = () => api(`/tickets/${tk.id}/dismiss`, {}).then(loadBoard).catch((e) => toast(e.message));
    }
    actions.appendChild(b);
    // A held course behind open portions: a second, quieter button to fire it early.
    if (nextCourse && (open.length || expo)) {
      const f = document.createElement('button');
      f.className = 'fire secondary';
      f.textContent = t('fire', { n: nextCourse });
      f.onclick = () => onFire(tk, nextCourse);
      actions.appendChild(f);
    }
    cards.appendChild(card);
  }
  }
  renderPreLane(pre);

  const strip = $('doneStrip');
  strip.innerHTML = '';
  for (const tk of done.slice(-1)) {
    const d = document.createElement('button');
    d.className = 'done';
    const names = expo ? (tk.served_by_name ?? '')
      : [...new Set(tk.units.filter((u) => u.ready_by_name).map((u) => u.ready_by_name))].join(', ');
    const doneAt = tk.served_at ?? tk.units.map((u) => u.ready_at).filter(Boolean).sort().at(-1);
    d.innerHTML = `<b>✓</b> ${esc(ticketTitle(tk))}${tk.aggregator ? ` · ${esc(tk.aggregator.name)}` : ''}${names ? ` · ${esc(names)}` : ''}${doneAt ? `<span class="when">${esc(hhmm(doneAt))}</span>` : ''}`;
    d.onclick = () => undoDone(tk, expo);
    strip.appendChild(d);
  }
  // An empty board on a fresh screen says what it is connected to and how to get a first card.
  $('empty').innerHTML = `${esc(t('noOrders'))}${state.venueName ? `<br><small>${esc(t('emptyHint', { venue: state.venueName, station: state.station?.name ?? '' }))}</small>` : ''}`;
  // "no orders" only once the first board arrived: before that the station is not known yet
  $('empty').classList.toggle('hidden', !state.lastBoardOkAt || active.length + pre.length > 0);
  state.flash = new Set();
  tick();
}

// Top strip: what the cook needs to know without reading the cards.
function renderStrip(active) {
  const overdue = active.filter(isOverdue).length;
  const waits = active.map(ageSec);
  const avg = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0;
  const oldest = waits.length ? Math.max(...waits) : 0;
  $('strip').innerHTML = `<span><b>${active.length}</b> ${esc(t('inWork'))}</span>` +
    (overdue ? `<span class="late"><b>${overdue}</b> ${esc(t('overdue'))}</span>` : '') +
    (active.length ? `<span class="avg">${esc(t('avgWait'))} <b>${fmt(avg)}</b></span><span class="old">${esc(t('oldest'))} <b>${fmt(oldest)}</b></span>` : '') +
    ((state.stop ?? []).length ? `<span class="stop">${esc(t('stop'))}: ${state.stop.map((i) => `<button class="stop-chip" data-stop="${i.product_id}">${esc(i.name)} ✕</button>`).join('')}</span>` : '') +
    `<span class="more" id="moreHint"></span>`;
  $('strip').querySelectorAll('[data-stop]').forEach((b) => { b.onclick = () => onStopClear(state.stop.find((i) => String(i.product_id) === b.dataset.stop)); });
}

function renderStatus() {
  const el = $('status');
  const h = state.health;
  let text; let ok = false;
  if (!state.online) text = t('offline');
  else if (!h?.ok) text = h?.lastError ? t('posDown') : t('waitingSync');
  else { ok = true; text = t('online'); }
  if (state.queue.length) text += ` · ${t('unsent', { n: state.queue.length })}`;
  el.className = `status ${ok && !state.queue.length ? 'ok' : 'bad'}`;
  $('statusText').textContent = text;
}

function tick() {
  const now = Date.now() + state.serverOffset;
  $('clock').textContent = new Date(now).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  let i = 0; let hidden = 0; let anyOverdue = false; let anyStale = false;
  const boardRect = $('board').getBoundingClientRect();
  const offscreen = (r) => r.top >= boardRect.bottom - 8 || r.bottom <= boardRect.top + 8;
  const activeCards = document.querySelectorAll('#board .ticket, #board .batch').length;
  for (const card of document.querySelectorAll('#board .ticket, #board .batch')) {
    const sec = (now - new Date(card.dataset.created)) / 1000;
    let crit;
    if (card.dataset.due) {
      // A due time: count down to it; late is critical, close is a warning.
      const left = (new Date(card.dataset.due) - now) / 1000;
      card.querySelector('.timer').textContent = left >= 0 ? fmt(left) : t('dueLate', { t: fmt(-left) });
      crit = left < 0;
      card.classList.toggle('warn', !crit && left < state.settings.criticalMinutes * 60);
    } else {
      card.querySelector('.timer').textContent = fmt(sec);
      card.classList.toggle('warn', sec >= state.settings.warnMinutes * 60 && sec < state.settings.criticalMinutes * 60);
      crit = sec >= state.settings.criticalMinutes * 60;
    }
    card.classList.toggle('crit', crit);
    anyOverdue ||= crit;
    // ready but not served: after pass_alert_min the pass card turns stale and nags
    const alertMin = Number(state.settings.passAlertMin ?? 5);
    if (card.dataset.readyAt && alertMin > 0) {
      const waited = (now - new Date(card.dataset.readyAt)) / 1000;
      const stale = waited >= alertMin * 60;
      card.classList.toggle('stale', stale);
      const tag = card.querySelector('.timer');
      if (stale && tag) { tag.textContent = fmt(waited); tag.dataset.label = t('waitingPass', { t: '' }).trim(); }
      if (stale) anyStale = true;
    }
    const idx = card.querySelector('.idx'); if (idx) idx.textContent = ++i <= 9 ? String(i) : '';
    // Off the visible part of the board: the strip says how many, the banner names the new ones.
    const r = card.getBoundingClientRect();
    const off = offscreen(r);
    if (off) hidden++;
    if (!off && card.dataset.tid) state.unseenBelow.delete(Number(card.dataset.tid));
  }
  const more = $('moreHint'); if (more) more.textContent = hidden ? t('more', { n: hidden }) : '';
  state.hiddenSince = hidden ? (state.hiddenSince || now) : 0;
  // A fresh order that nobody can see yet: a loud banner at the bottom edge; the board
  // scrolls to it by itself once the screen has been idle for ten seconds.
  const unseen = [...state.unseenBelow].map((id) => state.tickets.find((x) => x.id === id)).filter((x) => x && !x.done);
  state.unseenBelow = new Set(unseen.map((x) => x.id));
  const banner = $('below');
  if (unseen.length) {
    banner.textContent = unseen.length === 1 ? t('belowNew', { what: ticketTitle(unseen[0]) }) : t('belowMany', { n: unseen.length });
    banner.classList.remove('hidden');
    banner.onclick = () => { state.lastTouchAt = now; document.querySelector(`#board [data-tid="${unseen[0].id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    if (now - state.lastTouchAt > 10000 && now - state.autoScrollAt > 10000) {
      state.autoScrollAt = now;
      document.querySelector(`#board [data-tid="${unseen[0].id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  } else {
    banner.classList.add('hidden');
    // shown by itself, nobody touched the screen: go back to the oldest orders
    if (state.autoScrollAt && now - state.autoScrollAt > 8000 && now - state.lastTouchAt > 10000) { state.autoScrollAt = 0; $('board').scrollTo({ top: 0, behavior: 'smooth' }); }
  }
  // More cards than fit: the compact view (no footer, tighter rows) until the queue shrinks again.
  if (hidden && !document.documentElement.classList.contains('compact')) { document.documentElement.classList.add('compact'); state.compactAt = activeCards; }
  else if (!hidden && document.documentElement.classList.contains('compact') && activeCards < state.compactAt - 1) { document.documentElement.classList.remove('compact'); state.compactAt = 0; }
  // Few orders and room to spare: the cards grow a size so they read from further away.
  // Once a grown board stops fitting, it shrinks back and stays so until an order leaves.
  const root = document.documentElement; const cardsEl = document.querySelector('#board .cards');
  if (state.roomyLock && activeCards < state.roomyLock) state.roomyLock = 0;
  if (root.classList.contains('roomy')) {
    if (hidden || !cardsEl || activeCards > 4) { root.classList.remove('roomy'); if (hidden) state.roomyLock = activeCards; }
  } else if (cardsEl && activeCards && activeCards <= 4 && !hidden && !state.roomyLock && !root.classList.contains('compact')
    && store.get('kds_scale', 100) < 175 && cardsEl.offsetHeight * 1.3 < boardRect.height) root.classList.add('roomy');
  // Crossing the overdue line changes the order and the strip count: redraw once, not every second.
  const overdueNow = document.querySelectorAll('#board .ticket.crit').length;
  if (overdueNow !== state.overdueCount) { state.overdueCount = overdueNow; if (state.started) { render(); return; } }
  // Overdue orders keep calling until someone takes them.
  const rep = Number(state.station.display?.alert_repeat_min || 0);
  if (rep && anyOverdue && now - state.lastOverdueBeep > rep * 60e3) { state.lastOverdueBeep = now; play('overdue'); }
  // the pass hears about dying orders every two minutes until someone takes them
  if (anyStale && now - state.lastStaleBeep > 2 * 60e3) { state.lastStaleBeep = now; play('overdue'); }
  for (const el of document.querySelectorAll('.start-in')) {
    const left = (new Date(el.dataset.start) - now) / 1000;
    el.textContent = left > 0 ? t('startIn', { t: fmt(left) }) : t('startNow');
    el.classList.toggle('go', left <= 0);
    el.closest('.unit')?.classList.toggle('later', left > 0);
  }
  for (const el of document.querySelectorAll('.rtimer')) {
    const sec = (now - new Date(el.dataset.taken)) / 1000;
    const norm = Number(el.dataset.norm);
    el.textContent = norm ? `${fmt(sec)} / ${fmt(norm)}` : fmt(sec);
    el.classList.toggle('over', !!norm && sec > norm);
  }
}
setInterval(tick, 1000);

// ---- start-up ------------------------------------------------------------------
// Not connected yet: type the 6-digit code from the admin panel (Экраны).
function showUnpaired() {
  for (const id of state.timers ?? []) clearInterval(id); // no reloads while a code is being typed
  state.timers = [];
  $('start').classList.remove('hidden');
  $('startMsg').innerHTML = t('unpaired');
  $('startBtn').classList.add('hidden');
  $('pairForm').classList.remove('hidden');
  $('pairCode').focus();
}

async function pairWithCode(e, codeFromLink = null) {
  e?.preventDefault?.();
  $('pairError').textContent = '';
  try {
    const res = await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: codeFromLink ?? $('pairCode').value }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    store.set('kds_device', data.token);
    history.replaceState(null, '', location.pathname + location.search);
    location.reload();
  } catch (err) {
    $('pairError').textContent = err.message;
    if (codeFromLink) { showUnpaired(); $('pairCode').value = codeFromLink; }
  }
}

// A finger on the screen or a scroll: auto-scroll and version reloads wait.
document.addEventListener('pointerdown', () => { state.lastTouchAt = Date.now(); }, { capture: true, passive: true });
$('board').addEventListener('scroll', () => { state.lastTouchAt = Date.now(); }, { passive: true });
// Script errors on a tablet are invisible to everyone: keep the last few and send them.
window.addEventListener('error', (e) => { state.errors.push(`${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`); state.errors = state.errors.slice(-20); });
window.addEventListener('unhandledrejection', (e) => { state.errors.push(`promise: ${e.reason?.message ?? e.reason}`); state.errors = state.errors.slice(-20); });
function screenSnapshot() {
  return { version: state.version, scale: store.get('kds_scale', 100), lang, viewport: `${window.innerWidth}x${window.innerHeight}`, agent: navigator.userAgent.slice(0, 120),
    cards: document.querySelectorAll('#board .ticket, #board .batch').length, hidden: Number($('moreHint')?.textContent.replace(/\D/g, '') || 0),
    hiddenSec: state.hiddenSince ? Math.round((Date.now() - state.hiddenSince) / 1000) : 0, idleSec: Math.round((Date.now() - state.lastTouchAt) / 1000),
    overdue: document.querySelectorAll('#board .ticket.crit').length, queue: state.queue.length, online: state.online, errors: state.errors };
}
// Once a minute: anything a support person would want to know lands on the server (and in Telegram when it is bad).
async function sendTelemetry() {
  if (!state.started || !deviceToken) return;
  const snap = screenSnapshot();
  const notable = snap.errors.length || snap.hiddenSec >= 60 || (snap.overdue && snap.idleSec >= 300) || snap.queue >= 5;
  if (!notable) return;
  try { await api('/telemetry', snap); state.errors = []; } catch { /* next minute */ }
}
async function reportProblem() {
  const o = await pickOption(t('reportTitle'), ['noOrder', 'cantMark', 'slow', 'other'].map((k) => ({ kind: k, name: t('rep_' + k) })));
  if (!o) return;
  try { await api('/report', { kind: o.kind, text: o.name, snapshot: screenSnapshot() }); toast(t('reportSent'), 'info'); $('settings').classList.add('hidden'); }
  catch (e) { toast(e.message); }
}
$('setReport').onclick = reportProblem;

async function start() {
  try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no sound */ }
  if (!EMBED) document.documentElement.requestFullscreen?.().catch(() => {});
  navigator.wakeLock?.request('screen').catch(() => {});
  $('start').classList.add('hidden');
  state.started = true;
  store.set('kds_autostart', true);
  // Browsers start sound only after a touch: after an automatic reload the first
  // touch anywhere turns it back on; until then new orders flash instead of beeping.
  const unlock = () => { audio?.resume?.().catch(() => {}); document.removeEventListener('pointerdown', unlock); };
  document.addEventListener('pointerdown', unlock);
  if (audio?.state === 'suspended' && !EMBED) setTimeout(() => toast(t('touchSound'), 'info'), 1500);

  try { const me = await api('/me'); Object.assign(state.settings, me.settings); state.device = me.device; state.venueName = me.venueName ?? null; state.stations = me.stations ?? []; } catch (err) { if (err.code === 'device') return showUnpaired(); }
  document.documentElement.classList.toggle('classic', CLASSIC());
  if (!CLASSIC() && state.staff.some((x) => x.screen)) {
    // The venue switched to per-person accounting: the screen's own sign-in is over.
    state.staff = state.staff.filter((x) => !x.screen);
    if (!state.staff.some((x) => x.id === state.current)) state.current = state.staff[0]?.id ?? null;
    saveStaff(); renderStaff();
  }
  // Classic KDS: no people, no PIN. The screen itself is the maker.
  if (CLASSIC() && !posUser) await screenLogin();
  await syncShiftStaff();
  if (posUser && !state.staff.some((x) => String(x.posterUserId) === String(posUser.id))) {
    try {
      const sess = await api('/pos-login', { poster_user_id: posUser.id, name: posUser.name });
      state.staff = [{ id: sess.employee.id, name: sess.employee.name, token: sess.token, posterUserId: posUser.id }];
      state.current = sess.employee.id;
      saveStaff(); renderStaff();
    } catch (err) { toast(err.message); }
  }
  $('addStaff').textContent = t('staff', { t: state.settings.makerTitle });
  applyScale();
  // Bump bar / any USB keyboard: 1-9 = that order's main button, Enter = the first order, Backspace = bring back the last finished one.
  document.addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (document.querySelector('.overlay:not(.hidden)') || e.target.tagName === 'INPUT') return;
    const cards = [...document.querySelectorAll('#board .ticket')];
    const n = /^[1-9]$/.test(e.key) ? Number(e.key) : e.key === 'Enter' ? 1 : null;
    if (n) { cards[n - 1]?.querySelector('.t-actions button')?.click(); e.preventDefault(); }
    else if (e.key === 'Backspace') { document.querySelector('#doneStrip .done')?.click(); e.preventDefault(); }
  });
  renderSummary();

  const socket = io({ auth: { deviceToken }, transports: ['websocket', 'polling'] });
  socket.on('connect', () => { state.online = true; loadBoard(); flush(); });
  socket.on('disconnect', () => { state.online = false; renderStatus(); });
  socket.on('board', loadBoard);
  socket.on('staff', () => { if (state.started) syncShiftStaff(); });
  socket.on('health', (h) => { state.health = h; renderStatus(); });
  // The register checks the link: answer, and let the person at the screen see it too.
  socket.on('ping', (m) => { socket.emit('pong', { id: m?.id }); toast(t('pingMsg'), 'info'); play('new', { force: true }); });
  socket.on('connect_error', (e) => {
    if (e.message === 'device') return showUnpaired();
    // A refused handshake is not retried by Socket.IO itself: try again shortly.
    if (e.message === 'unavailable') setTimeout(() => socket.connect(), 5000);
  });

  // Safety net in case a push is missed.
  state.timers = [setInterval(loadBoard, 15000), setInterval(sendTelemetry, 60000)];
  // Watchdog: a screen that hasn't managed to refresh for 90 s while the
  // network is up reloads itself (at most once every 5 minutes).
  state.timers.push(setInterval(() => {
    const stale = Date.now() - (state.lastBoardOkAt ?? Date.now()) > 90000;
    let last = 0;
    try { last = Number(sessionStorage.getItem('kds_reloaded_at') ?? 0); } catch { /* private mode */ }
    if (stale && navigator.onLine !== false && Date.now() - last > 300000 && store.get('kds_device', null)) {
      try { sessionStorage.setItem('kds_reloaded_at', String(Date.now())); } catch { /* ignore */ }
      location.reload();
    }
  }, 15000));
  state.lastBoardOkAt = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { loadBoard(); navigator.wakeLock?.request('screen').catch(() => {}); }
  });
  loadBoard();
}

buildPinPad();
renderStaff();
// Scale and language live on the device: a TV over the pass wants 150 %, a bar tablet 100 %.
function applyScale() {
  const sc = store.get('kds_scale', 100);
  document.documentElement.style.setProperty('--base-scale', String(sc / 100));
  $('summaryBtn').textContent = t('summary');
  $('doneOpen').textContent = t('doneOpen');
  $('doneSearch').placeholder = t('doneSearch');
  if (doneSheetOpen()) { renderDone(); if (doneShown) showDoneCard(doneShown); }
  renderSettingsSheet();
  $('addStaff').textContent = t('staff', { t: state.settings.makerTitle });
  for (const [id, key] of [['startBtn', 'start'], ['pairBtn', 'connect'], ['pinCancel', 'cancelBtn'], ['pickOther', 'other'], ['pickCancel', 'cancelBtn'], ['confirmYes', 'yes'], ['confirmNo', 'no'], ['empty', 'noOrders']]) {
    const el = $(id); if (el) el.textContent = t(key);
  }
  document.querySelector('#pinpad .pin-title').textContent = t('pin');
  document.querySelector('[data-st=items]').textContent = t('tabItems');
  document.querySelector('[data-st=ingredients]').textContent = t('tabIngredients');
  if (!state.started) $('startMsg').innerHTML = deviceToken ? esc(t('startShift')) : t('unpaired');
  document.documentElement.lang = lang;
  if (state.started) { render(); renderSummary(); }
}
// One sheet for everything that belongs to this tablet: language, text size,
// sound, and what it is connected to. Big buttons, native language names.
function renderSettingsSheet() {
  $('setTitle').textContent = t('settingsTitle');
  $('setLangLabel').textContent = t('lang');
  $('setScaleLabel').textContent = t('textSize');
  $('setThemeLabel').textContent = t('theme');
  const th = store.get('kds_theme', 'dark');
  document.querySelectorAll('#themeSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.theme === th); b.textContent = t({ dark: 'themeDark', light: 'themeLight', auto: 'themeAuto' }[b.dataset.theme]); });
  $('setSoundLabel').textContent = t('soundHere');
  $('setForget').textContent = t('forget');
  $('setReport').textContent = t('reportBtn');
  const sc = String(store.get('kds_scale', 100));
  const snd = store.get('kds_sound', 'on');
  document.querySelectorAll('#langSeg button').forEach((b) => b.classList.toggle('on', b.dataset.lang === lang));
  document.querySelectorAll('#scaleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.scale === sc));
  document.querySelectorAll('#soundSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.sound === snd); b.textContent = t(b.dataset.sound === 'on' ? 'on' : 'off'); });
  $('setToneLabel').textContent = t('tone');
  $('setVolumeLabel').textContent = t('volume');
  const tone = store.get('kds_tone', 'chime'); const vol = store.get('kds_volume', 'normal');
  $('toneSeg').innerHTML = Object.entries(TONES).map(([k, v]) => `<button data-tone="${k}" class="${k === tone ? 'on' : ''}">${esc(t('tone_' + k) || v.name)}</button>`).join('');
  $('toneSeg').querySelectorAll('button').forEach((b) => { b.onclick = () => { store.set('kds_tone', b.dataset.tone); renderSettingsSheet(); play('new', { force: true }); }; });
  document.querySelectorAll('#volumeSeg button').forEach((b) => { b.classList.toggle('on', b.dataset.volume === vol); b.textContent = t(b.dataset.volume); });
  $('soundRows').classList.toggle('hidden', snd === 'off');
  const d = state.device ?? {};
  $('setInfo').innerHTML = [
    [t('infoStation'), state.station?.name], [t('infoVenue'), d.spot_name], [t('infoDevice'), d.name],
    [t('infoServer'), location.host], [t('infoVersion'), state.version],
  ].filter(([, v]) => v).map(([k, v]) => `<span>${esc(k)}</span><span>${esc(v)}</span>`).join('');
}
document.querySelectorAll('#langSeg button').forEach((b) => { b.onclick = () => { lang = b.dataset.lang; store.set('kds_lang', lang); applyScale(); }; });
document.querySelectorAll('#scaleSeg button').forEach((b) => { b.onclick = () => { store.set('kds_scale', Number(b.dataset.scale)); applyScale(); }; });
document.querySelectorAll('#themeSeg button').forEach((b) => { b.onclick = () => { store.set('kds_theme', b.dataset.theme); applyTheme(); renderSettingsSheet(); }; });
document.querySelectorAll('#soundSeg button').forEach((b) => { b.onclick = () => { store.set('kds_sound', b.dataset.sound); applyScale(); if (b.dataset.sound === 'on') play('new'); }; });
document.querySelectorAll('#volumeSeg button').forEach((b) => { b.onclick = () => { store.set('kds_volume', b.dataset.volume); renderSettingsSheet(); play('new', { force: true }); }; });
$('settingsBtn').onclick = () => { renderSettingsSheet(); $('settings').classList.remove('hidden'); };
// Inside the Android or Windows app: holding ⚙ for 3 s goes back to the server-address page.
const inApp = /(Servup|Paprika)KDS\//.test(navigator.userAgent) || new URLSearchParams(location.search).has('app');
if (inApp) {
  let hold;
  const changeServer = () => {
    if (window.servupApp?.changeServer) return window.servupApp.changeServer();
    location.href = 'https://localhost/index.html?change=1'; // the Android shell's launcher page
  };
  $('settingsBtn').addEventListener('pointerdown', () => { hold = setTimeout(changeServer, 3000); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) $('settingsBtn').addEventListener(ev, () => clearTimeout(hold));
}
$('settingsClose').onclick = () => $('settings').classList.add('hidden');
$('settings').onclick = (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); };
$('setForget').onclick = async () => {
  $('settings').classList.add('hidden');
  if (!(await confirmBox(t('forgetAsk')))) return;
  for (const st of state.staff) api('/logout', { token: st.token }).catch(() => {});
  for (const k of ['kds_device', 'kds_staff', 'kds_current', 'kds_queue', 'kds_autostart']) { try { localStorage.removeItem(k); } catch { /* private mode */ } }
  location.reload();
};
applyScale();
$('summaryBtn').onclick = () => toggleSummary();
$('summaryClose').onclick = () => toggleSummary(false);
document.querySelectorAll('[data-st]').forEach((b) => { b.onclick = () => { state.summaryTab = b.dataset.st; renderSummary(); }; });
$('recipeClose').onclick = () => $('recipe').classList.add('hidden');
$('recipe').onclick = (e) => { if (e.target.id === 'recipe') $('recipe').classList.add('hidden'); };
$('addStaff').onclick = () => askPin();
$('startBtn').onclick = start;
$('pairForm').onsubmit = pairWithCode;
// The tablet/PC app hands the 6-digit code over in the link: pair without retyping it.
const codeFromLink = hashParams.get('code');
if (!deviceToken && /^\d{6}$/.test(codeFromLink ?? '')) pairWithCode(null, codeFromLink);
else if (!deviceToken) showUnpaired();
else if (EMBED || store.get('kds_autostart', false)) start();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
