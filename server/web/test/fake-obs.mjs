// A fake obs-websocket 5 server with the CTD plugin's vendor requests, for testing CTD OBS Web on its own.
// It keeps just enough state to answer like CTD OBS does and records what the page asked for (calls[]).

import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

// a 2×2 grey JPEG
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

const b64sha = (s) => createHash('sha256').update(s).digest('base64');

export function createFakeObs({ password = 'test-pass' } = {}) {
  const st = {
    studio: false,
    program: 'Camera 1',
    preview: 'Camera 1',
    // sceneIndex: OBS's order, the top scene has the highest index
    scenes: ['Camera 1', 'Camera 2', 'Wide <img src=x onerror=window.__xss=1>'],
    items: {
      'Camera 1': [
        { sceneItemId: 1, sourceName: 'CTD cam A', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0 },
        { sceneItemId: 2, sourceName: 'Lower third', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 1 },
      ],
      'Camera 2': [{ sceneItemId: 1, sourceName: 'CTD cam B', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 0 }],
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
    },
    sync: { pending: true },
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

  // W5's properties schema (ctd-obs-plugin): the fake knows chroma_key_filter_v2 only; other kinds answer ok: false,
  // so the page's fallback form is tested too. Key Color shows only for a custom key colour (a modified callback).
  const MASKED = ['licence_key'];
  const chromaSchema = (sourceName, f) => {
    const settings = { ...st.filterDefaults.chroma_key_filter_v2, ...f.filterSettings };
    for (const k of MASKED) delete settings[k];
    const prop = (name, type, description, extra = {}) => ({ name, type, description, longDescription: '', visible: true, enabled: true, ...extra });
    return {
      ok: true, target: 'filter', kind: f.filterKind, name: f.filterName, deferUpdate: false, settings,
      defaults: { ...st.filterDefaults.chroma_key_filter_v2 }, maskedKeys: MASKED,
      properties: [
        prop('key_color_type', 'list', 'Key Color Type', { listType: 'list', format: 'string', items: [
          { name: 'Green', value: 'green', enabled: true }, { name: 'Blue', value: 'blue', enabled: true },
          { name: 'Magenta', value: 'magenta', enabled: true }, { name: 'Custom', value: 'custom', enabled: true }] }),
        prop('key_color', 'color', 'Key Color', { visible: settings.key_color_type === 'custom' }),
        prop('similarity', 'int', 'Similarity', { min: 1, max: 1000, step: 1, suffix: '', numberType: 'slider' }),
        prop('smoothness', 'int', 'Smoothness', { min: 1, max: 1000, step: 1, suffix: '', numberType: 'slider' }),
        prop('advanced', 'group', 'Advanced', { properties: [
          prop('opacity', 'float', 'Opacity', { min: 0, max: 1, step: 0.01, suffix: '', numberType: 'slider', longDescription: '1 is fully opaque.' })] }),
        prop('licence_key', 'text', 'Licence key', { textType: 'password' }),
        prop('reset_color', 'button', 'Reset key color'),
      ],
    };
  };
  const schemaFilter = (d) => {
    if (d.target !== 'filter') return { error: 'only filters in the fake' };
    const f = (st.filters[d.sourceName] || []).find((x) => x.filterName === d.filterName);
    if (!f) return { error: 'no such filter' };
    if (f.filterKind !== 'chroma_key_filter_v2') return { error: 'no schema for this kind in the fake' };
    return { f };
  };

  const vendor = {
    GetPropertiesSchema: (d) => {
      const { f, error } = schemaFilter(d);
      return f ? chromaSchema(d.sourceName, f) : { ok: false, error };
    },
    SetPropertiesSettings: (d) => {
      const { f, error } = schemaFilter(d);
      if (!f) return { ok: false, error };
      f.filterSettings = { ...f.filterSettings, ...d.settings };
      emit('SourceFilterSettingsChanged', { sourceName: d.sourceName, filterName: f.filterName, filterSettings: { ...f.filterSettings } });
      return chromaSchema(d.sourceName, f);
    },
    PressPropertiesButton: (d) => {
      const { f, error } = schemaFilter(d);
      if (!f) return { ok: false, error };
      if (d.property === 'reset_color') f.filterSettings = { ...f.filterSettings, key_color_type: 'green' };
      return chromaSchema(d.sourceName, f);
    },
    GetRelayStatus: () => st.relay,
    SetRelayServer: (d) => {
      if (!d.server) return { ok: false, error: 'server is missing' };
      Object.assign(st.relay, { server: d.server, link: 'disconnected', pairingPending: false });
      return { ok: true };
    },
    StartRelayPairing: () => {
      if (!st.relay.server) return { ok: false, error: "set CTD Relay's address first" };
      Object.assign(st.relay, {
        link: 'pairing', pairingPending: true, pairingCode: 'K7Q2-9XMA', approveUrl: 'https://relay.example.invalid/approve',
      });
      return { ok: true };
    },
    DisconnectRelay: () => {
      Object.assign(st.relay, { link: 'disconnected', pairingPending: false, profiles: [], profileId: '' });
      return { ok: true };
    },
    SetRelayProfile: (d) => {
      if (!st.relay.profiles.some((p) => p.id === d.profileId)) return { ok: false, error: 'no such profile' };
      st.relay.profileId = d.profileId;
      return { ok: true };
    },
    GetFeeds: () => ({
      feeds: [
        { sourceName: 'CTD cam A', state: 'LIVE', width: 1920, height: 1080, fps: 29.97, decoder: 'videotoolbox' },
        { sourceName: 'CTD cam B', state: 'NO SIGNAL', width: 0, height: 0, fps: 0, decoder: '' },
      ],
    }),
    ReconnectFeed: () => ({ ok: true }),
    GetSyncGroups: () => ({
      groups: [{
        name: 'stage', autoSync: false, live: false,
        members: [
          { sourceName: 'CTD cam A', kind: 'timecode', state: 'locked', timecode: '10:00:00:00', delayMs: 0, reference: true },
          { sourceName: 'Mic', kind: 'local', state: 'locked', delayMs: 120, nudgeMs: 0,
            ...(st.sync.pending ? { pendingDelayMs: 140 } : {}) },
        ],
      }],
    }),
    SyncGroupNow: () => {
      st.sync.pending = false;
      return { ok: true };
    },
    NudgeSyncSource: () => ({ ok: true }),
    GetProgramScenes: () => ({
      scenes: [
        { canvas: 'landscape', scene: st.program, sceneUuid: 'uuid-0', scenes: [] },
        { canvas: 'vertical', scene: 'Vertical Cam', sceneUuid: 'vuuid-0', scenes: [] },
      ],
    }),
  };

  const handlers = {
    GetVersion: () => ({ obsVersion: '33.0.1', obsWebSocketVersion: '5.5.4', rpcVersion: 1 }),
    GetStats: () => ({ cpuUsage: 12.5, memoryUsage: 812, activeFps: 30, renderSkippedFrames: 0, outputSkippedFrames: 0 }),
    GetStudioModeEnabled: () => ({ studioModeEnabled: st.studio }),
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
    GetSceneItemList: (d) => ({ sceneItems: st.items[d.sceneName] || [] }),
    SetSceneItemEnabled: (d) => {
      const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
      if (!item) throw [600, 'No scene item'];
      item.sceneItemEnabled = d.sceneItemEnabled;
      emit('SceneItemEnableStateChanged', d);
    },
    SetSceneItemLocked: (d) => {
      const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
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
    GetStreamStatus: () => ({
      outputActive: st.streaming, outputTimecode: '00:00:05.000', outputBytes: 1000, outputSkippedFrames: 0,
      outputTotalFrames: 150,
    }),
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
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.4', rpcVersion: 1, authentication: { challenge, salt } } }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.op === 1) {
        const expected = b64sha(b64sha(password + salt) + challenge);
        if (msg.d.authentication !== expected) return ws.close(4009, 'Authentication failed.');
        identified = true;
        clients.add(ws);
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        return;
      }
      if (!identified) return ws.close(4007, 'Not identified');
      if (msg.op === 6) {
        const { requestType, requestId, requestData } = msg.d;
        calls.push({ requestType, requestData: requestData || {} });
        let status = { result: true, code: 100 };
        let responseData;
        try {
          if (!handlers[requestType]) throw [204, 'Unknown request type'];
          responseData = handlers[requestType](requestData || {});
        } catch (err) {
          const [code, comment] = Array.isArray(err) ? err : [500, String(err)];
          status = { result: false, code, comment };
        }
        ws.send(JSON.stringify({ op: 7, d: { requestType, requestId, requestStatus: status, responseData } }));
      }
    });
    ws.on('close', () => clients.delete(ws));
  });

  return {
    state: st,
    calls,
    emit,
    vendorEvent,
    handleUpgrade(req, socket, head) {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    // CTD Relay approved the pairing
    approvePairing() {
      Object.assign(st.relay, {
        link: 'connected', pairingPending: false, pairingCode: '', approveUrl: '', message: 'Connected',
        profiles: [{ id: 'p1', name: 'Sunday service', status: 'live' }, { id: 'p2', name: 'Rehearsal', status: '' }],
      });
    },
    meters() {
      emit('InputVolumeMeters', { inputs: [{ inputName: 'Mic', inputLevelsMul: [[0.3, 0.5, 0.5], [0.3, 0.4, 0.4]] }] });
    },
    close() {
      for (const ws of clients) ws.terminate();
      wss.close();
    },
  };
}
