// Desktop: a resizable dock grid (drag or arrow-key the splitters; double-click resets; saved per browser).
// Phone (≤ 720 px): one column with a bottom tab bar.

import * as ui from '../ui/index.js';
import { t } from '../core/i18n.js';

const KEY = 'ctd-obs-web.layout';
const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    return {};
  }
};
const save = (v) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    // private mode: the layout just isn't remembered
  }
};

// a focusable separator needs a value (ARIA): value() → 0–100, the share of the space before the splitter
function splitter({ orientation, label, onmove, onkey, onreset, value }) {
  const el = ui.h('div', { class: ['splitter', `splitter-${orientation}`], role: 'separator', tabindex: '0',
    'aria-orientation': orientation === 'row' ? 'horizontal' : 'vertical', 'aria-label': label, 'data-tip': t('Drag to resize'),
    'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '50' });
  const sync = () => requestAnimationFrame(() => el.setAttribute('aria-valuenow', String(Math.round(value ? value() : 50))));
  for (const ev of ['pointerup', 'keyup', 'dblclick']) el.addEventListener(ev, sync);
  setTimeout(sync, 0);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    el.classList.add('active');
    let last = { x: e.clientX, y: e.clientY };
    const move = (ev) => {
      onmove(ev.clientX - last.x, ev.clientY - last.y);
      last = { x: ev.clientX, y: ev.clientY };
    };
    const up = () => {
      el.classList.remove('active');
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
  el.addEventListener('keydown', (e) => {
    const d = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
    if (d) {
      e.preventDefault();
      onkey(d * (e.shiftKey ? 4 : 1));
    }
  });
  el.addEventListener('dblclick', onreset);
  return el;
}

export function setupDockGrid({ workspace, docks }) {
  const state = load();
  state.grow = state.grow || {};
  const minDock = 160;

  const applyHeight = () => {
    if (state.dockH) workspace.style.setProperty('--dock-h', `${state.dockH}px`);
    else workspace.style.removeProperty('--dock-h');
  };
  applyHeight();
  const rowSplit = splitter({
    orientation: 'row',
    label: t('Resize docks'),
    value: () => {
      const total = workspace.clientHeight || 1;
      return 100 - (docks.getBoundingClientRect().height / total) * 100;
    },
    onmove: (dx, dy) => {
      const cur = state.dockH || docks.getBoundingClientRect().height;
      state.dockH = Math.round(Math.max(minDock, Math.min(workspace.clientHeight * 0.7, cur - dy)));
      applyHeight();
      save(state);
    },
    onkey: (d) => {
      const cur = state.dockH || docks.getBoundingClientRect().height;
      state.dockH = Math.round(Math.max(minDock, Math.min(workspace.clientHeight * 0.7, cur - d * 16)));
      applyHeight();
      save(state);
    },
    onreset: () => {
      delete state.dockH;
      applyHeight();
      save(state);
    },
  });
  docks.before(rowSplit);

  const dockEls = [...docks.querySelectorAll(':scope > .dock')];
  for (const d of dockEls) {
    const g = state.grow[d.dataset.panel];
    if (g) d.style.flexGrow = String(g);
  }
  const growOf = (d) => Number(d.style.flexGrow || d.dataset.grow || 1);
  const resize = (a, b, px) => {
    const total = growOf(a) + growOf(b);
    const width = a.getBoundingClientRect().width + b.getBoundingClientRect().width;
    if (!width) return;
    let ga = growOf(a) + (px / width) * total;
    ga = Math.max(total * 0.15, Math.min(total * 0.85, ga));
    a.style.flexGrow = String(ga.toFixed(3));
    b.style.flexGrow = String((total - ga).toFixed(3));
    state.grow[a.dataset.panel] = Number(a.style.flexGrow);
    state.grow[b.dataset.panel] = Number(b.style.flexGrow);
    save(state);
  };
  dockEls.slice(0, -1).forEach((a, i) => {
    const b = dockEls[i + 1];
    a.after(splitter({
      orientation: 'col',
      label: t('Resize {a} and {b}', { a: a.dataset.title, b: b.dataset.title }),
      value: () => (growOf(a) / (growOf(a) + growOf(b))) * 100,
      onmove: (dx) => resize(a, b, dx),
      onkey: (d) => resize(a, b, d * 16),
      onreset: () => {
        for (const d of [a, b]) {
          d.style.flexGrow = d.dataset.grow || '1';
          delete state.grow[d.dataset.panel];
        }
        save(state);
      },
    }));
  });
}
