// A fake obs-websocket 5 server with the CTD plugin's vendor requests, for testing CTD OBS Web on its own.
// It keeps just enough state to answer like CTD OBS does and records what the page asked for (calls[]).

import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

// a 2×2 grey JPEG
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

const b64sha = (s) => createHash('sha256').update(s).digest('base64');

// what a fresh profile's basic.ini answers (defaultParameterValue), like OBS's own defaults
const PROFILE_DEFAULTS = {
  'Output/Mode': 'Simple', 'SimpleOutput/VBitrate': '2500', 'SimpleOutput/StreamEncoder': 'x264', 'SimpleOutput/ABitrate': '160',
  'SimpleOutput/Preset': 'veryfast', 'SimpleOutput/UseAdvanced': 'false', 'SimpleOutput/RecQuality': 'Stream',
  'SimpleOutput/RecFormat2': 'mkv', 'SimpleOutput/RecEncoder': 'x264', 'SimpleOutput/RecRB': 'false', 'SimpleOutput/RecRBTime': '20',
  'AdvOut/Encoder': 'obs_x264', 'AdvOut/TrackIndex': '1', 'AdvOut/ApplyServiceSettings': 'true', 'AdvOut/RecType': 'Standard',
  'AdvOut/RecFormat2': 'mkv', 'AdvOut/RecEncoder': 'none', 'AdvOut/RecTracks': '1', 'AdvOut/RecRB': 'false',
  'AdvOut/RecRBTime': '20', 'AdvOut/RecRBSize': '512', 'Video/ScaleType': 'bicubic', 'Video/ColorFormat': 'NV12',
  'Video/ColorSpace': '709', 'Video/ColorRange': 'Partial', 'Video/SdrWhiteLevel': '300', 'Video/HdrNominalPeakLevel': '1000',
  'Output/FilenameFormatting': '%CCYY-%MM-%DD %hh-%mm-%ss', 'Output/OverwriteIfExists': 'false', 'Output/DelayEnable': 'false',
  'Output/DelaySec': '20', 'Output/DelayPreserve': 'true', 'Output/Reconnect': 'true', 'Output/RetryDelay': '2',
  'Output/MaxRetries': '25', 'Audio/SampleRate': '48000', 'Audio/ChannelSetup': 'Stereo',
};
const profileDefaults = (extra = {}) => ({ ...extra });
// an obs-websocket SceneItemTransform; width/height are the scaled, cropped size, like OBS reports
const WRITABLE_TRANSFORM = [
  'positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType', 'boundsAlignment',
  'boundsWidth', 'boundsHeight', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'cropToBounds',
];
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

// auth: false is obs-websocket with authentication off (what the page sees through the supervised-mode server)
export function createFakeObs({ password = 'test-pass', auth = true, w1 = false } = {}) {
  const st = {
    studio: false,
    program: 'Camera 1',
    preview: 'Camera 1',
    // sceneIndex: OBS's order, the top scene has the highest index
    scenes: ['Camera 1', 'Camera 2', 'Wide <img src=x onerror=window.__xss=1>'],
    items: {
      'Camera 1': [
        { sceneItemId: 1, sourceName: 'CTD cam A', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0,
          sceneItemTransform: makeTransform() },
        { sceneItemId: 2, sourceName: 'Lower third', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 1,
          sceneItemTransform: makeTransform({ positionX: 100, positionY: 800, sourceWidth: 800, sourceHeight: 160 }) },
      ],
      'Camera 2': [
        { sceneItemId: 1, sourceName: 'CTD cam B', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0,
          sceneItemTransform: makeTransform() },
      ],
    },
    inputs: [
      { inputName: 'Mic', inputKind: 'pulse_input_capture', volumeDb: -6, muted: false, audio: true },
      { inputName: 'CTD cam A', inputKind: 'ctd_live_source', volumeDb: 0, muted: false, audio: true },
      { inputName: 'Lower third', inputKind: 'image_source', audio: false },
    ],
    transitions: ['Cut', 'Fade'],
    transition: 'Fade',
    duration: 300,
    streaming: false,
    recording: false,
    paused: false,
    service: { type: 'rtmp_custom', settings: { server: 'rtmp://example.invalid/live', key: 'secret-key' } },
    relay: {
      link: 'disconnected', message: '', server: '', pairingPending: false, pairingCode: '', approveUrl: '',
      profileId: '', profileLocked: false, eventsLive: false, profiles: [],
      managed: false, // Relay Pro Max: Relay Pro manages the link; changing requests are refused
    },
    canvas: { width: 1920, height: 1080 },
    transformSets: 0,
    sync: { pending: true, nudgeMs: 0 },
    // fake values only: no real addresses, codes or tokens
    feeds: [
      { sourceName: 'CTD cam A', state: 'LIVE', width: 1920, height: 1080, fps: 29.97, decoder: 'videotoolbox',
        latencyMs: 120, timecode: '10:00:00:00', timecodeLocked: true },
      { sourceName: 'CTD cam B', state: 'NO SIGNAL', width: 0, height: 0, fps: 0, decoder: '' },
    ],
    vertical: true, // a vertical canvas exists
    verticalStream: null, // null: never ran since OBS started; else 'live' | 'reconnecting' | 'stopped'
    verticalBytes: 0,
    // Settings, profiles, scene collections (lane W4)
    profile: 'Untitled',
    profiles: { Untitled: profileDefaults(), Rehearsal: profileDefaults({ 'SimpleOutput/VBitrate': '3500' }) },
    recordDirectory: '/recordings',
    video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNumerator: 30, fpsDenominator: 1 },
    collection: 'Sunday',
    collections: ['Sunday', 'Rehearsal'],
    replay: false,
    // the CTD plugin's newer vendor requests (W5); false = an older plugin that hasn't got them
    w4vendor: true,
    hooks: false, // CTD OBS's scene collection hooks (GetCapabilities.hooks)
    encoders: {
      stream: { encoderId: 'obs_x264', settings: { rate_control: 'CBR', bitrate: 6000, keyint_sec: 2, preset: 'veryfast', profile: 'high', tune: '' } },
      record: { encoderId: 'obs_x264', settings: { rate_control: 'CRF', crf: 20, keyint_sec: 0, preset: 'veryfast', profile: '', tune: '' } },
    },
    globals: {
      'BasicWindow/SwapScenesMode': true, 'BasicWindow/SceneDuplicationMode': true, 'BasicWindow/EditPropertiesMode': false,
      'BasicWindow/RecordWhenStreaming': false, 'BasicWindow/KeepRecordingWhenStreamStops': false,
    },
  };
  // lane W1 (Scenes, Sources, Transform): groups, transforms, filters, overrides
  st.groups = {};
  st.overrides = {};
  st.filters = { 'CTD cam A': [{ filterName: 'Color Correction', filterKind: 'color_filter_v2', filterEnabled: true, filterIndex: 0, filterSettings: { gamma: 0.1 } }] };
  st.settings = { 'Lower third': { file: '/media/lower-third.png' }, 'CTD cam A': { feed: 'cam-a' } };
  st.caps = { sceneOrder: true, groups: true, scaleFilter: true };
  st.nextItemId = 100;
  if (w1) {
    st.inputs.push({ inputName: 'Logo', inputKind: 'image_source', audio: false }, { inputName: 'Clock', inputKind: 'text_ft2_source_v2', audio: false });
    st.items['Camera 1'].push({ sceneItemId: 3, sourceName: 'Graphics', sceneItemEnabled: true, sceneItemLocked: false, isGroup: true });
    st.groups.Graphics = [
      { sceneItemId: 1, sourceName: 'Logo', sceneItemEnabled: true, sceneItemLocked: false },
      { sceneItemId: 2, sourceName: 'Clock', sceneItemEnabled: false, sceneItemLocked: false },
    ];
  }
  const SIZES = { 'Lower third': [1920, 200], Logo: [400, 200], Clock: [300, 80], Graphics: [1920, 1080] };
  const kindOf = (name) => (st.inputs.find((i) => i.inputName === name) || {}).inputKind || null;
  const isSceneName = (name) => st.scenes.includes(name);
  const fullItem = (it, index) => {
    if (!it.sceneItemTransform) {
      const [w, hgt] = SIZES[it.sourceName] || [1920, 1080];
      it.sceneItemTransform = makeTransform({ sourceWidth: w, sourceHeight: hgt, ...(it.sourceName === 'Logo' ? { positionX: 1460, positionY: 40 } : {}) });
    }
    const transform = { ...it.sceneItemTransform };
    return {
      sceneItemId: it.sceneItemId, sceneItemIndex: index, sourceName: it.sourceName, sourceUuid: `src-${it.sourceName}`,
      sourceType: it.isGroup || isSceneName(it.sourceName) ? 'OBS_SOURCE_TYPE_SCENE' : 'OBS_SOURCE_TYPE_INPUT',
      inputKind: it.isGroup || isSceneName(it.sourceName) ? null : kindOf(it.sourceName), isGroup: it.isGroup ? true : null,
      sceneItemEnabled: it.sceneItemEnabled, sceneItemLocked: it.sceneItemLocked,
      sceneItemBlendMode: it.blend || 'OBS_BLEND_NORMAL', sceneItemTransform: transform,
    };
  };
  // the items of a scene or a group (obs-websocket's scene item requests take both)
  const itemsOf = (name) => {
    if (st.items[name] || st.scenes.includes(name)) return (st.items[name] ||= []);
    if (st.groups[name]) return st.groups[name];
    throw [600, `No scene or group named ${name}`];
  };
  const findItem = (sceneName, id) => {
    const it = itemsOf(sceneName).find((i) => i.sceneItemId === id);
    if (!it) throw [600, 'No scene item with that id'];
    return it;
  };
  const allNames = () => [...st.scenes, ...st.inputs.map((i) => i.inputName), ...Object.keys(st.groups)];
  const nameFree = (name) => {
    if (!name) throw [402, 'A name is required'];
    if (allNames().includes(name)) throw [601, 'A source already exists by that name'];
  };
  const reindexed = (sceneName) => emit('SceneItemListReindexed', {
    sceneName, sceneItems: itemsOf(sceneName).map((i, n) => ({ sceneItemId: i.sceneItemId, sceneItemIndex: n })),
  });
  const addItem = (sceneName, sourceName, extra = {}) => {
    const list = itemsOf(sceneName);
    if (sourceName === sceneName) throw [604, "A scene can't contain itself"];
    const it = { sceneItemId: st.nextItemId++, sourceName, sceneItemEnabled: extra.enabled !== false, sceneItemLocked: false, ...extra.more };
    list.push(it);
    emit('SceneItemCreated', { sceneName, sourceName, sceneItemId: it.sceneItemId, sceneItemIndex: list.length - 1 });
    return it;
  };
  const renameEverywhere = (from, to) => {
    for (const list of [...Object.values(st.items), ...Object.values(st.groups)]) for (const it of list) if (it.sourceName === from) it.sourceName = to;
  };

  const outputsActive = () => st.streaming || st.recording || st.replay;
  const nameTaken = (list, n) => list.some((x) => x.toLowerCase() === String(n).toLowerCase());
  const calls = [];
  const started = Date.now();
  const batches = [];
  const clients = new Set();
  const wss = new WebSocketServer({ noServer: true, handleProtocols: () => 'obswebsocket.json' });

  const emit = (eventType, eventData = {}) => {
    for (const ws of clients) ws.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: 1, eventData } }));
  };
  const vendorEvent = (eventType, eventData) => emit('VendorEvent', { vendorName: 'ctd', eventType, eventData });

  const sceneList = () => ({
    currentProgramSceneName: st.program,
    currentPreviewSceneName: st.studio ? st.preview : null,
    scenes: st.scenes.map((sceneName, sceneIndex) => ({ sceneName, sceneIndex, sceneUuid: `uuid-${sceneIndex}` })),
  });
  const input = (name) => st.inputs.find((i) => i.inputName === name);
  const sceneItem = (d) => {
    const item = findItem(d.sceneName, d.sceneItemId); // scenes and groups (lane W1)
    fullItem(item, 0);
    return item;
  };

  // the CTD plugin's requests for Settings, Profiles and Scene Collections (W5, ctd-obs-plugin docs/api.md)
  const X264_SCHEMA = () => [
    { name: 'rate_control', type: 'list', description: 'Rate Control', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
      items: ['CBR', 'ABR', 'VBR', 'CRF'].map((v) => ({ name: v, value: v, enabled: true })) },
    { name: 'bitrate', type: 'int', description: 'Bitrate', longDescription: '', visible: true, enabled: true, min: 50, max: 10000000, step: 50, suffix: ' Kbps', numberType: 'scroller' },
    { name: 'keyint_sec', type: 'int', description: 'Keyframe Interval (0=auto)', longDescription: '', visible: true, enabled: true, min: 0, max: 20, step: 1, suffix: ' s', numberType: 'scroller' },
    { name: 'preset', type: 'list', description: 'CPU Usage Preset', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
      items: ['ultrafast', 'veryfast', 'fast', 'medium'].map((v) => ({ name: v, value: v, enabled: true })) },
  ];
  const ok = (extra = {}) => ({ ok: true, ...extra });
  const refuse = (error) => ({ ok: false, error });
  const LIVE_ERR = 'stop streaming, recording, the replay buffer and the virtual camera first';
  const encoderFor = (d) => (d.outputName === 'adv_stream' ? 'stream' : d.outputName === 'adv_file_output' ? 'record' : null);
  const SERVICES = {
    Twitch: [['Auto (recommended)', 'auto'], ['US West: Seattle', 'rtmp://sea.contribute.live-video.net/app']],
    'YouTube - RTMPS': [['Primary YouTube ingest server', 'rtmps://a.rtmps.youtube.com:443/live2'], ['Backup', 'rtmps://b.rtmps.youtube.com:443/live2?backup=1']],
  };
  const w4 = {
    GetCapabilities: () => ok({
      requests: ['GetKinds', 'GetPropertiesSchema', 'SetPropertiesSettings', 'GetGlobalConfig', 'SetGlobalConfig', 'ResetOutputs'].map((name) => ({ name })),
      hooks: { sceneCollectionRename: !!st.hooks, sceneCollectionRemove: !!st.hooks, resetOutputs: !!st.hooks },
    }),
    GetKinds: (d) => (d.target === 'encoder'
      ? ok({ kinds: [
        { kind: 'obs_x264', displayName: 'x264', deprecated: false, codec: 'h264', type: 'video' },
        { kind: 'ffmpeg_aac', displayName: 'FFmpeg AAC', deprecated: false, codec: 'aac', type: 'audio' },
      ] })
      : ok({ kinds: [] })),
    GetPropertiesSchema: (d) => {
      if (d.target === 'service' && d.kind === 'rtmp_common') {
        const service = (d.settings && d.settings.service) || 'Twitch';
        const servers = SERVICES[service] || [];
        return ok({
          target: 'service', kind: 'rtmp_common', deferUpdate: true, maskedKeys: [{ name: 'key' }],
          properties: [
            { name: 'service', type: 'list', description: 'Service', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
              items: Object.keys(SERVICES).map((n) => ({ name: n, value: n, enabled: true })) },
            { name: 'server', type: 'list', description: 'Server', longDescription: '', visible: true, enabled: true, listType: 'combo', format: 'string',
              items: servers.map(([name, value]) => ({ name, value, enabled: true })) },
            { name: 'key', type: 'text', textType: 'password', description: 'Stream Key', longDescription: '', visible: true, enabled: true },
          ],
          settings: { service, server: servers[0] ? servers[0][1] : '', key: '' }, defaults: {},
        });
      }
      const which = d.target === 'encoder' && encoderFor(d);
      if (!which) return refuse('no such object');
      const e = st.encoders[which];
      return ok({ target: 'encoder', kind: e.encoderId, name: which, deferUpdate: true, properties: X264_SCHEMA(), settings: { ...e.settings }, defaults: { rate_control: 'CBR', bitrate: 2500, keyint_sec: 0, preset: 'veryfast' }, maskedKeys: [] });
    },
    SetPropertiesSettings: (d) => {
      const which = d.target === 'encoder' && encoderFor(d);
      if (!which) return refuse('no such object');
      if (outputsActive()) return refuse('the output is active');
      Object.assign(st.encoders[which].settings, d.settings || {});
      return w4.GetPropertiesSchema(d);
    },
    RenameProfile: (d) => {
      if (outputsActive()) return refuse(LIVE_ERR);
      if (!st.profiles[d.profileName] || nameTaken(Object.keys(st.profiles), d.newProfileName)) return refuse('that name is taken');
      st.profiles[d.newProfileName] = st.profiles[d.profileName];
      delete st.profiles[d.profileName];
      if (st.profile === d.profileName) st.profile = d.newProfileName;
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return ok({ profileName: d.newProfileName });
    },
    DuplicateProfile: (d) => {
      if (outputsActive()) return refuse(LIVE_ERR);
      const from = d.profileName || st.profile;
      if (!st.profiles[from] || nameTaken(Object.keys(st.profiles), d.newProfileName)) return refuse('that name is taken');
      st.profiles[d.newProfileName] = { ...st.profiles[from] };
      if (d.switchTo) st.profile = d.newProfileName;
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return ok({ profileName: d.newProfileName });
    },
    DeleteProfile: (d) => {
      if (d.profileName === st.profile) return refuse('not the current profile');
      delete st.profiles[d.profileName];
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return ok({ profileName: d.profileName });
    },
    ExportProfile: (d) => ok({ files: { 'basic.ini': `[General]\nName=${d.profileName}\n`, 'service.json': JSON.stringify({ type: 'rtmp_custom', settings: { server: 'rtmp://example.invalid/live', key: d.includeStreamKey ? 'secret-key' : '\u2022'.repeat(8) } }) } }),
    ImportProfile: (d) => {
      if (outputsActive()) return refuse(LIVE_ERR);
      if (!d.files || !d.files['basic.ini']) return refuse('basic.ini is missing');
      if (nameTaken(Object.keys(st.profiles), d.profileName)) return refuse('that name is taken');
      st.profiles[d.profileName] = profileDefaults();
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return ok({ profileName: d.profileName });
    },
    RenameSceneCollection: (d) => {
      if (!st.hooks) return refuse("this CTD OBS can't do that yet (it needs CTD OBS's scene collection hooks)");
      if (outputsActive()) return refuse(LIVE_ERR);
      if (nameTaken(st.collections, d.newSceneCollectionName)) return refuse('that name is taken');
      st.collections = st.collections.map((c) => (c === d.sceneCollectionName ? d.newSceneCollectionName : c));
      if (st.collection === d.sceneCollectionName) st.collection = d.newSceneCollectionName;
      emit('SceneCollectionListChanged', { sceneCollections: [...st.collections] });
      return ok({ sceneCollectionName: d.newSceneCollectionName });
    },
    DeleteSceneCollection: (d) => {
      if (!st.hooks) return refuse("this CTD OBS can't do that yet (it needs CTD OBS's scene collection hooks)");
      if (d.sceneCollectionName === st.collection) return refuse('not the current scene collection');
      st.collections = st.collections.filter((c) => c !== d.sceneCollectionName);
      emit('SceneCollectionListChanged', { sceneCollections: [...st.collections] });
      return ok({ sceneCollectionName: d.sceneCollectionName });
    },
    DuplicateSceneCollection: (d) => {
      if (outputsActive()) return refuse(LIVE_ERR);
      if (nameTaken(st.collections, d.newSceneCollectionName)) return refuse('that name is taken');
      st.collections.push(d.newSceneCollectionName);
      emit('SceneCollectionListChanged', { sceneCollections: [...st.collections] });
      return ok({ sceneCollectionName: d.newSceneCollectionName });
    },
    ExportSceneCollection: (d) => ok({ json: JSON.stringify({ name: d.sceneCollectionName, sources: [] }) }),
    ImportSceneCollection: (d) => {
      if (outputsActive()) return refuse(LIVE_ERR);
      if (nameTaken(st.collections, d.sceneCollectionName)) return refuse('that name is taken');
      st.collections.push(d.sceneCollectionName);
      emit('SceneCollectionListChanged', { sceneCollections: [...st.collections] });
      return ok({ sceneCollectionName: d.sceneCollectionName });
    },
    // ctd-obs-plugin #82, "More of OBS"
    GetGlobalConfig: (d) => ok({
      items: (d.items || Object.keys(st.globals).map((k) => ({ section: k.split('/')[0], name: k.split('/')[1] })))
        .map(({ section, name }) => ({ section, name, value: st.globals[`${section}/${name}`] ?? null, restartNeeded: name === 'SceneDuplicationMode' })),
    }),
    SetGlobalConfig: (d) => {
      for (const { section, name, value } of d.items || []) st.globals[`${section}/${name}`] = value;
      return ok({ items: (d.items || []).map((i) => ({ ...i, restartNeeded: false })) });
    },
    ResetOutputs: () => {
      if (!st.hooks) return refuse("this CTD OBS can't do that yet (it needs CTD OBS's hooks)");
      if (outputsActive()) return refuse(LIVE_ERR);
      st.outputResets = (st.outputResets || 0) + 1;
      return ok();
    },
  };

  const relayChanged = () => {}; // the plugin sends no relay event: the page polls GetRelayStatus (#76)
  const MANAGED = { ok: false, error: 'managed by Relay Pro' };
  const vendor = {
    GetWebCapabilities: () => ({ ...st.caps }),
    SetSceneOrder: (d) => {
      if (!st.caps.sceneOrder) throw [100, 'No such vendor request'];
      const order = d.scenes || [];
      if (order.length !== st.scenes.length || order.some((n) => !st.scenes.includes(n))) return { ok: false, error: 'the list must name every scene once' };
      st.scenes = [...order].reverse();
      emit('SceneListChanged', { scenes: sceneList().scenes });
      return { ok: true };
    },
    GroupSceneItems: (d) => {
      try {
        nameFree(d.groupName);
      } catch (e) {
        return { ok: false, error: e[1] };
      }
      const list = itemsOf(d.sceneName);
      const picked = list.filter((i) => (d.sceneItemIds || []).includes(i.sceneItemId));
      st.groups[d.groupName] = picked;
      const at = picked.length ? Math.max(...picked.map((i) => list.indexOf(i))) : list.length;
      const g = { sceneItemId: st.nextItemId++, sourceName: d.groupName, sceneItemEnabled: true, sceneItemLocked: false, isGroup: true };
      const rest = list.filter((i) => !picked.includes(i));
      rest.splice(Math.min(at - picked.length + 1, rest.length), 0, g);
      list.splice(0, list.length, ...rest);
      emit('SceneItemCreated', { sceneName: d.sceneName, sourceName: d.groupName, sceneItemId: g.sceneItemId });
      return { ok: true, sceneItemId: g.sceneItemId };
    },
    UngroupSceneItem: (d) => {
      const list = itemsOf(d.sceneName);
      const g = list.find((i) => i.sceneItemId === d.sceneItemId && i.isGroup);
      if (!g) return { ok: false, error: 'not a group' };
      const kids = st.groups[g.sourceName] || [];
      list.splice(list.indexOf(g), 1, ...kids.map((k) => ({ ...k, sceneItemId: st.nextItemId++ })));
      delete st.groups[g.sourceName];
      emit('SceneItemRemoved', { sceneName: d.sceneName, sourceName: g.sourceName, sceneItemId: g.sceneItemId });
      return { ok: true };
    },
    SetSceneItemScaleFilter: (d) => {
      const it = findItem(d.sceneName, d.sceneItemId);
      it.scaleFilter = d.scaleFilter;
      return { ok: true };
    },
    GetRelayStatus: () => st.relay,
    SetRelayServer: (d) => {
      if (st.relay.managed) return MANAGED;
      if (!d.server) return { ok: false, error: 'server is missing' };
      Object.assign(st.relay, { server: d.server, link: 'disconnected', pairingPending: false, pairingCode: '', approveUrl: '' });
      relayChanged();
      return { ok: true };
    },
    StartRelayPairing: () => {
      if (st.relay.managed) return MANAGED;
      if (!st.relay.server) return { ok: false, error: "set CTD Relay's address first" };
      // a re-pair keeps the old token (still connected) until the new code is approved
      Object.assign(st.relay, {
        link: st.relay.link === 'connected' ? 'connected' : 'pairing', pairingPending: true, pairingCode: 'K7Q2-9XMA', approveUrl: 'https://relay.example.invalid/approve',
      });
      relayChanged();
      return { ok: true };
    },
    DisconnectRelay: () => {
      if (st.relay.managed) return MANAGED;
      Object.assign(st.relay, { link: 'disconnected', pairingPending: false, pairingCode: '', approveUrl: '', profiles: [],
        profileId: '', message: '' });
      relayChanged();
      return { ok: true };
    },
    SetRelayProfile: (d) => {
      if (st.relay.managed) return MANAGED;
      if (!st.relay.profiles.some((p) => p.id === d.profileId)) return { ok: false, error: 'no such profile' };
      st.relay.profileId = d.profileId;
      relayChanged();
      return { ok: true };
    },
    GetFeeds: () => ({ feeds: st.feeds.map((f) => ({ ...f })) }),
    ReconnectFeed: () => ({ ok: true }),
    GetSyncGroups: () => ({
      groups: [{
        name: 'stage', mode: 'align', autoSync: false, live: st.streaming, pending: st.sync.pending ? 1 : 0,
        members: [
          { sourceName: 'CTD cam A', kind: 'timecode', state: 'locked', timecode: '10:00:00:00', delayMs: 0, reference: true,
            reason: '' },
          { sourceName: 'CTD cam B', kind: 'timecode', state: 'freewheel', lost: true, timecode: '', delayMs: 182,
            reference: false, reason: 'feed-offline' },
          { sourceName: 'Mic', kind: 'local', state: 'locked', delayMs: 120, nudgeMs: st.sync.nudgeMs, reason: 'local',
            atLimit: Math.abs(st.sync.nudgeMs) >= 5000, ...(st.sync.pending ? { pendingDelayMs: 140 } : {}) },
        ],
      }],
    }),
    SyncGroupNow: () => {
      st.sync.pending = false;
      return { ok: true };
    },
    NudgeSyncSource: (d) => {
      if (typeof d.nudgeMs !== 'number' || Math.abs(d.nudgeMs) > 5000) return { ok: false, error: 'nudgeMs is -5000 to 5000' };
      st.sync.nudgeMs = d.nudgeMs;
      return { ok: true };
    },
    GetProgramScenes: () => ({
      scenes: [
        { canvas: 'landscape', scene: st.program, sceneUuid: 'uuid-0', scenes: [], streaming: st.streaming,
          outputs: st.streaming ? [{ output: 'main', state: 'live', kind: 'stream' }] : [] },
        ...(st.vertical ? [{
          canvas: 'vertical', scene: 'Vertical Cam', sceneUuid: 'vuuid-0', scenes: [],
          streaming: st.verticalStream === 'live' || st.verticalStream === 'reconnecting',
          outputs: st.verticalStream ? [{ output: 'vertical_canvas_stream', state: st.verticalStream, kind: 'stream' }] : [],
        }] : []),
      ],
    }),
  };

  const handlers = {
    GetVersion: () => ({ obsVersion: '33.0.1', obsWebSocketVersion: '5.5.4', rpcVersion: 1 }),
    GetStats: () => ({ cpuUsage: 12.5, memoryUsage: 812, activeFps: 30, renderSkippedFrames: 0, outputSkippedFrames: 0 }),
    GetStudioModeEnabled: () => ({ studioModeEnabled: st.studio }),
    GetVideoSettings: () => ({
      baseWidth: st.canvas.width, baseHeight: st.canvas.height, outputWidth: st.canvas.width, outputHeight: st.canvas.height,
      fpsNumerator: 30, fpsDenominator: 1,
    }),
    GetCurrentProgramScene: () => ({ currentProgramSceneName: st.program, sceneName: st.program }),
    GetCurrentPreviewScene: () => {
      if (!st.studio) throw [506, 'Studio mode is not active'];
      return { currentPreviewSceneName: st.preview, sceneName: st.preview };
    },
    SetStudioModeEnabled: (d) => {
      st.studio = d.studioModeEnabled;
      st.preview = st.program;
      emit('StudioModeStateChanged', { studioModeEnabled: st.studio });
    },
    GetSceneList: sceneList,
    SetCurrentProgramScene: (d) => {
      if (!st.scenes.includes(d.sceneName)) throw [600, 'No source was found'];
      st.program = d.sceneName;
      emit('CurrentProgramSceneChanged', { sceneName: d.sceneName });
    },
    SetCurrentPreviewScene: (d) => {
      if (!st.studio) throw [506, 'Studio mode is not active'];
      st.preview = d.sceneName;
      emit('CurrentPreviewSceneChanged', { sceneName: d.sceneName });
    },
    TriggerStudioModeTransition: () => {
      const old = st.program;
      st.program = st.preview;
      st.preview = old;
      emit('CurrentProgramSceneChanged', { sceneName: st.program });
      emit('CurrentPreviewSceneChanged', { sceneName: st.preview });
    },
    GetSceneItemList: (d) => {
      if (!st.scenes.includes(d.sceneName)) throw [600, 'No scene by that name'];
      return { sceneItems: (st.items[d.sceneName] || []).map(fullItem) };
    },
    GetGroupList: () => ({ groups: Object.keys(st.groups) }),
    GetGroupSceneItemList: (d) => {
      if (!st.groups[d.sceneName]) throw [600, 'No group by that name'];
      return { sceneItems: st.groups[d.sceneName].map(fullItem) };
    },
    CreateScene: (d) => {
      nameFree(d.sceneName);
      st.scenes.push(d.sceneName);
      st.items[d.sceneName] = [];
      emit('SceneCreated', { sceneName: d.sceneName, isGroup: false });
      emit('SceneListChanged', { scenes: sceneList().scenes });
      return { sceneUuid: `uuid-${d.sceneName}` };
    },
    RemoveScene: (d) => {
      if (!st.scenes.includes(d.sceneName)) throw [600, 'No scene by that name'];
      if (st.scenes.length === 1) throw [500, "Can't remove the last scene"];
      st.scenes = st.scenes.filter((x) => x !== d.sceneName);
      delete st.items[d.sceneName];
      if (st.program === d.sceneName) st.program = st.scenes[st.scenes.length - 1];
      if (st.preview === d.sceneName) st.preview = st.program;
      emit('SceneRemoved', { sceneName: d.sceneName, isGroup: false });
      emit('SceneListChanged', { scenes: sceneList().scenes });
    },
    SetSceneName: (d) => {
      const group = !!st.groups[d.sceneName];
      if (!group && !st.scenes.includes(d.sceneName)) throw [600, 'No scene by that name'];
      nameFree(d.newSceneName);
      if (group) {
        st.groups[d.newSceneName] = st.groups[d.sceneName];
        delete st.groups[d.sceneName];
      } else {
        st.scenes = st.scenes.map((x) => (x === d.sceneName ? d.newSceneName : x));
        st.items[d.newSceneName] = st.items[d.sceneName] || [];
        delete st.items[d.sceneName];
        if (st.program === d.sceneName) st.program = d.newSceneName;
        if (st.preview === d.sceneName) st.preview = d.newSceneName;
      }
      renameEverywhere(d.sceneName, d.newSceneName);
      emit('SceneNameChanged', { oldSceneName: d.sceneName, sceneName: d.newSceneName });
    },
    GetSceneSceneTransitionOverride: (d) => {
      if (!st.scenes.includes(d.sceneName)) throw [600, 'No scene by that name'];
      const o = st.overrides[d.sceneName] || {};
      return { transitionName: o.transitionName ?? null, transitionDuration: o.transitionDuration ?? null };
    },
    SetSceneSceneTransitionOverride: (d) => {
      if (d.transitionName && !st.transitions.includes(d.transitionName)) throw [600, 'No transition by that name'];
      st.overrides[d.sceneName] = { transitionName: d.transitionName ?? null, transitionDuration: d.transitionDuration ?? null };
    },
    GetInputKindList: () => ({
      inputKinds: ['image_source', 'color_source_v3', 'text_ft2_source_v2', 'ffmpeg_source', 'pulse_input_capture',
        'pulse_output_capture', 'xshm_input_v2', 'ctd_live_source', 'v4l2_input'],
    }),
    CreateInput: (d) => {
      nameFree(d.inputName);
      if (!d.inputKind) throw [402, 'inputKind is required'];
      st.inputs.push({ inputName: d.inputName, inputKind: d.inputKind, audio: /audio|pulse|ffmpeg/.test(d.inputKind), volumeDb: 0, muted: false });
      st.settings[d.inputName] = { ...(d.inputSettings || {}) };
      emit('InputCreated', { inputName: d.inputName, inputKind: d.inputKind });
      const it = addItem(d.sceneName, d.inputName, { enabled: d.sceneItemEnabled });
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
      nameFree(d.newInputName);
      i.inputName = d.newInputName;
      renameEverywhere(d.inputName, d.newInputName);
      st.settings[d.newInputName] = st.settings[d.inputName] || {};
      st.filters[d.newInputName] = st.filters[d.inputName] || [];
      emit('InputNameChanged', { oldInputName: d.inputName, inputName: d.newInputName });
    },
    GetInputSettings: (d) => {
      const i = input(d.inputName);
      if (!i) throw [600, 'No input by that name'];
      return { inputSettings: { ...(st.settings[d.inputName] || {}) }, inputKind: i.inputKind };
    },
    SetInputSettings: (d) => {
      if (!input(d.inputName)) throw [600, 'No input by that name'];
      st.settings[d.inputName] = d.overlay === false ? { ...d.inputSettings } : { ...(st.settings[d.inputName] || {}), ...d.inputSettings };
      emit('InputSettingsChanged', { inputName: d.inputName, inputSettings: st.settings[d.inputName] });
    },
    GetInputDefaultSettings: (d) => ({
      defaultInputSettings: d.inputKind === 'image_source' ? { file: '', unload: false } : d.inputKind === 'text_ft2_source_v2' ? { text: '', outline: false } : {},
    }),
    CreateSceneItem: (d) => {
      if (!allNames().includes(d.sourceName)) throw [600, 'No source by that name'];
      const it = addItem(d.sceneName, d.sourceName, { enabled: d.sceneItemEnabled });
      return { sceneItemId: it.sceneItemId };
    },
    RemoveSceneItem: (d) => {
      const list = itemsOf(d.sceneName);
      const it = findItem(d.sceneName, d.sceneItemId);
      list.splice(list.indexOf(it), 1);
      emit('SceneItemRemoved', { sceneName: d.sceneName, sourceName: it.sourceName, sceneItemId: it.sceneItemId });
    },
    DuplicateSceneItem: (d) => {
      const it = findItem(d.sceneName, d.sceneItemId);
      const dest = d.destinationSceneName || d.sceneName;
      if (it.isGroup && dest !== d.sceneName) throw [604, 'Groups cannot be duplicated to another scene'];
      const copy = addItem(dest, it.sourceName, { enabled: it.sceneItemEnabled, more: { sceneItemTransform: { ...fullItem(it, 0).sceneItemTransform }, isGroup: it.isGroup } });
      return { sceneItemId: copy.sceneItemId };
    },
    SetSceneItemIndex: (d) => {
      const list = itemsOf(d.sceneName);
      const it = findItem(d.sceneName, d.sceneItemId);
      list.splice(list.indexOf(it), 1);
      list.splice(Math.max(0, Math.min(list.length, d.sceneItemIndex)), 0, it);
      reindexed(d.sceneName);
    },
    GetSceneItemBlendMode: (d) => ({ sceneItemBlendMode: findItem(d.sceneName, d.sceneItemId).blend || 'OBS_BLEND_NORMAL' }),
    SetSceneItemBlendMode: (d) => {
      findItem(d.sceneName, d.sceneItemId).blend = d.sceneItemBlendMode;
    },
    GetSourceFilterList: (d) => ({ filters: (st.filters[d.sourceName] || []).map((f) => ({ ...f })) }),
    CreateSourceFilter: (d) => {
      const list = (st.filters[d.sourceName] ||= []);
      if (list.some((f) => f.filterName === d.filterName)) throw [601, 'A filter already has that name'];
      list.push({ filterName: d.filterName, filterKind: d.filterKind, filterSettings: d.filterSettings || {}, filterEnabled: true, filterIndex: list.length });
    },
    SetSourceFilterEnabled: (d) => {
      const f = (st.filters[d.sourceName] || []).find((x) => x.filterName === d.filterName);
      if (!f) throw [600, 'No filter by that name'];
      f.filterEnabled = d.filterEnabled;
    },
    SetSceneItemEnabled: (d) => {
      const item = findItem(d.sceneName, d.sceneItemId);
      item.sceneItemEnabled = d.sceneItemEnabled;
      emit('SceneItemEnableStateChanged', d);
    },
    GetSceneItemTransform: (d) => ({ sceneItemTransform: { ...sceneItem(d).sceneItemTransform } }),
    SetSceneItemTransform: (d) => {
      const item = sceneItem(d);
      const t = d.sceneItemTransform || {};
      for (const k of Object.keys(t)) {
        if (!WRITABLE_TRANSFORM.includes(k)) throw [400, `${k} is not settable`];
      }
      if (t.boundsWidth !== undefined && t.boundsWidth < 1) throw [402, 'boundsWidth below 1'];
      if (t.boundsHeight !== undefined && t.boundsHeight < 1) throw [402, 'boundsHeight below 1'];
      item.sceneItemTransform = makeTransform({ ...item.sceneItemTransform, ...t });
      st.transformSets++;
      emit('SceneItemTransformChanged', {
        sceneName: d.sceneName, sceneItemId: d.sceneItemId, sceneItemTransform: { ...item.sceneItemTransform },
      });
    },
    SetSceneItemLocked: (d) => {
      const item = findItem(d.sceneName, d.sceneItemId);
      item.sceneItemLocked = d.sceneItemLocked;
      emit('SceneItemLockStateChanged', d);
    },
    GetSceneTransitionList: () => ({
      currentSceneTransitionName: st.transition,
      transitions: st.transitions.map((transitionName) => ({ transitionName })),
    }),
    GetCurrentSceneTransition: () => ({ transitionName: st.transition, transitionDuration: st.duration }),
    SetCurrentSceneTransition: (d) => {
      st.transition = d.transitionName;
    },
    SetCurrentSceneTransitionDuration: (d) => {
      st.duration = d.transitionDuration;
    },
    GetSourceScreenshot: () => ({ imageData: JPEG }),
    GetStreamStatus: () => {
      // about 6 Mb/s since the fake started, whoever asks and how often
      if (st.streaming) st.streamBytes = Math.round(((Date.now() - started) / 1000) * 750000);
      return {
        outputActive: st.streaming, outputReconnecting: false, outputTimecode: '00:00:05.000',
        outputBytes: st.streaming ? st.streamBytes : 1000, outputSkippedFrames: st.streaming ? 3 : 0,
        outputTotalFrames: st.streaming ? 1500 : 150,
      };
    },
    GetOutputList: () => ({
      outputs: [
        { outputName: 'simple_stream', outputKind: 'rtmp_output', outputActive: st.streaming },
        ...(st.verticalStream ? [{ outputName: 'vertical_canvas_stream', outputKind: 'rtmp_output',
          outputActive: st.verticalStream === 'live' }] : []),
      ],
    }),
    GetOutputStatus: (d) => {
      if (d.outputName === 'simple_stream') return handlers.GetStreamStatus();
      if (d.outputName !== 'vertical_canvas_stream' || !st.verticalStream) throw [600, 'No output was found'];
      const active = st.verticalStream !== 'stopped';
      if (active) st.verticalBytes = Math.round(((Date.now() - started) / 1000) * 400000); // about 3.2 Mb/s
      return {
        outputActive: active, outputReconnecting: st.verticalStream === 'reconnecting', outputTimecode: '00:00:05.000',
        outputBytes: st.verticalBytes, outputSkippedFrames: active ? 30 : 0, outputTotalFrames: active ? 1500 : 0,
      };
    },
    StartStream: () => {
      st.streaming = true;
      emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    },
    StopStream: () => {
      st.streaming = false;
      emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
    },
    GetRecordStatus: () => ({ outputActive: st.recording, outputPaused: st.paused, outputTimecode: '00:00:02.000', outputBytes: 2e6 }),
    StartRecord: () => {
      st.recording = true;
      emit('RecordStateChanged', { outputActive: true });
    },
    StopRecord: () => {
      st.recording = false;
      st.paused = false;
      emit('RecordStateChanged', { outputActive: false });
      return { outputPath: '/recordings/test.mkv' };
    },
    PauseRecord: () => {
      st.paused = true;
    },
    ResumeRecord: () => {
      st.paused = false;
    },
    GetReplayBufferStatus: () => ({ outputActive: st.replay }),
    GetProfileList: () => ({ currentProfileName: st.profile, profiles: Object.keys(st.profiles) }),
    SetCurrentProfile: (d) => {
      if (!st.profiles[d.profileName]) throw [600, 'No such profile'];
      if (outputsActive()) throw [500, 'Cannot switch profiles while outputs are active'];
      st.profile = d.profileName;
      emit('CurrentProfileChanging', { profileName: st.profile });
      emit('CurrentProfileChanged', { profileName: st.profile });
    },
    CreateProfile: (d) => {
      if (nameTaken(Object.keys(st.profiles), d.profileName)) throw [601, 'A profile already exists by that name'];
      st.profiles[d.profileName] = profileDefaults();
      st.profile = d.profileName;
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      emit('CurrentProfileChanged', { profileName: st.profile });
    },
    RemoveProfile: (d) => {
      if (!st.profiles[d.profileName]) throw [600, 'No such profile'];
      if (Object.keys(st.profiles).length < 2) throw [500, 'Cannot remove the last profile'];
      delete st.profiles[d.profileName];
      if (st.profile === d.profileName) {
        st.profile = Object.keys(st.profiles)[0];
        emit('CurrentProfileChanged', { profileName: st.profile });
      }
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
    },
    GetProfileParameter: (d) => {
      const key = `${d.parameterCategory}/${d.parameterName}`;
      const v = st.profiles[st.profile][key];
      return { parameterValue: v ?? null, defaultParameterValue: PROFILE_DEFAULTS[key] ?? null };
    },
    SetProfileParameter: (d) => {
      st.profiles[st.profile][`${d.parameterCategory}/${d.parameterName}`] = d.parameterValue;
    },
    GetRecordDirectory: () => ({ recordDirectory: st.recordDirectory }),
    SetRecordDirectory: (d) => {
      if (st.recording) throw [500, 'Recording is active'];
      st.recordDirectory = d.recordDirectory;
    },
    GetVideoSettings: () => ({ ...st.video }),
    SetVideoSettings: (d) => {
      if (outputsActive()) throw [500, 'Video settings cannot be changed while an output is active.'];
      for (const k of Object.keys(st.video)) if (d[k] !== undefined) st.video[k] = d[k];
    },
    GetSceneCollectionList: () => ({ currentSceneCollectionName: st.collection, sceneCollections: [...st.collections] }),
    SetCurrentSceneCollection: (d) => {
      if (!st.collections.includes(d.sceneCollectionName)) throw [600, 'No such scene collection'];
      st.collection = d.sceneCollectionName;
      emit('CurrentSceneCollectionChanged', { sceneCollectionName: st.collection });
    },
    CreateSceneCollection: (d) => {
      if (nameTaken(st.collections, d.sceneCollectionName)) throw [601, 'A scene collection already exists by that name'];
      st.collections.push(d.sceneCollectionName);
      st.collection = d.sceneCollectionName;
      emit('SceneCollectionListChanged', { sceneCollections: [...st.collections] });
      emit('CurrentSceneCollectionChanged', { sceneCollectionName: st.collection });
    },
    GetInputList: (d) => ({
      inputs: st.inputs.filter((i) => !d.inputKind || i.inputKind === d.inputKind).map(({ inputName, inputKind }) => ({ inputName, inputKind })),
    }),
    GetInputVolume: (d) => {
      const i = input(d.inputName);
      if (!i || !i.audio) throw [604, 'The specified input does not support audio'];
      return { inputVolumeDb: i.volumeDb, inputVolumeMul: 10 ** (i.volumeDb / 20) };
    },
    GetInputMute: (d) => {
      const i = input(d.inputName);
      if (!i || !i.audio) throw [604, 'The specified input does not support audio'];
      return { inputMuted: i.muted };
    },
    SetInputVolume: (d) => {
      const i = input(d.inputName);
      i.volumeDb = d.inputVolumeDb;
      emit('InputVolumeChanged', { inputName: i.inputName, inputVolumeDb: i.volumeDb });
    },
    ToggleInputMute: (d) => {
      const i = input(d.inputName);
      i.muted = !i.muted;
      emit('InputMuteStateChanged', { inputName: i.inputName, inputMuted: i.muted });
      return { inputMuted: i.muted };
    },
    GetStreamServiceSettings: () => ({ streamServiceType: st.service.type, streamServiceSettings: st.service.settings }),
    SetStreamServiceSettings: (d) => {
      st.service = { type: d.streamServiceType, settings: d.streamServiceSettings };
    },
    CallVendorRequest: (d) => {
      const fn = vendor[d.requestType] || (st.w4vendor ? w4[d.requestType] : undefined);
      if (d.vendorName !== 'ctd' || !fn) throw [100, 'No such vendor request'];
      return { vendorName: 'ctd', requestType: d.requestType, responseData: fn(d.requestData || {}) };
    },
  };

  wss.on('connection', (ws) => {
    const salt = randomBytes(16).toString('base64');
    const challenge = randomBytes(16).toString('base64');
    let identified = false;
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.4', rpcVersion: 1, ...(auth ? { authentication: { challenge, salt } } : {}) } }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.op === 1) {
        const expected = b64sha(b64sha(password + salt) + challenge);
        if (auth && msg.d.authentication !== expected) return ws.close(4009, 'Authentication failed.');
        identified = true;
        clients.add(ws);
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        return;
      }
      if (!identified) return ws.close(4007, 'Not identified');
      const run = (requestType, requestData) => {
        calls.push({ requestType, requestData: requestData || {} });
        try {
          if (!handlers[requestType]) throw [204, 'Unknown request type'];
          return { requestStatus: { result: true, code: 100 }, responseData: handlers[requestType](requestData || {}) };
        } catch (err) {
          const [code, comment] = Array.isArray(err) ? err : [500, String(err)];
          return { requestStatus: { result: false, code, comment } };
        }
      };
      if (msg.op === 6) {
        const { requestType, requestId, requestData } = msg.d;
        ws.send(JSON.stringify({ op: 7, d: { requestType, requestId, ...run(requestType, requestData) } }));
      } else if (msg.op === 8) {
        // RequestBatch: serial, in order
        const results = [];
        for (const r of msg.d.requests || []) {
          const res = { requestType: r.requestType, ...run(r.requestType, r.requestData) };
          results.push(res);
          if (msg.d.haltOnFailure && !res.requestStatus.result) break;
        }
        batches.push(msg.d.requests || []);
        ws.send(JSON.stringify({ op: 9, d: { requestId: msg.d.requestId, results } }));
      }
    });
    ws.on('close', () => clients.delete(ws));
  });

  return {
    state: st,
    calls,
    batches,
    emit,
    vendorEvent,
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    // CTD Relay approved the pairing
    approvePairing() {
      Object.assign(st.relay, {
        link: 'connected', pairingPending: false, pairingCode: '', approveUrl: '', message: 'Connected',
        profiles: [{ id: 'p1', name: 'Sunday service', status: 'live', live: true }, { id: 'p2', name: 'Rehearsal', status: '' }],
      });
      relayChanged();
    },
    // Relay Pro Max: the server linked OBS to its own Relay (no pairing on the page)
    linkSupervised() {
      Object.assign(st.relay, {
        managed: true, profileId: 'p1',
        link: 'connected', server: 'relay.internal.invalid', message: 'Connected', pairingPending: false,
        pairingCode: '', approveUrl: '',
        profiles: [{ id: 'p1', name: 'Sunday service', status: 'live', live: true }, { id: 'p2', name: 'Rehearsal', status: '' }],
      });
      relayChanged();
    },
    // a CTD source's state changes (FeedStateChanged)
    setFeedState(sourceName, state) {
      const f = st.feeds.find((x) => x.sourceName === sourceName);
      const previous = f.state;
      f.state = state;
      vendorEvent('FeedStateChanged', { sourceName, path: sourceName, serverId: 'srv-fake', state, previous });
    },
    // Aitum Vertical's stream goes live, reconnects or stops (OutputStateChanged, canvas vertical)
    setVerticalStream(state) {
      const previous = st.verticalStream || 'stopped';
      st.verticalStream = state;
      vendorEvent('OutputStateChanged', { output: 'vertical_canvas_stream', canvas: 'vertical', state, previous });
    },
    meters() {
      emit('InputVolumeMeters', { inputs: [{ inputName: 'Mic', inputLevelsMul: [[0.3, 0.5, 0.5], [0.3, 0.4, 0.4]] }] });
    },
    // the connection drops (OBS restarts); the page reconnects
    dropClients() {
      for (const ws of clients) ws.terminate();
    },
    close() {
      for (const ws of clients) ws.terminate();
      wss.close();
    },
  };
}
