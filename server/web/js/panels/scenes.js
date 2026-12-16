// Scenes dock (lane W1): pick, add, rename, duplicate, remove (with a confirm) and reorder scenes, and set a scene's
// transition override, as OBS's own Scenes dock does. The scene on Program can't be removed: the dock says why.

import {
  h, icon, store, lifetime, attempt, toast, dialog, confirm, info, prompt, menu, onContextMenu, sortable,
  capabilities, vendor, uniqueName, loadCss,
} from './w1-kit.js';

const STATUS = {
  program: { word: 'Program', cls: 'program', icon: 'live' },
  preview: { word: 'Preview', cls: 'preview', icon: 'eye' },
};

export const panel = {
  id: 'scenes',
  title: 'Scenes',
  icon: 'scene',
  mount(el, ctx) {
    loadCss('../../css/panels/scenes.css');
    const { obs } = ctx;
    const st = store(ctx);
    const life = lifetime(ctx);
    this._life = life;
    const s = { scenes: [], program: '', preview: '', studio: false, caps: {} };

    const list = h('ul', { class: 'w1-list w1-scenes', role: 'listbox', 'aria-label': 'Scenes' });
    const addBtn = h('button', { type: 'button', class: 'w1-tool', title: 'Add scene', 'aria-label': 'Add scene', onclick: () => addScene() }, icon('plus'));
    const removeBtn = h('button', { type: 'button', class: 'w1-tool', title: 'Remove scene', 'aria-label': 'Remove scene', onclick: () => removeScene(selected()) }, icon('minus'));
    const upBtn = h('button', { type: 'button', class: 'w1-tool', title: 'Move scene up', 'aria-label': 'Move scene up', hidden: true, onclick: () => moveBy(selected(), -1) }, icon('up'));
    const downBtn = h('button', { type: 'button', class: 'w1-tool', title: 'Move scene down', 'aria-label': 'Move scene down', hidden: true, onclick: () => moveBy(selected(), 1) }, icon('down'));
    const moreBtn = h('button', { type: 'button', class: 'w1-tool', title: 'More scene actions', 'aria-label': 'More scene actions', 'aria-haspopup': 'menu' }, icon('more'));
    moreBtn.addEventListener('click', () => selected() && menu(sceneMenu(selected()), moreBtn));
    el.replaceChildren(h('div', { class: 'w1-dock w1-scenes-dock' }, list, h('div', { class: 'w1-toolbar', role: 'toolbar', 'aria-label': 'Scene actions' }, addBtn, removeBtn, upBtn, downBtn, moreBtn)));

    // the scene the dock has selected: Preview in Studio Mode, Program otherwise (as in OBS)
    const selected = () => (s.studio && s.preview ? s.preview : s.program);
    const names = () => s.scenes.map((x) => x.sceneName);

    const load = async () => {
      const [r, sm] = await Promise.all([
        attempt(ctx, 'Scenes', () => obs.call('GetSceneList')),
        obs.call('GetStudioModeEnabled').catch(() => ({ studioModeEnabled: false })),
      ]);
      if (!r || !life.alive) return;
      s.studio = !!sm.studioModeEnabled;
      s.program = r.currentProgramSceneName || '';
      s.preview = s.studio ? r.currentPreviewSceneName || '' : '';
      // OBS lists the top scene last; the dock shows it first
      s.scenes = [...(r.scenes || [])].sort((a, b) => b.sceneIndex - a.sceneIndex);
      render();
    };

    const publish = () => {
      st.set('w1.studio', s.studio);
      st.set('w1.program', s.program);
      st.set('w1.preview', s.preview);
      st.set('w1.scene', selected());
    };

    const render = () => {
      const canOrder = !!s.caps.sceneOrder;
      upBtn.hidden = !canOrder;
      downBtn.hidden = !canOrder;
      const sel = selected();
      const idx = names().indexOf(sel);
      upBtn.disabled = idx <= 0;
      downBtn.disabled = idx < 0 || idx >= s.scenes.length - 1;
      removeBtn.disabled = !sel;
      moreBtn.disabled = !sel;
      const fa = document.activeElement;
      const focusName = list.contains(fa) && fa.closest('.w1-row') ? fa.closest('.w1-row').dataset.scene : null;
      list.replaceChildren(
        ...s.scenes.map((sc) => {
          const name = sc.sceneName;
          const status = name === s.program ? STATUS.program : s.studio && name === s.preview ? STATUS.preview : null;
          const row = h(
            'li',
            {
              class: `w1-row ${status ? status.cls : ''} ${name === sel ? 'selected' : ''}`,
              role: 'option',
              'aria-selected': String(name === sel),
              tabindex: name === sel || (!sel && sc === s.scenes[0]) ? '0' : '-1',
              'data-scene': name,
              'data-sortable': canOrder ? '' : null,
              onclick: (e) => !e.target.closest('button') && pick(name),
              onkeydown: (e) => rowKeys(e, name),
            },
            canOrder ? h('span', { class: 'w1-grip', title: 'Drag to reorder', 'aria-hidden': 'true' }, icon('grip')) : null,
            h('span', { class: 'w1-name' }, name),
            status ? h('span', { class: `w1-badge ${status.cls}` }, icon(status.icon), h('span', {}, status.word)) : null,
            h('button', {
              type: 'button', class: 'w1-row-more', title: `Actions for ${name}`, 'aria-label': `Actions for ${name}`, 'aria-haspopup': 'menu',
              onclick: (e) => {
                e.stopPropagation();
                menu(sceneMenu(name), e.currentTarget);
              },
            }, icon('more')),
          );
          onContextMenu(row, (at) => menu(sceneMenu(name), at));
          return row;
        }),
      );
      if (focusName !== null) {
        const r = [...list.querySelectorAll('.w1-row')].find((x) => x.dataset.scene === focusName);
        if (r) {
          list.querySelectorAll('.w1-row').forEach((x) => (x.tabIndex = -1));
          r.tabIndex = 0;
          r.focus({ preventScroll: true });
        }
      }
      publish();
    };

    const rowKeys = (e, name) => {
      const rows = [...list.querySelectorAll('.w1-row')];
      const i = rows.indexOf(e.currentTarget);
      if (e.target.closest('button')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick(name);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.altKey && s.caps.sceneOrder) return moveBy(name, e.key === 'ArrowDown' ? 1 : -1);
        const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
        if (next) {
          rows.forEach((r) => (r.tabIndex = -1));
          next.tabIndex = 0;
          next.focus();
        }
      } else if (e.key === 'F2') {
        e.preventDefault();
        renameScene(name);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        removeScene(name);
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        menu(sceneMenu(name), e.currentTarget);
      }
    };

    const pick = (name) => {
      if (s.studio) attempt(ctx, 'Preview', () => obs.call('SetCurrentPreviewScene', { sceneName: name }));
      else attempt(ctx, 'Program', () => obs.call('SetCurrentProgramScene', { sceneName: name }));
    };

    const sceneMenu = (name) => {
      const i = names().indexOf(name);
      const order = s.caps.sceneOrder
        ? { label: 'Order', id: 'order', items: [
          { label: 'Move up', id: 'move-up', disabled: i <= 0, action: () => moveBy(name, -1) },
          { label: 'Move down', id: 'move-down', disabled: i >= s.scenes.length - 1, action: () => moveBy(name, 1) },
          { label: 'Move to top', id: 'move-top', disabled: i <= 0, action: () => moveTo(name, 0) },
          { label: 'Move to bottom', id: 'move-bottom', disabled: i >= s.scenes.length - 1, action: () => moveTo(name, s.scenes.length - 1) },
        ] }
        : null;
      return [
        { label: 'Add scene…', id: 'add', action: () => addScene() },
        'sep',
        { label: 'Duplicate…', id: 'duplicate', action: () => duplicateScene(name) },
        { label: 'Rename…', id: 'rename', action: () => renameScene(name) },
        { label: 'Remove…', id: 'remove', danger: true, action: () => removeScene(name) },
        order ? 'sep' : null,
        order,
        'sep',
        { label: 'Transition override…', id: 'transition-override', action: () => transitionOverride(name) },
      ];
    };

    const taken = (v, except) => (names().includes(v) && v !== except ? 'A scene or source already has that name.' : '');

    const addScene = async () => {
      const name = await prompt({ title: 'Add scene', label: 'Scene name', value: uniqueName('Scene', names()), action: 'Add', validate: (v) => taken(v) });
      if (!name) return;
      await attempt(ctx, 'Add scene', () => obs.call('CreateScene', { sceneName: name }));
      await load();
    };

    const renameScene = async (name) => {
      const next = await prompt({ title: 'Rename scene', label: 'Scene name', value: name, action: 'Rename', validate: (v) => taken(v, name) });
      if (!next || next === name) return;
      await attempt(ctx, 'Rename scene', () => obs.call('SetSceneName', { sceneName: name, newSceneName: next }));
      await load();
    };

    // OBS's Duplicate: a new scene with the same sources (references) at the same places
    const duplicateScene = async (name) => {
      const next = await prompt({ title: 'Duplicate scene', label: 'New scene name', value: uniqueName(name, names()), action: 'Duplicate', validate: (v) => taken(v) });
      if (!next) return;
      const ok = await attempt(ctx, 'Duplicate scene', async () => {
        const r = await obs.call('GetSceneItemList', { sceneName: name });
        await obs.call('CreateScene', { sceneName: next });
        const items = [...(r.sceneItems || [])].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex);
        let skipped = 0;
        for (const it of items) {
          try {
            await obs.call('DuplicateSceneItem', { sceneName: name, sceneItemId: it.sceneItemId, destinationSceneName: next });
          } catch {
            skipped++; // obs-websocket can't put a group in a second scene
          }
        }
        if (skipped) toast(ctx, `Duplicated; ${skipped} group${skipped > 1 ? 's' : ''} left out (obs-websocket can't share a group between scenes)`, true);
        return true;
      });
      if (ok) await load();
    };

    const removeScene = async (name) => {
      if (!name) return;
      if (name === s.program) {
        await info({
          title: "Can't remove the Program scene",
          text: `“${name}” is on Program right now, so removing it would cut the show. Put another scene on Program first, then remove this one.`,
        });
        return;
      }
      if (s.scenes.length <= 1) {
        await info({ title: "Can't remove the last scene", text: 'A scene collection always needs at least one scene.' });
        return;
      }
      const yes = await confirm({ title: 'Remove scene?', text: `Remove “${name}”? Its sources stay in other scenes that use them. This can't be undone.`, action: 'Remove scene' });
      if (!yes) return;
      await attempt(ctx, 'Remove scene', () => obs.call('RemoveScene', { sceneName: name }));
      await load();
    };

    // reordering needs the CTD plugin (obs-websocket 5 has no request for it); top first
    const commitOrder = async (order) => {
      await attempt(ctx, 'Reorder scenes', () => vendor(obs, 'SetSceneOrder', { scenes: order }));
      await load();
    };
    const moveTo = (name, to) => {
      const order = names();
      const from = order.indexOf(name);
      if (from < 0 || to < 0 || to >= order.length || from === to) return;
      order.splice(to, 0, ...order.splice(from, 1));
      commitOrder(order);
    };
    const moveBy = (name, by) => moveTo(name, names().indexOf(name) + by);
    sortable(list, { onMove: (from, to) => moveTo(s.scenes[from].sceneName, to) });

    const transitionOverride = async (name) => {
      const [list2, cur] = await Promise.all([
        attempt(ctx, 'Transitions', () => obs.call('GetSceneTransitionList')),
        attempt(ctx, 'Transition override', () => obs.call('GetSceneSceneTransitionOverride', { sceneName: name })),
      ]);
      if (!list2 || !cur) return;
      const sel = h('select', { class: 'w1-input', name: 'transition' },
        h('option', { value: '' }, 'None (use the current transition)'),
        ...(list2.transitions || []).map((t) => h('option', { value: t.transitionName, selected: t.transitionName === cur.transitionName }, t.transitionName)));
      const dur = h('input', { type: 'number', class: 'w1-input num', name: 'duration', min: '50', max: '20000', step: '50', value: cur.transitionDuration ?? '' , placeholder: 'Default' });
      const sync = () => (dur.disabled = !sel.value);
      sel.addEventListener('change', sync);
      sync();
      const v = await dialog({
        title: `Transition override: ${name}`,
        body: h('div', { class: 'w1-form' },
          h('p', { class: 'w1-dim' }, 'Switching to this scene uses this transition instead of the current one.'),
          h('label', { class: 'w1-field' }, h('span', {}, 'Transition'), sel),
          h('label', { class: 'w1-field' }, h('span', {}, 'Duration (ms)'), dur)),
        buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Save', value: 'save', kind: 'primary' }],
      });
      if (v !== 'save') return;
      const d = Number(dur.value);
      await attempt(ctx, 'Transition override', () =>
        obs.call('SetSceneSceneTransitionOverride', {
          sceneName: name,
          transitionName: sel.value || null,
          transitionDuration: sel.value && Number.isFinite(d) && dur.value !== '' ? Math.max(50, Math.min(20000, d)) : null,
        }));
      toast(ctx, sel.value ? `“${name}” now uses ${sel.value}` : `“${name}” uses the current transition`);
    };

    life.on('CurrentProgramSceneChanged', (d) => {
      s.program = d.sceneName;
      render();
    });
    life.on('CurrentPreviewSceneChanged', (d) => {
      s.preview = d.sceneName;
      render();
    });
    life.on('StudioModeStateChanged', load);
    for (const e of ['SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged']) life.on(e, load);

    capabilities(obs).then((c) => {
      s.caps = c || {};
      if (life.alive) render();
    });
    load();
  },
  unmount() {
    if (this._life) this._life.end();
  },
};
