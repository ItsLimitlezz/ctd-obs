// Lane W9's fake obs-websocket requests: scene item transforms for the Edit Transform dialog and the preview editor.
// Gives every scene item a sceneItemTransform (GetSceneItemList returns it, like obs-websocket 5), and answers
// GetSceneItemTransform / SetSceneItemTransform (emitting SceneItemTransformChanged), GetCurrentProgramScene and
// GetCurrentPreviewScene. The canvas size comes from GetVideoSettings (test/fake/w4-settings.mjs, state.video).

// what SetSceneItemTransform accepts; the rest of a transform is read-only, and OBS refuses it
const WRITABLE = [
  'positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType', 'boundsAlignment',
  'boundsWidth', 'boundsHeight', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'cropToBounds',
];

// width/height are the scaled, cropped size, as OBS reports them
export function makeTransform(o = {}) {
  const t = {
    positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, boundsType: 'OBS_BOUNDS_NONE',
    boundsAlignment: 0, boundsWidth: 1, boundsHeight: 1, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0,
    cropToBounds: false, sourceWidth: 1920, sourceHeight: 1080, ...o,
  };
  t.width = (t.sourceWidth - t.cropLeft - t.cropRight) * Math.abs(t.scaleX);
  t.height = (t.sourceHeight - t.cropTop - t.cropBottom) * Math.abs(t.scaleY);
  return t;
}

// where the core's sources start out: a full-frame camera, and an 800×160 lower third at (100, 800)
const START = { 'Lower third': { positionX: 100, positionY: 800, sourceWidth: 800, sourceHeight: 160 } };

export default ({ state, emit }) => {
  const give = () => {
    for (const items of Object.values(state.items || {})) {
      for (const i of items) if (!i.sceneItemTransform) i.sceneItemTransform = makeTransform(START[i.sourceName]);
    }
  };
  give();
  const item = (d) => {
    give(); // items added since (CreateSceneItem, other lanes) get one too
    const i = (state.items[d.sceneName] || []).find((x) => x.sceneItemId === d.sceneItemId);
    if (!i) throw [600, 'No scene item'];
    return i;
  };
  return {
    state: { transformSets: 0, groups: {} },
    requests: {
      GetSceneItemTransform: (d) => ({ sceneItemTransform: { ...item(d).sceneItemTransform } }),
      SetSceneItemTransform: (d) => {
        const i = item(d);
        const t = d.sceneItemTransform || {};
        for (const k of Object.keys(t)) if (!WRITABLE.includes(k)) throw [400, `${k} is not settable`];
        if (t.boundsWidth !== undefined && t.boundsWidth < 1) throw [402, 'boundsWidth below 1'];
        if (t.boundsHeight !== undefined && t.boundsHeight < 1) throw [402, 'boundsHeight below 1'];
        i.sceneItemTransform = makeTransform({ ...i.sceneItemTransform, ...t });
        state.transformSets++;
        emit('SceneItemTransformChanged', {
          sceneName: d.sceneName, sceneItemId: d.sceneItemId, sceneItemTransform: { ...i.sceneItemTransform },
        });
      },
      // a group's sources live under the group's name, like a scene (OBS groups are scenes)
      GetGroupSceneItemList: (d) => {
        if (!state.groups?.[d.sceneName]) throw [600, 'No group with that name'];
        give();
        return { sceneItems: state.items[d.sceneName] || [] };
      },
      GetCurrentProgramScene: () => ({ currentProgramSceneName: state.program, sceneName: state.program }),
      GetCurrentPreviewScene: () => {
        if (!state.studio) throw [506, 'Studio mode is not active'];
        return { currentPreviewSceneName: state.preview, sceneName: state.preview };
      },
    },
    helpers: {
      makeTransform,
      // a group in `sceneName`: 'Corner group', 800×600 at (1000, 100) scaled ×0.5, top of the scene; inside it
      // 'Logo' (400×300 at 0,0) and 'Bug' (400×300 at 400,300). Their ids (1, 2) repeat the scene's, as OBS's can.
      addGroup(sceneName, name = 'Corner group') {
        const items = state.items[sceneName];
        state.groups[name] = true;
        state.items[name] = [
          { sceneItemId: 1, sourceName: 'Logo', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0,
            sceneItemTransform: makeTransform({ sourceWidth: 400, sourceHeight: 300 }) },
          { sceneItemId: 2, sourceName: 'Bug', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 1,
            sceneItemTransform: makeTransform({ positionX: 400, positionY: 300, sourceWidth: 400, sourceHeight: 300 }) },
        ];
        items.push({ sceneItemId: 10, sourceName: name, isGroup: true, sceneItemEnabled: true, sceneItemLocked: false,
          sceneItemIndex: items.length,
          sceneItemTransform: makeTransform({ positionX: 1000, positionY: 100, scaleX: 0.5, scaleY: 0.5, sourceWidth: 800, sourceHeight: 600 }) });
        emit('SceneItemCreated', { sceneName, sourceName: name, sceneItemId: 10, sceneItemIndex: items.length - 1 });
      },
      removeGroup(sceneName, name = 'Corner group') {
        state.items[sceneName] = state.items[sceneName].filter((i) => i.sourceName !== name);
        delete state.items[name];
        delete state.groups[name];
        emit('SceneItemRemoved', { sceneName, sourceName: name, sceneItemId: 10 });
      },
      // put a scene's items back as they start: shown, unlocked, in id order, transforms reset
      resetScene(sceneName) {
        (state.items[sceneName] || []).sort((a, b) => a.sceneItemId - b.sceneItemId).forEach((i, n) => {
          Object.assign(i, { sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: n,
            sceneItemTransform: makeTransform(START[i.sourceName]) });
        });
      },
    },
  };
};
