// The Settings window (lane W4): OBS's sections, one tab each on a desktop, a list → detail flow on a phone.
// Changes wait for Apply or OK like OBS (Cancel drops them); leaving with unsaved changes asks first.
// Sections that OBS locks while live (Stream while streaming; Output, Video, Advanced while any output is on) are
// read-only then, with the reason shown.

import { h, useShellUi, notify, dialog, watchLive, liveWords, isSupervised, listen } from './settings-kit.js';
import { buildStream } from './settings-stream.js';
import { buildOutput } from './settings-output.js';
import { buildVideo, buildAdvanced } from './settings-video.js';
import { buildGeneral, buildAudio, buildHotkeys } from './settings-general.js';

const SECTIONS = [
  { id: 'general', title: 'General', build: buildGeneral },
  { id: 'stream', title: 'Stream', build: buildStream },
  { id: 'output', title: 'Output', build: buildOutput },
  { id: 'audio', title: 'Audio', build: buildAudio },
  { id: 'video', title: 'Video', build: buildVideo },
  { id: 'hotkeys', title: 'Hotkeys', build: buildHotkeys },
  { id: 'advanced', title: 'Advanced', build: buildAdvanced },
];

let inst = null;

export const panel = {
  id: 'settings',
  title: 'Settings',
  icon: 'settings',
  area: 'nav',
  order: 10,
  drawerSize: 'wide',
  // Relay Max (ONE-APP.md, "Settings"): hidden when supervised; Relay's Settings › Video takes what moves, and Hotkeys
  // become their own panel on the OBS page (hotkeysPanel below)
  when: (store) => !store.get('supervised'),
  mount(el, ctx) {
    useShellUi(ctx.ui);
    inst = createSettings(el, ctx);
  },
  unmount() {
    inst?.destroy();
    inst = null;
  },
  // for the shell: true when there are changes nobody has applied
  dirty: () => !!inst?.dirty(),
  // for the shell, before it switches away: resolves true when it may leave (applied, discarded or nothing to do)
  beforeLeave: () => (inst ? inst.beforeLeave() : Promise.resolve(true)),
};

// Relay Max, supervised only: Settings › Hotkeys as its own panel on the OBS page. The same window with one section (the same
// form, Apply / OK / Cancel and the unsaved-changes guard), not a copy.
let hotkeysInst = null;
export const hotkeysPanel = {
  id: 'hotkeys',
  title: 'Hotkeys',
  icon: 'keyboard',
  area: 'nav',
  order: 12,
  when: (store) => !!store.get('supervised'),
  mount(el, ctx) {
    useShellUi(ctx.ui);
    hotkeysInst = createSettings(el, ctx, { sections: SECTIONS.filter((x) => x.id === 'hotkeys'), panelId: 'hotkeys' });
  },
  unmount() {
    hotkeysInst?.destroy();
    hotkeysInst = null;
  },
  dirty: () => !!hotkeysInst?.dirty(),
  beforeLeave: () => (hotkeysInst ? hotkeysInst.beforeLeave() : Promise.resolve(true)),
};

// sections: which of SECTIONS this window shows (one section: no list, just that section); panelId: the drawer it closes
function createSettings(root, ctx, { sections = SECTIONS, panelId = 'settings' } = {}) {
  const single = sections.length === 1;
  const loaded = new Map(); // id -> section { form, el, apply, lockWhile, alwaysLocked }
  const env = { supervised: false, onChange: () => updateChrome() };
  let current = null;
  let live = { streaming: false, recording: false, replay: false, any: false };

  const navButtons = new Map();
  const nav = h('nav', { class: 'w4-nav', role: 'tablist', 'aria-label': 'Settings sections', 'aria-orientation': 'vertical' },
    sections.map((s) => {
      const b = h('button', {
        type: 'button', role: 'tab', class: 'w4-nav-item', id: `w4-tab-${s.id}`, 'data-section': s.id,
        'aria-controls': 'w4-pane', 'aria-selected': 'false', onclick: () => open(s.id, true),
      }, h('span', { class: 'w4-nav-title' }, s.title), h('span', { class: 'w4-dot', 'aria-hidden': 'true' }));
      navButtons.set(s.id, b);
      return b;
    }));
  nav.addEventListener('keydown', (e) => {
    const ids = sections.map((s) => s.id);
    const i = ids.indexOf(document.activeElement?.dataset?.section);
    if (i < 0) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = ids[(i + step + ids.length) % ids.length];
    navButtons.get(next).focus();
    open(next, false);
  });

  const title = h('h2', { class: 'w4-title', id: 'w4-title' });
  const back = h('button', { type: 'button', class: 'w4-btn ghost w4-back', onclick: () => showList() }, '‹ Settings');
  const banner = h('p', { class: 'w4-note warn w4-banner', role: 'status', hidden: true });
  const pane = h('div', { class: 'w4-pane', id: 'w4-pane', role: 'tabpanel', 'aria-labelledby': 'w4-title', tabindex: '-1' });
  const status = h('p', { class: 'w4-status', role: 'status', 'aria-live': 'polite' });
  const cancelBtn = h('button', { type: 'button', class: 'w4-btn ghost', 'data-action': 'cancel', onclick: () => cancel() }, 'Cancel');
  const applyBtn = h('button', { type: 'button', class: 'w4-btn', 'data-action': 'apply', onclick: () => apply() }, 'Apply');
  const okBtn = h('button', { type: 'button', class: 'w4-btn primary', 'data-action': 'ok', onclick: () => ok() }, 'OK');
  const actions = h('footer', { class: 'w4-actions' }, status, h('div', { class: 'w4-action-buttons' }, cancelBtn, applyBtn, okBtn));
  const detail = h('section', { class: 'w4-detail' }, h('header', { class: 'w4-detail-head' }, back, title), banner, pane);
  const wrap = h('div', { class: single ? 'w4-settings w4-single' : 'w4-settings', 'data-view': 'list' }, h('div', { class: 'w4-body' }, nav, detail), actions);
  root.replaceChildren(wrap);

  const watcher = watchLive(ctx.obs, (l) => {
    live = l;
    updateChrome();
  });
  const onProfile = () => reloadAll('The profile changed, so its settings were loaded again.');
  const offProfile = listen(ctx.obs, 'CurrentProfileChanged', onProfile);
  const onUnload = (e) => {
    if (!dirty()) return;
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', onUnload);

  isSupervised(ctx).then((s) => {
    env.supervised = s;
    // phones start on the list; desktops on the first section; one section opens straight away
    open(single ? sections[0].id : isPhone() ? null : sections[0].id, false);
  });

  // narrow (a phone, or a narrow drawer): one column, list then section
  function isPhone() {
    return wrap.getBoundingClientRect().width <= 720 || window.matchMedia('(max-width: 720px)').matches;
  }

  async function load(id) {
    if (loaded.has(id)) return loaded.get(id);
    const def = sections.find((s) => s.id === id);
    const sec = await def.build(ctx, env);
    loaded.set(id, sec);
    return sec;
  }

  async function open(id, focus) {
    if (!id) {
      showList();
      return;
    }
    current = id;
    for (const [sid, b] of navButtons) {
      b.setAttribute('aria-selected', sid === id ? 'true' : 'false');
      b.tabIndex = sid === id ? 0 : -1;
    }
    title.textContent = sections.find((s) => s.id === id).title;
    wrap.dataset.view = 'detail';
    wrap.dataset.section = id;
    pane.replaceChildren(h('p', { class: 'w4-help' }, 'Loading…'));
    try {
      const sec = await load(id);
      if (current !== id) return;
      pane.replaceChildren(sec.el);
      updateChrome();
      if (focus && isPhone()) pane.focus();
    } catch (err) {
      if (current !== id) return;
      pane.replaceChildren(h('p', { class: 'w4-error' }, `Couldn't load these settings: ${err.message}`),
        h('button', { type: 'button', class: 'w4-btn', onclick: () => open(id, true) }, 'Try again'));
    }
  }

  function showList() {
    wrap.dataset.view = 'list';
    if (single) return; // one section: there is no list to go back to
    const b = navButtons.get(current || sections[0].id);
    b?.focus();
  }

  function lockReason(sec) {
    if (sec.alwaysLocked) return '';
    if (sec.lockWhile && sec.lockWhile(live)) {
      const what = liveWords(live);
      return `CTD OBS is ${what} right now. OBS locks these settings while live: stop first to change them.`;
    }
    return '';
  }

  function dirty() {
    return [...loaded.values()].some((s) => s.form.dirty());
  }

  function updateChrome() {
    for (const [id, sec] of loaded) {
      const reason = lockReason(sec);
      const locked = !!sec.alwaysLocked || !!reason;
      if (sec.form.locked !== locked) sec.form.setLocked(locked);
      navButtons.get(id).classList.toggle('dirty', sec.form.dirty());
      if (id === current) {
        banner.textContent = reason;
        banner.hidden = !reason;
      }
    }
    const d = dirty();
    applyBtn.disabled = !d;
    status.textContent = d ? 'Unsaved changes' : '';
    status.classList.toggle('dirty', d);
  }

  // applies every section with changes; resolves true when all of them went through
  async function apply() {
    const pending = [...loaded.entries()].filter(([, s]) => s.form.dirty());
    if (!pending.length) return true;
    for (const [id, sec] of pending) {
      const reason = sec.alwaysLocked ? 'These settings are set by Relay.' : lockReason(sec);
      const err = reason || sec.form.validate();
      if (err) {
        await open(id, true);
        status.textContent = err;
        status.classList.add('bad');
        return false;
      }
    }
    applyBtn.disabled = okBtn.disabled = true;
    status.classList.remove('bad');
    status.textContent = 'Applying…';
    try {
      for (const [id, sec] of pending) {
        try {
          await sec.apply();
          sec.form.commit();
        } catch (err) {
          await open(id, true);
          status.textContent = `${sections.find((s) => s.id === id).title}: ${err.message}`;
          status.classList.add('bad');
          return false;
        }
      }
      // what OBS now holds (it may round or refuse quietly): load the applied sections again
      for (const [id] of pending) if (id !== 'general' && id !== 'audio') loaded.delete(id);
      if (current && !loaded.has(current)) await open(current, false);
      notify(ctx, 'Settings applied');
      return true;
    } finally {
      okBtn.disabled = false;
      updateChrome();
    }
  }

  function discard() {
    for (const sec of loaded.values()) sec.form.reset();
    updateChrome();
  }

  function close() {
    if (ctx.ui && typeof ctx.ui.closePanel === 'function') ctx.ui.closePanel(panelId);
    else if (isPhone()) showList();
  }

  function cancel() {
    discard();
    status.textContent = '';
    close();
  }

  async function ok() {
    if (await apply()) close();
  }

  async function beforeLeave() {
    if (!dirty()) return true;
    const choice = await dialog({
      title: 'Apply your changes?',
      body: 'Some settings were changed but not applied.',
      cancelValue: 'stay',
      buttons: [
        { label: 'Keep editing', value: 'stay', kind: 'ghost' },
        { label: 'Discard', value: 'discard', kind: 'danger' },
        { label: 'Apply', value: 'apply', kind: 'primary' },
      ],
    });
    if (choice === 'apply') return apply();
    if (choice === 'discard') {
      discard();
      return true;
    }
    return false;
  }

  async function reloadAll(why) {
    const wasDirty = dirty();
    for (const sec of loaded.values()) sec.unmount?.();
    loaded.clear();
    if (current) await open(current, false);
    if (wasDirty) notify(ctx, `${why} Changes you hadn't applied were dropped.`, true);
  }

  return {
    dirty,
    beforeLeave,
    destroy() {
      watcher.stop();
      offProfile();
      window.removeEventListener('beforeunload', onUnload);
      for (const sec of loaded.values()) sec.unmount?.();
    },
  };
}
