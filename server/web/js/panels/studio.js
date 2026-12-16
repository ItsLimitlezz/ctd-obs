// Studio Mode: Preview | Transition | Program, with the scene list (OBS Studio Mode).
import { h, ensureCss, owner, attempt, savedSetting, saveSetting } from './_w7.js';

const SHOT = { imageFormat: 'jpg', imageWidth: 480, imageHeight: 270, imageCompressionQuality: 60 };

export const panel = {
  id: 'studio',
  title: 'Studio Mode',
  icon: 'studio',
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(obs);
    this._own = own;
    const s = {
      studio: false,
      program: '',
      preview: '',
      scenes: [],
      transitions: [],
      transition: '',
      dblProgram: savedSetting('dblProgram', true),
      swap: savedSetting('swap', true),
      awaitingEnd: false,
      live: false,
    };

    const monitor = (role, label) => {
      const name = h('span', { class: 'w7-scene-name', 'data-role': `${role}-name` });
      const img = h('img', { alt: `${label} picture`, 'data-role': `${role}-img` });
      return [h('figure', { class: `w7-monitor ${role}` }, h('figcaption', {}, h('span', { class: 'w7-tag' }, label), name), img), name, img];
    };
    const [previewFig, previewName, previewImg] = monitor('preview', 'Preview');
    const [programFig, programName, programImg] = monitor('program', 'Program');
    const onAir = h('span', { class: 'w7-tag onair', hidden: true, 'data-role': 'onair' }, h('span', { 'aria-hidden': 'true' }, '● '), 'LIVE');
    programFig.querySelector('figcaption').append(onAir);

    const bTransition = h('button', { type: 'button', class: 'w7-btn big primary', 'data-act': 'transition', onclick: () => transition() }, 'Transition');
    const bCut = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'cut', onclick: () => transition('Cut') }, 'Cut');
    const tSelect = h('select', { 'aria-label': 'Transition', 'data-role': 'studio-transition', onchange: () => attempt(ctx, () => obs.call('SetCurrentSceneTransition', { transitionName: tSelect.value }), 'Transition') });
    const center = h('div', { class: 'w7-center' }, bTransition, bCut, h('label', { class: 'w7-field' }, h('span', { class: 'w7-lbl' }, 'Using'), tSelect));

    const list = h('ul', { class: 'w7-scenes', role: 'listbox', 'aria-label': 'Scenes', 'data-role': 'scenes' });
    const bDup = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'duplicate', onclick: () => duplicate() }, 'Duplicate scene');
    const swapBox = h('input', { type: 'checkbox', 'data-role': 'swap', checked: s.swap, onchange: () => { s.swap = swapBox.checked; saveSetting('swap', s.swap); } });
    const dblBox = h('input', { type: 'checkbox', 'data-role': 'dbl', checked: s.dblProgram, onchange: () => { s.dblProgram = dblBox.checked; saveSetting('dblProgram', s.dblProgram); renderHint(); } });
    const hint = h('p', { class: 'w7-dim' });
    const options = h('div', { class: 'w7-options' },
      h('label', { class: 'w7-check' }, swapBox, 'Swap Preview and Program after a transition'),
      h('label', { class: 'w7-check' }, dblBox, 'Double-click a scene to send it to Program'));

    const bOn = h('button', { type: 'button', class: 'w7-btn big primary', 'data-act': 'enter-studio', onclick: () => attempt(ctx, () => obs.call('SetStudioModeEnabled', { studioModeEnabled: true }), 'Studio Mode') }, 'Turn on Studio Mode');
    const off = h('div', { class: 'w7-empty', 'data-role': 'studio-off' }, h('p', {}, 'Studio Mode lets you set up the next scene in Preview before it goes to Program.'), bOn);
    const on = h('div', { class: 'w7-studio-on' },
      h('div', { class: 'w7-trio' }, previewFig, center, programFig),
      h('div', { class: 'w7-toolbar' }, h('h3', { class: 'w7-sub' }, 'Scenes'), bDup), list, hint, options);
    el.replaceChildren(h('div', { class: 'w7 w7-studio' }, off, on));

    function renderHint() {
      hint.textContent = s.dblProgram ? 'Click a scene to send it to Preview. Double-click to send it straight to Program.' : 'Click a scene to send it to Preview.';
    }

    // ---------------------------------------------------------------- loading
    async function load() {
      const [studio, scenes, tr] = await Promise.all([
        obs.call('GetStudioModeEnabled'),
        obs.call('GetSceneList'),
        obs.call('GetSceneTransitionList').catch(() => ({ transitions: [] })),
      ]);
      s.studio = !!studio.studioModeEnabled;
      s.program = scenes.currentProgramSceneName || '';
      s.preview = scenes.currentPreviewSceneName || '';
      s.scenes = [...(scenes.scenes || [])].sort((a, b) => b.sceneIndex - a.sceneIndex).map((x) => x.sceneName);
      s.transitions = (tr.transitions || []).map((t) => t.transitionName);
      s.transition = tr.currentSceneTransitionName || '';
      const live = await obs.call('GetStreamStatus').catch(() => null);
      s.live = !!(live && live.outputActive);
      render();
      if (s.studio) shots();
    }

    function render() {
      off.hidden = s.studio;
      on.hidden = !s.studio;
      previewName.textContent = s.preview;
      programName.textContent = s.program;
      programFig.classList.toggle('onair', s.live);
      onAir.hidden = !s.live;
      tSelect.replaceChildren(...s.transitions.map((n) => h('option', { value: n }, n)));
      tSelect.value = s.transition;
      bTransition.disabled = !s.preview || s.preview === s.program;
      bTransition.title = bTransition.disabled ? 'Pick a different scene for Preview first' : '';
      list.replaceChildren(...s.scenes.map((name) => {
        const isProgram = name === s.program;
        const isPreview = name === s.preview;
        const row = h('li', { class: `w7-scene${isProgram ? ' program' : ''}${isPreview ? ' preview' : ''}`, role: 'option', 'aria-selected': String(isPreview), tabindex: 0, 'data-scene': name },
          h('span', { class: 'w7-scene-label' }, name),
          isProgram ? h('span', { class: 'w7-tag program' }, h('span', { 'aria-hidden': 'true' }, '● '), 'Program') : null,
          isPreview ? h('span', { class: 'w7-tag preview' }, h('span', { 'aria-hidden': 'true' }, '◐ '), 'Preview') : null);
        row.addEventListener('click', () => toPreview(name));
        row.addEventListener('dblclick', () => s.dblProgram && toProgram(name));
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (e.shiftKey && s.dblProgram) toProgram(name);
            else toPreview(name);
          }
        });
        return row;
      }));
      renderHint();
    }

    let shotBusy = false;
    async function shots() {
      if (shotBusy || !s.studio) return;
      shotBusy = true;
      try {
        await Promise.all([
          [s.preview, previewImg],
          [s.program, programImg],
        ].map(async ([name, img]) => {
          if (!name) return;
          try {
            const r = await obs.call('GetSourceScreenshot', { sourceName: name, ...SHOT });
            if (r.imageData && r.imageData.startsWith('data:image/')) img.src = r.imageData;
          } catch {
            // a scene with nothing to draw
          }
        }));
      } finally {
        shotBusy = false;
      }
    }

    // ---------------------------------------------------------------- actions
    async function toPreview(name) {
      if (name === s.preview) return;
      await attempt(ctx, () => obs.call('SetCurrentPreviewScene', { sceneName: name }), 'Preview');
    }
    async function toProgram(name) {
      s.awaitingEnd = false;
      await attempt(ctx, () => obs.call('SetCurrentProgramScene', { sceneName: name }), 'Program');
    }
    async function transition(using) {
      s.awaitingEnd = true;
      await attempt(ctx, async () => {
        if (using && using !== s.transition) await obs.call('SetCurrentSceneTransition', { transitionName: using });
        await obs.call('TriggerStudioModeTransition');
      }, 'Transition');
    }

    async function uniqueName(base) {
      let name = `${base} copy`;
      for (let n = 2; s.scenes.includes(name); n++) name = `${base} copy ${n}`;
      return name;
    }
    async function duplicate() {
      const from = s.preview || s.program;
      if (!from) return;
      const name = await uniqueName(from);
      await attempt(ctx, async () => {
        const { sceneItems } = await obs.call('GetSceneItemList', { sceneName: from });
        await obs.call('CreateScene', { sceneName: name });
        for (const it of [...sceneItems].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex)) {
          const { sceneItemId } = await obs.call('CreateSceneItem', { sceneName: name, sourceName: it.sourceName, sceneItemEnabled: !!it.sceneItemEnabled });
          if (it.sceneItemTransform) await obs.call('SetSceneItemTransform', { sceneName: name, sceneItemId, sceneItemTransform: it.sceneItemTransform });
          if (it.sceneItemLocked) await obs.call('SetSceneItemLocked', { sceneName: name, sceneItemId, sceneItemLocked: true });
        }
        await obs.call('SetCurrentPreviewScene', { sceneName: name });
      }, 'Duplicate scene');
      await load();
    }

    // when swapping is off the scene that just went to Program stays in Preview
    own.on('CurrentProgramSceneChanged', async () => {
      if (s.awaitingEnd && !s.swap && s.studio) {
        s.awaitingEnd = false;
        const sc = await obs.call('GetSceneList').catch(() => null);
        if (sc) await attempt(ctx, () => obs.call('SetCurrentPreviewScene', { sceneName: sc.currentProgramSceneName }), 'Preview');
      }
      s.awaitingEnd = false;
      load().catch(() => {});
    });
    for (const ev of ['CurrentPreviewSceneChanged', 'StudioModeStateChanged', 'SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged', 'CurrentSceneTransitionChanged', 'StreamStateChanged']) {
      own.on(ev, () => load().catch(() => {}));
    }
    own.every(1500, shots);
    load().catch((err) => el.replaceChildren(h('p', { class: 'w7 w7-dim' }, `Studio Mode isn't available: ${err.message}`)));
  },
  unmount() {
    this._own?.stop();
  },
};
