// Fake obs-websocket plugin for the engine's own Overlay source (suites/x-overlay-source.mjs): what the CTD plugin
// answers about inputs of the kind "ctd_overlay_source" (plugins/ctd-live-source/docs/api.md, GetOverlayChoices,
// GetOverlayState, the event OverlayStateChanged; docs/supervised.md section 9). Named x-… so it loads after every
// lane's file; each handler answers only for inputs of that kind and passes the rest on, so nothing changes for the
// other suites. The kind itself is in GetInputKindList only when a test adds it to state.extraKinds (x-one-app.mjs).
//
//   state.overlayList     [{ id, name, width, height, problem }]  what GetOverlayChoices lists; null: not known yet
//   state.overlayStates   { <source name>: { state, text } }  what GetOverlayState says instead of "drawing"
//   state.overlayRequests false: the plugin has the kind but not the two requests (nothing real is like that; the
//                         page must still show the name it finds in the settings)

export const OVERLAY_KIND = 'ctd_overlay_source';
const TEXTS = {
  drawing: 'Showing.', loading: 'Opening the overlay…', waiting: 'Asking Relay about the overlays…', 'not-chosen': 'Choose an overlay.',
  removed: 'This overlay was deleted, so nothing is shown. Choose another overlay or remove this source.',
};

export default ({ state: st, emit }) => {
  const input = (name) => (st.inputs || []).find((i) => i.inputName === name);
  const isOverlay = (name) => (input(name) || {}).inputKind === OVERLAY_KIND;
  const settings = (name) => (st.inputSettings[name] ||= {});
  const listed = (id) => (st.overlayList || []).find((o) => o.id === id);
  const stateOf = (name) => {
    const set = settings(name);
    const said = st.overlayStates[name];
    const o = listed(set.overlay_id);
    const state = said ? said.state : !set.overlay_id ? 'not-chosen' : !st.overlayList ? 'waiting' : !o ? 'removed' : o.problem ? 'problem' : 'drawing';
    return { ok: true, overlayId: set.overlay_id || '', name: o ? o.name : set.overlay_name || '', state, text: (said && said.text) || (o && o.problem) || TEXTS[state] || '' };
  };
  const changed = (name) => emit('VendorEvent', { vendorName: 'ctd', eventType: 'OverlayStateChanged', eventData: { sourceName: name, overlayId: settings(name).overlay_id || '', state: stateOf(name).state } });
  // the source's Properties, as the plugin builds them: the overlays by name (a "not found" row for one that is
  // gone), no canvas list (these overlays have one canvas each), and the status line
  const schema = (name) => {
    const set = settings(name);
    const said = stateOf(name);
    const gone = set.overlay_id && !listed(set.overlay_id);
    const effective = { overlay_id: '', canvas: '', overlay_name: '', ...set };
    return {
      ok: true, target: 'input', kind: OVERLAY_KIND, deferUpdate: false, maskedKeys: [], roots: [], defaults: { overlay_id: '', canvas: '' }, settings: effective,
      properties: [
        { name: 'overlay_id', type: 'list', description: 'Overlay', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
          items: [{ name: 'Choose an overlay', value: '', enabled: true },
            ...(gone ? [{ name: `${set.overlay_name || set.overlay_id} (not found)`, value: set.overlay_id, enabled: true }] : []),
            ...(st.overlayList || []).map((o) => ({ name: o.name, value: o.id, enabled: true }))] },
        { name: 'status', type: 'text', textType: 'info', infoType: ['removed', 'problem'].includes(said.state) ? 'warning' : 'normal', description: said.text, longDescription: '', visible: true, enabled: true },
      ],
    };
  };
  const mine = (d) => d.target === 'input' && d.sourceName && isOverlay(d.sourceName);

  return {
    state: { overlayList: [], overlayStates: {}, overlayRequests: true },
    vendor: {
      GetOverlayChoices: (d, _api, next) => (st.overlayRequests && (st.extraKinds || []).includes(OVERLAY_KIND)
        ? { ok: true, known: st.overlayList !== null, overlays: (st.overlayList || []).map((o) => ({ id: o.id, name: o.name, width: o.width || 1920, height: o.height || 1080, problem: o.problem || '' })) }
        : next(d)),
      GetOverlayState: (d, _api, next) => {
        if (!st.overlayRequests) return next(d);
        return isOverlay(d.sourceName) ? stateOf(d.sourceName) : { ok: false, error: 'no such Overlay source' };
      },
      GetPropertiesSchema: (d, _api, next) => (mine(d) ? { ...schema(d.sourceName), ...(d.beginEdit ? { editId: `overlay-edit-${d.sourceName}` } : {}) } : next(d)),
      SetPropertiesSettings: (d, _api, next) => {
        if (!mine(d)) return next(d);
        if (d.revertEdit) return { ...schema(d.sourceName), reverted: true };
        const before = JSON.stringify(settings(d.sourceName));
        const set = d.replace ? (st.inputSettings[d.sourceName] = {}) : settings(d.sourceName);
        for (const [k, v] of Object.entries(d.settings || {})) {
          if (v === null) delete set[k];
          else set[k] = v;
        }
        const o = listed(set.overlay_id);
        if (o) set.overlay_name = o.name; // the engine keeps the name current
        if (JSON.stringify(set) !== before) {
          emit('InputSettingsChanged', { inputName: d.sourceName, inputSettings: { ...set } });
          changed(d.sourceName);
        }
        return schema(d.sourceName);
      },
    },
    helpers: {
      KIND: OVERLAY_KIND,
      // an Overlay source in a scene, as Relay's "add" leaves one
      add(scene, name, overlayId, { id = 950 + st.inputs.length } = {}) {
        st.inputs.push({ inputName: name, inputKind: OVERLAY_KIND, volumeDb: 0, muted: false, audio: true });
        st.inputSettings[name] = overlayId ? { overlay_id: overlayId, overlay_name: (listed(overlayId) || {}).name || '' } : {};
        const list = (st.items[scene] ||= []);
        list.push({ sceneItemId: id, sourceName: name, sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: list.length });
        emit('SceneItemCreated', { sceneName: scene, sourceName: name, sceneItemId: id });
        return id;
      },
      // Relay's list changed (an overlay deleted, renamed, back, with a problem): the engine tells every source
      setList(list) {
        st.overlayList = list;
        for (const i of st.inputs.filter((x) => x.inputKind === OVERLAY_KIND)) {
          const set = settings(i.inputName);
          const o = listed(set.overlay_id);
          if (o && o.name !== set.overlay_name) {
            set.overlay_name = o.name;
            emit('InputSettingsChanged', { inputName: i.inputName, inputSettings: { ...set } });
          }
          changed(i.inputName);
        }
      },
      // what one source says, whatever the list (null: back to what the list gives)
      say(name, state, text = '') {
        if (state) st.overlayStates[name] = { state, text };
        else delete st.overlayStates[name];
        changed(name);
      },
    },
  };
};
