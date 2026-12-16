// Modal, confirm dialog and drawer. All trap focus, close on Escape, and give focus back where it was.
//   modal({ title, body, actions, onclose }) → { el, close }
//   confirm({ title, text, confirmLabel, danger }) → Promise<boolean>; the safe button (Cancel) has focus, so
//     Enter or Space never confirms by accident.
//   drawer({ title, side, mount(el) }) → { el, body, close }: a side sheet for panels and advanced settings.

import { h } from './dom.js';
import { icon } from './icons.js';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const stack = [];

function layerRoot() {
  return document.getElementById('layers') || document.body;
}

function trap(e, box) {
  if (e.key !== 'Tab') return;
  const items = [...box.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function openLayer({ cls, box, label, onclose, dismissable = true }) {
  const back = document.activeElement;
  const scrim = h('div', { class: ['scrim', `scrim-${cls}`], onclick: (e) => dismissable && e.target === scrim && close() }, box);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  if (label) box.setAttribute('aria-labelledby', label);
  let closed = false;
  function close(result) {
    if (closed) return;
    closed = true;
    const i = stack.indexOf(layer);
    if (i >= 0) stack.splice(i, 1);
    scrim.classList.add('closing');
    const done = () => scrim.remove();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) done();
    else setTimeout(done, 160);
    if (back && back.focus && document.contains(back)) back.focus();
    if (onclose) onclose(result);
  }
  const layer = { box, close, dismissable };
  stack.push(layer);
  box.addEventListener('keydown', (e) => trap(e, box));
  layerRoot().append(scrim);
  return layer;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !stack.length) return;
  const top = stack[stack.length - 1];
  if (top.dismissable) {
    e.preventDefault();
    e.stopPropagation();
    top.close(false);
  }
}, true);

export const layerOpen = () => stack.length > 0;

let n = 0;
export function modal({ title, body, actions = [], onclose, size = 'md', dismissable = true }) {
  const titleId = `modal-title-${++n}`;
  const box = h('div', { class: ['modal', `modal-${size}`] },
    h('header', { class: 'modal-head' }, h('h2', { id: titleId, class: 'modal-title' }, title),
      dismissable ? h('button', { type: 'button', class: 'btn btn-icon btn-ghost', 'aria-label': 'Close',
        onclick: () => layer.close(false) }, icon('close')) : null),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('footer', { class: 'modal-actions' }, actions) : null);
  const layer = openLayer({ cls: 'modal', box, label: titleId, onclose, dismissable });
  const first = box.querySelector('[data-autofocus]') || box.querySelector('.modal-body ' + FOCUSABLE) || box.querySelector(FOCUSABLE);
  if (first) first.focus();
  return { el: box, close: layer.close };
}

export function confirm({ title, text, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    const ok = h('button', { type: 'button', class: ['btn', danger ? 'btn-danger' : 'btn-primary'], 'data-confirm': '',
      onclick: () => { answer = true; m.close(true); } }, confirmLabel);
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary', 'data-cancel': '', 'data-autofocus': '',
      onclick: () => m.close(false) }, cancelLabel);
    const m = modal({ title, body: h('p', {}, text), actions: [cancel, ok], size: 'sm', onclose: () => resolve(answer) });
    m.el.classList.add('confirm');
    if (danger) m.el.classList.add('confirm-danger');
  });
}

export function drawer({ title, mount, side = 'right', onclose, id }) {
  const titleId = `drawer-title-${++n}`;
  const body = h('div', { class: 'drawer-body' });
  const box = h('aside', { class: ['drawer', `drawer-${side}`], id },
    h('header', { class: 'drawer-head' }, h('h2', { id: titleId, class: 'drawer-title' }, title),
      h('button', { type: 'button', class: 'btn btn-icon btn-ghost drawer-close', 'aria-label': 'Close', 'data-tip': 'Close (Esc)',
        onclick: () => layer.close(false) }, icon('close'))),
    body);
  const layer = openLayer({ cls: 'drawer', box, label: titleId, onclose });
  if (mount) mount(body);
  const first = body.querySelector(FOCUSABLE) || box.querySelector('.drawer-close');
  if (first) first.focus({ preventScroll: true });
  return { el: box, body, close: layer.close };
}
