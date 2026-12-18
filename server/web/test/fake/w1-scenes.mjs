// Lane W1's fake obs-websocket requests: editing scenes, sources and groups (Scenes and Sources docks), and the CTD
// plugin's requests for what obs-websocket 5 lacks (W5, ctd-obs-plugin #82: SetSceneIndex, CreateGroup,
// UngroupSceneItem, Get/SetSceneItemOptions(List)). Scene items keep sceneItemIndex = their place in the array
// (0 = bottom, as OBS). Scene item requests take a group's name as sceneName, as obs-websocket does. Groups follow
// W9's model (test/fake/w9-transforms.mjs): state.groups[name] = true, the group's items in state.items[name].
// Transforms (W9) and filters (W2) are answered by those lanes' plugins.
//
// helpers (fake.plugins['w1-scenes']): seed() adds a group and two sources to Camera 1; snapshot() / restore()
// put the shared state back after W1's suite, so later suites see the scenes they expect.

// the same shape as fake-obs.mjs's makeTransform (W9)
function transform(o = {}) {
  const t = {
    positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, boundsType: 'OBS_BOUNDS_NONE',
    boundsAlignment: 0, boundsWidth: 1, boundsHeight: 1, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0,
    cropToBounds: false, sourceWidth: 1920, sourceHeight: 1080, ...o,
  };
  t.width = (t.sourceWidth - t.cropLeft - t.cropRight) * Math.abs(t.scaleX);
  t.height = (t.sourceHeight - t.cropTop - t.cropBottom) * Math.abs(t.scaleY);
  return t;
}
const SNAP_KEYS = ['scenes', 'items', 'groups', 'inputs', 'program', 'preview', 'studio', 'overrides', 'filters', 'inputSettings', 'w1NextItemId', 'deinterlace'];
const ASYNC_VIDEO = ['ffmpeg_source', 'v4l2_input', 'decklink-input', 'ctd_live_source', 'ndi_source'];
const KINDS = ['image_source', 'color_source_v3', 'text_ft2_source_v2', 'ffmpeg_source', 'pulse_input_capture',
  'pulse_output_capture', 'xshm_input_v2', 'ctd_live_source', 'v4l2_input'];

export default ({ state: st, emit }) => {
  const nextId = () => (st.w1NextItemId = (st.w1NextItemId || 100) + 1);
  const isScene = (n) => st.scenes.includes(n);
  const kindOf = (n) => (st.inputs.find((i) => i.inputName === n) || {}).inputKind || null;
  const input = (n) => st.inputs.find((i) => i.inputName === n);
  const isGroupName = (n) => !!(st.groups && st.groups[n]);
  const listOf = (name) => {
    if (isScene(name) || isGroupName(name)) return (st.items[name] ||= []);
    throw [600, `No scene or group named ${name}`];
  };
  // array order = OBS order; sceneItemIndex follows it (other lanes' handlers read the field)
  const ordered = (list) => {
    list.sort((a, b) => (a.sceneItemIndex ?? 0) - (b.sceneItemIndex ?? 0));
    list.forEach((i, n) => (i.sceneItemIndex = n));
    return list;
  };
  const reindex = (list) => list.forEach((i, n) => (i.sceneItemIndex = n));
  const find = (scene, id) => {
    const it = listOf(scene).find((i) => i.sceneItemId === id);
    if (!it) throw [600, 'No scene item with that id'];
    if (!it.sceneItemTransform) it.sceneItemTransform = transform();
    return it;
  };
  const full = (it) => ({
    ...it,
    sourceUuid: `src-${it.sourceName}`,
    sourceType: it.isGroup || isScene(it.sourceName) ? 'OBS_SOURCE_TYPE_SCENE' : 'OBS_SOURCE_TYPE_INPUT',
    inputKind: it.isGroup || isScene(it.sourceName) ? null : kindOf(it.sourceName),
    isGroup: it.isGroup ? true : null,
    sceneItemBlendMode: it.blend || 'OBS_BLEND_NORMAL',
    sceneItemTransform: { ...(it.sceneItemTransform || transform()) },
  });
  const names = () => [...st.scenes, ...st.inputs.map((i) => i.inputName), ...Object.keys(st.groups)];
  const free = (n) => {
    if (!n) throw [402, 'A name is required'];
    if (names().includes(n)) throw [601, 'A source already exists by that name'];
  };
  const add = (scene, sourceName, enabled = true, more = {}) => {
    if (sourceName === scene) throw [604, "A scene can't contain itself"];
    const list = ordered(listOf(scene));
    const it = { sceneItemId: nextId(), sourceName, sceneItemEnabled: enabled !== false, sceneItemLocked: false,
      sceneItemTransform: transform(), ...more, sceneItemIndex: list.length };
    list.push(it);
    emit('SceneItemCreated', { sceneName: scene, sourceName, sceneItemId: it.sceneItemId, sceneItemIndex: it.sceneItemIndex });
    return it;
  };
  const renameAll = (from, to) => {
    for (const list of Object.values(st.items)) for (const it of list) if (it.sourceName === from) it.sourceName = to;
  };
  const sceneList = () => st.scenes.map((sceneName, sceneIndex) => ({ sceneName, sceneIndex, sceneUuid: `uuid-${sceneIndex}` }));
  const ok = (o = {}) => ({ ok: true, ...o });
  const refuse = (error) => ({ ok: false, error });

  return {
    state: { groups: {}, overrides: {}, inputSettings: {}, w1NextItemId: 100, w1SceneReorderHook: false },
    // W5's requests in this plugin build; scene order also needs CTD OBS's frontend hook (off unless a test turns it on)
    capabilities: {
      requests: ['SetSceneIndex', 'CreateGroup', 'UngroupSceneItem', 'GetSceneItemOptions', 'GetSceneItemOptionsList', 'SetSceneItemOptions',
        'GetSourceDeinterlace', 'SetSourceDeinterlace'],
      hooks: { sceneReorder: () => !!st.w1SceneReorderHook },
    },
    requests: {
      GetSceneItemList: (d) => {
        if (!isScene(d.sceneName)) throw [600, 'No scene by that name'];
        return { sceneItems: ordered(st.items[d.sceneName] || []).map(full) };
      },
      GetGroupList: () => ({ groups: Object.keys(st.groups) }),
      GetGroupSceneItemList: (d) => {
        if (!isGroupName(d.sceneName)) throw [600, 'No group by that name'];
        return { sceneItems: ordered(st.items[d.sceneName] || []).map(full) };
      },
      SetSceneItemEnabled: (d) => {
        find(d.sceneName, d.sceneItemId).sceneItemEnabled = d.sceneItemEnabled;
        emit('SceneItemEnableStateChanged', d);
      },
      SetSceneItemLocked: (d) => {
        find(d.sceneName, d.sceneItemId).sceneItemLocked = d.sceneItemLocked;
        emit('SceneItemLockStateChanged', d);
      },
      SetSceneItemIndex: (d) => {
        const list = ordered(listOf(d.sceneName));
        const it = find(d.sceneName, d.sceneItemId);
        list.splice(list.indexOf(it), 1);
        list.splice(Math.max(0, Math.min(list.length, d.sceneItemIndex)), 0, it);
        reindex(list);
        emit('SceneItemListReindexed', { sceneName: d.sceneName, sceneItems: list.map((i) => ({ sceneItemId: i.sceneItemId, sceneItemIndex: i.sceneItemIndex })) });
      },
      GetSceneItemBlendMode: (d) => ({ sceneItemBlendMode: find(d.sceneName, d.sceneItemId).blend || 'OBS_BLEND_NORMAL' }),
      SetSceneItemBlendMode: (d) => {
        find(d.sceneName, d.sceneItemId).blend = d.sceneItemBlendMode;
      },

      CreateScene: (d) => {
        free(d.sceneName);
        st.scenes.push(d.sceneName);
        st.items[d.sceneName] = [];
        emit('SceneCreated', { sceneName: d.sceneName, isGroup: false });
        emit('SceneListChanged', { scenes: sceneList() });
        return { sceneUuid: `uuid-${d.sceneName}` };
      },
      RemoveScene: (d) => {
        if (!isScene(d.sceneName)) throw [600, 'No scene by that name'];
        if (st.scenes.length === 1) throw [500, "Can't remove the last scene"];
        st.scenes = st.scenes.filter((x) => x !== d.sceneName);
        delete st.items[d.sceneName];
        if (st.program === d.sceneName) st.program = st.scenes[st.scenes.length - 1];
        if (st.preview === d.sceneName) st.preview = st.program;
        emit('SceneRemoved', { sceneName: d.sceneName, isGroup: false });
        emit('SceneListChanged', { scenes: sceneList() });
      },
      SetSceneName: (d) => {
        const group = isGroupName(d.sceneName);
        if (!group && !isScene(d.sceneName)) throw [600, 'No scene by that name'];
        free(d.newSceneName);
        st.items[d.newSceneName] = st.items[d.sceneName] || [];
        delete st.items[d.sceneName];
        if (group) {
          st.groups[d.newSceneName] = st.groups[d.sceneName];
          delete st.groups[d.sceneName];
        } else {
          st.scenes = st.scenes.map((x) => (x === d.sceneName ? d.newSceneName : x));
          if (st.program === d.sceneName) st.program = d.newSceneName;
          if (st.preview === d.sceneName) st.preview = d.newSceneName;
        }
        renameAll(d.sceneName, d.newSceneName);
        emit('SceneNameChanged', { oldSceneName: d.sceneName, sceneName: d.newSceneName });
      },
      GetSceneSceneTransitionOverride: (d) => {
        if (!isScene(d.sceneName)) throw [600, 'No scene by that name'];
        const o = st.overrides[d.sceneName] || {};
        return { transitionName: o.transitionName ?? null, transitionDuration: o.transitionDuration ?? null };
      },
      SetSceneSceneTransitionOverride: (d) => {
        if (d.transitionName && !st.transitions.includes(d.transitionName)) throw [600, 'No transition by that name'];
        st.overrides[d.sceneName] = { transitionName: d.transitionName ?? null, transitionDuration: d.transitionDuration ?? null };
      },

      GetInputKindList: () => ({ inputKinds: [...KINDS] }),
      GetInputList: (d) => ({
        inputs: st.inputs.filter((i) => !d.inputKind || i.inputKind === d.inputKind).map(({ inputName, inputKind }) => ({ inputName, inputKind })),
      }),
      CreateInput: (d) => {
        free(d.inputName);
        if (!d.inputKind) throw [402, 'inputKind is required'];
        st.inputs.push({ inputName: d.inputName, inputKind: d.inputKind, audio: /pulse|ffmpeg|audio/.test(d.inputKind), volumeDb: 0, muted: false });
        st.inputSettings[d.inputName] = { ...(d.inputSettings || {}) };
        emit('InputCreated', { inputName: d.inputName, inputKind: d.inputKind });
        const it = add(d.sceneName, d.inputName, d.sceneItemEnabled);
        return { inputUuid: `src-${d.inputName}`, sceneItemId: it.sceneItemId };
      },
      RemoveInput: (d) => {
        st.inputs = st.inputs.filter((i) => i.inputName !== d.inputName);
        for (const k of Object.keys(st.items)) st.items[k] = st.items[k].filter((i) => i.sourceName !== d.inputName);
        emit('InputRemoved', { inputName: d.inputName });
      },
      SetInputName: (d) => {
        const i = input(d.inputName);
        if (!i) throw [600, 'No input by that name'];
        free(d.newInputName);
        i.inputName = d.newInputName;
        renameAll(d.inputName, d.newInputName);
        st.inputSettings[d.newInputName] = st.inputSettings[d.inputName] || {};
        if (st.filters && st.filters[d.inputName]) st.filters[d.newInputName] = st.filters[d.inputName];
        emit('InputNameChanged', { oldInputName: d.inputName, inputName: d.newInputName });
      },
      GetInputSettings: (d) => {
        const i = input(d.inputName);
        if (!i) throw [600, 'No input by that name'];
        return { inputSettings: { ...(st.inputSettings[d.inputName] || {}) }, inputKind: i.inputKind };
      },
      SetInputSettings: (d) => {
        if (!input(d.inputName)) throw [600, 'No input by that name'];
        st.inputSettings[d.inputName] = d.overlay === false ? { ...d.inputSettings } : { ...(st.inputSettings[d.inputName] || {}), ...d.inputSettings };
      },
      CreateSceneItem: (d) => {
        if (!names().includes(d.sourceName)) throw [600, 'No source by that name'];
        return { sceneItemId: add(d.sceneName, d.sourceName, d.sceneItemEnabled).sceneItemId };
      },
      RemoveSceneItem: (d) => {
        const list = ordered(listOf(d.sceneName));
        const it = find(d.sceneName, d.sceneItemId);
        list.splice(list.indexOf(it), 1);
        reindex(list);
        emit('SceneItemRemoved', { sceneName: d.sceneName, sourceName: it.sourceName, sceneItemId: it.sceneItemId });
      },
      DuplicateSceneItem: (d) => {
        const it = find(d.sceneName, d.sceneItemId);
        const dest = d.destinationSceneName || d.sceneName;
        if (it.isGroup && dest !== d.sceneName) throw [604, 'Groups cannot be duplicated to another scene'];
        const copy = add(dest, it.sourceName, it.sceneItemEnabled, { sceneItemTransform: { ...it.sceneItemTransform }, ...(it.isGroup ? { isGroup: true } : {}) });
        return { sceneItemId: copy.sceneItemId };
      },

    },

    // W5's requests (ctd-obs-plugin #82, docs/api.md "More of OBS")
    vendor: {
      SetSceneIndex: (d) => {
        const top = [...st.scenes].reverse();
        const from = top.indexOf(d.sceneName);
        if (from < 0) return refuse('no such scene');
        top.splice(from, 1);
        top.splice(Math.max(0, Math.min(top.length, d.index)), 0, d.sceneName);
        st.scenes = top.reverse();
        emit('SceneListChanged', { scenes: sceneList() });
        return ok();
      },
      CreateGroup: (d) => {
        try {
          free(d.groupName);
        } catch (e) {
          return refuse(e[1]);
        }
        const ids = (d.sceneItemIds || []).map((x) => (typeof x === 'object' ? x.sceneItemId : NaN));
        if (ids.some((x) => !Number.isFinite(x))) return refuse('sceneItemIds must be objects { sceneItemId }');
        const list = ordered(listOf(d.sceneName));
        const picked = list.filter((i) => ids.includes(i.sceneItemId));
        if (picked.some((i) => i.isGroup)) return refuse("groups can't nest");
        st.groups[d.groupName] = true;
        st.items[d.groupName] = picked;
        reindex(picked);
        const at = picked.length ? Math.max(...picked.map((i) => list.indexOf(i))) - picked.length + 1 : list.length;
        const rest = list.filter((i) => !picked.includes(i));
        const g = { sceneItemId: nextId(), sourceName: d.groupName, sceneItemEnabled: true, sceneItemLocked: false, isGroup: true, sceneItemTransform: transform() };
        rest.splice(Math.min(at, rest.length), 0, g);
        list.splice(0, list.length, ...rest);
        reindex(list);
        emit('SceneItemCreated', { sceneName: d.sceneName, sourceName: d.groupName, sceneItemId: g.sceneItemId });
        return ok({ sceneItemId: g.sceneItemId });
      },
      UngroupSceneItem: (d) => {
        const list = ordered(listOf(d.sceneName));
        const g = list.find((i) => i.sceneItemId === d.sceneItemId && i.isGroup);
        if (!g) return refuse('not a group');
        const kids = (st.items[g.sourceName] || []).map((k) => ({ ...k, sceneItemId: nextId() }));
        list.splice(list.indexOf(g), 1, ...kids);
        reindex(list);
        delete st.groups[g.sourceName];
        delete st.items[g.sourceName];
        emit('SceneItemRemoved', { sceneName: d.sceneName, sourceName: g.sourceName, sceneItemId: g.sceneItemId });
        return ok();
      },
      GetSceneItemOptions: (d) => {
        const it = find(d.sceneName, d.sceneItemId);
        return ok({ ...(it.options || {}) });
      },
      GetSceneItemOptionsList: (d) => ok({
        items: ordered(listOf(d.sceneName)).map((it) => ({ sceneItemId: it.sceneItemId, sourceName: it.sourceName, scaleFilter: 'disable',
          blendingMethod: 'default', colorTag: { preset: 0 }, showTransition: { kind: '', duration: 0 }, hideTransition: { kind: '', duration: 0 }, ...(it.options || {}) })),
      }),
      // deinterlacing is a source setting, for async video sources only (W5 #82)
      GetSourceDeinterlace: (d) => {
        const i = input(d.sourceName);
        if (!i || !ASYNC_VIDEO.includes(i.inputKind)) return refuse('not an async video source');
        return ok({ mode: 'disable', fieldOrder: 'top', ...((st.deinterlace || {})[d.sourceName] || {}) });
      },
      SetSourceDeinterlace: (d) => {
        const i = input(d.sourceName);
        if (!i || !ASYNC_VIDEO.includes(i.inputKind)) return refuse('not an async video source');
        const { sourceName, ...change } = d;
        st.deinterlace = { ...(st.deinterlace || {}), [sourceName]: { ...((st.deinterlace || {})[sourceName] || {}), ...change } };
        return ok();
      },
      SetSceneItemOptions: (d) => {
        const it = find(d.sceneName, d.sceneItemId);
        const { sceneName, sceneItemId, ...change } = d;
        // like the plugin: a null show/hide transition is "not given" (no change, still ok); { kind: '' } removes it
        for (const f of ['showTransition', 'hideTransition']) {
          if (change[f] === null) delete change[f];
          else if (change[f] && !change[f].kind) change[f] = { kind: '', duration: 0 };
        }
        it.options = { ...(it.options || {}), ...change };
        return ok();
      },
    },

    helpers: {
      // Camera 1 gets a group "Graphics" (Logo shown, Clock hidden) and CTD cam A gets a filter
      seed() {
        if (st.groups.Graphics) return;
        st.inputs.push({ inputName: 'Logo', inputKind: 'image_source', audio: false }, { inputName: 'Clock', inputKind: 'text_ft2_source_v2', audio: false });
        if (!st.inputs.some((i) => i.inputName === 'CTD cam B')) st.inputs.push({ inputName: 'CTD cam B', inputKind: 'ctd_live_source', audio: false });
        const list = ordered(st.items['Camera 1']);
        list.push({ sceneItemId: 3, sourceName: 'Graphics', sceneItemEnabled: true, sceneItemLocked: false, isGroup: true,
          sceneItemIndex: list.length, sceneItemTransform: transform() });
        st.groups.Graphics = true;
        st.items.Graphics = [
          { sceneItemId: 1, sourceName: 'Logo', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0,
            sceneItemTransform: transform({ positionX: 1460, positionY: 40, sourceWidth: 400, sourceHeight: 200 }) },
          { sceneItemId: 2, sourceName: 'Clock', sceneItemEnabled: false, sceneItemLocked: false, sceneItemIndex: 1,
            sceneItemTransform: transform({ sourceWidth: 300, sourceHeight: 80 }) },
        ];
        st.inputSettings['CTD cam A'] = { feed: 'cam-a' };
      },
      // only the keys W1's suite changes (plain data)
      snapshot: () => JSON.parse(JSON.stringify(Object.fromEntries(SNAP_KEYS.map((k) => [k, st[k]])))),
      restore(snap) {
        Object.assign(st, JSON.parse(JSON.stringify(snap)));
      },
    },
  };
};
