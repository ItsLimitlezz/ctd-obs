// Buttons. variant: primary | secondary (default) | ghost | danger. size: md (44px touch target) | sm (compact,
// desktop docks only; the hit area stays 44px on touch screens via CSS).

import { h } from './dom.js';
import { icon } from './icons.js';

export function button({ label, variant = 'secondary', size = 'md', icon: iconName, onclick, id, tip, type = 'button',
  disabled, class: cls, attrs = {} } = {}) {
  return h('button', {
    type, id, disabled, onclick,
    class: ['btn', `btn-${variant}`, size === 'sm' && 'btn-sm', cls],
    'data-tip': tip, ...attrs,
  }, iconName ? icon(iconName) : null, label ? h('span', { class: 'btn-label' }, label) : null);
}

// a square icon-only button: label is required (it becomes the aria-label and the tooltip)
export function iconButton({ icon: iconName, label, onclick, id, variant = 'ghost', pressed, class: cls, attrs = {} }) {
  return h('button', {
    type: 'button', id, onclick, class: ['btn', 'btn-icon', `btn-${variant}`, cls],
    'aria-label': label, 'data-tip': label,
    'aria-pressed': pressed === undefined ? undefined : String(!!pressed), ...attrs,
  }, icon(iconName));
}
