// Form controls: toggle (switch), slider, select, text/number input, and field (label + control + hint).
// Each returns the element; controls that hold a value expose it as the native input so tests and assistive
// tech see a real <input>/<select>.

import { h, nextId } from './dom.js';

export function field({ label, hint, control, id }) {
  const cid = control.id || id || nextId('f');
  control.id = cid;
  const hintEl = hint ? h('span', { class: 'field-hint', id: `${cid}-hint` }, hint) : null;
  if (hintEl) control.setAttribute('aria-describedby', hintEl.id);
  return h('div', { class: 'field' }, h('label', { class: 'field-label', for: cid }, label), control, hintEl);
}

// a switch: a real checkbox (role=switch) laid over the track, so clicks and page.check() both work
export function toggle({ id, label, checked = false, onchange, disabled }) {
  const input = h('input', { type: 'checkbox', role: 'switch', id: id || nextId('t'), checked, disabled,
    onchange: (e) => onchange && onchange(e.target.checked, e) });
  return h('label', { class: 'toggle' }, input, h('span', { class: 'toggle-track', 'aria-hidden': 'true' },
    h('span', { class: 'toggle-thumb' })), h('span', { class: 'toggle-label' }, label));
}

export function slider({ id, label, min = 0, max = 100, step = 1, value = 0, oninput, onchange, class: cls }) {
  return h('input', { type: 'range', class: ['slider', cls], id, min: String(min), max: String(max),
    step: String(step), value: String(value), 'aria-label': label, oninput, onchange });
}

// options: [{ value, label, disabled }] or strings
export function select({ id, label, options = [], value, onchange, disabled }) {
  const el = h('select', { class: 'select', id, 'aria-label': label, disabled, onchange: (e) => onchange && onchange(e.target.value, e) });
  setOptions(el, options, value);
  return el;
}

export function setOptions(selectEl, options, value) {
  selectEl.replaceChildren(...options.map((o) => {
    const opt = typeof o === 'string' ? { value: o, label: o } : o;
    return h('option', { value: opt.value, selected: opt.value === value, disabled: opt.disabled }, opt.label);
  }));
}

export function textInput({ id, label, value = '', placeholder, type = 'text', autocomplete, oninput, onchange }) {
  return h('input', { class: 'input', type, id, value, placeholder, autocomplete, 'aria-label': label, oninput, onchange,
    spellcheck: type === 'text' ? 'false' : undefined });
}

export function numberInput({ id, label, value, min, max, step = 1, unit, onchange }) {
  const input = h('input', { class: 'input input-number', type: 'number', id, value: value === undefined ? '' : String(value),
    min: min === undefined ? undefined : String(min), max: max === undefined ? undefined : String(max), step: String(step),
    'aria-label': label, inputmode: 'decimal', onchange: (e) => onchange && onchange(Number(e.target.value), e) });
  return unit ? h('span', { class: 'input-unit' }, input, h('span', { class: 'unit' }, unit)) : input;
}

// a secret (stream key): masked by default, with a show/hide button. Never logged, never put in a URL.
export function secretInput({ id, label, value = '' }) {
  const input = h('input', { class: 'input', type: 'password', id, value, 'aria-label': label, autocomplete: 'off',
    spellcheck: 'false' });
  const btn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-pressed': 'false',
    onclick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.textContent = show ? 'Hide key' : 'Show key';
    } }, 'Show key');
  return { el: h('span', { class: 'input-secret' }, input, btn), input };
}
