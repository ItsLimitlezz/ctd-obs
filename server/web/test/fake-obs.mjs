// A fake obs-websocket 5 server with the CTD plugin's vendor requests, for testing CTD OBS Web on its own.
// It keeps just enough state to answer like CTD OBS does and records what the page asked for (calls[]).

import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

// a 2×2 grey JPEG
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

const b64sha = (s) => createHash('sha256').update(s).digest('base64');

// the per-input audio properties OBS keeps (Advanced Audio Properties)
function audioDefaults() {
  return {
    balance: 0.5,
    syncOffset: 0,
    monitor: 'OBS_MONITORING_TYPE_NONE',
    tracks: { 1: true, 2: false, 3: false, 4: false, 5: false, 6: false },
    mono: false,
  };
}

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
      { inputName: 'Mic', inputKind: 'pulse_input_capture', volumeDb: -6, muted: false, audio: true, ...audioDefaults() },
      { inputName: 'CTD cam A', inputKind: 'ctd_live_source', volumeDb: 0, muted: false, audio: true, ...audioDefaults() },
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
    // profile.ini; GetProfileParameter / SetProfileParameter
    profile: { Audio: { SampleRate: '48000', ChannelSetup: 'Stereo' } },
    // does the CTD plugin answer GetInputMono / SetInputMono? (obs-websocket itself has no mono request)
    monoSupported: true,
  };
  const calls = [];
  const failNext = new Set(); // request types to refuse once (tests)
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
  // an input that has audio, or OBS's "doesn't support audio" / "not found" errors
  const audioInput = (name) => {
    const i = input(name);
    if (!i) throw [600, 'No input was found'];
    if (!i.audio) throw [604, 'The specified input does not support audio'];
    return i;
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
    GetInputMono: (d) => {
      if (!st.monoSupported) throw [100, 'No such vendor request'];
      return { ok: true, mono: audioInput(d.inputName).mono };
    },
    SetInputMono: (d) => {
      if (!st.monoSupported) throw [100, 'No such vendor request'];
      const i = audioInput(d.inputName);
      i.mono = !!d.mono;
      vendorEvent('InputMonoChanged', { inputName: i.inputName, mono: i.mono });
      return { ok: true };
    },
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
      const i = audioInput(d.inputName);
      if (!(d.inputVolumeDb >= -100 && d.inputVolumeDb <= 26)) throw [402, 'inputVolumeDb is out of range'];
      i.volumeDb = d.inputVolumeDb;
      emit('InputVolumeChanged', { inputName: i.inputName, inputVolumeDb: i.volumeDb });
    },
    ToggleInputMute: (d) => {
      const i = input(d.inputName);
      i.muted = !i.muted;
      emit('InputMuteStateChanged', { inputName: i.inputName, inputMuted: i.muted });
      return { inputMuted: i.muted };
    },
    SetInputMute: (d) => {
      const i = audioInput(d.inputName);
      i.muted = !!d.inputMuted;
      emit('InputMuteStateChanged', { inputName: i.inputName, inputMuted: i.muted });
    },
    SetInputName: (d) => {
      const i = input(d.inputName);
      if (!i) throw [600, 'No input was found'];
      if (input(d.newInputName)) throw [601, 'A source with that name already exists'];
      i.inputName = d.newInputName;
      emit('InputNameChanged', { oldInputName: d.inputName, inputName: d.newInputName });
    },
    GetInputAudioBalance: (d) => ({ inputAudioBalance: audioInput(d.inputName).balance }),
    SetInputAudioBalance: (d) => {
      const i = audioInput(d.inputName);
      if (!(d.inputAudioBalance >= 0 && d.inputAudioBalance <= 1)) throw [402, 'inputAudioBalance is out of range'];
      i.balance = d.inputAudioBalance;
      emit('InputAudioBalanceChanged', { inputName: i.inputName, inputAudioBalance: i.balance });
    },
    GetInputAudioSyncOffset: (d) => ({ inputAudioSyncOffset: audioInput(d.inputName).syncOffset }),
    SetInputAudioSyncOffset: (d) => {
      const i = audioInput(d.inputName);
      if (!(d.inputAudioSyncOffset >= -950 && d.inputAudioSyncOffset <= 20000)) throw [402, 'inputAudioSyncOffset is out of range'];
      i.syncOffset = d.inputAudioSyncOffset;
      emit('InputAudioSyncOffsetChanged', { inputName: i.inputName, inputAudioSyncOffset: i.syncOffset });
    },
    GetInputAudioMonitorType: (d) => ({ monitorType: audioInput(d.inputName).monitor }),
    SetInputAudioMonitorType: (d) => {
      const i = audioInput(d.inputName);
      i.monitor = d.monitorType;
      emit('InputAudioMonitorTypeChanged', { inputName: i.inputName, monitorType: i.monitor });
    },
    GetInputAudioTracks: (d) => ({ inputAudioTracks: { ...audioInput(d.inputName).tracks } }),
    SetInputAudioTracks: (d) => {
      const i = audioInput(d.inputName);
      for (const [k, v] of Object.entries(d.inputAudioTracks || {})) {
        if (!(k in i.tracks)) throw [402, 'No such track'];
        i.tracks[k] = !!v;
      }
      emit('InputAudioTracksChanged', { inputName: i.inputName, inputAudioTracks: { ...i.tracks } });
    },
    GetProfileParameter: (d) => {
      const v = (st.profile[d.parameterCategory] || {})[d.parameterName];
      return { parameterValue: v ?? null, defaultParameterValue: null };
    },
    SetProfileParameter: (d) => {
      (st.profile[d.parameterCategory] ||= {})[d.parameterName] = d.parameterValue;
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
      const run = (requestType, requestData) => {
        calls.push({ requestType, requestData: requestData || {} });
        try {
          if (failNext.delete(requestType)) throw [500, 'refused'];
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
    failNext: (type) => failNext.add(type),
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
        profiles: [{ id: 'p1', name: 'Sunday service', status: 'live' }, { id: 'p2', name: 'Rehearsal', status: '' }],
      });
    },
    // n more audio inputs ("Audio 1" …), announced the way OBS does
    addAudioInputs(n, prefix = 'Audio') {
      for (let k = 1; k <= n; k++) {
        const inputName = `${prefix} ${k}`;
        st.inputs.push({ inputName, inputKind: 'ffmpeg_source', volumeDb: -(k % 12), muted: false, audio: true, ...audioDefaults() });
        emit('InputCreated', { inputName, inputKind: 'ffmpeg_source' });
      }
    },
    // one InputVolumeMeters event for every audio input: peak / magnitude as multipliers (not dB)
    metersAll({ magnitude = 0.2, peak = 0.4, channels = 2 } = {}) {
      emit('InputVolumeMeters', {
        inputs: st.inputs.filter((i) => i.audio).map((i) => ({
          inputName: i.inputName,
          inputLevelsMul: Array.from({ length: channels }, () => [magnitude, peak, peak]),
        })),
      });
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
