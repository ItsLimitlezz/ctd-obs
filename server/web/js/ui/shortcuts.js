// Keyboard shortcuts. Panels add theirs with ui.shortcuts.add({ keys: 'g s', label, run, group }).
// Single keys only fire when no text field has focus and no dialog is open. Nothing that can cut the show
// (switching program, stopping outputs) gets a shortcut. "?" shows them all.

import { h } from './dom.js';

const registry = [];

export function add(shortcut) {
  registry.push(shortcut);
  return () => {
    const i = registry.indexOf(shortcut);
    if (i >= 0) registry.splice(i, 1);
  };
}

export const all = () => [...registry];

// The shortcuts as the help dialog shows them: one section per group, a <dl> of keys and what they do. The "?" dialog
// and, in Relay Max, the Hotkeys panel both draw it from here. t translates the default group's name.
export function list(t = (s) => s) {
  const groups = new Map();
  for (const s of all()) {
    const g = s.group || t('General');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  return [...groups].map(([g, items]) => h('section', {}, h('h3', { class: 'section-title' }, g),
    h('dl', { class: 'shortcuts' }, ...items.filter((s) => !s.hidden).flatMap((s) => [h('dt', {}, h('kbd', {}, s.display || s.key)), h('dd', {}, s.label)]))));
}

const typing = (el) => el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));

export function install({ layerOpen }) {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    for (const s of registry) {
      if (s.key !== e.key) continue;
      if (layerOpen() && !s.inDialogs) continue;
      if (s.when && !s.when()) continue;
      e.preventDefault();
      s.run(e);
      return;
    }
  });
}
