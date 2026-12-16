// Lane W1's small toolkit (Scenes, Sources, Transform, the Preview editor): DOM helper, a shared selection store,
// confirm/prompt dialogs and OBS-style context menus. Text from OBS always goes in as textContent, never as HTML.
// When the shell's ctx.store / ctx.ui (lane W0) offer the same calls, they are used instead.

loadCss('../../css/panels/w1-kit.css');

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// one small inline SVG icon set (stroke = currentColor), so status never relies on colour alone
const ICONS = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3.2 3.8M6.6 6.6A17 17 0 0 0 2 12s4 7 10 7a9.6 9.6 0 0 0 4.4-1.1',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 7.5-2',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  folder: 'M3 6h6l2 2h10v11H3z',
  chevron: 'M9 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  live: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
  magnet: 'M6 3v8a6 6 0 0 0 12 0V3M6 7h4M14 7h4',
  transform: 'M4 4h6M4 4v6M20 20h-6M20 20v-6M4 4l16 16',
  scene: 'M3 5h18v14H3zM3 9h18',
};
export function icon(name, label) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `w1-icon w1-icon-${name}`);
  svg.setAttribute('aria-hidden', label ? 'false' : 'true');
  if (label) svg.setAttribute('aria-label', label);
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] || '');
  svg.append(p);
  return svg;
}

// ---------------------------------------------------------------- shared state between W1's panels

class LocalStore extends EventTarget {
  constructor() {
    super();
    this.values = new Map();
  }
  get(k) {
    return this.values.get(k);
  }
  set(k, v) {
    if (this.values.get(k) === v) return;
    this.values.set(k, v);
    this.dispatchEvent(new CustomEvent(k, { detail: v }));
  }
  on(k, fn) {
    const l = (e) => fn(e.detail);
    this.addEventListener(k, l);
    return () => this.removeEventListener(k, l);
  }
}
const fallbackStore = new LocalStore();

// keys: 'w1.scene' (the scene the Sources dock edits), 'w1.item' ({ sceneName, sceneItemId } selected),
// 'w1.clipboard' (a copied source), 'w1.studio', 'w1.program', 'w1.preview'
export function store(ctx) {
  const s = ctx && ctx.store;
  if (s && typeof s.get === 'function' && typeof s.set === 'function' && typeof s.on === 'function') return s;
  return fallbackStore;
}

// obs.on that stops calling back once the panel unmounts (whether or not the client can remove listeners)
export function lifetime(ctx) {
  let alive = true;
  const offs = [];
  return {
    get alive() {
      return alive;
    },
    on(type, fn) {
      const wrapped = (d) => alive && fn(d);
      const off = ctx.obs.on(type, wrapped);
      if (typeof off === 'function') offs.push(off);
      else if (typeof ctx.obs.off === 'function') offs.push(() => ctx.obs.off(type, wrapped));
    },
    add(off) {
      if (typeof off === 'function') offs.push(off);
    },
    end() {
      alive = false;
      for (const off of offs.splice(0)) {
        try {
          off();
        } catch {
          /* already gone */
        }
      }
    },
  };
}

export async function batch(obs, requests) {
  if (typeof obs.batch === 'function') return obs.batch(requests);
  return Promise.all(requests.map((r) => obs.call(r.requestType, r.requestData || {})));
}

// CTD plugin vendor requests that obs-websocket 5 lacks (scene order, groups, scale filtering): only offered
// when the plugin says it has them, so no control is ever shown that can't work
let capsPromise = null;
export function capabilities(obs) {
  if (!capsPromise) {
    capsPromise = obs
      .call('CallVendorRequest', { vendorName: 'ctd', requestType: 'GetWebCapabilities', requestData: {} })
      .then((r) => (r && r.responseData) || {})
      .catch(() => ({}));
  }
  return capsPromise;
}
export function resetCapabilities() {
  capsPromise = null;
}
export async function vendor(obs, requestType, requestData = {}) {
  const r = await obs.call('CallVendorRequest', { vendorName: 'ctd', requestType, requestData });
  const d = (r && r.responseData) || {};
  if (d.ok === false) throw new Error(d.error || `${requestType} failed`);
  return d;
}

export function throttle(fn, ms) {
  let last = 0;
  let timer = null;
  let pendingArgs = null;
  const run = () => {
    clearTimeout(timer);
    timer = null;
    const a = pendingArgs;
    pendingArgs = null;
    if (!a) return;
    last = Date.now();
    fn(...a);
  };
  const t = (...args) => {
    pendingArgs = args;
    const wait = ms - (Date.now() - last);
    if (wait <= 0) run();
    else if (!timer) timer = setTimeout(run, wait);
  };
  t.flush = () => {
    if (timer) {
      clearTimeout(timer);
      run();
    }
  };
  t.cancel = () => {
    clearTimeout(timer);
    timer = null;
    pendingArgs = null;
  };
  return t;
}

// ---------------------------------------------------------------- toast, dialogs, menus

export function toast(ctx, text, bad = false) {
  if (ctx && ctx.ui && typeof ctx.ui.toast === 'function') return ctx.ui.toast(text, bad ? { tone: 'bad' } : {});
  let t = document.getElementById('w1-toast');
  if (!t) {
    t = h('div', { id: 'w1-toast', class: 'w1-toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(t);
  }
  t.replaceChildren(icon(bad ? 'minus' : 'live'), h('span', {}, text));
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => (t.hidden = true), 4000);
}

// runs a request; a failure becomes a toast instead of an unhandled rejection
export async function attempt(ctx, what, fn) {
  try {
    return await fn();
  } catch (err) {
    toast(ctx, `${what}: ${err.message}`, true);
    return undefined;
  }
}

let openDialogs = 0;
// a modal dialog; body is a node; buttons [{ label, value, kind: 'primary'|'danger'|'ghost' }]
// resolves with the chosen button's value (or null on Escape / backdrop)
export function dialog({ title, body, buttons = [{ label: 'Close', value: null }], wide = false, onOpen, className = '' }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const titleId = `w1-dlg-${Date.now()}-${openDialogs}`;
    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      openDialogs--;
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.focus) prevFocus.focus();
      resolve(value);
    };
    const btns = buttons.map((b) =>
      h('button', { type: 'button', class: `w1-btn ${b.kind || ''}`, 'data-value': String(b.value), onclick: () => close(b.value) }, b.label),
    );
    const box = h(
      'div',
      { class: `w1-dialog ${wide ? 'wide' : ''} ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('h2', { id: titleId, class: 'w1-dialog-title' }, title),
      h('div', { class: 'w1-dialog-body' }, body),
      h('div', { class: 'w1-dialog-buttons' }, btns),
    );
    const back = h('div', { class: 'w1-backdrop', onmousedown: (e) => e.target === back && close(null) }, box);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(null);
      } else if (e.key === 'Tab') {
        const f = [...box.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter((x) => !x.disabled);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    openDialogs++;
    document.body.append(back);
    const firstField = box.querySelector('input, select, textarea');
    (firstField || btns.find((b) => b.classList.contains('primary')) || btns[btns.length - 1] || box).focus();
    if (firstField && firstField.select) firstField.select();
    if (onOpen) onOpen({ box, close });
  });
}

// destructive actions confirm: resolves true only when the named action is chosen
export async function confirm({ title, text, action = 'Remove', danger = true }) {
  const v = await dialog({
    title,
    body: h('p', {}, text),
    buttons: [
      { label: 'Cancel', value: false, kind: 'ghost' },
      { label: action, value: true, kind: danger ? 'danger' : 'primary' },
    ],
  });
  return v === true;
}

export function info({ title, text }) {
  return dialog({ title, body: h('p', {}, text), buttons: [{ label: 'OK', value: true, kind: 'primary' }] });
}

// asks for a name; Enter accepts; resolves the trimmed text or null
export function prompt({ title, label = 'Name', value = '', action = 'OK', validate }) {
  const input = h('input', { type: 'text', class: 'w1-input', value, 'aria-label': label, autocomplete: 'off', spellcheck: 'false' });
  const err = h('p', { class: 'w1-error', role: 'alert' });
  const body = h('form', { class: 'w1-form', onsubmit: (e) => e.preventDefault() }, h('label', { class: 'w1-field' }, h('span', {}, label), input), err);
  return new Promise((resolve) => {
    dialog({
      title,
      body,
      buttons: [
        { label: 'Cancel', value: null, kind: 'ghost' },
        { label: action, value: '__ok', kind: 'primary' },
      ],
      onOpen: ({ box, close }) => {
        const okBtn = box.querySelector('[data-value="__ok"]');
        const check = () => {
          const v = input.value.trim();
          const problem = !v ? 'Type a name.' : validate ? validate(v) : '';
          err.textContent = problem || '';
          okBtn.disabled = !!problem;
          return !problem;
        };
        input.addEventListener('input', check);
        check();
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (check()) close('__ok');
          }
        });
      },
    }).then((v) => resolve(v === '__ok' ? input.value.trim() : null));
  });
}

// a context menu like OBS's: items [{ label, action, disabled, checked, danger, items (submenu) } | 'sep']
// opened at a point (right-click / long-press) or under a button (keyboard); arrow keys move, Escape closes
export function menu(items, at) {
  closeMenus();
  const build = (list, level) => {
    const m = h('div', { class: 'w1-menu', role: 'menu', dataset: { level: String(level) } });
    for (const it of list) {
      if (!it) continue;
      if (it === 'sep') {
        m.append(h('div', { class: 'w1-menu-sep', role: 'separator' }));
        continue;
      }
      const hasSub = Array.isArray(it.items);
      const b = h(
        'button',
        {
          type: 'button',
          class: `w1-menu-item ${it.danger ? 'danger' : ''}`,
          role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
          'aria-checked': it.checked === undefined ? null : String(!!it.checked),
          'aria-haspopup': hasSub ? 'menu' : null,
          'aria-expanded': hasSub ? 'false' : null,
          disabled: !!it.disabled,
          title: it.title || null,
          dataset: { action: it.id || it.label },
        },
        h('span', { class: 'w1-menu-check', 'aria-hidden': 'true' }, it.checked ? '✓' : ''),
        h('span', { class: 'w1-menu-label' }, it.label),
        hasSub ? icon('chevron') : null,
      );
      if (hasSub) {
        const openSub = () => {
          const layer = m.closest('.w1-menu-layer');
          for (const x of layer.querySelectorAll('.w1-menu-sub')) if (Number(x.dataset.level) > level) x.remove();
          for (const x of m.querySelectorAll('[aria-expanded="true"]')) x.setAttribute('aria-expanded', 'false');
          const sub = build(it.items, level + 1);
          sub.classList.add('w1-menu-sub');
          sub.opener = b;
          layer.append(sub);
          b.setAttribute('aria-expanded', 'true');
          placeSub(sub, b);
          return sub;
        };
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          const sub = openSub();
          const first = sub.querySelector('.w1-menu-item:not(:disabled)');
          if (first) first.focus();
        });
        b.addEventListener('mouseenter', () => window.matchMedia('(hover: hover)').matches && openSub());
        b.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            b.click();
          }
        });
      } else {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          closeMenus();
          if (it.action) it.action();
        });
      }
      m.append(b);
    }
    m.addEventListener('keydown', (e) => {
      const own = [...m.querySelectorAll(':scope > .w1-menu-item:not(:disabled)')];
      const i = own.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        (own[i + 1] || own[0]).focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        (own[i - 1] || own[own.length - 1]).focus();
      } else if (e.key === 'ArrowLeft' && level > 0) {
        e.preventDefault();
        e.stopPropagation();
        const opener = m.opener;
        for (const x of m.parentElement.querySelectorAll('.w1-menu-sub')) if (Number(x.dataset.level) >= level) x.remove();
        if (opener) {
          opener.setAttribute('aria-expanded', 'false');
          opener.focus();
        }
      }
    });
    return m;
  };
  const root = build(items, 0);
  root.classList.add('w1-menu-root');
  const layer = h('div', { class: 'w1-menu-layer', onmousedown: (e) => e.target === layer && closeMenus(), oncontextmenu: (e) => {
    e.preventDefault();
    closeMenus();
  } }, root);
  layer.prevFocus = document.activeElement;
  document.body.append(layer);
  let x;
  let y;
  if (at instanceof Element) {
    const r = at.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 2;
  } else {
    x = at.x;
    y = at.y;
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const mr = root.getBoundingClientRect();
  root.style.left = `${Math.max(4, Math.min(x, vw - mr.width - 4))}px`;
  root.style.top = `${Math.max(4, Math.min(y, vh - mr.height - 4))}px`;
  const first = root.querySelector('.w1-menu-item:not(:disabled)');
  if (first) first.focus();
  document.addEventListener('keydown', menuKeys, true);
  return root;
}
function placeSub(sub, opener) {
  const r = opener.getBoundingClientRect();
  const pr = opener.closest('.w1-menu').getBoundingClientRect();
  const sr = sub.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = pr.right - 4;
  if (left + sr.width > vw - 4) left = pr.left - sr.width + 4; // no room on the right: open to the left
  if (left < 4) left = Math.max(4, Math.min(pr.left + 16, vw - sr.width - 4)); // phone: drop over the parent
  let top = r.top;
  if (top + sr.height > vh - 4) top = Math.max(4, vh - 4 - sr.height);
  sub.style.left = `${left}px`;
  sub.style.top = `${top}px`;
}
function menuKeys(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    e.preventDefault();
    closeMenus(true);
  } else if (e.key === 'Tab') {
    closeMenus(true);
  }
}
export function closeMenus(refocus = false) {
  for (const l of document.querySelectorAll('.w1-menu-layer')) {
    const pf = l.prevFocus;
    l.remove();
    if (refocus && pf && pf.focus) pf.focus();
  }
  document.removeEventListener('keydown', menuKeys, true);
}

// right-click, long-press (touch) and the context-menu key all open the same menu
export function onContextMenu(el, open) {
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    open({ x: e.clientX, y: e.clientY });
  });
  let timer = null;
  let start = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      timer = null;
      el.dataset.longpress = '1';
      open(start);
    }, 550);
  });
  const cancel = (e) => {
    if (timer && (!e || !start || e.type !== 'pointermove' || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10)) {
      clearTimeout(timer);
      timer = null;
    }
  };
  el.addEventListener('pointermove', cancel);
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('click', (e) => {
    if (el.dataset.longpress) {
      delete el.dataset.longpress;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
}

// a name not taken yet: "Name 2", "Name 3", …
export function uniqueName(base, taken) {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  const m = /^(.*?)(?: (\d+))?$/.exec(base);
  const stem = m[1];
  let n = m[2] ? Number(m[2]) + 1 : 2;
  while (set.has(`${stem} ${n}`)) n++;
  return `${stem} ${n}`;
}

export function loadCss(href) {
  const url = new URL(href, import.meta.url).href;
  if ([...document.querySelectorAll('link[rel=stylesheet]')].some((l) => l.href === url)) return;
  document.head.append(h('link', { rel: 'stylesheet', href: url }));
}

// drag to reorder by a grip handle (mouse, pen and touch); onMove(fromIndex, toIndex) in list order (top first)
// rows are the list's direct children carrying [data-sortable]; Escape cancels
export function sortable(list, { handle = '.w1-grip', onMove }) {
  let drag = null;
  const rows = () => [...list.children].filter((r) => r.hasAttribute('data-sortable'));
  const finish = (commit) => {
    if (!drag) return;
    const { row, from, marker } = drag;
    row.classList.remove('w1-dragging');
    marker.remove();
    const to = drag.to;
    drag = null;
    document.removeEventListener('keydown', onKey, true);
    if (commit && to !== undefined && to !== from) onMove(from, to);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      finish(false);
    }
  };
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest(handle);
    if (!grip || !list.contains(grip) || e.button > 0) return;
    const row = grip.closest('[data-sortable]');
    if (!row) return;
    e.preventDefault();
    const all = rows();
    drag = { row, from: all.indexOf(row), to: all.indexOf(row), marker: h('div', { class: 'w1-drop-marker', 'aria-hidden': 'true' }), id: e.pointerId };
    row.classList.add('w1-dragging');
    grip.setPointerCapture(e.pointerId);
    document.addEventListener('keydown', onKey, true);
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const all = rows();
    let to = all.length - 1;
    let before = null;
    for (let i = 0; i < all.length; i++) {
      const r = all[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        before = all[i];
        to = i;
        break;
      }
    }
    // the index the row ends up at once it is taken out of its old place
    if (before === null) to = all.length - 1;
    else if (to > drag.from) to -= 1;
    drag.to = to;
    if (before) list.insertBefore(drag.marker, before);
    else list.append(drag.marker);
  });
  list.addEventListener('pointerup', (e) => drag && e.pointerId === drag.id && finish(true));
  list.addEventListener('pointercancel', () => finish(false));
}
