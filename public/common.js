/* Shared client helpers: resilient WebSocket connection + small utilities. */
(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Connects to the game server and keeps reconnecting forever (phones drop Wi-Fi, laptops sleep).
  function connect(role, handlers, extraQuery) {
    let ws = null;
    let gen = 0;
    let retry = 0;
    let timer = null;
    let lastMsg = Date.now();
    const qs = new URLSearchParams({ role, ...(extraQuery || {}) });
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?${qs}`;

    function open() {
      clearTimeout(timer);
      const my = ++gen;
      try { ws = new WebSocket(url); } catch (e) { schedule(); return; }
      ws.onopen = () => {
        if (my !== gen) return;
        retry = 0;
        lastMsg = Date.now();
        handlers.onOpen && handlers.onOpen();
      };
      ws.onmessage = (e) => {
        if (my !== gen) return;
        lastMsg = Date.now();
        let m;
        try { m = JSON.parse(e.data); } catch (_) { return; }
        if (m.type === 'pong') return;
        handlers.onMessage && handlers.onMessage(m);
      };
      ws.onclose = () => {
        if (my !== gen) return;
        handlers.onClose && handlers.onClose();
        schedule();
      };
      ws.onerror = () => { try { ws.close(); } catch (_) { /* ignore */ } };
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(open, Math.min(2000, 200 * Math.pow(2, retry++)));
    }

    function forceReconnect() {
      const old = ws;
      gen++; // ignore anything the old socket does from now on
      if (old) { try { old.close(); } catch (_) { /* ignore */ } }
      handlers.onClose && handlers.onClose();
      open();
    }

    // App-level heartbeat: detects half-open sockets that never fire onclose.
    setInterval(() => {
      if (ws && ws.readyState === 1) {
        try { ws.send('{"type":"ping"}'); } catch (_) { /* ignore */ }
        if (Date.now() - lastMsg > 7000) forceReconnect();
      }
    }, 2500);

    const wake = () => { if (!ws || ws.readyState > 1) { retry = 0; open(); } };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);

    open();
    return {
      send(obj) {
        if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
        return false;
      },
      get ready() { return !!ws && ws.readyState === 1; },
      reconnect: forceReconnect
    };
  }

  function fmtScore(n) {
    const v = Number(n) || 0;
    return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString();
  }

  window.Makster = { esc, connect, fmtScore };
})();
