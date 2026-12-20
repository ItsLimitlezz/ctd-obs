// Context menus, like OBS's right-click menus. Opens on right-click, on a long press (touch, 500 ms), and on
// the keyboard's ContextMenu key or Shift+F10.
//   contextMenu(target, () => items)   attach to an element; items are built when the menu opens
//   openMenu(items, { x, y })          open one now
// items: [{ label, icon, onselect, danger, disabled, checked }] or '-' for a separator.

import { h } from './dom.js';
import { icon } from './icons.js';

let open = null;

function closeMenu() {
  if (!open) return;
  const { el, back } = open;
  open = null;
  el.remove();
  if (back && document.contains(back)) back.focus();
}

export function openMenu(items, { x, y, back = document.activeElement, label = 'Actions' } = {}) {
  closeMenu();
  const list = items.filter(Boolean);
  const el = h('div', { class: 'menu', role: 'menu', 'aria-label': label, tabindex: '-1' },
    ...list.map((it) => (it === '-' ? h('div', { class: 'menu-sep', role: 'separator' }) : h('button', {
      type: 'button', class: ['menu-item', it.danger && 'menu-danger'],
      role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
      'aria-checked': it.checked === undefined ? undefined : String(!!it.checked),
      disabled: it.disabled, tabindex: '-1',
      onclick: () => {
        closeMenu();
        it.onselect && it.onselect();
      },
    }, h('span', { class: 'menu-icon' }, it.icon ? icon(it.icon, { size: 16 }) : it.checked ? icon('check', { size: 16 }) : null),
    h('span', {}, it.label)))));
  document.body.append(el);
  open = { el, back };
  // offsetWidth/offsetHeight, not getBoundingClientRect: the opening "pop" animation scales the menu (0.97), and its
  // scaled size placed a tall menu about 3% too low, past the window's bottom
  const w = el.offsetWidth;
  const ht = el.offsetHeight;
  el.style.left = `${Math.max(4, Math.min(x, window.innerWidth - w - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, window.innerHeight - ht - 4))}px`;
  const buttons = [...el.querySelectorAll('.menu-item:not([disabled])')];
  if (buttons[0]) buttons[0].focus();
  el.addEventListener('keydown', (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const j = (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[j].focus();
    } else if (e.key === 'Home') buttons[0].focus();
    else if (e.key === 'End') buttons[buttons.length - 1].focus();
    else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
    }
  });
  return el;
}

document.addEventListener('pointerdown', (e) => {
  if (open && !open.el.contains(e.target)) closeMenu();
}, true);
window.addEventListener('resize', closeMenu);
window.addEventListener('blur', closeMenu);

export function contextMenu(target, build, { label } = {}) {
  const at = (x, y) => {
    const items = build();
    if (items && items.length) openMenu(items, { x, y, back: target, label });
  };
  target.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    at(e.clientX, e.clientY);
  });
  target.addEventListener('keydown', (e) => {
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const r = target.getBoundingClientRect();
      at(r.left + 16, r.bottom - 4);
    }
  });
  // long press on touch
  let timer = null;
  let start = null;
  target.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => {
      timer = null;
      target.dataset.longpress = '1';
      at(start.x, start.y);
    }, 500);
  });
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  target.addEventListener('pointermove', (e) => {
    if (timer && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel();
  });
  target.addEventListener('pointerup', cancel);
  target.addEventListener('pointercancel', cancel);
  // a long press must not also count as a click
  target.addEventListener('click', (e) => {
    if (target.dataset.longpress) {
      delete target.dataset.longpress;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
}

export { closeMenu };
