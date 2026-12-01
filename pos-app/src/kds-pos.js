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
  var STATUS = { ready: 'готово', taken: 'готовят', new: 'ждёт' };

  // ---- state of the open window ---------------------------------------------------
  var timer = null;
  var gen = 0; // bumps on every open/close so a late promise never starts a stale poll
  function stop() { gen++; if (timer) { clearInterval(timer); timer = null; } }
  P.on('afterPopupClosed', stop);

  // ---- pairing -------------------------------------------------------------------------
  function showPairing(then) {
    stop();
    var el = root();
    el.innerHTML = '<form class="kdsp" id="kdsp-pair">'
      + '<h2>Подключение к KDS</h2>'
      + '<p class="muted">В админке KDS откройте «Экраны и кассы» → «+ Касса Poster» и введите код:</p>'
      + '<input id="kdsp-code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code">'
      + '<p class="muted">Адрес KDS</p><input class="url" id="kdsp-url" value="' + esc(kdsUrl()) + '" placeholder="https://kds.example.com">'
      + '<p class="err" id="kdsp-err"></p><button type="submit">Подключить</button></form>';
    P.interface.popup({ width: 420, height: 420, title: 'KDS' });
    document.getElementById('kdsp-pair').onsubmit = function (e) {
      e.preventDefault();
      var url = document.getElementById('kdsp-url').value.trim().replace(/\/+$/, '');
      if (!/^https?:\/\/[^\s/]+/.test(url)) {
        document.getElementById('kdsp-err').textContent = 'Укажите адрес KDS, например https://kds.example.com или http://192.168.1.10';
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
      el.innerHTML = '<div class="kdsp"><h2>Заказ ещё не на кухне</h2>'
        + '<p class="muted">KDS пока не видит этот чек. Обычно он появляется через несколько секунд после пробития'
        + ' (или после «Отправить в цех», если так настроено).</p></div>';
      return;
    }
    var head = data.served ? '<span class="big ok">Отдано' + (data.servedBy ? ': ' + esc(data.servedBy) : '') + '</span>'
      : data.allReady ? '<span class="big ok">Всё готово — можно забирать</span>'
        : '<span class="big wait">Готово ' + data.ready + ' из ' + data.total + '</span>';
    var check = data.check || {};
    var due = check.dueAt ? '<div class="muted">К ' + new Date(check.dueAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) + '</div>' : '';
    var rushBtn = '<button class="' + (check.rush ? 'rushon' : 'light') + '" id="kdsp-rush">' + (check.rush ? '\u2605 Срочный — снять' : 'Срочно') + '</button>';
    var courses = (data.courses || []).filter(function (c) { return !c.fired; }).map(function (c) {
      return '<button class="fire" data-fire="' + c.course + '">Подавать ' + c.course + '-ю подачу (' + c.total + ')</button>';
    }).join(' ');
    var stations = data.stations.map(function (s) {
      var pct = s.total ? Math.round((s.ready / s.total) * 100) : 0;
      return '<div class="st"><div class="row"><b>' + esc(s.name) + '</b><span>' + s.ready + '/' + s.total
        + (s.taken ? ' · готовят ' + s.taken : '') + (s.waiting ? ' · ждут ' + s.waiting : '') + '</span></div>'
        + '<div class="bar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');
    var units = data.units.map(function (u) {
      var who = u.status === 'ready' ? u.readyBy : u.status === 'taken' ? u.takenBy : '';
      var st = u.held ? 'ждёт ' + u.course + '-й подачи' : STATUS[u.status];
      return '<li><span>' + esc(u.name) + (u.modifiers ? ' <small>' + esc(u.modifiers) + '</small>' : '') + (u.guest ? ' <small>гость ' + u.guest + '</small>' : '') + '</span>'
        + '<span class="' + (u.held ? 'muted' : 's-' + u.status) + '">' + st + (who ? ' · ' + esc(who) : '') + '</span></li>';
    }).join('');
    el.innerHTML = '<div class="kdsp">'
      + '<div class="row"><h2>' + (check.rush ? '<span class="rushtag">СРОЧНО</span> ' : '') + (check.table ? 'Стол ' + esc(check.table) : 'Чек ' + esc(check.id)) + '</h2>'
      + '<span class="muted">' + mmss(data.waitingSec) + ' с момента заказа</span></div>'
      + due + head + stations + '<ul>' + units + '</ul>'
      + '<div class="acts">' + rushBtn + ' ' + courses + '</div>'
      + '<p class="muted">Обновляется автоматически</p></div>';
    var hints = orderHints(order);
    var body = { ids: hints.ids, table: hints.table, tablet: settings.spotTabletId };
    var rb = document.getElementById('kdsp-rush');
    if (rb) rb.onclick = function () {
      rb.disabled = true;
      activeUser().then(function (u) {
        return request('POST', '/api/pos/rush', extend({ rush: !check.rush, by: u ? u.name : 'касса' }, body));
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
    root().innerHTML = '<div class="kdsp"><p class="muted">Загрузка…</p></div>';
    P.interface.popup({ width: 460, height: 560, title: 'Готовность заказа' });
    var myGen = gen;
    P.orders.getActive().then(function (res) {
      if (myGen !== gen) return; // the window was closed before Poster answered
      var order = res && res.order;
      var hints = orderHints(order);
      // Nudge the server: re-read this check from Poster right now.
      if (hints.ids.length) request('POST', '/api/pos/event', { type: 'opened', ids: hints.ids }).catch(function () {});
      var refresh = function () {
        var q = '?ids=' + encodeURIComponent(hints.ids.join(',')) + (hints.table ? '&table=' + encodeURIComponent(hints.table) : '')
          + (settings.spotTabletId != null ? '&tablet=' + encodeURIComponent(settings.spotTabletId) : '');
        return request('GET', '/api/pos/order-status' + q)
          .then(function (data) { renderStatus(data, order); })
          .catch(function (err) {
            if (handleAuthError(err, showOrderStatus)) return;
            root().innerHTML = '<div class="kdsp"><h2>Нет связи с KDS</h2><p class="muted">' + esc(err.message) + '</p></div>';
          });
      };
      refresh();
      timer = setInterval(refresh, 3000);
    }).catch(function (err) {
      root().innerHTML = '<div class="kdsp"><h2>Заказ не выбран</h2><p class="muted">Откройте заказ и нажмите «Готовность» ещё раз.'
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
    root().innerHTML = '<div class="kdsp"><p class="muted">Загрузка…</p></div>';
    P.interface.popup({ width: size.width, height: size.height, title: 'KDS' });
    activeUser().then(function (user) {
      var src = kdsUrl() + '/kds/?embed=1#pair=' + encodeURIComponent(conn.token)
        + (user ? '&uid=' + encodeURIComponent(user.id) + '&uname=' + encodeURIComponent(user.name) : '');
      root().innerHTML = '<div class="kdsp"><iframe id="kdsp-frame" style="height:' + (size.height - 70) + 'px" allow="autoplay"'
        + ' src="' + esc(src) + '"></iframe>'
        + '<div class="row"><span class="muted">' + esc(conn.name || '') + (user ? ' \u00b7 ' + esc(user.name) : '') + '</span>'
        + '<span><button class="link" id="kdsp-screens">Экраны и что на них слать</button>'
        + '<button class="link" id="kdsp-unpair">Отключить эту кассу от KDS</button></span></div></div>';
      wireUnpair();
      document.getElementById('kdsp-screens').onclick = showScreens;
    });
  }

  // ---- screens of this venue: switches per workshop, a link check, a test card -------------
  // The register thinks in tablets: for each one, which Poster workshops it shows.
  var scrState = { screens: [], busy: {} };
  function renderScreens() {
    var el = root();
    var list = scrState.screens.map(function (d) {
      var sw = d.expo ? '<p class="muted">Раздача: видит каждый заказ целиком.</p>'
        : '<div class="sw">' + d.workshops.map(function (w) {
          return '<label class="' + (w.on ? 'on' : '') + '"><input type="checkbox" data-dev="' + d.id + '" data-ws="' + w.id + '"' + (w.on ? ' checked' : '') + '>' + esc(w.name) + '</label>';
        }).join('') + (d.workshops.length ? '' : '<span class="muted">Цеха Poster ещё не загрузились</span>') + '</div>';
      return '<div class="scr" data-scr="' + d.id + '"><div class="row"><b>' + esc(d.name) + '</b>'
        + '<span class="pill ' + (d.online ? 'on' : 'off') + '">' + (d.online ? 'в сети' : 'нет связи') + '</span></div>'
        + '<div class="muted">' + (d.online ? 'Отвечал только что' : d.last_seen_at ? 'Последняя связь ' + new Date(d.last_seen_at).toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : 'Ещё ни разу не подключался') + '</div>'
        + sw
        + '<div class="acts"><button class="light" data-ping="' + d.id + '">Проверить связь</button><button class="light" data-test="' + d.id + '">Пробная карточка</button></div>'
        + '<div class="res" id="kdsp-res-' + d.id + '"></div></div>';
    }).join('');
    el.innerHTML = '<div class="kdsp"><div class="row"><h2>Экраны</h2><button class="link" id="kdsp-back">← Экран станции</button></div>'
      + '<p class="muted">Каждый планшет показывает цеха, которые у него включены. Цех идёт на один планшет: включите его у другого — у первого он выключится. Два планшета с одинаковыми цехами показывают одно и то же.</p>'
      + (list || '<p class="muted">Экранов ещё нет. Подключите планшет кодом из админки.</p>') + '</div>';
    document.getElementById('kdsp-back').onclick = showBoard;
    var inputs = el.querySelectorAll('input[data-dev]');
    for (var i = 0; i < inputs.length; i++) {
      inputs[i].onchange = function (e) {
        var dev = e.target.getAttribute('data-dev');
        var box = el.querySelector('.scr[data-scr="' + dev + '"]');
        var ids = [];
        var all = box.querySelectorAll('input[data-dev]');
        for (var k = 0; k < all.length; k++) if (all[k].checked) ids.push(Number(all[k].getAttribute('data-ws')));
        setRes(dev, 'Сохраняю…', '');
        request('PUT', '/api/pos/screens/' + dev + '/workshops', { workshop_ids: ids })
          .then(function (data) { scrState.screens = data.screens; renderScreens(); setRes(dev, 'Сохранено, планшет перерисуется сам', 'ok'); })
          .catch(function (err) { if (!handleAuthError(err, showScreens)) setRes(dev, err.message, 'err'); });
      };
    }
    var pings = el.querySelectorAll('[data-ping]');
    for (var j = 0; j < pings.length; j++) {
      pings[j].onclick = function (e) {
        var dev = e.target.getAttribute('data-ping');
        setRes(dev, 'Спрашиваю планшет… до 5 секунд', '');
        request('POST', '/api/pos/screens/' + dev + '/ping', {})
          .then(function (r) { setRes(dev, r.answered ? '✓ Планшет ответил: связь есть' : '✗ Планшет не отвечает. Проверьте Wi-Fi и что приложение открыто', r.answered ? 'ok' : 'err'); return loadScreens(); })
          .catch(function (err) { if (!handleAuthError(err, showScreens)) setRes(dev, err.message, 'err'); });
      };
    }
    var tests = el.querySelectorAll('[data-test]');
    for (var m = 0; m < tests.length; m++) {
      tests[m].onclick = function (e) {
        var dev = e.target.getAttribute('data-test');
        setRes(dev, 'Отправляю пробную карточку…', '');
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
      if (r.done) { setRes(dev, '✓ Карточка дошла и отмечена готовой', 'ok'); return request('POST', '/api/pos/test-order/' + id + '/finish', {}); }
      if (n > 60) { setRes(dev, 'Карточку не отметили за 3 минуты. Она останется на экране, отметьте её позже', 'err'); return; }
      setRes(dev, 'Карточка «ТЕСТ» на экране: отметьте её готовым (' + (n * 3) + ' с)', '');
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
    root().innerHTML = '<div class="kdsp"><p class="muted">Загрузка…</p></div>';
    P.interface.popup({ width: 560, height: 700, title: 'Экраны KDS' });
    loadScreens().catch(function (err) {
      if (handleAuthError(err, showScreens)) return;
      root().innerHTML = '<div class="kdsp"><h2>Нет связи с KDS</h2><p class="muted">' + esc(err.message) + '</p></div>';
    });
    timer = setInterval(function () { loadScreens().catch(function (err) { handleAuthError(err, showScreens); }); }, 15000);
  }
  function wireUnpair() {
    document.getElementById('kdsp-unpair').onclick = function () {
      if (!window.confirm('Отключить эту кассу от KDS?')) return;
      conn = { url: conn.url };
      save(conn);
      P.interface.closePopup();
    };
  }

  // ---- wiring ---------------------------------------------------------------------------------
  P.interface.showApplicationIconAt({ order: 'Готовность', functions: 'KDS' });

  P.on('applicationIconClicked', function (data) {
    var place = data && data.place;
    var open = place === 'order' ? showOrderStatus : showBoard;
    if (!conn.token || !kdsUrl()) return showPairing(open);
    open();
  });

  // "Table 5 is ready": every portion of an order marked ready on the screens
  // becomes a Poster notification on this register, addressed to the waiter.
  var readySince = new Date(Date.now() - 60000).toISOString();
  var notified = {};
  function pollReady() {
    if (!conn.token || !kdsUrl() || !(P.interface && P.interface.showNotification)) return;
    request('GET', '/api/pos/ready-events?since=' + encodeURIComponent(readySince)).then(function (r) {
      readySince = r.now || new Date().toISOString();
      (r.events || []).forEach(function (ev) {
        if (notified[ev.ticket_id]) return;
        notified[ev.ticket_id] = true;
        var title = (ev.table_name ? 'Стол ' + ev.table_name : 'Заказ ' + String(ev.transaction_id).slice(-3)) + ' готов';
        var opts = { title: title, message: 'Все позиции готовы, можно забирать' + (ev.waiter_name ? ' (' + ev.waiter_name + ')' : '') };
        if (ev.waiter_poster_id) opts.waiter = ev.waiter_poster_id;
        try { P.interface.showNotification(opts); } catch (e) { /* older register */ }
      });
    }).catch(function () {});
  }
  setInterval(pollReady, 10000);

  // A closed check is the moment an order must reach the bar in quick service.
  P.on('afterOrderClose', function (data) {
    if (!conn.token) return;
    var hints = orderHints(data && (data.order || data));
    request('POST', '/api/pos/event', { type: 'closed', ids: hints.ids }).catch(function () {});
  });

  window.__kdsPos = { version: 2, connection: function () { return conn; }, showScreens: showScreens }; // for support and tests
}());
