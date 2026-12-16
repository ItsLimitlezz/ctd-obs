// Studio Mode drawer: the settings that go with Studio Mode and Duplicate scene. The Preview | Transition | Program
// monitors are js/panels/program.js, the scene list is the Scenes dock, the transition and T-bar are Scene Transitions.
import { h, ensureCss, attempt, savedSetting, saveSetting } from './_w7.js';

const SETTABLE = [
  'positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType', 'boundsAlignment',
  'boundsWidth', 'boundsHeight', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'cropToBounds',
];

export const panel = {
  id: 'studio',
  title: 'Studio Mode',
  icon: 'program',
  area: 'nav',
  order: 30,
  mount(el, ctx) {
    ensureCss();
    const { obs, store, ui, t } = ctx;
    const swap = ui.toggle({ id: 'studio-swap', label: t('Swap Preview and Program after a transition'), checked: savedSetting('swap', true),
      onchange: (on) => saveSetting('swap', on) });
    const dbl = ui.toggle({ id: 'studio-dbl', label: t('Double-click a scene to send it to Program'), checked: savedSetting('dblProgram', true),
      onchange: (on) => saveSetting('dblProgram', on) });
    const enter = ui.toggle({ id: 'studio-enter', label: t('Studio Mode'), checked: !!store.get('studio'),
      onchange: (on) => attempt(ctx, () => obs.call('SetStudioModeEnabled', { studioModeEnabled: on }), t('Studio Mode')) });
    const dup = ui.button({ id: 'duplicate-scene', label: t('Duplicate scene'), icon: 'scenes', onclick: () => duplicate() });
    const note = h('p', { class: 'w7-dim', 'data-role': 'dup-note' });

    el.append(h('div', { class: 'w7 w7-studio stack' }, enter,
      h('p', { class: 'w7-dim' }, t('Studio Mode lets you set up the next scene in Preview before it goes to Program. A click on a scene sends it to Preview.')),
      swap, dbl, h('h3', { class: 'w7-sub' }, t('Scenes')), dup, note));

    const render = () => {
      enter.querySelector('input').checked = !!store.get('studio');
      const from = store.get('studio') ? store.get('preview') || store.get('program') : store.get('program');
      dup.disabled = !from;
      note.textContent = from ? t('Copies "{scene}" with the same sources, positions and order.', { scene: from }) : '';
    };
    for (const k of ['studio', 'program', 'preview']) store.on(k, render);
    render();

    async function duplicate() {
      const from = store.get('studio') ? store.get('preview') || store.get('program') : store.get('program');
      if (!from) return;
      const names = (store.get('scenes') || []).map((x) => x.sceneName);
      let name = `${from} copy`;
      for (let n = 2; names.includes(name); n++) name = `${from} copy ${n}`;
      const ok = await attempt(ctx, async () => {
        const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: from });
        await obs.call('CreateScene', { sceneName: name });
        for (const it of [...sceneItems].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex)) {
          const { sceneItemId } = await obs.call('CreateSceneItem', { sceneName: name, sourceName: it.sourceName, sceneItemEnabled: !!it.sceneItemEnabled });
          if (it.sceneItemTransform) {
            // only what OBS lets you set; the rest (source size, width, height) is read-only
            const t = {};
            for (const k of SETTABLE) if (it.sceneItemTransform[k] !== undefined) t[k] = it.sceneItemTransform[k];
            await obs.call('SetSceneItemTransform', { sceneName: name, sceneItemId, sceneItemTransform: t });
          }
          if (it.sceneItemLocked) await obs.call('SetSceneItemLocked', { sceneName: name, sceneItemId, sceneItemLocked: true });
        }
        return true;
      }, t('Duplicate scene'));
      if (ok) ui.toast(t('Duplicated as "{scene}"', { scene: name }), 'ok');
    }
  },
};
