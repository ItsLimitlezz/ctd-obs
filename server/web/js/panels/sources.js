// Sources dock: the items of the scene being edited (Preview in Studio Mode, else Program), top first.
// Eye and lock buttons, drag to reorder, and a right-click menu like OBS's.

import { filterMenuItems } from './filters.js';

export const panel = {
  id: 'sources',
  title: 'Sources',
  icon: 'sources',
  area: 'dock',
  order: 20,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const sourcesScene = () => (store.get('studio') && store.get('preview') ? store.get('preview') : store.get('program'));
    const sceneLabel = h('span', { id: 'sources-scene', class: 'dock-sub' });
    el.closest('.dock')?.querySelector('.dock-head')?.append(sceneLabel);
    let sceneName = '';

    const setEnabled = (item, on) => ui.attempt(() => obs.call('SetSceneItemEnabled',
      { sceneName, sceneItemId: item.sceneItemId, sceneItemEnabled: on }), t('Visibility'));
    const setLocked = (item, on) => ui.attempt(() => obs.call('SetSceneItemLocked',
      { sceneName, sceneItemId: item.sceneItemId, sceneItemLocked: on }), t('Lock'));
    // shown top-first; OBS's sceneItemIndex counts from the bottom
    const moveTo = (item, shownIndex) => {
      const n = list.items.length;
      const index = Math.max(0, Math.min(n - 1, n - 1 - shownIndex));
      return ui.attempt(() => obs.call('SetSceneItemIndex', { sceneName, sceneItemId: item.sceneItemId, sceneItemIndex: index }),
        t('Order')).then(load);
    };

    const list = ui.list({
      id: 'sources',
      label: t('Sources'),
      key: (i) => String(i.sceneItemId),
      empty: ui.empty({ icon: 'sources', title: t('No sources in this scene') }),
      rowAttrs: (i) => ({ 'data-source': i.sourceName, class: i.sceneItemEnabled ? '' : 'hidden-item' }),
      render: (i) => [
        h('span', { class: 'name' }, i.sourceName),
        h('span', { class: 'row-actions' },
          ui.iconButton({ icon: i.sceneItemEnabled ? 'eye' : 'eye-off', class: `eye ${i.sceneItemEnabled ? 'on' : ''}`,
            label: i.sceneItemEnabled ? t('Hide {name}', { name: i.sourceName }) : t('Show {name}', { name: i.sourceName }),
            pressed: i.sceneItemEnabled, onclick: () => setEnabled(i, !i.sceneItemEnabled) }),
          ui.iconButton({ icon: i.sceneItemLocked ? 'lock' : 'unlock', class: `lock ${i.sceneItemLocked ? 'on' : ''}`,
            label: i.sceneItemLocked ? t('Unlock {name}', { name: i.sourceName }) : t('Lock {name}', { name: i.sourceName }),
            pressed: !!i.sceneItemLocked, onclick: () => setLocked(i, !i.sceneItemLocked) })),
      ],
      onReorder: (item, from, to) => moveTo(item, to),
      menu: (i) => {
        const at = list.items.indexOf(i);
        const last = list.items.length - 1;
        return [
          { label: i.sceneItemEnabled ? t('Hide') : t('Show'), icon: i.sceneItemEnabled ? 'eye-off' : 'eye', onselect: () => setEnabled(i, !i.sceneItemEnabled) },
          { label: i.sceneItemLocked ? t('Unlock') : t('Lock'), icon: i.sceneItemLocked ? 'unlock' : 'lock', onselect: () => setLocked(i, !i.sceneItemLocked) },
          '-',
          { label: t('Move Up'), icon: 'up', disabled: at <= 0, onselect: () => moveTo(i, at - 1) },
          { label: t('Move Down'), icon: 'down', disabled: at >= last, onselect: () => moveTo(i, at + 1) },
          { label: t('Move to Top'), disabled: at <= 0, onselect: () => moveTo(i, 0) },
          { label: t('Move to Bottom'), disabled: at >= last, onselect: () => moveTo(i, last) },
          '-',
          ...filterMenuItems(ctx, { sourceName: i.sourceName, sourceType: i.isGroup ? 'scene' : 'input' }),
        ];
      },
    });
    el.append(list.el);

    async function load() {
      sceneName = sourcesScene() || '';
      sceneLabel.textContent = sceneName;
      if (!sceneName) return list.update([]);
      const asked = sceneName;
      const r = await ui.attempt(() => obs.call('GetSceneItemList', { sceneName: asked }), t('Sources'));
      if (!r || asked !== sourcesScene()) return;
      list.update([...(r.sceneItems || [])].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex));
    }
    for (const k of ['program', 'preview', 'studio']) store.on(k, load, { now: false });
    for (const e of ['SceneItemEnableStateChanged', 'SceneItemLockStateChanged', 'SceneItemCreated', 'SceneItemRemoved',
      'SceneItemListReindexed']) obs.on(e, load);
    obs.onConnect(load);
  },
};
