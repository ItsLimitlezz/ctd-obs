// A fake obs-websocket 5 server with the CTD plugin's vendor requests, for testing CTD OBS Web on its own.
// It keeps just enough state to answer like CTD OBS does and records what the page asked for (calls[]).

import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

// a 2×2 grey JPEG
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

const b64sha = (s) => createHash('sha256').update(s).digest('base64');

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
export function createFakeObs({ password = 'test-pass', auth = true } = {}) {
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
      { inputName: 'CTD cam B', inputKind: 'ctd_live_source', audio: false },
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
    // filters per source, in OBS's order (filterIndex)
    filters: {
      'CTD cam A': [
        { filterName: 'Color Correction', filterKind: 'color_filter_v2', filterEnabled: true, filterSettings: { saturation: 0.2 } },
        { filterName: 'Video Delay', filterKind: 'async_delay_filter', filterEnabled: true, filterSettings: { delay_ms: 120 } },
        { filterName: 'Crop', filterKind: 'crop_filter', filterEnabled: false, filterSettings: { left: 10 } },
      ],
      Mic: [{ filterName: 'Noise Suppression', filterKind: 'noise_suppress_filter_v2', filterEnabled: true, filterSettings: { method: 'rnnoise' } }],
      'Camera 2': [{ filterName: 'Old plug-in', filterKind: 'win_only_filter', filterEnabled: true, filterSettings: { a: 1 } }],
    },
    // what this server can make; nv_greenscreen_filter is listed but fails (no GPU), as on a real server
    filterKinds: ['gain_filter', 'compressor_filter', 'noise_suppress_filter_v2', 'async_delay_filter', 'color_filter_v2',
      'crop_filter', 'chroma_key_filter_v2', 'sharpness_filter_v2', 'color_filter', 'nv_greenscreen_filter'],
    filterDefaults: {
      gain_filter: { db: 0 },
      compressor_filter: { ratio: 10, threshold: -18, attack_time: 6, release_time: 60, output_gain: 0, sidechain_source: 'none' },
      noise_suppress_filter_v2: { method: 'rnnoise', suppress_level: -30 },
      async_delay_filter: { delay_ms: 0 },
      color_filter_v2: { gamma: 0, contrast: 0, brightness: 0, saturation: 0, hue_shift: 0, opacity: 1, color_multiply: 0xffffffff, color_add: 0xff000000 },
      crop_filter: { relative: true, left: 0, top: 0, right: 0, bottom: 0, cx: 0, cy: 0 },
      chroma_key_filter_v2: { key_color_type: 'green', key_color: 0xff00ff00, similarity: 400, smoothness: 80, spill: 100, opacity: 1, contrast: 0, brightness: 0, gamma: 0 },
      sharpness_filter_v2: { sharpness: 0.08 },
      color_filter: {},
      nv_greenscreen_filter: { mode: 1 },
    },
  };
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
    const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
    if (!item) throw [600, 'No scene item'];
    return item;
  };

  // filters: a source is an input or a scene
  const sourceExists = (name) => !!input(name) || st.scenes.includes(name) || name === 'Vertical Cam';
  const filterList = (name) => {
    if (!sourceExists(name)) throw [600, 'No source was found by the name of `' + name + '`.'];
    if (!st.filters[name]) st.filters[name] = [];
    return st.filters[name];
  };
  const findFilter = (d) => {
    const list = filterList(d.sourceName);
    const f = list.find((x) => x.filterName === d.filterName);
    if (!f) throw [600, 'No filter was found in the source `' + d.sourceName + '` with the name `' + d.filterName + '`.'];
    return { list, f };
  };
  const filterOut = (f, list) => ({ ...f, filterIndex: list.indexOf(f), filterSettings: { ...f.filterSettings } });

  const relayChanged = () => {}; // the plugin sends no relay event: the page polls GetRelayStatus (#76)
  const MANAGED = { ok: false, error: 'managed by Relay Pro' };
  const vendor = {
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
    GetSceneItemList: (d) => ({
      sceneItems: (st.items[d.sceneName] || []).map((i) => ({ ...i, sceneItemTransform: { ...i.sceneItemTransform } })),
    }),
    SetSceneItemEnabled: (d) => {
      const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
      if (!item) throw [600, 'No scene item'];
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
      const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
      item.sceneItemLocked = d.sceneItemLocked;
      emit('SceneItemLockStateChanged', d);
    },
    SetSceneItemIndex: (d) => {
      const list = st.items[d.sceneName] || [];
      const item = list.find((i) => i.sceneItemId === d.sceneItemId);
      if (!item) throw [600, 'No scene item'];
      const ordered = [...list].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).filter((i) => i !== item);
      ordered.splice(Math.max(0, Math.min(ordered.length, d.sceneItemIndex)), 0, item);
      ordered.forEach((i, n) => (i.sceneItemIndex = n));
      emit('SceneItemListReindexed', { sceneName: d.sceneName });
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
    GetSourceScreenshot: (d) => {
      const i = d.sourceName && input(d.sourceName);
      if (i && i.inputKind === 'pulse_input_capture') throw [602, 'The specified source is not a video source.'];
      return { imageData: JPEG };
    },
    GetSourceFilterKindList: () => ({ sourceFilterKinds: [...st.filterKinds] }),
    GetSourceFilterList: (d) => {
      const list = filterList(d.sourceName);
      return { filters: list.map((f) => filterOut(f, list)) };
    },
    GetSourceFilterDefaultSettings: (d) => {
      if (!st.filterKinds.includes(d.filterKind)) throw [607, 'Your specified filter kind is not supported by OBS.'];
      return { defaultFilterSettings: { ...st.filterDefaults[d.filterKind] } };
    },
    GetSourceFilter: (d) => {
      const { list, f } = findFilter(d);
      const { filterName, ...rest } = filterOut(f, list);
      return rest;
    },
    CreateSourceFilter: (d) => {
      const list = filterList(d.sourceName);
      if (!d.filterName) throw [300, 'Your request is missing the `filterName` field.'];
      if (list.some((x) => x.filterName === d.filterName)) throw [601, 'A filter already exists by that name.'];
      if (!st.filterKinds.includes(d.filterKind)) throw [607, 'Your specified filter kind is not supported by OBS.'];
      if (d.filterKind === 'nv_greenscreen_filter') throw [700, 'Creation of the filter failed.'];
      const f = { filterName: d.filterName, filterKind: d.filterKind, filterEnabled: true, filterSettings: { ...(d.filterSettings || {}) } };
      list.push(f);
      emit('SourceFilterCreated', { sourceName: d.sourceName, filterName: f.filterName, filterKind: f.filterKind, filterIndex: list.length - 1,
        filterSettings: f.filterSettings, defaultFilterSettings: { ...st.filterDefaults[d.filterKind] } });
    },
    RemoveSourceFilter: (d) => {
      const { list, f } = findFilter(d);
      list.splice(list.indexOf(f), 1);
      emit('SourceFilterRemoved', { sourceName: d.sourceName, filterName: d.filterName });
    },
    SetSourceFilterName: (d) => {
      const { list, f } = findFilter(d);
      if (list.some((x) => x.filterName === d.newFilterName)) throw [601, 'A filter already exists by that new name.'];
      f.filterName = d.newFilterName;
      emit('SourceFilterNameChanged', { sourceName: d.sourceName, oldFilterName: d.filterName, filterName: d.newFilterName });
    },
    SetSourceFilterIndex: (d) => {
      const { list, f } = findFilter(d);
      if (!(d.filterIndex >= 0)) throw [402, 'The field value of `filterIndex` is below the minimum of `0`'];
      list.splice(list.indexOf(f), 1);
      list.splice(Math.min(d.filterIndex, list.length), 0, f);
      emit('SourceFilterListReindexed', { sourceName: d.sourceName, filters: list.map((x) => filterOut(x, list)) });
    },
    SetSourceFilterSettings: (d) => {
      const { f } = findFilter(d);
      f.filterSettings = d.overlay === false ? { ...d.filterSettings } : { ...f.filterSettings, ...d.filterSettings };
      emit('SourceFilterSettingsChanged', { sourceName: d.sourceName, filterName: d.filterName, filterSettings: { ...f.filterSettings } });
    },
    SetSourceFilterEnabled: (d) => {
      const { f } = findFilter(d);
      f.filterEnabled = !!d.filterEnabled;
      emit('SourceFilterEnableStateChanged', { sourceName: d.sourceName, filterName: d.filterName, filterEnabled: f.filterEnabled });
    },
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
    GetReplayBufferStatus: () => ({ outputActive: false }),
    GetInputList: () => ({ inputs: st.inputs.map(({ inputName, inputKind }) => ({ inputName, inputKind })) }),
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
      if (d.vendorName !== 'ctd' || !vendor[d.requestType]) throw [100, 'No such vendor request'];
      return { vendorName: 'ctd', requestType: d.requestType, responseData: vendor[d.requestType](d.requestData || {}) };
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
