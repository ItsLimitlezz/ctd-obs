// Modal, confirm dialog and drawer. All trap focus, close on Escape, and give focus back where it was.
//   modal({ title, body, actions, onclose }) → { el, close }
//   confirm({ title, text, confirmLabel, danger }) → Promise<boolean>; the safe button (Cancel) has focus, so
//     Enter or Space never confirms by accident.
//   drawer({ title, side, mount(el), beforeClose }) → { el, body, close, request }: a side sheet for panels and
//     advanced settings. request() is a user close: it asks beforeClose() first (false keeps the drawer open);
//     close() closes regardless.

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

function openLayer({ cls, box, label, onclose, dismissable = true, beforeClose }) {
  const back = document.activeElement;
  const scrim = h('div', { class: ['scrim', `scrim-${cls}`], onclick: (e) => dismissable && e.target === scrim && request(false) }, box);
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
  // a user-initiated close (Esc, ×, scrim, opening another panel): beforeClose() resolving false keeps it open
  async function request(result) {
    if (closed) return true;
    if (beforeClose) {
      let ok = true;
      try {
        ok = (await beforeClose()) !== false;
      } catch (err) {
        console.error(err);
      }
      if (!ok) return false;
    }
    close(result);
    return true;
  }
  const layer = { box, close, request, dismissable };
  stack.push(layer);
  box.addEventListener('keydown', (e) => trap(e, box));
  layerRoot().append(scrim);
  return layer;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !stack.length) return;
  // a context menu open over a dialog closes first (context-menu.js handles its own Escape)
  if (document.querySelector('.menu[role=menu]')) return;
  const top = stack[stack.length - 1];
  if (top.dismissable) {
    e.preventDefault();
    e.stopPropagation();
    top.request(false);
  }
}, true);

export const layerOpen = () => stack.length > 0;

let n = 0;
export function modal({ title, body, actions = [], onclose, size = 'md', dismissable = true }) {
  const titleId = `modal-title-${++n}`;
  const box = h('div', { class: ['modal', `modal-${size}`] },
    h('div', { class: 'modal-head' }, h('h2', { id: titleId, class: 'modal-title' }, title),
      dismissable ? h('button', { type: 'button', class: 'btn btn-icon btn-ghost', 'aria-label': 'Close',
        onclick: () => layer.close(false) }, icon('close')) : null),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('div', { class: 'modal-actions' }, actions) : null);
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

export function drawer({ title, mount, side = 'right', onclose, id, beforeClose, size }) {
  const titleId = `drawer-title-${++n}`;
  const body = h('div', { class: 'drawer-body' });
  const box = h('aside', { class: ['drawer', `drawer-${side}`, size === 'wide' && 'drawer-wide'], id },
    h('div', { class: 'drawer-head' }, h('h2', { id: titleId, class: 'drawer-title' }, title),
      h('button', { type: 'button', class: 'btn btn-icon btn-ghost drawer-close', 'aria-label': 'Close', 'data-tip': 'Close (Esc)',
        onclick: () => layer.request(false) }, icon('close'))),
    body);
  const layer = openLayer({ cls: 'drawer', box, label: titleId, onclose, beforeClose });
  if (mount) mount(body);
  const first = body.querySelector(FOCUSABLE) || box.querySelector('.drawer-close');
  if (first) first.focus({ preventScroll: true });
  return { el: box, body, close: layer.close, request: layer.request };
}
