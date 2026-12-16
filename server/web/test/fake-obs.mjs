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
    ],
    transitions: [
      { transitionName: 'Cut', transitionKind: 'cut_transition', transitionFixed: true, transitionConfigurable: false },
      { transitionName: 'Fade', transitionKind: 'fade_transition', transitionFixed: false, transitionConfigurable: true },
    ],
    tbar: 0,
    replay: false,
    // set false to play an older server without the CTD vendor requests W7 needs
    vendorLog: true,
    vendorTransitions: true,
    log: [
      '12:00:01.000: CTD OBS 33.0.1 (linux)',
      '12:00:01.100: [ctd] relay link: connected to 203.0.113.9:30080',
      '12:00:02.000: warning: Encoder buffer is filling up',
      '12:00:03.000: rtmp_custom: connecting to rtmp://live.example.invalid/app/live_123456789_abcdefghijklmnopqrstuvwx',
      '12:00:04.000: error: Failed to open the capture device',
      '12:00:05.000: [ctd] pairing token=ZXhhbXBsZXRva2Vu1234567890abcdef ok',
    ],
    outputs: [
      { outputName: 'adv_stream', outputKind: 'rtmp_output', outputWidth: 1920, outputHeight: 1080, outputActive: false },
      { outputName: 'adv_file_output', outputKind: 'ffmpeg_muxer', outputWidth: 1920, outputHeight: 1080, outputActive: false },
      { outputName: 'CTD landscape', outputKind: 'ctd_landscape_output', outputWidth: 1920, outputHeight: 1080, outputActive: false },
      { outputName: 'CTD vertical', outputKind: 'ctd_vertical_output', outputWidth: 1080, outputHeight: 1920, outputActive: false },
    ],
    bytes: 0,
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
  };
  const calls = [];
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
  const outputActive = (o) => (o.outputName === 'adv_stream' ? st.streaming : o.outputName === 'adv_file_output' ? st.recording : !!o.active);
  const input = (name) => st.inputs.find((i) => i.inputName === name);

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
    GetCtdCapabilities: () => ({
      requests: [
        ...(st.vendorLog ? ['GetCurrentLog'] : []),
        ...(st.vendorTransitions ? ['CreateTransition', 'RemoveTransition', 'RenameTransition'] : []),
      ],
    }),
    GetCurrentLog: (d) => {
      if (!st.vendorLog) throw [100, 'No such vendor request'];
      if (d.sinceOffset !== undefined) {
        return { lines: st.log.slice(d.sinceOffset), offset: st.log.length };
      }
      return { lines: st.log.slice(-(d.tail || 500)), offset: st.log.length };
    },
    CreateTransition: (d) => {
      if (st.transitions.some((t) => t.transitionName === d.transitionName)) return { ok: false, error: 'name taken' };
      st.transitions.push({ transitionName: d.transitionName, transitionKind: d.transitionKind, transitionFixed: d.transitionKind === 'cut_transition', transitionConfigurable: true });
      return { ok: true };
    },
    RemoveTransition: (d) => {
      st.transitions = st.transitions.filter((t) => t.transitionName !== d.transitionName);
      if (st.transition === d.transitionName) st.transition = st.transitions[0].transitionName;
      return { ok: true };
    },
    RenameTransition: (d) => {
      const t = st.transitions.find((x) => x.transitionName === d.transitionName);
      t.transitionName = d.newTransitionName;
      if (st.transition === d.transitionName) st.transition = d.newTransitionName;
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
    GetStats: () => ({
      cpuUsage: 12.5, memoryUsage: 812, availableDiskSpace: 52000, activeFps: 29.97, averageFrameRenderTime: 2.4,
      renderSkippedFrames: 3, renderTotalFrames: 1000, outputSkippedFrames: 1, outputTotalFrames: 1000,
    }),
    GetOutputList: () => ({ outputs: st.outputs.map((o) => ({ ...o, outputActive: outputActive(o) })) }),
    GetOutputStatus: (d) => {
      const o = st.outputs.find((x) => x.outputName === d.outputName);
      if (!o) throw [600, 'No output'];
      return { outputActive: outputActive(o), outputReconnecting: false, outputTimecode: '00:00:07.000', outputDuration: 7000, outputCongestion: 0, outputBytes: st.bytes, outputSkippedFrames: 0, outputTotalFrames: 210 };
    },
    StartReplayBuffer: () => {
      st.replay = true;
      emit('ReplayBufferStateChanged', { outputActive: true });
    },
    StopReplayBuffer: () => {
      st.replay = false;
      emit('ReplayBufferStateChanged', { outputActive: false });
    },
    SaveReplayBuffer: () => {
      if (!st.replay) throw [501, 'The replay buffer is not active'];
      emit('ReplayBufferSaved', { savedReplayPath: '/recordings/replay.mkv' });
    },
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
      if (!st.studio) throw [506, 'Studio mode is not active'];
      const old = st.program;
      st.program = st.preview;
      st.preview = old;
      emit('CurrentProgramSceneChanged', { sceneName: st.program });
      emit('CurrentPreviewSceneChanged', { sceneName: st.preview });
      emit('SceneTransitionEnded', { transitionName: st.transition });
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
      transitions: st.transitions.map((t) => ({ ...t })),
    }),
    GetTransitionKindList: () => ({ transitionKinds: ['cut_transition', 'fade_transition', 'swipe_transition', 'slide_transition'] }),
    GetCurrentSceneTransition: () => {
      const t = st.transitions.find((x) => x.transitionName === st.transition);
      return { transitionName: st.transition, transitionKind: t.transitionKind, transitionFixed: t.transitionFixed, transitionDuration: st.duration };
    },
    SetCurrentSceneTransition: (d) => {
      if (!st.transitions.some((t) => t.transitionName === d.transitionName)) throw [600, 'No transition'];
      st.transition = d.transitionName;
      emit('CurrentSceneTransitionChanged', { transitionName: d.transitionName });
    },
    SetCurrentSceneTransitionDuration: (d) => {
      st.duration = d.transitionDuration;
      emit('CurrentSceneTransitionDurationChanged', { transitionDuration: d.transitionDuration });
    },
    SetTBarPosition: (d) => {
      if (!st.studio) throw [506, 'Studio mode is not active'];
      st.tbar = d.position;
    },
    ReleaseTBar: () => {
      if (!st.studio) throw [506, 'Studio mode is not active'];
      if (st.tbar >= 0.98) handlers.TriggerStudioModeTransition();
      st.tbar = st.tbar >= 0.98 ? 0 : st.tbar;
    },
    CreateScene: (d) => {
      if (st.scenes.includes(d.sceneName)) throw [601, 'A scene with that name already exists'];
      st.scenes.push(d.sceneName);
      st.items[d.sceneName] = [];
      emit('SceneCreated', { sceneName: d.sceneName });
    },
    CreateSceneItem: (d) => {
      const list = st.items[d.sceneName];
      const sceneItemId = list.length + 1;
      list.push({ sceneItemId, sourceName: d.sourceName, sceneItemEnabled: d.sceneItemEnabled !== false, sceneItemLocked: false, sceneItemIndex: list.length });
      return { sceneItemId };
    },
    SetSceneItemTransform: () => {},
    GetSourceScreenshot: () => ({ imageData: JPEG }),
    GetStreamStatus: () => {
      if (st.streaming) st.bytes += 62500; // 500 kb since the last call
      return {
        outputActive: st.streaming, outputReconnecting: false, outputTimecode: '00:00:05.000', outputDuration: 5000,
        outputCongestion: st.congestion || 0, outputBytes: st.bytes, outputSkippedFrames: st.dropped || 0, outputTotalFrames: 150,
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
        profiles: [{ id: 'p1', name: 'Sunday service', status: 'live' }, { id: 'p2', name: 'Rehearsal', status: '' }],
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
