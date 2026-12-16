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
    // profile.ini; GetProfileParameter / SetProfileParameter
    profile: { Audio: { SampleRate: '48000', ChannelSetup: 'Stereo' } },
    // does the CTD plugin answer GetInputMono / SetInputMono? (obs-websocket itself has no mono request)
    monoSupported: true,
  };
  const calls = [];
  const failNext = new Set(); // request types to refuse once (tests)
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
  // an input that has audio, or OBS's "doesn't support audio" / "not found" errors
  const audioInput = (name) => {
    const i = input(name);
    if (!i) throw [600, 'No input was found'];
    if (!i.audio) throw [604, 'The specified input does not support audio'];
    return i;
  };
  const sceneItem = (d) => {
    const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
    if (!item) throw [600, 'No scene item'];
    return item;
  };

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
