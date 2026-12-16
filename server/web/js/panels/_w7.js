// Helpers shared by lane W7's panels (controls, transitions, studio, stats, logs, outputs).
// Everything from OBS goes in with textContent, never as HTML.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ------------------------------------------------------------------ css

let cssAdded = false;
export function ensureCss() {
  if (cssAdded || typeof document === 'undefined') return;
  cssAdded = true;
  const href = new URL('../../css/w7.css', import.meta.url).href;
  if (document.querySelector(`link[href="${href}"]`)) return;
  document.head.append(h('link', { rel: 'stylesheet', href }));
}

// ------------------------------------------------------------------ formatting

export const fmt = {
  // "00:01:05.250" -> "00:01:05"; anything odd -> "00:00:00"
  timecode(tc) {
    const m = /^(\d+):(\d\d):(\d\d)/.exec(tc || '');
    return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}` : '00:00:00';
  },
  bytes(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
    if (n >= 1e3) return `${Math.round(n / 1e3)} kB`;
    return `${n} B`;
  },
  mb(n) {
    n = Number(n) || 0;
    return n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`;
  },
  kbps(n) {
    n = Number(n) || 0;
    return n >= 1000 ? `${(n / 1000).toFixed(1)} Mb/s` : `${Math.round(n)} kb/s`;
  },
  pct(part, whole) {
    return whole > 0 ? (100 * part) / whole : 0;
  },
};

// ------------------------------------------------------------------ redaction

// The log and the outputs can carry stream keys, tokens and addresses; none of it is shown.
const REDACTIONS = [
  [/\b(rtmps?|srt|rist|whip|wss?|https?):\/\/[^\s"'<>]+/gi, (m, scheme) => `${scheme.toLowerCase()}://[address redacted]`],
  [/\b(stream[_ -]?key|streamkey|key|token|secret|password|passwd|pass|auth(?:orization)?|bearer|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    (m, k, sep) => `${k}${sep}[redacted]`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[token redacted]'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '[address redacted]'],
  [/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '[address redacted]'],
  [/\b[A-Za-z0-9_-]{24,}\b/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[key redacted]' : m)],
  [/\b[0-9a-f]{20,}\b/gi, '[key redacted]'],
];
export function redact(text) {
  let out = String(text ?? '');
  for (const [re, rep] of REDACTIONS) out = out.replace(re, rep);
  return out;
}

// ------------------------------------------------------------------ small things

export function savedSetting(name, fallback) {
  try {
    const v = localStorage.getItem(`ctd-obs-web.w7.${name}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
export function saveSetting(name, value) {
  try {
    localStorage.setItem(`ctd-obs-web.w7.${name}`, JSON.stringify(value));
  } catch {
    // private window: the setting just lasts until reload
  }
}

export function toast(ctx, text, bad = false) {
  const ui = ctx && ctx.ui;
  if (ui && typeof ui.toast === 'function') {
    ui.toast(text, bad ? { kind: 'error' } : undefined);
    return;
  }
  let box = document.getElementById('w7-toast');
  if (!box) {
    box = h('div', { id: 'w7-toast', class: 'w7 w7-toast', role: 'status' });
    document.body.append(box);
  }
  box.textContent = text;
  box.classList.toggle('bad', bad);
  box.hidden = false;
  clearTimeout(box._t);
  box._t = setTimeout(() => (box.hidden = true), 4000);
}

// runs a request; a failure becomes a toast, never an unhandled rejection
export async function attempt(ctx, fn, what) {
  try {
    return await fn();
  } catch (err) {
    toast(ctx, `${what}: ${err.message}`, true);
    return undefined;
  }
}

// go to another panel (Settings): the shell's own way when it has one
export function openPanel(ctx, id) {
  const ui = ctx && ctx.ui;
  for (const name of ['openPanel', 'showPanel', 'navigate', 'open']) {
    if (ui && typeof ui[name] === 'function') return ui[name](id);
  }
  document.dispatchEvent(new CustomEvent('ctd:open-panel', { detail: { id } }));
  return undefined;
}

// Subscriptions and timers a panel owns; stop() releases all of them.
export function owner(obs) {
  const offs = [];
  const timers = [];
  let stopped = false;
  return {
    get stopped() {
      return stopped;
    },
    on(type, fn) {
      const listener = (e) => fn(e.detail);
      obs.addEventListener(type, listener);
      offs.push(() => obs.removeEventListener(type, listener));
    },
    // fn now and every `ms`, but not while the tab is hidden and never two at once
    every(ms, fn) {
      let busy = false;
      const run = async () => {
        if (stopped || busy || document.hidden) return;
        busy = true;
        try {
          await fn();
        } catch {
          // the next tick tries again
        } finally {
          busy = false;
        }
      };
      timers.push(setInterval(run, ms));
      run();
      return run;
    },
    timeout(fn, ms) {
      const id = setTimeout(() => !stopped && fn(), ms);
      timers.push(id);
      return id;
    },
    stop() {
      stopped = true;
      offs.forEach((f) => f());
      timers.forEach((id) => {
        clearInterval(id);
        clearTimeout(id);
      });
    },
  };
}

// ------------------------------------------------------------------ confirmation

// Resolves true when confirmed. mode:
//   'simple'  a Cancel button and a confirm button
//   'hold'    hold the red button for 1.5 s (Space/Enter held does the same), or type the word: a stray tap can't do it
export const HOLD_MS = 1500;
export function confirmDialog({ title, body, confirmLabel, danger = false, mode = 'simple', word = 'STOP', holdMs = HOLD_MS }) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'w7 w7-dialog', 'aria-labelledby': 'w7-dlg-title' });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(holdTimer);
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    let holdTimer;
    const cancel = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'cancel', onclick: () => finish(false) }, 'Cancel');
    const children = [h('h2', { id: 'w7-dlg-title' }, title), body ? h('p', {}, body) : null];
    let go;
    if (mode === 'hold') {
      const bar = h('span', { class: 'w7-hold-bar', 'aria-hidden': 'true' });
      go = h('button', { type: 'button', class: 'w7-btn danger w7-hold', 'data-act': 'hold' }, bar, h('span', { class: 'w7-hold-label' }, `Hold to ${confirmLabel.toLowerCase()}`));
      const start = () => {
        if (done) return;
        go.classList.add('holding');
        bar.style.transitionDuration = `${holdMs}ms`;
        clearTimeout(holdTimer);
        holdTimer = setTimeout(() => finish(true), holdMs);
      };
      const stop = () => {
        go.classList.remove('holding');
        clearTimeout(holdTimer);
      };
      go.addEventListener('pointerdown', (e) => {
        go.setPointerCapture?.(e.pointerId);
        start();
      });
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) go.addEventListener(ev, stop);
      go.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          start();
        }
      });
      go.addEventListener('keyup', stop);
      go.addEventListener('contextmenu', (e) => e.preventDefault());
      const typed = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, 'aria-label': `Type ${word} to confirm`, placeholder: word });
      const typedGo = h('button', { type: 'button', class: 'w7-btn danger', disabled: true, 'data-act': 'typed' }, confirmLabel);
      typed.addEventListener('input', () => (typedGo.disabled = typed.value.trim().toUpperCase() !== word));
      typed.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !typedGo.disabled) finish(true);
      });
      typedGo.addEventListener('click', () => finish(true));
      children.push(
        h('div', { class: 'w7-dlg-row' }, go),
        h('p', { class: 'w7-dim' }, `Or type ${word} and press ${confirmLabel}.`),
        h('div', { class: 'w7-dlg-row' }, typed, typedGo),
        h('div', { class: 'w7-dlg-row end' }, cancel),
      );
    } else {
      go = h('button', { type: 'button', class: `w7-btn ${danger ? 'danger' : 'primary'}`, 'data-act': 'confirm', onclick: () => finish(true) }, confirmLabel);
      children.push(h('div', { class: 'w7-dlg-row end' }, cancel, go));
    }
    dialog.append(...children.filter(Boolean));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(false);
    });
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus(); // a stray Enter lands on Cancel
  });
}
