// Builds each panel's ctx = { obs, store, ui, t, open }. Everything a panel subscribes to through ctx (obs.on,
// obs.onConnect, obs.every, store.on) is undone automatically when the panel unmounts.

import * as ui from '../ui/index.js';
import { t } from '../core/i18n.js';

export function panelContext({ obs, store, open }) {
  const offs = [];
  const scopedObs = {
    get connected() {
      return obs.connected;
    },
    call: obs.call,
    vendor: obs.vendor,
    batch: obs.batch,
    on(type, fn) {
      const off = obs.on(type, fn);
      offs.push(off);
      return off;
    },
    // fn() now if connected, and again after every reconnect
    onConnect(fn) {
      if (obs.connected) fn();
      const off = obs.on('@connected', fn);
      offs.push(off);
      return off;
    },
    // fn() every ms while connected and the page is visible
    every(ms, fn) {
      const id = setInterval(() => obs.connected && !document.hidden && fn(), ms);
      const off = () => clearInterval(id);
      offs.push(off);
      return off;
    },
  };
  const scopedStore = {
    get: store.get,
    set: store.set,
    patch: store.patch,
    on(key, fn, opts) {
      const off = store.on(key, fn, opts);
      offs.push(off);
      return off;
    },
  };
  return {
    ctx: { obs: scopedObs, store: scopedStore, ui, t, open, openPanel: open },
    dispose() {
      for (const off of offs.splice(0)) off();
    },
  };
}
