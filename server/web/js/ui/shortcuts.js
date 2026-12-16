// Keyboard shortcuts. Panels add theirs with ui.shortcuts.add({ keys: 'g s', label, run, group }).
// Single keys only fire when no text field has focus and no dialog is open. Nothing that can cut the show
// (switching program, stopping outputs) gets a shortcut. "?" shows them all.

const registry = [];

export function add(shortcut) {
  registry.push(shortcut);
  return () => {
    const i = registry.indexOf(shortcut);
    if (i >= 0) registry.splice(i, 1);
  };
}

export const all = () => [...registry];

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
