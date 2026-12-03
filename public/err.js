// Every page sends what broke in the browser to the error journal (/api/client-errors):
// screens, admin panel, platform, dealer cabinet, pickup TV. Plain ES5: old tablets run it too.
// At most ten different errors per page load; the same one is sent once.
(function () {
  var path = location.pathname;
  var source = /^\/kds/.test(path) ? 'screen' : /^\/admin/.test(path) ? 'admin' : /^\/platform/.test(path) ? 'platform'
    : /^\/partner/.test(path) ? 'partner' : /^\/pickup/.test(path) ? 'pickup' : /^\/downloads/.test(path) ? 'downloads' : 'site';
  var sent = {}; var count = 0;
  function token() {
    try { var t = JSON.parse(localStorage.getItem('kds_device')); return typeof t === 'string' ? t : null; } catch (e) { return null; }
  }
  function send(message, stack, where) {
    message = String(message || '').slice(0, 1000);
    if (!message || sent[message] || count >= 10) return;
    sent[message] = true; count++;
    var body = JSON.stringify({ source: source, message: message, stack: stack ? String(stack).slice(0, 4000) : null, where: where || null,
      page: path + location.search.replace(/token=[^&]*/g, 'token=…'), token: source === 'screen' ? token() : null });
    try {
      if (window.fetch) fetch('/api/client-errors', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, keepalive: true, credentials: 'same-origin' })['catch'](function () {});
    } catch (e) { /* nothing more to do */ }
  }
  window.__reportError = send;
  window.addEventListener('error', function (e) {
    if (!e || (!e.message && !e.error)) return; // a broken image or script tag: not code
    send(e.message || (e.error && e.error.message), e.error && e.error.stack, (e.filename || '').split('/').pop() + ':' + (e.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    // a request that failed for lack of network is not a bug
    if (r && (r.name === 'AbortError' || /Failed to fetch|NetworkError|Load failed/i.test(String(r.message || r)))) return;
    send('promise: ' + (r && r.message ? r.message : String(r)), r && r.stack);
  });
})();
