// Tabs (WAI-ARIA tabs pattern): tabs({ tabs: [{ id, label, render(el) }], value, onchange }).
// Arrow keys move between tabs; each panel renders the first time it is shown.

import { h } from './dom.js';

export function tabs({ tabs: list, value, onchange, label = 'Sections' }) {
  const tablist = h('div', { class: 'tabs', role: 'tablist', 'aria-label': label });
  const panels = h('div', { class: 'tab-panels' });
  const rendered = new Set();
  const buttons = [];
  let current = value || (list[0] && list[0].id);

  function show(id, focus = false) {
    current = id;
    list.forEach((tab, i) => {
      const on = tab.id === id;
      buttons[i].setAttribute('aria-selected', String(on));
      buttons[i].tabIndex = on ? 0 : -1;
      const panel = panels.children[i];
      panel.hidden = !on;
      if (on && !rendered.has(tab.id)) {
        rendered.add(tab.id);
        tab.render(panel);
      }
      if (on && focus) buttons[i].focus();
    });
    if (onchange) onchange(id);
  }

  list.forEach((tab, i) => {
    const b = h('button', { type: 'button', role: 'tab', class: 'tab', id: `tab-${tab.id}`, 'aria-controls': `tabpanel-${tab.id}`,
      onclick: () => show(tab.id),
      onkeydown: (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (e.key === 'Home' || e.key === 'End' || step) {
          e.preventDefault();
          const j = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : (i + step + list.length) % list.length;
          show(list[j].id, true);
        }
      } }, tab.label);
    buttons.push(b);
    tablist.append(b);
    panels.append(h('div', { class: 'tab-panel', role: 'tabpanel', id: `tabpanel-${tab.id}`, 'aria-labelledby': b.id, hidden: true }));
  });
  if (current) show(current);
  return { el: h('div', { class: 'tabs-wrap' }, tablist, panels), show, get value() { return current; } };
}
