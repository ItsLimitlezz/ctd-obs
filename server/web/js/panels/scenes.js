// Scenes dock: OBS's scene list, top scene first. A click puts the scene on Program, or on Preview in Studio Mode
// (as in OBS). Editing (lane W1): add, rename, duplicate, remove (confirmed; never the Program scene), reorder
// (drag, buttons, Alt+↑/↓, menu; needs the CTD plugin), per-scene transition override, list or grid view.

import { promptName, subMenu, uniqueName, capabilities, vendorCall, optionalModule, NEEDS_PLUGIN } from './scene-tools.js';

const VIEW_KEY = 'ctd-obs-web.scenes.view';

export const panel = {
  id: 'scenes',
  title: 'Scenes',
  icon: 'scenes',
  area: 'dock',
  order: 10,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    let caps = {};
    let filtersMod = null;
    optionalModule('./filters.js').then((m) => (filtersMod = m));
    const names = () => (store.get('scenes') || []).map((s) => s.sceneName);
    // the scene the dock has selected: Preview in Studio Mode, Program otherwise
    const selected = () => (store.get('studio') && store.get('preview') ? store.get('preview') : store.get('program'));
    const pick = (name) => (store.get('studio')
      ? ui.attempt(() => obs.call('SetCurrentPreviewScene', { sceneName: name }), t('Preview'))
      : ui.attempt(() => obs.call('SetCurrentProgramScene', { sceneName: name }), t('Program')));
    const taken = (v, except) => (v !== except && names().includes(v) ? t('A scene already has that name.') : '');

    // ------------------------------------------------------------ actions

    async function addScene() {
      const name = await promptName(ui, t, { title: t('Add scene'), label: t('Scene name'), value: uniqueName(t('Scene'), names()),
        action: t('Add'), validate: (v) => taken(v) });
      if (name) await ui.attempt(() => obs.call('CreateScene', { sceneName: name }), t('Add scene'));
    }

    async function renameScene(name) {
      const next = await promptName(ui, t, { title: t('Rename scene'), label: t('Scene name'), value: name, action: t('Rename'),
        validate: (v) => taken(v, name) });
      if (next && next !== name) await ui.attempt(() => obs.call('SetSceneName', { sceneName: name, newSceneName: next }), t('Rename scene'));
    }

    // OBS's Duplicate: a new scene with the same sources (references) at the same places
    async function duplicateScene(name) {
      const next = await promptName(ui, t, { title: t('Duplicate scene'), label: t('New scene name'), value: uniqueName(name, names()),
        action: t('Duplicate'), validate: (v) => taken(v) });
      if (!next) return;
      await ui.attempt(async () => {
        const r = await obs.call('GetSceneItemList', { sceneName: name });
        await obs.call('CreateScene', { sceneName: next });
        let skipped = 0;
        for (const it of [...(r.sceneItems || [])].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex)) {
          try {
            await obs.call('DuplicateSceneItem', { sceneName: name, sceneItemId: it.sceneItemId, destinationSceneName: next });
          } catch {
            skipped++; // obs-websocket can't share a group between scenes
          }
        }
        if (skipped) ui.toast(t('Duplicated. {n} group(s) left out: obs-websocket can\'t share a group between scenes.', { n: skipped }), 'info');
      }, t('Duplicate scene'));
    }

    async function removeScene(name) {
      if (!name) return;
      if (name === store.get('program')) {
        await ui.confirm({
          title: t("Can't remove the Program scene"),
          text: t('“{name}” is on Program, so removing it would cut the show. Put another scene on Program first.', { name }),
          confirmLabel: t('OK'),
        });
        return;
      }
      if (names().length <= 1) {
        await ui.confirm({ title: t("Can't remove the last scene"), text: t('A scene collection needs at least one scene.'), confirmLabel: t('OK') });
        return;
      }
      const yes = await ui.confirm({
        title: t('Remove scene?'),
        text: t('Remove “{name}”? Its sources stay in other scenes that use them. This can\'t be undone.', { name }),
        confirmLabel: t('Remove scene'),
        danger: true,
      });
      if (yes) await ui.attempt(() => obs.call('RemoveScene', { sceneName: name }), t('Remove scene'));
    }

    // reordering needs the CTD plugin: obs-websocket 5 has no request for it
    function moveTo(name, to) {
      const order = names();
      const from = order.indexOf(name);
      if (!caps.sceneOrder || from < 0 || to < 0 || to >= order.length || to === from) return;
      // W5's SetSceneIndex: index 0 is the top, as the dock shows it
      ui.attempt(() => vendorCall(obs, 'SetSceneIndex', { sceneName: name, index: to }), t('Reorder scenes'));
    }

    async function transitionOverride(name) {
      const [all, cur] = await Promise.all([
        ui.attempt(() => obs.call('GetSceneTransitionList'), t('Transitions')),
        ui.attempt(() => obs.call('GetSceneSceneTransitionOverride', { sceneName: name }), t('Transition override')),
      ]);
      if (!all || !cur) return;
      const sel = ui.select({ label: t('Transition'), value: cur.transitionName || '', options: [
        { value: '', label: t('None (use the current transition)') },
        ...(all.transitions || []).map((x) => ({ value: x.transitionName, label: x.transitionName })),
      ] });
      sel.name = 'transition';
      const dur = h('input', { class: 'input input-number', type: 'number', name: 'duration', min: '50', max: '20000', step: '50',
        value: cur.transitionDuration == null ? '' : String(cur.transitionDuration), placeholder: t('Default'), inputmode: 'numeric' });
      const sync = () => (dur.disabled = !sel.value);
      sel.addEventListener('change', sync);
      sync();
      let save = false;
      const m = ui.modal({
        title: t('Transition override: {name}', { name }),
        body: h('div', { class: 'w1-form' },
          h('p', { class: 'w1-hint' }, t('Switching to this scene uses this transition instead of the current one.')),
          ui.field({ label: t('Transition'), control: sel }),
          ui.field({ label: t('Duration (ms)'), control: dur })),
        actions: [
          ui.button({ label: t('Cancel'), onclick: () => m.close(false) }),
          ui.button({ label: t('Save'), variant: 'primary', attrs: { 'data-save': '' }, onclick: () => { save = true; m.close(true); } }),
        ],
        size: 'sm',
        onclose: async () => {
          if (!save) return;
          const d = Number(dur.value);
          const ok = await ui.attempt(() => obs.call('SetSceneSceneTransitionOverride', {
            sceneName: name,
            transitionName: sel.value || null,
            transitionDuration: sel.value && dur.value !== '' && Number.isFinite(d) ? Math.max(50, Math.min(20000, d)) : null,
          }).then(() => true), t('Transition override'));
          if (ok) ui.toast(sel.value ? t('“{name}” now uses {tr}', { name, tr: sel.value }) : t('“{name}” uses the current transition', { name }), 'ok');
        },
      });
    }

    // ------------------------------------------------------------ menu (OBS's scene menu)

    const rowOf = (name) => [...scenes.el.children].find((li) => li.dataset.scene === name) || scenes.el;
    function sceneMenu(s) {
      const name = s.sceneName;
      const at = names().indexOf(name);
      const last = names().length - 1;
      const order = [
        { label: t('Move Up'), icon: 'up', disabled: at <= 0, onselect: () => moveTo(name, at - 1) },
        { label: t('Move Down'), icon: 'down', disabled: at >= last, onselect: () => moveTo(name, at + 1) },
        { label: t('Move to Top'), disabled: at <= 0, onselect: () => moveTo(name, 0) },
        { label: t('Move to Bottom'), disabled: at >= last, onselect: () => moveTo(name, last) },
      ];
      return [
        store.get('studio')
          ? { label: t('Send to Preview'), icon: 'eye', onselect: () => pick(name) }
          : { label: t('Switch to this scene'), icon: 'program', onselect: () => pick(name) },
        '-',
        { label: t('Add scene…'), icon: 'plus', onselect: addScene },
        { label: t('Duplicate…'), onselect: () => duplicateScene(name) },
        { label: t('Rename…'), onselect: () => renameScene(name) },
        { label: t('Remove…'), icon: 'trash', danger: true, onselect: () => removeScene(name) },
        '-',
        caps.sceneOrder
          ? subMenu(ui, t('Order'), order, rowOf(name), {}, { label: t('Scene actions'), items: () => sceneMenu(s) })
          : { label: `${t('Order')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        { label: t('Transition override…'), icon: 'transition', onselect: () => transitionOverride(name) },
        // W2: Filters / Copy Filters / Paste Filters for the scene, once filters.js has landed
        ...(filtersMod && filtersMod.filterMenuItems ? ['-', ...filtersMod.filterMenuItems(ctx, { sourceName: name, sourceType: 'scene' })] : []),
      ];
    }

    // ------------------------------------------------------------ the list

    const scenes = ui.list({
      id: 'scenes',
      label: t('Scenes'),
      key: (s) => s.sceneName,
      empty: ui.empty({ icon: 'scenes', title: t('No scenes yet. Add one with +') }),
      rowAttrs: (s) => ({
        'data-scene': s.sceneName,
        title: s.sceneName,
        class: [s.sceneName === store.get('program') && 'program', s.sceneName === store.get('preview') && store.get('studio') && 'preview',
          s.sceneName === selected() && 'selected'].filter(Boolean).join(' '),
        'aria-current': s.sceneName === store.get('program') ? 'true' : undefined,
      }),
      render: (s) => [
        h('span', { class: 'name' }, s.sceneName),
        s.sceneName === store.get('program') ? ui.statusPill('program', t('PROGRAM')) : null,
        store.get('studio') && s.sceneName === store.get('preview') ? ui.statusPill('preview', t('PREVIEW')) : null,
        ui.iconButton({ icon: 'more', label: t('Actions for {name}', { name: s.sceneName }), class: 'btn-sm row-more',
          attrs: { 'aria-haspopup': 'menu' },
          onclick: (e) => {
            const r = e.currentTarget.getBoundingClientRect();
            ui.openMenu(sceneMenu(s), { x: r.left, y: r.bottom, back: e.currentTarget, label: t('Scene actions') });
          } }),
      ],
      onActivate: (s) => pick(s.sceneName),
      // drag and Alt+↑/↓; without the plugin the handles are hidden (CSS) and nothing moves
      onReorder: (s, from, to) => (caps.sceneOrder ? moveTo(s.sceneName, to) : render()),
      menu: sceneMenu,
    });

    // ------------------------------------------------------------ toolbar, hint, view

    const tb = (icon, label, onclick, attrs = {}) => ui.iconButton({ icon, label, onclick, class: 'btn-sm', attrs });
    const addBtn = tb('plus', t('Add scene'), addScene, { 'data-act': 'add' });
    const removeBtn = tb('minus', t('Remove scene'), () => removeScene(selected()), { 'data-act': 'remove' });
    const upBtn = tb('up', t('Move scene up'), () => moveTo(selected(), names().indexOf(selected()) - 1), { 'data-act': 'up' });
    const downBtn = tb('down', t('Move scene down'), () => moveTo(selected(), names().indexOf(selected()) + 1), { 'data-act': 'down' });
    const moreBtn = tb('more', t('More scene actions'), (e) => {
      const s = (store.get('scenes') || []).find((x) => x.sceneName === selected());
      if (!s) return;
      const r = e.currentTarget.getBoundingClientRect();
      ui.openMenu(sceneMenu(s), { x: r.left, y: r.top - 8, back: e.currentTarget, label: t('Scene actions') });
    }, { 'aria-haspopup': 'menu', 'data-act': 'more' });
    let grid = false;
    try {
      grid = localStorage.getItem(VIEW_KEY) === 'grid';
    } catch {
      // per-browser convenience only
    }
    const viewBtn = ui.iconButton({ icon: 'menu', label: t('Grid view'), class: 'btn-sm', pressed: grid, attrs: { 'data-act': 'view' },
      onclick: () => {
        grid = !grid;
        try {
          localStorage.setItem(VIEW_KEY, grid ? 'grid' : 'list');
        } catch {
          // private mode
        }
        viewBtn.setAttribute('aria-pressed', String(grid));
        scenes.el.classList.toggle('scenes-grid', grid);
      } });
    scenes.el.classList.toggle('scenes-grid', grid);
    const toolbar = h('div', { class: 'dock-toolbar', role: 'toolbar', 'aria-label': t('Scene actions') },
      addBtn, removeBtn, upBtn, downBtn, moreBtn, h('span', { class: 'spacer' }), viewBtn);

    // while live outside Studio Mode a click cuts straight to Program: say so (dismissible, remembered per browser)
    const HINT_KEY = 'ctd-obs-web.hint.live-click';
    const dismissed = () => {
      try {
        return localStorage.getItem(HINT_KEY) === '1';
      } catch {
        return false;
      }
    };
    const hint = h('div', { class: 'hint', id: 'scenes-live-hint', role: 'note', hidden: true },
      ui.icon('warn', { size: 16 }),
      h('span', {}, t('Live: a click goes straight to Program. Turn on Studio Mode to prepare scenes first.')),
      ui.iconButton({ icon: 'close', label: t('Dismiss'), class: 'btn-sm', onclick: () => {
        try {
          localStorage.setItem(HINT_KEY, '1');
        } catch {
          // private mode: hidden for now only
        }
        hint.hidden = true;
      } }));
    const renderHint = () => {
      const live = (store.get('stream') || {}).active || (store.get('record') || {}).active;
      // Relay Max: the engine always sends to Relay, watched or not, so this would never go away
      hint.hidden = !!store.get('supervised') || !(live && !store.get('studio') && !dismissed());
    };
    for (const k of ['stream', 'record', 'studio', 'supervised']) store.on(k, renderHint);
    el.append(hint, scenes.el, toolbar);

    function render() {
      scenes.update(store.get('scenes') || []);
      scenes.el.classList.toggle('no-reorder', !caps.sceneOrder);
      const at = names().indexOf(selected());
      removeBtn.disabled = !selected();
      moreBtn.disabled = !selected();
      upBtn.hidden = !caps.sceneOrder;
      downBtn.hidden = !caps.sceneOrder;
      upBtn.disabled = at <= 0;
      downBtn.disabled = at < 0 || at >= names().length - 1;
    }
    for (const k of ['scenes', 'program', 'preview', 'studio']) store.on(k, render);
    obs.onConnect(() => capabilities(obs).then((c) => {
      caps = c || {};
      render();
    }));
  },
};
