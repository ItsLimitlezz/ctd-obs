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
    encoders: {
      stream: { encoderId: 'obs_x264', settings: { rate_control: 'CBR', bitrate: 6000, keyint_sec: 2, preset: 'veryfast', profile: 'high', tune: '' } },
      record: { encoderId: 'obs_x264', settings: { rate_control: 'CRF', crf: 20, keyint_sec: 0, preset: 'veryfast', profile: '', tune: '' } },
    },
    globals: { 'BasicWindow/SwapScenesMode': true, 'BasicWindow/SceneDuplicationMode': true, 'BasicWindow/EditPropertiesMode': false },
  };
  const outputsActive = () => st.streaming || st.recording || st.replay;
  const nameTaken = (list, n) => list.some((x) => x.toLowerCase() === String(n).toLowerCase());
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

  const w4 = {
    GetCapabilities: () => ({
      requests: ['GetEncoderList', 'GetOutputEncoderSettings', 'SetOutputEncoderSettings', 'GetGlobalConfig', 'SetGlobalConfig',
        'RenameProfile', 'DuplicateProfile', 'ExportProfile', 'ImportProfile', 'RemoveSceneCollection', 'RenameSceneCollection',
        'DuplicateSceneCollection', 'ExportSceneCollection', 'ImportSceneCollection'],
    }),
    GetEncoderList: () => ({
      encoders: [
        { id: 'obs_x264', name: 'x264', codec: 'h264', type: 'video' },
        { id: 'ffmpeg_aac', name: 'FFmpeg AAC', codec: 'aac', type: 'audio' },
      ],
    }),
    GetOutputEncoderSettings: (d) => st.encoders[d.output] || { encoderId: '', settings: {} },
    SetOutputEncoderSettings: (d) => {
      if (outputsActive()) throw [500, 'Outputs are active'];
      st.encoders[d.output] = { encoderId: d.encoderId, settings: d.settings };
      return { ok: true };
    },
    GetGlobalConfig: (d) => ({
      values: (d.items || []).map(({ section, name }) => ({ section, name, value: st.globals[`${section}/${name}`] ?? null })),
    }),
    SetGlobalConfig: (d) => {
      for (const { section, name, value } of d.items || []) st.globals[`${section}/${name}`] = value;
      return { ok: true };
    },
    RenameProfile: (d) => {
      if (!st.profiles[d.name] || nameTaken(Object.keys(st.profiles), d.newName)) throw [600, 'Bad name'];
      st.profiles[d.newName] = st.profiles[d.name];
      delete st.profiles[d.name];
      if (st.profile === d.name) st.profile = d.newName;
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return { ok: true };
    },
    DuplicateProfile: (d) => {
      if (!st.profiles[d.name] || nameTaken(Object.keys(st.profiles), d.newName)) throw [600, 'Bad name'];
      st.profiles[d.newName] = { ...st.profiles[d.name] };
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return { ok: true };
    },
    ExportProfile: (d) => ({ fileName: `${d.name}.zip`, mimeType: 'application/zip', data: Buffer.from('PK fake').toString('base64') }),
    ImportProfile: (d) => {
      if (nameTaken(Object.keys(st.profiles), d.name)) throw [600, 'Bad name'];
      st.profiles[d.name] = profileDefaults();
      emit('ProfileListChanged', { profiles: Object.keys(st.profiles) });
      return { ok: true };
    },
    RemoveSceneCollection: (d) => {
      if (st.collections.length < 2) throw [600, 'Last collection'];
      st.collections = st.collections.filter((c) => c !== d.name);
      if (st.collection === d.name) st.collection = st.collections[0];
      emit('SceneCollectionListChanged', { sceneCollections: st.collections });
      return { ok: true };
    },
    RenameSceneCollection: (d) => {
      if (nameTaken(st.collections, d.newName)) throw [600, 'Bad name'];
      st.collections = st.collections.map((c) => (c === d.name ? d.newName : c));
      if (st.collection === d.name) st.collection = d.newName;
      emit('SceneCollectionListChanged', { sceneCollections: st.collections });
      return { ok: true };
    },
    DuplicateSceneCollection: (d) => {
      if (nameTaken(st.collections, d.newName)) throw [600, 'Bad name'];
      st.collections.push(d.newName);
      emit('SceneCollectionListChanged', { sceneCollections: st.collections });
      return { ok: true };
    },
    ExportSceneCollection: (d) => ({ fileName: `${d.name}.json`, mimeType: 'application/json', data: Buffer.from('{}').toString('base64') }),
    ImportSceneCollection: (d) => {
      if (nameTaken(st.collections, d.name)) throw [600, 'Bad name'];
      st.collections.push(d.name);
      emit('SceneCollectionListChanged', { sceneCollections: st.collections });
      return { ok: true };
    },
  };

  const vendor = {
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
    GetSourceScreenshot: () => ({ imageData: JPEG }),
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
      const fn = vendor[d.requestType] || (st.w4vendor ? w4[d.requestType] : undefined);
      if (d.vendorName !== 'ctd' || !fn) throw [100, 'No such vendor request'];
      return { vendorName: 'ctd', requestType: d.requestType, responseData: fn(d.requestData || {}) };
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
