// Fake obs-websocket plugin for "Relay Max as one app" (suites/x-one-app.mjs): what the CTD plugin answers about
// CTD Relay Feed sources and capture devices. Named x-… so it loads after every lane's file (plugins load in
// file-name order and a later handler wraps an earlier one): each handler answers only for what it owns and passes
// the rest on, so nothing changes for the other suites until a test fills in the state below.
//
//   state.relayFeeds   { <source name>: { state, relayState, text, width, height, fps } }  a relay feed source's row
//                      in GetFeeds (kind "relay"); `feed` and `feedLabel` come from the input's own settings
//   state.relayCameras [{ feed, name, online }]  the profile's extra feeds, as GetRelayFeedChoices lists them
//                      (null: the plugin has no such request, like one before it)
//   state.relayFeedRows  false: GetFeeds leaves relay feed sources out, like a plugin from before they were listed
//   state.devices      { <input kind>: [device names] }  GetPropertiesSchema by kind answers for these kinds only
//   state.extraKinds   [input kinds] added to GetInputKindList

export const RELAY_FEED = 'ctd_relay_feed_source';

export default ({ state: st }) => {
  const input = (name) => (st.inputs || []).find((i) => i.inputName === name);
  const settings = (name) => (st.inputSettings && st.inputSettings[name]) || {};
  const isRelayFeed = (name) => (input(name) || {}).inputKind === RELAY_FEED;
  const relayRow = (name) => {
    const set = settings(name);
    const said = (st.relayFeeds || {})[name] || {};
    return {
      sourceName: name, kind: 'relay', state: said.state || (set.feed ? 'LIVE' : 'STOPPED'),
      relayState: said.relayState || (set.feed ? 'live' : 'idle'), text: said.text ?? (set.feed ? 'Live.' : 'Choose a profile and a feed.'),
      profile: set.profile || 'default', feed: set.feed || '', feedLabel: set.feed_label || '',
      width: said.width || 0, height: said.height || 0, fps: said.fps || 0, nominalFps: said.fps ? Math.round(said.fps) : 0,
      transport: said.width ? 'rtsp' : '',
    };
  };
  // ALSA lists "Default" and "Custom" whatever is plugged in; PulseAudio lists nothing without a device
  const deviceSchema = (kind) => ({
    ok: true, target: 'input', kind, deferUpdate: false, maskedKeys: [], roots: [], defaults: { device_id: 'default' }, settings: { device_id: 'default' },
    properties: [{ name: 'device_id', type: 'list', description: 'Device', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
      items: [
        ...(kind === 'alsa_input_capture' ? [{ name: 'Default', value: 'default', enabled: true }] : []),
        ...st.devices[kind].map((name, n) => ({ name, value: `hw:${n}`, enabled: true })),
        ...(kind === 'alsa_input_capture' ? [{ name: 'Custom', value: '__custom__', enabled: true }] : []),
      ] }],
  });

  return {
    state: { relayFeeds: {}, relayFeedRows: true, relayCameras: null, devices: {}, extraKinds: [] },
    requests: {
      GetInputKindList: (d, _api, next) => {
        const r = next(d);
        return { ...r, inputKinds: [...new Set([...(r.inputKinds || []), ...st.extraKinds])] };
      },
    },
    vendor: {
      GetFeeds: (d, _api, next) => {
        const r = next(d);
        if (!st.relayFeedRows) return r;
        return { ...r, feeds: [...(r.feeds || []), ...(st.inputs || []).filter((i) => i.inputKind === RELAY_FEED).map((i) => relayRow(i.inputName))] };
      },
      ReconnectFeed: (d, _api, next) => (isRelayFeed(d.sourceName) ? { ok: true } : next(d)),
      GetRelayFeedChoices: (d, _api, next) => {
        if (st.relayCameras === null) return next(d); // an older plugin: no such request
        if (!isRelayFeed(d.sourceName)) return { ok: false, error: 'no such CTD Relay Feed source' };
        const set = settings(d.sourceName);
        return { ok: true, connected: true, known: true, profile: set.profile || 'default', feed: set.feed || '',
          choices: [...st.relayCameras.filter((c) => c.online), ...st.relayCameras.filter((c) => !c.online)].map((c) => ({ ...c })) };
      },
      GetPropertiesSchema: (d, _api, next) => (d.target === 'input' && d.kind && !d.sourceName && !d.name && Object.prototype.hasOwnProperty.call(st.devices, d.kind)
        ? deviceSchema(d.kind) : next(d)),
    },
    helpers: {
      // a relay feed source in a scene; feed '' is the camera Relay Max's first run leaves waiting (hidden)
      addRelayFeed(scene, name, { feed = '', label = '', enabled = true, id = 900 + st.inputs.length } = {}) {
        st.inputs.push({ inputName: name, inputKind: RELAY_FEED, volumeDb: 0, muted: false, audio: true });
        st.inputSettings[name] = { profile: 'default', feed, feed_label: label };
        const list = (st.items[scene] ||= []);
        list.push({ sceneItemId: id, sourceName: name, sceneItemEnabled: enabled, sceneItemLocked: false, sceneItemIndex: list.length });
        return id;
      },
    },
  };
};
