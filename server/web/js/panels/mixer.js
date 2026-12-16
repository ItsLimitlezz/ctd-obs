// Audio Mixer panel (CTD OBS Web, lane W3). Parity with OBS's Audio Mixer dock:
// per input a live meter (peak hold, clip), a dB fader (-inf … +26), mute, and a gear menu.
// One requestAnimationFrame loop draws every meter; nothing is read from the layout while it runs.
// Styles: css/audio.css (loaded by this module). Also exports the helpers advanced-audio.js shares.

export const DB_MIN = -100; // obs-websocket's floor: shown as -inf
export const DB_MAX = 26;
const METER_FLOOR = -60;
const HOLD_MS = 1500; // how long a peak marker stays put
const CLIP_DB = -0.1;
const CLIP_RESET_MS = 8000;
const DECAY = { fast: 20, medium: 11.76, slow: 8.57 }; // dB per second, OBS's three meter decay rates

// ------------------------------------------------------------------ small shared helpers

export function loadCss() {
  if (document.querySelector('link[data-ctd-audio]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../css/audio.css', import.meta.url).href;
  link.dataset.ctdAudio = '';
  document.head.append(link);
}

export const prefs = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`ctd.audio.${key}`);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`ctd.audio.${key}`, JSON.stringify(value));
    } catch {
      // private window or blocked storage: the choice just doesn't stick
    }
  },
};

// translation that never breaks the page when ctx.t is missing or odd
export function translator(ctx) {
  return (text) => {
    try {
      const out = ctx && typeof ctx.t === 'function' ? ctx.t(text) : text;
      return typeof out === 'string' && out ? out : text;
    } catch {
      return text;
    }
  };
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

// listen to an ObsWs event; returns the function that stops listening
export function listen(obs, type, fn) {
  if (typeof obs.addEventListener === 'function') {
    const handler = (e) => fn(e.detail || {});
    obs.addEventListener(type, handler);
    return () => obs.removeEventListener(type, handler);
  }
  let alive = true;
  obs.on(type, (d) => alive && fn(d || {}));
  return () => {
    alive = false;
  };
}

export const isNoAudio = (err) => err && (err.code === 604 || err.code === 600);

// ------------------------------------------------------------------ dB maths

export const fmtDb = (db) => (db <= DB_MIN + 0.5 ? '-inf' : db.toFixed(1));
export const dbToMul = (db) => (db <= DB_MIN + 0.5 ? 0 : 10 ** (db / 20));
export const mulToDb = (mul) => (mul > 0 ? 20 * Math.log10(mul) : -Infinity);

// "-6", "-6 dB", "−6,5", "-inf" → dB, or null when it isn't a level
export function parseDb(text) {
  const s = String(text).trim().toLowerCase().replace('−', '-').replace(',', '.').replace(/\s*db$/, '').trim();
  if (/^-?\s*inf(inity)?$/.test(s) || s === '-∞') return DB_MIN;
  if (!/^[-+]?\d+(\.\d+)?$|^[-+]?\.\d+$/.test(s)) return null;
  return Math.max(DB_MIN, Math.min(DB_MAX, Number(s)));
}

// the fader's taper: more travel where it matters (-40 … 0), a little left over for +26
const TAPER = [[DB_MIN, 0], [-60, 0.1], [-40, 0.26], [-20, 0.56], [-9, 0.78], [0, 0.9], [DB_MAX, 1]];
export function dbToPos(db) {
  if (db <= DB_MIN) return 0;
  if (db >= DB_MAX) return 1;
  for (let i = 1; i < TAPER.length; i++) {
    const [d1, p1] = TAPER[i];
    if (db <= d1) {
      const [d0, p0] = TAPER[i - 1];
      return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
    }
  }
  return 1;
}
export function posToDb(pos) {
  if (pos <= 0.004) return DB_MIN; // the bottom of the travel is -inf
  if (pos >= 1) return DB_MAX;
  for (let i = 1; i < TAPER.length; i++) {
    const [d1, p1] = TAPER[i];
    if (pos <= p1) {
      const [d0, p0] = TAPER[i - 1];
      return d0 + ((pos - p0) / (p1 - p0)) * (d1 - d0);
    }
  }
  return DB_MAX;
}

// ------------------------------------------------------------------ menu and text dialog

let openMenuClose = null;

// A small popup menu under `anchor`. items: [{ label, onSelect, disabled }]
export function openMenu(anchor, items, label = 'Menu') {
  if (openMenuClose) openMenuClose();
  const menu = h('div', { class: 'mx-menu', role: 'menu', 'aria-label': label });
  const buttons = items.map((item) =>
    h('button', {
      type: 'button',
      role: 'menuitem',
      class: 'mx-menu-item',
      disabled: item.disabled,
      onclick: () => {
        close();
        item.onSelect();
      },
    }, item.label),
  );
  menu.append(...buttons);
  document.body.append(menu);
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(a.right - m.width, window.innerWidth - m.width - 8));
  const below = a.bottom + 4 + m.height <= window.innerHeight - 8;
  menu.style.left = `${left}px`;
  menu.style.top = `${below ? a.bottom + 4 : Math.max(8, a.top - m.height - 4)}px`;
  const onDown = (e) => {
    if (!menu.contains(e.target)) close();
  };
  const onKey = (e) => {
    const live = buttons.filter((b) => !b.disabled);
    const at = live.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      live[(at + (e.key === 'ArrowDown' ? 1 : -1) + live.length) % live.length].focus();
    } else if (e.key === 'Tab') {
      close();
    }
  };
  function close() {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    menu.remove();
    openMenuClose = null;
    if (document.activeElement === document.body || !document.activeElement) anchor.focus();
  }
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  openMenuClose = close;
  (buttons.find((b) => !b.disabled) || menu).focus();
  return close;
}

// Ask for one line of text. Resolves with the text, or null when cancelled.
export function askText({ title, label, value = '', confirm = 'OK' }) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', class: 'mx-input', value, autocomplete: 'off', spellcheck: 'false', required: true });
    const form = h('form', { method: 'dialog', class: 'mx-dialog-form' },
      h('h2', { class: 'mx-dialog-title' }, title),
      h('label', { class: 'mx-field' }, h('span', {}, label), input),
      h('div', { class: 'mx-dialog-actions' },
        h('button', { type: 'button', class: 'mx-btn', onclick: () => dlg.close('cancel') }, 'Cancel'),
        h('button', { type: 'submit', class: 'mx-btn mx-btn-primary' }, confirm)));
    const dlg = h('dialog', { class: 'mx-dialog' }, form);
    form.addEventListener('submit', () => (dlg.returnValue = 'ok'));
    dlg.addEventListener('close', () => {
      const text = input.value.trim();
      dlg.remove();
      resolve(dlg.returnValue === 'ok' && text ? text : null);
    });
    document.body.append(dlg);
    dlg.showModal();
    input.select();
  });
}

// ------------------------------------------------------------------ the fader

// A slider drawn from divs (a range input can't carry OBS's taper and -inf).
// onInput(db) while dragging or on keys; onEdit() when the user wants to type a value.
function createFader({ vertical, label, onInput, onEdit }) {
  let db = DB_MIN;
  let dragging = false;
  const thumb = h('span', { class: 'mx-thumb' });
  const el = h('div', {
    class: 'mx-fader', role: 'slider', tabindex: '0', 'aria-label': label,
    'aria-valuemin': String(DB_MIN), 'aria-valuemax': String(DB_MAX),
    'aria-orientation': vertical ? 'vertical' : 'horizontal',
  }, h('span', { class: 'mx-rail' }), h('span', { class: 'mx-zero', title: '0 dB' }), thumb);

  const paint = () => {
    el.style.setProperty('--pos', String(dbToPos(db)));
    el.setAttribute('aria-valuenow', String(Math.round(db * 10) / 10));
    el.setAttribute('aria-valuetext', `${fmtDb(db)} dB`);
  };
  const set = (next, emit) => {
    next = Math.max(DB_MIN, Math.min(DB_MAX, next));
    if (next === db) return;
    db = next;
    paint();
    if (emit) onInput(db);
  };
  // A drag starts on the thumb at once, or on the rail once the pointer moves; a plain click changes nothing
  // (so a double-click can open the number field without nudging the level).
  let rect = null;
  let grab = 0; // where on the thumb it was taken, in px along the travel
  let armed = null;
  const along = (e) => (vertical ? rect.bottom - e.clientY : e.clientX - rect.left);
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    rect = el.getBoundingClientRect(); // once per drag, never per frame
    el.setPointerCapture(e.pointerId);
    el.focus();
    const travel = (vertical ? rect.height : rect.width) - 16;
    const onThumb = e.target === thumb || thumb.contains(e.target);
    if (onThumb) {
      grab = along(e) - (8 + dbToPos(db) * travel);
      dragging = true;
    } else {
      grab = 0;
      armed = { x: e.clientX, y: e.clientY };
    }
  });
  el.addEventListener('pointermove', (e) => {
    if (armed && Math.hypot(e.clientX - armed.x, e.clientY - armed.y) > 3) {
      armed = null;
      dragging = true;
    }
    if (!dragging) return;
    const travel = (vertical ? rect.height : rect.width) - 16;
    const pos = Math.max(0, Math.min(1, (along(e) - grab - 8) / travel));
    let next = posToDb(pos);
    if (Math.abs(next) < 0.8) next = 0; // a little magnet on 0 dB
    set(Math.round(next * 10) / 10, true);
  });
  const end = () => {
    dragging = false;
    armed = null;
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', (e) => {
    e.preventDefault();
    onEdit();
  });
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 5 : 1;
    const at = Math.round(db * 10) / 10;
    let next = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') next = (db <= DB_MIN ? -60 : at) + step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') next = at - step;
    else if (e.key === 'PageUp') next = at + 5;
    else if (e.key === 'PageDown') next = at - 5;
    else if (e.key === 'Home') next = DB_MIN;
    else if (e.key === 'End') next = 0;
    else if (e.key === 'Enter' || e.key === 'F2') return (e.preventDefault(), onEdit());
    if (next == null) return;
    e.preventDefault();
    if (next <= -60 && (e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'PageDown') && db <= -60) next = DB_MIN;
    set(Math.round(next * 10) / 10, true);
  });
  paint();
  return {
    el,
    get db() {
      return db;
    },
    get dragging() {
      return dragging;
    },
    // a value that came from OBS
    setFromServer(next) {
      if (!dragging) set(next, false);
    },
  };
}

// ------------------------------------------------------------------ one strip

const COLORS = { green: '#2fbf5b', yellow: '#f2c230', red: '#f0463c', off: '#2a3144', muted: '#6b7488', tick: '#8b93a8' };

function createStrip(mixer, name, vol, muted) {
  const { ctx, tr } = mixer;
  const s = { name, muted: false, hidden: false, mixer };
  const vertical = () => mixer.layout === 'vertical';

  s.title = h('span', { class: 'mx-name', title: name }, name);
  s.canvas = h('canvas', { class: 'mx-meter', 'aria-hidden': 'true' });
  s.clip = h('button', {
    type: 'button', class: 'mx-clip', hidden: true,
    onclick: () => s.clearClip(),
  }, 'CLIP');
  s.live = h('span', { class: 'mx-sr', role: 'status' });
  s.readout = h('button', { type: 'button', class: 'mx-db', onclick: () => s.editDb() });
  s.mute = h('button', {
    type: 'button', class: 'mx-mute', 'aria-pressed': 'false',
    onclick: () => mixer.act(() => ctx.obs.call('SetInputMute', { inputName: s.name, inputMuted: !s.muted }), tr('Mute')),
  });
  s.gear = h('button', {
    type: 'button', class: 'mx-gear', 'aria-haspopup': 'menu',
    onclick: () => mixer.menuFor(s, s.gear),
  }, h('span', { 'aria-hidden': 'true' }, '⚙'));
  s.fader = null;
  s.el = h('li', { class: 'mx-strip', 'data-input': name });
  s.el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    mixer.menuFor(s, s.gear);
  });

  // meters: per-channel state kept as plain numbers, painted by the shared loop
  s.chs = [];
  s.clipAt = 0;
  s.size = { w: 0, h: 0 };
  s.dirty = true;
  s.lastData = 0;

  s.buildFader = () => {
    const fader = createFader({
      vertical: vertical(),
      label: `${s.name} ${tr('volume')}`,
      onInput: (db) => {
        s.paintReadout();
        mixer.sendVolume(s.name, db);
      },
      onEdit: () => s.editDb(),
    });
    if (s.fader) fader.setFromServer(s.fader.db);
    s.fader = fader;
    s.paintReadout();
    return fader.el;
  };
  s.paintReadout = () => {
    s.readout.textContent = `${fmtDb(s.fader.db)} dB`;
    s.readout.setAttribute('aria-label', `${s.name} ${tr('volume')} ${fmtDb(s.fader.db)} dB. ${tr('Edit')}`);
  };
  s.setVolume = (db) => {
    s.fader.setFromServer(db);
    if (!s.fader.dragging) s.paintReadout();
  };
  s.setMuted = (m) => {
    s.muted = !!m;
    s.mute.setAttribute('aria-pressed', String(s.muted));
    s.mute.textContent = s.muted ? tr('Muted') : tr('Mute');
    s.mute.setAttribute('aria-label', `${s.muted ? tr('Unmute') : tr('Mute')} ${s.name}`);
    s.el.classList.toggle('is-muted', s.muted);
    s.dirty = true;
    mixer.wake();
  };
  s.rename = (next) => {
    s.name = next;
    s.el.dataset.input = next;
    s.title.textContent = next;
    s.title.title = next;
    s.fader.el.setAttribute('aria-label', `${next} ${tr('volume')}`);
    s.paintReadout();
    s.setMuted(s.muted);
    s.gear.setAttribute('aria-label', `${tr('Settings for')} ${next}`);
  };
  s.setHidden = (hidden, showHidden) => {
    s.hidden = hidden;
    s.el.hidden = hidden && !showHidden;
    s.el.classList.toggle('is-hidden-input', hidden);
  };

  s.editDb = () => {
    if (s.el.querySelector('.mx-db-edit')) return;
    const input = h('input', {
      class: 'mx-db-edit', type: 'text', inputmode: 'decimal', value: fmtDb(s.fader.db),
      'aria-label': `${s.name} ${tr('volume in dB')}`, autocomplete: 'off',
    });
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit) {
        const db = parseDb(input.value);
        if (db == null) mixer.say(`${tr('Not a level:')} “${input.value}”. ${tr('Type dB, like -6, or -inf.')}`, true);
        else {
          s.fader.setFromServer(db);
          mixer.sendVolume(s.name, db, true);
        }
      }
      input.replaceWith(s.readout);
      s.paintReadout();
      // later than this key's keypress, or the Enter that ended the edit would click the readout open again
      setTimeout(() => s.readout.isConnected && s.readout.focus(), 0);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      else if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    s.readout.replaceWith(input);
    input.focus();
    input.select();
  };

  // ---- meter data and painting
  s.setLevels = (levels, now) => {
    s.lastData = now;
    const n = Math.max(2, Math.min(8, levels.length));
    while (s.chs.length < n) s.chs.push({ shown: -Infinity, hold: -Infinity, holdT: 0, mag: -Infinity });
    s.chs.length = n;
    for (let i = 0; i < n; i++) {
      const ch = s.chs[i];
      const lv = levels[Math.min(i, levels.length - 1)] || [0, 0, 0];
      ch.mag = mulToDb(lv[0] || 0);
      const peak = mulToDb(lv[1] || 0);
      if (peak >= ch.hold || now - ch.holdT > HOLD_MS) {
        ch.hold = peak;
        ch.holdT = now;
      }
      if (peak >= CLIP_DB && !s.muted) {
        if (!s.clipAt) {
          s.clip.hidden = false;
          s.live.textContent = `${s.name} ${tr('clipped')}`;
        }
        s.clipAt = now;
      }
    }
    s.dirty = true;
  };
  s.clearClip = () => {
    s.clipAt = 0;
    s.clip.hidden = true;
    s.live.textContent = '';
  };
  // true while the meter still has something to animate
  s.paint = (now, dt, decay, colors) => {
    let busy = false;
    const stale = now - s.lastData > 300; // OBS sends ~50 a second; silence on the wire is silence on the meter
    for (const ch of s.chs) {
      if (stale) ch.mag = -Infinity;
      if (ch.mag >= ch.shown) ch.shown = ch.mag;
      else ch.shown = Math.max(ch.mag, ch.shown - decay * dt);
      if (now - ch.holdT > HOLD_MS && ch.hold > METER_FLOOR) ch.hold = Math.max(ch.shown, ch.hold - decay * dt * 3);
      if (ch.shown > METER_FLOOR || ch.hold > METER_FLOOR) busy = true;
    }
    if (s.clipAt && now - s.clipAt > CLIP_RESET_MS) s.clearClip();
    if (!s.dirty && !busy) return false;
    s.dirty = busy;
    drawMeter(s, vertical(), colors);
    return busy || s.dirty;
  };

  s.layout = () => {
    const fader = s.buildFader();
    s.title.className = 'mx-name';
    const head = h('div', { class: 'mx-head' }, s.title, s.gear);
    const meter = h('div', { class: 'mx-meter-wrap' }, s.canvas, s.clip);
    const controls = h('div', { class: 'mx-controls' }, s.readout, s.mute);
    s.el.replaceChildren(head, h('div', { class: 'mx-body' }, meter, fader), controls, s.live);
    mixer.observe(s);
    s.dirty = true;
  };

  s.gear.setAttribute('aria-label', `${tr('Settings for')} ${name}`);
  s.fader = createFader({ vertical: false, label: '', onInput() {}, onEdit() {} });
  s.fader.setFromServer(vol);
  s.layout();
  s.setMuted(muted);
  return s;
}

function drawMeter(s, vertical, colors) {
  const { w, h: hgt } = s.size;
  if (!w || !hgt) return;
  const g = s.canvas.getContext('2d');
  const dpr = s.size.dpr || 1;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, hgt);
  const n = Math.max(2, s.chs.length);
  const gap = n > 2 ? 1 : 2;
  const lane = (vertical ? w : hgt) / n - gap;
  const len = vertical ? hgt : w;
  const at = (db) => Math.max(0, Math.min(1, (db - METER_FLOOR) / -METER_FLOOR)) * len;
  const bands = [[METER_FLOOR, -20, colors.green], [-20, -9, colors.yellow], [-9, 0, colors.red]];
  for (let i = 0; i < n; i++) {
    const ch = s.chs[i] || { shown: -Infinity, hold: -Infinity };
    const off = i * (lane + gap);
    for (const [lo, hi, color] of bands) {
      const a = at(lo);
      const b = at(hi);
      const lit = Math.max(0, Math.min(b, at(ch.shown)) - a);
      g.globalAlpha = 0.2;
      g.fillStyle = color;
      rect(g, vertical, off, a, lane, b - a, len);
      if (lit > 0) {
        g.globalAlpha = s.muted ? 0.35 : 1;
        g.fillStyle = s.muted ? colors.muted : color;
        rect(g, vertical, off, a, lane, lit, len);
      }
    }
    if (ch.hold > METER_FLOOR) {
      g.globalAlpha = s.muted ? 0.5 : 1;
      g.fillStyle = ch.hold >= -9 ? colors.red : ch.hold >= -20 ? colors.yellow : colors.green;
      rect(g, vertical, off, Math.min(at(ch.hold), len - 2), lane, 2, len);
    }
  }
  g.globalAlpha = 1;
}

// a rectangle along the meter's axis: start `a`, length `l` (bottom-up when vertical)
function rect(g, vertical, off, a, lane, l, len) {
  if (vertical) g.fillRect(off, len - a - l, lane, l);
  else g.fillRect(a, off, l, lane);
}

// ------------------------------------------------------------------ the mixer

let current = null;

function mount(el, ctx) {
  if (current) current.destroy();
  loadCss();
  const tr = translator(ctx);
  const obs = ctx.obs;
  const mixer = {
    ctx, tr,
    layout: prefs.get('layout', 'horizontal') === 'vertical' ? 'vertical' : 'horizontal',
    showHidden: false,
    hidden: new Set(prefs.get('hidden', [])),
    strips: new Map(),
    decay: DECAY[prefs.get('decay', 'medium')] || DECAY.medium,
    raf: 0,
    last: 0,
    colors: { ...COLORS },
    offs: [],
    sendTimers: new Map(),
  };

  // ---- DOM
  const status = h('p', { class: 'mx-status', role: 'status', 'aria-live': 'polite' });
  const list = h('ul', { class: 'mx-strips', 'aria-label': tr('Audio mixer') });
  const empty = h('p', { class: 'mx-empty', hidden: true });
  const layoutBtns = ['horizontal', 'vertical'].map((mode) =>
    h('button', {
      type: 'button', class: 'mx-seg', 'data-layout': mode,
      onclick: () => setLayout(mode),
    }, mode === 'horizontal' ? tr('Horizontal') : tr('Vertical')));
  const hiddenBtn = h('button', {
    type: 'button', class: 'mx-btn', 'aria-pressed': 'false', hidden: true,
    onclick: () => {
      mixer.showHidden = !mixer.showHidden;
      applyHidden();
    },
  });
  const unhideBtn = h('button', {
    type: 'button', class: 'mx-btn', hidden: true,
    onclick: () => {
      mixer.hidden.clear();
      prefs.set('hidden', []);
      mixer.showHidden = false;
      applyHidden();
    },
  }, tr('Show all'));
  const advBtn = h('button', { type: 'button', class: 'mx-btn', onclick: openAdvanced }, tr('Advanced Audio Properties'));
  const bar = h('div', { class: 'mx-bar' },
    h('div', { class: 'mx-seggroup', role: 'group', 'aria-label': tr('Layout') }, layoutBtns),
    hiddenBtn, unhideBtn, advBtn);
  const root = h('div', { class: 'mx', 'data-layout': mixer.layout }, bar, list, empty, status);
  el.replaceChildren(root);

  mixer.say = (message, bad = false) => {
    status.textContent = message;
    status.classList.toggle('is-bad', bad);
    clearTimeout(mixer.sayTimer);
    if (message) mixer.sayTimer = setTimeout(() => (status.textContent = ''), 6000);
  };
  mixer.act = async (fn, what) => {
    try {
      return await fn();
    } catch (err) {
      mixer.say(`${what}: ${err.message}`, true);
      return undefined;
    }
  };

  // volume goes out at most every 50 ms while dragging; the last value always goes
  mixer.sendVolume = (name, db, now = false) => {
    const state = mixer.sendTimers.get(name) || {};
    state.db = db;
    mixer.sendTimers.set(name, state);
    const flush = () => {
      state.timer = 0;
      state.sent = performance.now();
      obs.call('SetInputVolume', { inputName: name, inputVolumeDb: state.db }).catch((err) =>
        mixer.say(`${tr('Volume')}: ${err.message}`, true));
    };
    if (now) {
      clearTimeout(state.timer);
      return flush();
    }
    if (state.timer) return;
    const wait = Math.max(0, 50 - (performance.now() - (state.sent || 0)));
    state.timer = setTimeout(flush, wait);
  };

  // ---- meters: one rAF loop for all strips; it stops when nothing moves
  const resizeObs = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const s = entry.target.__strip;
      if (!s) continue;
      const dpr = window.devicePixelRatio || 1;
      const { width, height } = entry.contentRect;
      s.size = { w: width, h: height, dpr };
      s.canvas.width = Math.max(1, Math.round(width * dpr));
      s.canvas.height = Math.max(1, Math.round(height * dpr));
      s.dirty = true;
    }
    mixer.wake();
  });
  mixer.observe = (s) => {
    s.canvas.__strip = s;
    resizeObs.observe(s.canvas);
  };
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const frame = (now) => {
    mixer.raf = 0;
    const dt = Math.min(0.1, (now - (mixer.last || now)) / 1000);
    mixer.last = now;
    const decay = reduced.matches ? 200 : mixer.decay;
    let busy = false;
    for (const s of mixer.strips.values()) if (!s.el.hidden && s.paint(now, dt, decay, mixer.colors)) busy = true;
    if (busy) mixer.raf = requestAnimationFrame(frame);
    else mixer.last = 0;
  };
  mixer.wake = () => {
    if (!mixer.raf && !document.hidden) mixer.raf = requestAnimationFrame(frame);
  };
  const onVisible = () => !document.hidden && mixer.wake();
  document.addEventListener('visibilitychange', onVisible);
  const readColors = () => {
    const cs = getComputedStyle(root);
    const pick = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    mixer.colors = {
      green: pick('--mx-green', COLORS.green), yellow: pick('--mx-yellow', COLORS.yellow), red: pick('--mx-red', COLORS.red),
      muted: pick('--mx-muted', COLORS.muted), off: COLORS.off, tick: COLORS.tick,
    };
  };

  // ---- layout, hidden inputs
  function setLayout(mode) {
    mixer.layout = mode;
    prefs.set('layout', mode);
    root.dataset.layout = mode;
    for (const b of layoutBtns) b.setAttribute('aria-pressed', String(b.dataset.layout === mode));
    for (const s of mixer.strips.values()) s.layout();
    mixer.wake();
  }
  function applyHidden() {
    let hiddenCount = 0;
    for (const s of mixer.strips.values()) {
      const isHidden = mixer.hidden.has(s.name);
      if (isHidden) hiddenCount++;
      s.setHidden(isHidden, mixer.showHidden);
    }
    const visible = [...mixer.strips.values()].filter((s) => !s.el.hidden).length;
    hiddenBtn.hidden = unhideBtn.hidden = hiddenCount === 0;
    hiddenBtn.textContent = mixer.showHidden ? tr('Hide hidden') : `${tr('Hidden')} (${hiddenCount})`;
    hiddenBtn.setAttribute('aria-pressed', String(mixer.showHidden));
    empty.hidden = visible > 0;
    if (!visible) {
      empty.textContent = hiddenCount
        ? tr('Every audio source is hidden. Use Hidden or Show all above.')
        : tr('No audio sources yet. Add a CTD live feed, a media source or a browser source in Sources, and it appears here.');
    }
    mixer.wake();
  }
  mixer.setHiddenFor = (name, hide) => {
    if (hide) mixer.hidden.add(name);
    else mixer.hidden.delete(name);
    prefs.set('hidden', [...mixer.hidden]);
    applyHidden();
  };

  // ---- the gear menu
  function openAdvanced() {
    import('./advanced-audio.js').then((m) => m.openAdvancedDialog(ctx)).catch((err) => mixer.say(`${tr('Advanced Audio Properties')}: ${err.message}`, true));
  }
  mixer.menuFor = (s, anchor) => {
    const open = ctx.ui && typeof ctx.ui.openPanel === 'function' ? (id) => ctx.ui.openPanel(id, { inputName: s.name }) : null;
    const items = [];
    if (open) items.push({ label: tr('Properties'), onSelect: () => open('properties') });
    if (open) items.push({ label: tr('Filters'), onSelect: () => open('filters') });
    items.push(
      { label: tr('Rename'), onSelect: () => rename(s) },
      { label: mixer.hidden.has(s.name) ? tr('Unhide') : tr('Hide'), onSelect: () => mixer.setHiddenFor(s.name, !mixer.hidden.has(s.name)) },
      { label: tr('Advanced Audio Properties'), onSelect: openAdvanced },
    );
    openMenu(anchor, items, `${tr('Settings for')} ${s.name}`);
  };
  async function rename(s) {
    const next = await askText({ title: tr('Rename source'), label: tr('Name'), value: s.name, confirm: tr('Rename') });
    if (!next || next === s.name) return;
    await mixer.act(() => obs.call('SetInputName', { inputName: s.name, newInputName: next }), tr('Rename'));
  }

  // ---- loading
  let loadTimer = 0;
  let loadSeq = 0;
  async function load() {
    const seq = ++loadSeq;
    let inputs;
    try {
      inputs = (await obs.call('GetInputList')).inputs || [];
    } catch (err) {
      mixer.say(`${tr('Audio')}: ${err.message}`, true);
      return;
    }
    const found = await Promise.all(inputs.map(async ({ inputName }) => {
      try {
        const [vol, mute] = await Promise.all([
          obs.call('GetInputVolume', { inputName }),
          obs.call('GetInputMute', { inputName }),
        ]);
        return { name: inputName, db: vol.inputVolumeDb, muted: mute.inputMuted };
      } catch (err) {
        if (!isNoAudio(err)) mixer.say(`${inputName}: ${err.message}`, true);
        return null; // this input has no audio
      }
    }));
    if (seq !== loadSeq) return; // a newer load is in flight
    const next = new Map();
    for (const row of found.filter(Boolean)) {
      let s = mixer.strips.get(row.name);
      if (s) {
        s.setVolume(row.db);
        s.setMuted(row.muted);
      } else s = createStrip(mixer, row.name, row.db, row.muted);
      next.set(row.name, s);
    }
    for (const [name, s] of mixer.strips) if (!next.has(name)) resizeObs.unobserve(s.canvas);
    mixer.strips = next;
    list.replaceChildren(...[...next.values()].map((s) => s.el));
    // names that are gone no longer count as hidden
    const pruned = [...mixer.hidden].filter((n) => next.has(n));
    if (pruned.length !== mixer.hidden.size && next.size) {
      mixer.hidden = new Set(pruned);
      prefs.set('hidden', pruned);
    }
    applyHidden();
  }
  const reload = () => {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(load, 80);
  };

  // ---- events
  const offs = [
    listen(obs, 'InputCreated', reload),
    listen(obs, 'InputRemoved', reload),
    listen(obs, 'InputNameChanged', (d) => {
      const s = mixer.strips.get(d.oldInputName);
      if (!s) return reload();
      s.rename(d.inputName);
      // same strip, new name: rebuild the map in the list's order
      const byEl = new Map([...mixer.strips.values()].map((x) => [x.el, x]));
      mixer.strips = new Map([...list.children].map((li) => byEl.get(li)).filter(Boolean).map((x) => [x.name, x]));
      if (mixer.hidden.delete(d.oldInputName)) {
        mixer.hidden.add(d.inputName);
        prefs.set('hidden', [...mixer.hidden]);
      }
    }),
    listen(obs, 'InputVolumeChanged', (d) => {
      const s = mixer.strips.get(d.inputName);
      if (s) s.setVolume(d.inputVolumeDb);
    }),
    listen(obs, 'InputMuteStateChanged', (d) => {
      const s = mixer.strips.get(d.inputName);
      if (s) s.setMuted(d.inputMuted);
    }),
    listen(obs, 'InputVolumeMeters', (d) => {
      const now = performance.now();
      for (const input of d.inputs || []) {
        const s = mixer.strips.get(input.inputName);
        if (s && !s.el.hidden) s.setLevels(input.inputLevelsMul || [], now);
      }
      mixer.wake();
    }),
    listen(obs, 'ConnectionClosed', () => mixer.say(tr('Connection lost. Meters are paused until CTD OBS Web reconnects.'), true)),
  ];
  const onDecay = () => (mixer.decay = DECAY[prefs.get('decay', 'medium')] || DECAY.medium);
  window.addEventListener('ctd-audio-prefs', onDecay);

  mixer.destroy = () => {
    offs.forEach((off) => off());
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('ctd-audio-prefs', onDecay);
    cancelAnimationFrame(mixer.raf);
    clearTimeout(loadTimer);
    clearTimeout(mixer.sayTimer);
    for (const st of mixer.sendTimers.values()) clearTimeout(st.timer);
    resizeObs.disconnect();
    if (openMenuClose) openMenuClose();
    root.remove();
    if (current === mixer) current = null;
  };

  readColors();
  setLayout(mixer.layout);
  current = mixer;
  load();
  return mixer;
}

export const panel = {
  id: 'mixer',
  title: 'Audio Mixer',
  icon: 'volume',
  mount,
  unmount() {
    if (current) current.destroy();
  },
};
