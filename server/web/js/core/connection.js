// The one connection to CTD OBS. ctx.obs is a facade over it that survives reconnects: listeners added with
// obs.on() stay attached when a new socket replaces the old one, and '@connected' / '@disconnected' fire on
// every (re)connect so panels reload. See docs/ctd/web-ui.md → "ctx.obs".

import { ObsWs } from './obsws.js';

export function createConnection(store) {
  let ws = null;
  const listeners = new Map(); // type -> Set(fn)

  const emit = (type, detail) => {
    for (const fn of [...(listeners.get(type) || [])]) {
      try {
        fn(detail);
      } catch (err) {
        console.error(err);
      }
    }
  };

  const obs = {
    get connected() {
      return !!(ws && ws.identified);
    },
    call: (type, data = {}) => (ws ? ws.call(type, data) : Promise.reject(new Error('not connected'))),
    vendor: (type, data = {}) => (ws ? ws.vendor(type, data) : Promise.reject(new Error('not connected'))),
    // [{ requestType, requestData }] → [{ ok, data, error, requestType }] (one obs-websocket RequestBatch)
    async batch(requests, opts) {
      if (!ws) throw new Error('not connected');
      const results = await ws.batch(requests, opts);
      return results.map((r) => ({
        requestType: r.requestType,
        ok: !!(r.requestStatus && r.requestStatus.result),
        data: r.responseData || {},
        error: r.requestStatus && !r.requestStatus.result ? r.requestStatus.comment || `${r.requestType} failed` : null,
      }));
    },
    // fn(eventData) for an obs-websocket event, 'ctd:<Event>' for a CTD plugin event, or '@connected' /
    // '@disconnected'. Returns an unsubscribe function.
    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    },
  };

  // ws next to the page: /ws, or /obs/ws under Relay Pro (base-path aware)
  function wsUrl() {
    const u = new URL('ws', location.href);
    u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    u.search = '';
    u.hash = '';
    return u.href;
  }

  async function connect(password) {
    store.set('connection', ws ? 'reconnecting' : 'connecting');
    const next = new ObsWs(wsUrl());
    next.onAny = (type, detail) => emit(type, detail);
    await next.connect(password); // throws; the caller decides what to show
    ws = next;
    ws.addEventListener('ConnectionClosed', () => {
      store.set('connection', 'reconnecting');
      emit('@disconnected', {});
    });
    store.set('connection', 'connected');
    emit('@connected', { version: ws.version });
    return ws;
  }

  function close() {
    if (!ws) return;
    const old = ws;
    ws = null;
    old.close();
    store.set('connection', 'offline');
  }

  return { obs, connect, close };
}
