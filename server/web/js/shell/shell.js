// The shell: places every registered panel (js/panels/index.js) by its area.
//   center → the monitors; dock → the bottom dock row (desktop) / a tab (phone); nav → the side rail, opening
//   in a drawer. Docks and the centre stay mounted; nav panels mount when their drawer opens and unmount when
//   it closes.

import * as ui from '../ui/index.js';
import { t } from '../core/i18n.js';
import { panelContext } from './context.js';
import { setupDockGrid } from './layout.js';

const { h } = ui;
const $ = (id) => document.getElementById(id);
const PHONE_TABS = ['scenes', 'sources', 'mixer', 'controls'];
const phone = () => matchMedia('(max-width: 720px)').matches;

export function mountShell({ panels, obs, store }) {
  const app = $('app');
  const byId = new Map(panels.map((p) => [p.id, p]));
  const sorted = (area) => panels.filter((p) => (p.area || 'dock') === area).sort((a, b) => (a.order || 100) - (b.order || 100));
  let openDrawer = null;

  function mountPanel(p, el) {
    const scope = panelContext({ obs, store, open });
    try {
      p.mount(el, scope.ctx);
    } catch (err) {
      console.error(`panel ${p.id}:`, err);
      el.replaceChildren(ui.empty({ icon: 'error', title: t("{title} couldn't load", { title: t(p.title) }) }));
    }
    return () => {
      try {
        if (p.unmount) p.unmount();
      } finally {
        scope.dispose();
      }
    };
  }

  // centre
  for (const p of sorted('center')) {
    const el = h('div', { class: 'center-panel', 'data-panel': p.id });
    $('center').append(el);
    mountPanel(p, el);
  }

  // docks
  const docks = $('docks');
  for (const p of sorted('dock')) {
    const body = h('div', { class: 'dock-body' });
    const dock = h('section', { class: 'dock', id: `dock-${p.id}`, 'data-panel': p.id, 'data-title': t(p.title),
      'data-grow': String(p.grow || 1), 'aria-labelledby': `dock-title-${p.id}` },
    h('div', { class: 'dock-head' }, ui.icon(p.icon, { size: 16 }), h('h2', { id: `dock-title-${p.id}`, class: 'dock-title' }, t(p.title))),
    body);
    dock.style.flexGrow = String(p.grow || 1);
    docks.append(dock);
    mountPanel(p, body);
  }
  setupDockGrid({ workspace: $('workspace'), docks });

  // nav rail (desktop) — and the same entries in the phone's "More" view
  const navPanels = sorted('nav');
  const rail = $('rail');
  const more = $('more-nav');
  for (const p of navPanels) {
    rail.append(h('button', { type: 'button', class: 'rail-item', 'data-nav': p.id, 'aria-label': t(p.title), 'data-tip': t(p.title),
      onclick: () => open(p.id) }, ui.icon(p.icon), h('span', { class: 'rail-label' }, t(p.title))));
    more.append(h('button', { type: 'button', class: 'more-item', 'data-nav': p.id, onclick: () => open(p.id) },
      ui.icon(p.icon), h('span', {}, t(p.title)), h('span', { class: 'spacer' }), ui.icon('chevron-right', { size: 16 })));
  }
  // panel.when(store) → false hides its rail and More entries (re-checked when supervised/connection change)
  const syncWhen = () => {
    for (const p of navPanels) {
      if (!p.when) continue;
      let show = true;
      try {
        show = p.when(store) !== false;
      } catch {
        show = false;
      }
      for (const el of document.querySelectorAll(`[data-nav="${p.id}"]`)) el.hidden = !show;
    }
  };
  for (const k of ['supervised', 'connection', 'signedIn']) store.on(k, syncWhen);
  rail.append(h('span', { class: 'spacer' }), h('button', { type: 'button', class: 'rail-item', 'data-tip': t('Keyboard shortcuts (?)'),
    'aria-label': t('Keyboard shortcuts'), onclick: showHelp }, ui.icon('help'), h('span', { class: 'rail-label' }, t('Help'))));
  // supervised (Relay Max): our bar and its keyboard button are gone, and a phone has no rail, so the help is in More too
  const moreHelp = h('button', { type: 'button', class: 'more-item', id: 'more-help', hidden: true, onclick: showHelp },
    ui.icon('keyboard'), h('span', {}, t('Keyboard shortcuts')), h('span', { class: 'spacer' }), ui.icon('chevron-right', { size: 16 }));
  more.append(moreHelp);
  store.on('supervised', (sup) => (moreHelp.hidden = !sup));

  // phone tab bar
  const tabbar = $('tabbar');
  const views = [...PHONE_TABS.filter((id) => byId.has(id)), 'more'];
  for (const id of views) {
    const p = byId.get(id);
    tabbar.append(h('button', { type: 'button', class: 'tabbar-item', 'data-view': id, 'aria-pressed': 'false',
      onclick: () => setView(id) }, ui.icon(p ? p.icon : 'more'), h('span', {}, p ? t(p.shortTitle || p.title) : t('More'))));
  }
  // docks that aren't tabs show in "More" on phones
  for (const p of sorted('dock')) if (!PHONE_TABS.includes(p.id)) $(`dock-${p.id}`).classList.add('in-more');

  function setView(id) {
    app.dataset.view = id;
    for (const b of tabbar.children) b.setAttribute('aria-pressed', String(b.dataset.view === id));
  }
  setView('scenes');

  async function open(id) {
    const p = byId.get(id);
    if (!p) return;
    const area = p.area || 'dock';
    if (area === 'nav') {
      if (openDrawer && !(await openDrawer.request())) return; // the open panel wants to stay (unapplied changes)
      for (const b of rail.querySelectorAll('[data-nav]')) b.classList.toggle('active', b.dataset.nav === id);
      let unmount = null;
      const d = ui.drawer({
        id: `drawer-${p.id}`,
        size: p.drawerSize,
        title: t(p.title),
        // panel.beforeLeave(): resolve false to keep the drawer open (e.g. Settings with unapplied changes)
        beforeClose: () => (p.beforeLeave ? p.beforeLeave() : true),
        mount: (el) => {
          el.dataset.panel = p.id;
          unmount = mountPanel(p, el);
        },
        onclose: () => {
          if (unmount) unmount();
          if (openDrawer === d) openDrawer = null;
          for (const b of rail.querySelectorAll('[data-nav]')) b.classList.remove('active');
        },
      });
      openDrawer = d;
    } else if (area === 'dock') {
      if (phone()) setView(PHONE_TABS.includes(id) ? id : 'more');
      const dock = $(`dock-${id}`);
      dock.querySelector('.dock-body [tabindex], .dock-body button, .dock-body input')?.focus();
    }
  }

  function showHelp() {
    const groups = new Map();
    for (const s of ui.shortcuts.all()) {
      const g = s.group || t('General');
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(s);
    }
    const body = h('div', { class: 'stack' },
      ...[...groups].map(([g, list]) => h('section', {}, h('h3', { class: 'section-title' }, g),
        h('dl', { class: 'shortcuts' }, ...list.filter((s) => !s.hidden).flatMap((s) => [h('dt', {}, h('kbd', {}, s.display || s.key)), h('dd', {}, s.label)])))),
      h('p', { class: 'dim note' }, t('Nothing that can cut the show — switching Program, stopping the stream or recording — has a single-key shortcut.')),
      h('p', { class: 'dim note' }, t('CTD OBS is free software under the GNU GPL (version 2 or later), based on OBS Studio.'), ' ',
        h('a', { href: 'https://github.com/ItsLimitlezz/ctd-obs', target: '_blank', rel: 'noopener noreferrer', class: 'link' }, t('Licences and source'))));
    ui.modal({ title: t('Keyboard shortcuts'), body, size: 'md' }).el.id = 'shortcuts-dialog';
  }

  ui.shortcuts.add({ key: '?', label: t('Show keyboard shortcuts'), run: showHelp });
  ui.shortcuts.add({ key: 'Escape', display: 'Esc', label: t('Close a menu, dialog or drawer'), run: () => {}, when: () => false });
  // 1–9: put a scene on Preview — Studio Mode only, so a key never changes Program
  for (let n = 1; n <= 9; n++) {
    ui.shortcuts.add({
      key: String(n), display: n === 1 ? '1 … 9' : String(n), group: t('Scenes'), hidden: n > 1,
      label: t('Scene 1–9 to Preview (Studio Mode only)'),
      when: () => store.get('studio') && (store.get('scenes') || []).length >= n,
      run: () => obs.call('SetCurrentPreviewScene', { sceneName: store.get('scenes')[n - 1].sceneName }).catch(() => {}),
    });
  }
  return { open, showHelp };
}
