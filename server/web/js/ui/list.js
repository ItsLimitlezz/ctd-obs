// A list for docks (Scenes, Sources, …) with optional drag-reorder and context menus.
//   list({ id, label, key, render, rowAttrs, onActivate, onReorder, menu, empty })
//     key(item)        stable identity
//     render(item)     the row's content (nodes); put buttons in it freely (they stop their own clicks)
//     rowAttrs(item)   extra attributes/classes for the <li> (e.g. data-scene, class)
//     onActivate(item) click / Enter / Space on the row
//     onReorder(item, from, to)  enables a drag handle (pointer: mouse, pen and touch) and Alt+↑/↓ on the row
//     menu(item)       context-menu items (right-click, long press, ContextMenu key)
//   → { el, update(items) }  indices are positions in the list as shown (top = 0)

import { h, append } from './dom.js';
import { icon } from './icons.js';
import { contextMenu } from './context-menu.js';

export function list({ id, label, key, render, rowAttrs, onActivate, onReorder, menu, empty, class: cls }) {
  const ul = h('ul', { id, class: ['list', onReorder && 'list-reorder', cls], 'aria-label': label });
  let items = [];

  function row(item, index) {
    const extra = rowAttrs ? rowAttrs(item) : {};
    const li = h('li', { ...extra, class: ['list-row', extra.class], tabindex: '0', 'data-key': key(item) });
    if (onReorder) {
      const handle = h('span', { class: 'drag-handle', 'aria-hidden': 'true' }, icon('drag', { size: 16 }));
      li.append(handle);
      handle.addEventListener('pointerdown', (e) => startDrag(e, li, item));
      li.addEventListener('keydown', (e) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const from = items.indexOf(item);
        const to = from + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= items.length) return;
        onReorder(item, from, to);
      });
    }
    append(li, render(item, index));
    if (onActivate) {
      li.addEventListener('click', (e) => {
        if (e.target.closest('button, input, select, a, .drag-handle')) return;
        onActivate(item);
      });
      li.addEventListener('keydown', (e) => {
        if (e.target !== li) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate(item);
        }
      });
    }
    li.addEventListener('keydown', (e) => {
      if (e.target !== li || e.altKey) return;
      const sib = e.key === 'ArrowDown' ? li.nextElementSibling : e.key === 'ArrowUp' ? li.previousElementSibling : null;
      if (sib) {
        e.preventDefault();
        sib.focus();
      }
    });
    if (menu) contextMenu(li, () => menu(item), { label: `${key(item)} actions` });
    return li;
  }

  function startDrag(e, li, item) {
    e.preventDefault();
    const from = items.indexOf(item);
    li.setPointerCapture(e.pointerId);
    li.classList.add('dragging');
    ul.classList.add('is-dragging');
    const move = (ev) => {
      const rows = [...ul.children].filter((r) => r !== li);
      let before = null;
      for (const r of rows) {
        const b = r.getBoundingClientRect();
        if (ev.clientY < b.top + b.height / 2) {
          before = r;
          break;
        }
      }
      if (before !== li.nextElementSibling) ul.insertBefore(li, before);
    };
    const up = () => {
      li.removeEventListener('pointermove', move);
      li.removeEventListener('pointerup', up);
      li.removeEventListener('pointercancel', up);
      li.classList.remove('dragging');
      ul.classList.remove('is-dragging');
      const to = [...ul.children].indexOf(li);
      if (to !== from && to >= 0) onReorder(item, from, to);
      else update(items);
    };
    li.addEventListener('pointermove', move);
    li.addEventListener('pointerup', up);
    li.addEventListener('pointercancel', up);
  }

  function update(next) {
    items = next || [];
    const focusedKey = document.activeElement && ul.contains(document.activeElement)
      ? document.activeElement.closest('li') && document.activeElement.closest('li').dataset.key : null;
    if (!items.length && empty) {
      ul.replaceChildren(h('li', { class: 'list-empty' }, empty));
      return;
    }
    ul.replaceChildren(...items.map(row));
    if (focusedKey) {
      const again = [...ul.children].find((li) => li.dataset.key === focusedKey);
      if (again) again.focus({ preventScroll: true });
    }
  }

  return { el: ul, update, get items() { return items; } };
}
