// Empty states and loading skeletons.

import { h } from './dom.js';
import { icon } from './icons.js';

export function empty({ icon: iconName = 'info', title, text, action }) {
  return h('div', { class: 'empty' }, h('span', { class: 'empty-icon' }, icon(iconName, { size: 28 })),
    title ? h('p', { class: 'empty-title' }, title) : null, text ? h('p', { class: 'empty-text' }, text) : null,
    action || null);
}

export function skeleton({ lines = 3 } = {}) {
  return h('div', { class: 'skeleton', 'aria-busy': 'true', 'aria-label': 'Loading' },
    ...Array.from({ length: lines }, () => h('span', { class: 'skeleton-line' })));
}
