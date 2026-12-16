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

// ctx.ui does the toasts and the "run a request, show a failure" wrapper
export function toast(ctx, text, bad = false) {
  ctx.ui.toast(text, bad ? 'error' : 'ok');
}
export async function attempt(ctx, fn, what) {
  return ctx.ui.attempt(fn, what);
}

// Subscriptions a panel owns. ctx.obs.on / ctx.obs.every are undone by the shell when the panel unmounts and
// survive reconnects; `stopped` lets a panel give up on its own (an old server without a request it needs).
export function owner(ctx) {
  let stopped = false;
  return {
    get stopped() {
      return stopped;
    },
    on(type, fn) {
      ctx.obs.on(type, (d) => !stopped && fn(d || {}));
    },
    // fn now, then every `ms` while connected and visible; never two at once
    every(ms, fn) {
      let busy = false;
      const run = async () => {
        if (stopped || busy) return;
        busy = true;
        try {
          await fn();
        } catch {
          // the next tick tries again
        } finally {
          busy = false;
        }
      };
      ctx.obs.onConnect(run);
      ctx.obs.every(ms, run);
      return run;
    },
    stop() {
      stopped = true;
    },
  };
}

// ------------------------------------------------------------------ going live (shared by the top bar and Controls)

let busy = false;
export async function toggleStream(ctx) {
  if (busy) return;
  busy = true;
  try {
    const { obs, ui, store, t } = ctx;
    const live = (store.get('stream') || {}).active;
    let ok;
    if (live) {
      ok = await ui.confirm({ title: t('Stop streaming?'), text: t('Viewers lose the stream until you go live again.'),
        confirmLabel: t('Stop streaming'), danger: true, hold: true, word: 'STOP' });
    } else {
      const name = await serviceName(obs);
      ok = await ui.confirm({ title: t('Go live?'),
        text: name ? t('Start streaming Program on {service} now.', { service: name }) : t('Start streaming Program to your stream service now.'),
        confirmLabel: t('Go live') });
    }
    if (!ok) return;
    await ui.attempt(() => obs.call(live ? 'StopStream' : 'StartStream'), live ? t('Stop streaming') : t('Start streaming'));
  } finally {
    busy = false;
  }
}

export async function toggleRecord(ctx) {
  if (busy) return;
  busy = true;
  try {
    const { obs, ui, store, t } = ctx;
    const on = (store.get('record') || {}).active;
    if (on && !(await ui.confirm({ title: t('Stop recording?'), text: t('The recording file is closed.'), confirmLabel: t('Stop recording'), danger: true }))) return;
    const r = await ui.attempt(() => obs.call(on ? 'StopRecord' : 'StartRecord'), on ? t('Stop recording') : t('Start recording'));
    if (on && r && r.outputPath) ui.toast(t('Recording saved: {file}', { file: r.outputPath.split(/[\\/]/).pop() }), 'ok');
  } finally {
    busy = false;
  }
}

// the service's name ("Twitch"), never the server address or the key
export async function serviceName(obs) {
  try {
    const r = await obs.call('GetStreamServiceSettings');
    const name = String((r.streamServiceSettings || {}).service || '').trim();
    if (name && !/[/:@]/.test(name)) return name;
    return r.streamServiceType === 'rtmp_custom' ? 'your custom server' : '';
  } catch {
    return '';
  }
}
