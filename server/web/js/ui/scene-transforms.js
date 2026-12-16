// Scene item transforms over obs-websocket, shared by the Edit Transform dialog (js/panels/transform.js) and the
// preview editor (js/ui/preview-editor.js): canvas size, throttled SetSceneItemTransform, the live-scene guard,
// the transform clipboard and the shared selection.

import { normalise, writable } from './geometry.js';

// obs-websocket's high-volume subscription for SceneItemTransformChanged (EventSubscription::SceneItemTransformChanged)
export const EVENTS_SCENE_ITEM_TRANSFORM = 1 << 19;

export const tr = (ctx, s) => (ctx && typeof ctx.t === 'function' && ctx.t(s)) || s;

export function notify(ctx, text, bad = true) {
  if (ctx?.ui?.toast) ctx.ui.toast(text, bad ? 'error' : 'ok');
  else console.warn(text);
}

// obs events on either W0's ctx.obs (on() returns an unsubscribe, fn gets the event data) or a raw ObsWs
export function listen(obs, type, fn) {
  if (typeof obs.addEventListener === 'function') {
    const h = (e) => fn(e.detail || {});
    obs.addEventListener(type, h);
    return () => obs.removeEventListener(type, h);
  }
  const off = obs.on(type, fn);
  return typeof off === 'function' ? off : () => {};
}

// W0's ui.confirm({ title, text, confirmLabel, danger }) → Promise<boolean> (Cancel has focus); else the browser's
export async function askConfirm(ctx, text, { title = 'Edit the live picture?', confirmLabel = 'Edit live' } = {}) {
  if (ctx?.ui && typeof ctx.ui.confirm === 'function') {
    return !!(await ctx.ui.confirm({ title: tr(ctx, title), text: tr(ctx, text), confirmLabel: tr(ctx, confirmLabel), danger: true }));
  }
  return window.confirm(tr(ctx, text));
}

// css/panels/transform.css, once (no build step: the modules bring their own stylesheet)
export function ensureStyles() {
  // the page links css/lanes/w9.css, which imports it; this is for pages without the shell (tests, embeds)
  if (document.querySelector('link[data-ctd-transform], link[href$="lanes/w9.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../css/panels/transform.css', import.meta.url).href;
  link.dataset.ctdTransform = '';
  document.head.append(link);
}

// ------------------------------------------------------------ canvas

const canvasCache = new WeakMap();
export async function getCanvas(obs, { fresh = false } = {}) {
  if (!fresh && canvasCache.has(obs)) return canvasCache.get(obs);
  const r = await obs.call('GetVideoSettings');
  const c = { width: r.baseWidth || 1920, height: r.baseHeight || 1080 };
  canvasCache.set(obs, c);
  return c;
}

export async function getTransform(obs, sceneName, sceneItemId) {
  const r = await obs.call('GetSceneItemTransform', { sceneName, sceneItemId });
  return normalise(r.sceneItemTransform);
}

// all items of a scene with their transforms: [{ sceneItemId, sourceName, sceneItemIndex, sceneItemEnabled,
// sceneItemLocked, isGroup, transform, children? }]. A group's children come from GetGroupSceneItemList, with
// transforms in the group's own space (their sceneName is the group's name, as obs-websocket expects).
async function itemsOf(obs, sceneName, listRequest) {
  const r = await obs.call(listRequest, { sceneName });
  const items = r.sceneItems || [];
  const transforms = await Promise.all(
    items.map((i) => (i.sceneItemTransform ? normalise(i.sceneItemTransform) : getTransform(obs, sceneName, i.sceneItemId).catch(() => null))),
  );
  return items.map((i, n) => ({ ...i, transform: transforms[n] }));
}

export async function loadSceneItems(obs, sceneName) {
  const items = await itemsOf(obs, sceneName, 'GetSceneItemList');
  await Promise.all(items.filter((i) => i.isGroup).map(async (grp) => {
    grp.children = await itemsOf(obs, grp.sourceName, 'GetGroupSceneItemList').catch(() => []);
  }));
  return items;
}

// ------------------------------------------------------------ throttled writes

// At most `rate` SetSceneItemTransform calls a second per item; the latest transform always lands.
// pending(): true while a write for that item is queued or in flight (so echoes of older states can be ignored).
export function createSetter(obs, { rate = 15, onError } = {}) {
  const gap = 1000 / rate;
  const slots = new Map(); // key -> { next, timer, inFlight, last }
  const key = (s, id) => `${s}\u0000${id}`;

  function send(slot) {
    const job = slot.next;
    slot.next = null;
    slot.last = Date.now();
    slot.inFlight++;
    return obs
      .call('SetSceneItemTransform', {
        sceneName: job.sceneName, sceneItemId: job.sceneItemId, sceneItemTransform: writable(job.transform),
      })
      .catch((err) => onError && onError(err, job))
      .finally(() => {
        slot.inFlight--; // the slot stays (one per item) so the next write still waits its turn
      });
  }

  return {
    queue(sceneName, sceneItemId, transform) {
      const k = key(sceneName, sceneItemId);
      const slot = slots.get(k) || { next: null, timer: null, inFlight: 0, last: 0 };
      slots.set(k, slot);
      slot.next = { sceneName, sceneItemId, transform };
      const wait = slot.last + gap - Date.now();
      if (wait <= 0 && !slot.timer) send(slot);
      else if (!slot.timer) {
        slot.timer = setTimeout(() => {
          slot.timer = null;
          if (slot.next) send(slot);
        }, Math.max(0, wait));
      }
    },
    // send everything queued now (end of a drag); resolves when OBS has answered
    async flush() {
      const sends = [];
      for (const slot of slots.values()) {
        if (slot.timer) clearTimeout(slot.timer);
        slot.timer = null;
        if (slot.next) sends.push(send(slot));
      }
      await Promise.all(sends);
    },
    pending(sceneName, sceneItemId) {
      const slot = slots.get(key(sceneName, sceneItemId));
      return !!slot && (!!slot.next || slot.inFlight > 0 || !!slot.timer);
    },
  };
}

// ------------------------------------------------------------ live guard

// Which scene is on program, and whether Studio Mode is on; isLive(scene) = editing it changes the show.
export function watchLive(obs, onChange = () => {}) {
  const s = { program: '', studio: false, ready: false };
  const changed = () => onChange(s);
  const load = async () => {
    try {
      const [p, m] = await Promise.all([obs.call('GetCurrentProgramScene'), obs.call('GetStudioModeEnabled')]);
      s.program = p.currentProgramSceneName ?? p.sceneName ?? '';
      s.studio = !!m.studioModeEnabled;
      s.ready = true;
      changed();
    } catch {
      // not connected yet: events will fill it in
    }
  };
  const offs = [
    listen(obs, 'CurrentProgramSceneChanged', (d) => {
      s.program = d.sceneName;
      changed();
    }),
    listen(obs, 'StudioModeStateChanged', (d) => {
      s.studio = !!d.studioModeEnabled;
      changed();
    }),
    listen(obs, '@connected', () => load()), // W0: after a reconnect
  ];
  load();
  return {
    state: s,
    isLive: (sceneName) => !!sceneName && sceneName === s.program,
    reload: load,
    stop() {
      offs.forEach((off) => off());
    },
  };
}

export const LIVE_CONFIRM =
  'This scene is on Program. Changes show on the stream and recording straight away. Edit the live picture?';

// ------------------------------------------------------------ clipboard (this tab)

const CLIP_KEY = 'ctd-obs-web.transform-clipboard';
let clip = null;
export function copyTransform(t) {
  clip = writable(normalise(t));
  try {
    sessionStorage.setItem(CLIP_KEY, JSON.stringify(clip));
  } catch {
    // private mode: memory only
  }
  return clip;
}
export function pastedTransform() {
  if (clip) return clip;
  try {
    clip = JSON.parse(sessionStorage.getItem(CLIP_KEY) || 'null');
  } catch {
    clip = null;
  }
  return clip;
}

// ------------------------------------------------------------ selection (ctx.store 'selectedSceneItem')

// W0's store is { get, set, on(key, fn, { now }) }; others may have subscribe(); with none, a tiny one stands in.
// value: { sceneName, sceneItemIds: number[] }  (sceneItemId is also set to the first, for single-item readers)
const fallbackStores = new WeakMap();
export function storeOf(ctx) {
  const s = ctx.store;
  if (s && typeof s.get === 'function' && typeof s.set === 'function') {
    if (typeof s.on === 'function') return { get: s.get, set: s.set, subscribe: (k, fn) => s.on(k, fn, { now: false }) };
    if (typeof s.subscribe === 'function') return s;
  }
  const owner = s && typeof s === 'object' ? s : ctx;
  if (!fallbackStores.has(owner)) {
    const values = new Map();
    const subs = new Map();
    fallbackStores.set(owner, {
      get: (k) => values.get(k),
      set: (k, v) => {
        values.set(k, v);
        for (const fn of subs.get(k) || []) fn(v);
      },
      subscribe: (k, fn) => {
        if (!subs.has(k)) subs.set(k, new Set());
        subs.get(k).add(fn);
        return () => subs.get(k).delete(fn);
      },
    });
  }
  return fallbackStores.get(owner);
}

export const SELECTION_KEY = 'selectedSceneItem';
export function readSelection(ctx) {
  const v = storeOf(ctx).get(SELECTION_KEY);
  if (!v) return { sceneName: '', sceneItemIds: [] };
  const ids = Array.isArray(v.sceneItemIds) ? v.sceneItemIds : v.sceneItemId != null ? [v.sceneItemId] : [];
  return { sceneName: v.sceneName || '', sceneItemIds: ids };
}
export function writeSelection(ctx, sceneName, ids) {
  storeOf(ctx).set(SELECTION_KEY, { sceneName, sceneItemIds: [...ids], sceneItemId: ids.length ? ids[0] : null });
}
