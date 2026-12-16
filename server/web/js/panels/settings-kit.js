// Shared pieces for the Settings window, Profiles and Scene Collections (lane W4).
// Every bit of text from OBS goes in with textContent, never as HTML. Secrets (stream keys, passwords) live only in
// password inputs: never logged, never in a toast, never in an attribute other than the input's value.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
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

// the shell's component library (ctx.ui), when the panels run in the shell; set by each panel's mount
export let shellUi = null;
export function useShellUi(ui) {
  if (ui && typeof ui.h === 'function') shellUi = ui;
}

let uid = 0;
export const nextId = (prefix) => `${prefix}-${++uid}`;

// the panels' stylesheet, linked once (CSP allows style-src 'self', not inline styles)
export function ensureCss() {
  const href = new URL('../../css/settings.css', import.meta.url).href;
  if ([...document.querySelectorAll('link[rel=stylesheet]')].some((l) => l.href === href)) return;
  document.head.append(h('link', { rel: 'stylesheet', href }));
}

// ------------------------------------------------------------------ messages

export function notify(ctx, text, bad = false) {
  if (ctx.ui && typeof ctx.ui.toast === 'function') return ctx.ui.toast(text, bad ? 'error' : 'ok');
  let t = document.getElementById('toast');
  if (!t) {
    t = h('div', { id: 'toast', class: 'toast', role: 'status' });
    document.body.append(t);
  }
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => (t.hidden = true), 4000);
  return undefined;
}

// A modal dialog with buttons; resolves with the chosen button's value (Escape/backdrop: the cancel value).
// buttons: [{ label, value, kind: 'primary'|'danger'|'ghost' }]
export function dialog({ title, body, buttons, cancelValue = null, content = null, ui = shellUi }) {
  if (ui && typeof ui.modal === 'function') {
    // on the shell's layer stack, so its Escape closes this and not the drawer underneath
    return new Promise((resolve) => {
      let answer = cancelValue;
      let m = null;
      const actions = buttons.map((b) => h('button', {
        type: 'button', class: `btn ${b.kind === 'primary' ? 'btn-primary' : b.kind === 'danger' ? 'btn-danger' : 'btn-secondary'} w4-btn ${b.kind || ''}`,
        'data-value': String(b.value), 'data-autofocus': b.value === cancelValue ? '' : null,
        onclick: () => {
          answer = b.value;
          m.close(true);
        },
      }, b.label));
      m = ui.modal({ title, body: h('div', {}, body ? h('p', {}, body) : null, content), actions, size: 'sm', onclose: () => resolve(answer) });
      m.el.classList.add('w4-modal');
    });
  }
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'w4-dialog', 'aria-labelledby': 'w4-dialog-title' });
    const done = (v) => {
      d.close();
      d.remove();
      resolve(v);
    };
    d.append(
      h('h2', { id: 'w4-dialog-title' }, title),
      body ? h('p', {}, body) : null,
      content,
      h('div', { class: 'w4-dialog-buttons' },
        buttons.map((b) => h('button', {
          type: 'button', class: `w4-btn ${b.kind || ''}`, 'data-value': String(b.value), onclick: () => done(b.value),
        }, b.label))),
    );
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(cancelValue);
    });
    document.body.append(d);
    d.showModal();
    const first = content && content.querySelector('input');
    (first || d.querySelector('.w4-btn.primary') || d.querySelector('.w4-btn')).focus();
  });
}

export async function confirmDialog(ctx, { title, body, ok = 'OK', danger = false }) {
  useShellUi(ctx.ui);
  // the shell's confirm: Cancel has the focus, so Enter can't confirm by accident
  if (ctx.ui && typeof ctx.ui.confirm === 'function') return !!(await ctx.ui.confirm({ title, text: body, confirmLabel: ok, danger }));
  return dialog({
    title, body, cancelValue: false,
    buttons: [{ label: 'Cancel', value: false, kind: 'ghost' }, { label: ok, value: true, kind: danger ? 'danger' : 'primary' }],
  });
}

// asks for a name; validate(name) returns an error or ''. Resolves with the trimmed name or null.
export function promptName(ctx, { title, label, value = '', ok = 'OK', validate }) {
  const input = h('input', { type: 'text', value, class: 'w4-input', autocomplete: 'off', spellcheck: false, maxlength: 128 });
  const err = h('p', { class: 'w4-error', role: 'alert' });
  const wrap = h('label', { class: 'w4-field' }, h('span', { class: 'w4-label' }, label), input, err);
  if (shellUi && typeof shellUi.modal === 'function') {
    return new Promise((resolve) => {
      let answer = null;
      let m = null;
      const submit = () => {
        const name = input.value.trim();
        const e = validate ? validate(name) : name ? '' : 'Type a name.';
        err.textContent = e;
        input.setAttribute('aria-invalid', e ? 'true' : 'false');
        if (!e) {
          answer = name;
          m.close(true);
        }
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      });
      m = shellUi.modal({
        title, body: wrap, size: 'sm', onclose: () => resolve(answer),
        actions: [
          h('button', { type: 'button', class: 'btn btn-secondary w4-btn ghost', onclick: () => m.close(false) }, 'Cancel'),
          h('button', { type: 'button', class: 'btn btn-primary w4-btn primary', onclick: submit }, ok),
        ],
      });
      m.el.classList.add('w4-modal');
      input.focus();
      input.select();
    });
  }
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'w4-dialog', 'aria-labelledby': 'w4-dialog-title' });
    const close = (v) => {
      d.close();
      d.remove();
      resolve(v);
    };
    const submit = () => {
      const name = input.value.trim();
      const e = validate ? validate(name) : name ? '' : 'Type a name.';
      err.textContent = e;
      input.setAttribute('aria-invalid', e ? 'true' : 'false');
      if (!e) close(name);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });
    d.append(h('h2', { id: 'w4-dialog-title' }, title), wrap,
      h('div', { class: 'w4-dialog-buttons' },
        h('button', { type: 'button', class: 'w4-btn ghost', onclick: () => close(null) }, 'Cancel'),
        h('button', { type: 'button', class: 'w4-btn primary', onclick: submit }, ok)));
    document.body.append(d);
    d.showModal();
    input.focus();
    input.select();
  });
}

// names OBS can turn into a folder or file name
const BAD_NAME = /[\\/:*?"<>|]/;
export function nameError(name, existing, what) {
  if (!name) return `Type a name for the ${what}.`;
  if (name.length > 100) return 'Keep the name under 100 characters.';
  if (BAD_NAME.test(name)) return 'A name can\'t contain \\ / : * ? " < > |';
  if (existing.some((n) => n.toLowerCase() === name.toLowerCase())) return `There's already a ${what} called "${name}".`;
  return '';
}

// ------------------------------------------------------------------ live state

// Subscribes fn(eventData) to an obs-websocket event on either ctx.obs (the shell's: on() returns an unsubscribe)
// or a bare ObsWs (an EventTarget). Returns the unsubscribe function.
export function listen(obs, type, fn) {
  if (typeof obs.addEventListener === 'function') {
    const l = (e) => fn(e.detail || {});
    obs.addEventListener(type, l);
    return () => obs.removeEventListener(type, l);
  }
  return obs.on(type, (d) => fn(d || {})) || (() => {});
}

// Tracks whether OBS is streaming, recording or holding a replay buffer. onChange(live) after every change.
export function watchLive(obs, onChange) {
  const live = { streaming: false, recording: false, replay: false, get any() { return this.streaming || this.recording || this.replay; } };
  const handlers = {
    StreamStateChanged: (d) => (live.streaming = !!d.outputActive),
    RecordStateChanged: (d) => (live.recording = !!d.outputActive),
    ReplayBufferStateChanged: (d) => (live.replay = !!d.outputActive),
  };
  const offs = Object.entries(handlers).map(([type, fn]) => listen(obs, type, (d) => {
    fn(d);
    onChange(live);
  }));
  const ready = Promise.all([
    obs.call('GetStreamStatus').then((r) => (live.streaming = !!r.outputActive), () => {}),
    obs.call('GetRecordStatus').then((r) => (live.recording = !!r.outputActive), () => {}),
    obs.call('GetReplayBufferStatus').then((r) => (live.replay = !!r.outputActive), () => {}),
  ]).then(() => onChange(live));
  return {
    live,
    ready,
    stop: () => offs.forEach((off) => off()),
  };
}

export function liveWords(live) {
  const parts = [];
  if (live.streaming) parts.push('streaming');
  if (live.recording) parts.push('recording');
  if (live.replay) parts.push('the replay buffer is on');
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '';
}

// Relay Pro Max: CTD OBS runs under Relay Pro and its outputs go to the CTD Relay next to it
export async function isSupervised(ctx) {
  const s = ctx.store && typeof ctx.store.get === 'function' ? ctx.store.get('supervised') : undefined;
  if (typeof s === 'boolean') return s;
  try {
    const r = await fetch('config.json', { cache: 'no-store' });
    if (r.ok) return !!(await r.json()).supervised;
  } catch {
    // the standalone server has no config.json
  }
  return false;
}

// A CTD plugin vendor request that may not exist yet. Resolves with its answer, or null when the plugin hasn't got it
// (so the page hides that control instead of showing a broken one).
export async function maybeVendor(obs, requestType, requestData = {}) {
  try {
    return await obs.vendor(requestType, requestData);
  } catch (err) {
    if (err && (err.code === 100 || err.code === 204 || err.code === 205 || /no such vendor|unknown request|vendor/i.test(err.message))) return null;
    throw err;
  }
}

// A CTD plugin request that answers {ok, error}: resolves with the answer, throws the plugin's words when ok is false.
export async function ctdCall(obs, requestType, requestData = {}) {
  const r = await obs.vendor(requestType, requestData);
  if (r && r.ok === false) throw new Error(r.error || `${requestType} failed`);
  return r || {};
}

// Whether the CTD plugin has the CTD OBS Web requests (Properties schema, profiles, collections): GetKinds answers.
export async function hasWebRequests(obs) {
  const r = await maybeVendor(obs, 'GetKinds', { target: 'encoder' }).catch(() => null);
  return !!(r && r.ok !== false && Array.isArray(r.kinds));
}

// ------------------------------------------------------------------ forms

// A Form holds fields with an initial value; dirty() when any differs. Each field: { key, el, get(), set(v),
// initial, validate?(v) -> error text, show?() -> visible }.
export class Form {
  constructor(onChange) {
    this.fields = [];
    this.onChange = onChange || (() => {});
    this.locked = false;
  }

  add(field) {
    this.fields.push(field);
    return field;
  }

  byKey(key) {
    return this.fields.find((f) => f.key === key);
  }

  value(key) {
    const f = this.byKey(key);
    return f ? f.get() : undefined;
  }

  changed() {
    return this.fields.filter((f) => !sameValue(f.get(), f.initial));
  }

  dirty() {
    return this.changed().length > 0;
  }

  // the first error among visible fields; marks fields
  validate() {
    let first = '';
    for (const f of this.fields) {
      const visible = !f.show || f.show();
      const err = visible && f.validate ? f.validate(f.get()) || '' : '';
      f.setError?.(err);
      if (err && !first) first = err;
    }
    return first;
  }

  reset() {
    for (const f of this.fields) f.set(f.initial);
    this.validate();
    this.refresh();
  }

  commit() {
    for (const f of this.fields) f.initial = f.get();
    this.refresh();
  }

  refresh() {
    for (const f of this.fields) {
      if (f.show) f.el.hidden = !f.show();
      f.lock?.(this.locked || !!f.lockedBy?.());
      f.el.classList.toggle('changed', !sameValue(f.get(), f.initial));
    }
    this.onChange();
  }

  setLocked(on) {
    this.locked = on;
    this.refresh();
  }
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// one labelled row: label, control, help text under it, error text
function fieldShell(id, label, help, control, extra) {
  const err = h('p', { class: 'w4-error', role: 'alert', id: `${id}-err` });
  const helpEl = help ? h('p', { class: 'w4-help', id: `${id}-help` }, help) : null;
  const el = h('div', { class: 'w4-field' },
    h('label', { class: 'w4-label', for: id }, label),
    h('div', { class: 'w4-control' }, control, extra),
    helpEl, err);
  const describedBy = [helpEl ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' ');
  return { el, err, describedBy };
}

function wire(form, field, input, shell, opts) {
  input.setAttribute('aria-describedby', shell.describedBy);
  Object.assign(field, {
    el: shell.el,
    show: opts.show,
    lockedBy: opts.lockedBy,
    validate: opts.validate,
    setError(e) {
      shell.err.textContent = e;
      input.setAttribute('aria-invalid', e ? 'true' : 'false');
    },
    lock(on) {
      input.disabled = on;
      shell.el.querySelectorAll('button').forEach((b) => (b.disabled = on));
    },
  });
  const changed = () => {
    if (field.validate) field.setError(field.validate(field.get()) || '');
    form.refresh();
  };
  input.addEventListener('input', changed);
  input.addEventListener('change', changed);
  return form.add(field);
}

// options: [[value, label], …]
export function selectField(form, { key, label, help, value, options, show, lockedBy, validate, testid }) {
  const id = nextId('w4');
  const input = h('select', { id, class: 'w4-input', 'data-key': testid || key });
  const fill = (opts, v) => {
    const list = opts.some(([o]) => String(o) === String(v)) || v === undefined || v === null ? opts : [...opts, [v, String(v)]];
    input.replaceChildren(...list.map(([o, l]) => h('option', { value: String(o) }, l)));
    input.value = String(v ?? '');
  };
  fill(options, value);
  const shell = fieldShell(id, label, help, input);
  const field = { key, initial: input.value, get: () => input.value, set: (v) => (input.value = String(v)), setOptions: (o, keep = true) => fill(o, keep || !o.length ? input.value : o[0][0]) };
  return wire(form, field, input, shell, { show, lockedBy, validate });
}

export function textField(form, { key, label, help, value, placeholder, show, lockedBy, validate, testid, inputmode }) {
  const id = nextId('w4');
  const input = h('input', {
    id, type: 'text', class: 'w4-input', value: value ?? '', placeholder, autocomplete: 'off', spellcheck: false,
    'data-key': testid || key, inputmode,
  });
  const shell = fieldShell(id, label, help, input);
  const field = { key, initial: input.value, get: () => input.value, set: (v) => (input.value = v ?? '') };
  return wire(form, field, input, shell, { show, lockedBy, validate });
}

export function numberField(form, { key, label, help, value, min, max, step = 1, unit, show, lockedBy, testid }) {
  const id = nextId('w4');
  const input = h('input', {
    id, type: 'number', class: 'w4-input w4-num', value: value ?? '', min, max, step, inputmode: 'numeric', 'data-key': testid || key,
  });
  const shell = fieldShell(id, label, help, input, unit ? h('span', { class: 'w4-unit' }, unit) : null);
  const validate = (v) => {
    if (v === '' || !Number.isFinite(Number(v))) return `${label}: type a number.`;
    const n = Number(v);
    if (min !== undefined && n < min) return `${label}: at least ${min}${unit ? ` ${unit}` : ''}.`;
    if (max !== undefined && n > max) return `${label}: at most ${max}${unit ? ` ${unit}` : ''}.`;
    if (step === 1 && !Number.isInteger(n)) return `${label}: a whole number.`;
    return '';
  };
  const field = { key, initial: input.value, get: () => input.value, set: (v) => (input.value = v ?? '') };
  return wire(form, field, input, shell, { show, lockedBy, validate });
}

export function checkField(form, { key, label, help, value, show, lockedBy, testid }) {
  const id = nextId('w4');
  const input = h('input', { id, type: 'checkbox', class: 'w4-check', checked: !!value, 'data-key': testid || key });
  const err = h('p', { class: 'w4-error', role: 'alert', id: `${id}-err` });
  const helpEl = help ? h('p', { class: 'w4-help', id: `${id}-help` }, help) : null;
  const el = h('div', { class: 'w4-field w4-field-check' },
    h('label', { class: 'w4-checkrow', for: id }, input, h('span', {}, label)), helpEl, err);
  const shell = { el, err, describedBy: [helpEl ? `${id}-help` : '', `${id}-err`].filter(Boolean).join(' ') };
  const field = { key, initial: input.checked, get: () => input.checked, set: (v) => (input.checked = !!v) };
  return wire(form, field, input, shell, { show, lockedBy });
}

// A masked secret (stream key, password). Shown only while the eye button is held down (mouse, touch or keyboard).
export function secretField(form, { key, label, help, value, show, lockedBy, validate, testid }) {
  const id = nextId('w4');
  if (shellUi && typeof shellUi.secretInput === 'function') {
    // the shell's masked input with its Show/Hide button, used for every stream key on the page
    const sec = shellUi.secretInput({ id, label, value: value ?? '' });
    sec.input.classList.add('w4-input', 'w4-secret');
    sec.input.dataset.key = testid || key;
    sec.input.dataset.secret = '';
    const shell = fieldShell(id, label, help, sec.el);
    const field = { key, initial: sec.input.value, get: () => sec.input.value, set: (v) => (sec.input.value = v ?? '') };
    return wire(form, field, sec.input, shell, { show, lockedBy, validate });
  }
  const input = h('input', {
    id, type: 'password', class: 'w4-input w4-secret', value: value ?? '', autocomplete: 'off', spellcheck: false,
    'data-key': testid || key, 'data-secret': '',
  });
  const reveal = (on) => {
    input.type = on ? 'text' : 'password';
    eye.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  const eye = h('button', {
    type: 'button', class: 'w4-btn ghost w4-eye', 'aria-label': `Hold to show the ${label.toLowerCase()}`,
    'aria-pressed': 'false', title: 'Hold to show',
  }, 'Hold to show');
  eye.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    eye.setPointerCapture?.(e.pointerId);
    reveal(true);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) eye.addEventListener(ev, () => reveal(false));
  eye.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
      e.preventDefault();
      reveal(true);
    }
  });
  eye.addEventListener('keyup', () => reveal(false));
  input.addEventListener('blur', () => reveal(false));
  const shell = fieldShell(id, label, help, input, eye);
  const field = { key, initial: input.value, get: () => input.value, set: (v) => (input.value = v ?? '') };
  return wire(form, field, input, shell, { show, lockedBy, validate });
}

export function note(text, kind = '') {
  return h('p', { class: `w4-note ${kind}`, role: kind === 'warn' ? 'note' : null }, text);
}

export function group(title, ...children) {
  return h('fieldset', { class: 'w4-group' }, h('legend', {}, title), ...children);
}

// a profile parameter as a string, or its default when unset
export async function getParam(obs, category, name) {
  try {
    const r = await obs.call('GetProfileParameter', { parameterCategory: category, parameterName: name });
    return r.parameterValue ?? r.defaultParameterValue ?? null;
  } catch {
    return null;
  }
}

export async function getParams(obs, list) {
  const values = await Promise.all(list.map(([c, n]) => getParam(obs, c, n)));
  return Object.fromEntries(list.map(([c, n], i) => [`${c}/${n}`, values[i]]));
}

export function setParam(obs, key, value) {
  const [parameterCategory, parameterName] = key.split('/');
  return obs.call('SetProfileParameter', { parameterCategory, parameterName, parameterValue: String(value) });
}

export const bool = (v) => v === true || v === 'true' || v === '1';
