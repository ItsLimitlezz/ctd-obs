// Status is always shown three ways: colour + icon + word (never colour alone).
// statusPill(kind, text): kind is live | rec | paused | preview | program | ok | warn | error | idle | info.
// badge(text, tone): a small neutral/tone label for counts and tags.

import { h } from './dom.js';
import { icon } from './icons.js';

const KIND_ICON = {
  live: 'live', rec: 'rec', paused: 'pause', preview: 'eye', program: 'program', ok: 'check', warn: 'warn',
  error: 'error', idle: 'minus', info: 'info', unknown: 'help',
};

export function statusPill(kind, text, attrs = {}) {
  return h('span', { class: ['pill', `pill-${kind}`], ...attrs }, icon(KIND_ICON[kind] || 'info', { size: 14 }),
    h('span', { class: 'pill-text' }, text));
}

export function setPill(el, kind, text) {
  el.replaceWith(statusPill(kind, text, { id: el.id || undefined }));
}

export function badge(text, tone = 'neutral') {
  return h('span', { class: ['badge', `badge-${tone}`] }, text);
}
