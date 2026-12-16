// A fake obs-websocket 5 server with the CTD plugin's vendor requests, for testing CTD OBS Web on its own.
// It keeps just enough state to answer like CTD OBS does and records what the page asked for (calls[]).

import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Plugins: every test/fake/*.mjs is loaded, so each lane keeps its mock requests in its own file (no shared edits).
// A plugin's default export is a function (api) → { state?, requests?, vendor?, helpers? }, or that object itself.
//   api = { state, emit(eventType, data), vendorEvent(eventType, data), calls }
//   state:    defaults merged into the shared state (keys already there are kept)
//   requests: { RequestType: (requestData, api) => responseData }   (throw [code, comment] to fail)
//   vendor:   { CtdVendorRequest: (requestData, api) => responseData }
//   helpers:  test helpers, reachable as fake.plugins.<file name>.<helper>
const fakeDir = join(dirname(fileURLToPath(import.meta.url)), 'fake');
const plugins = [];
for (const file of readdirSync(fakeDir).filter((f) => f.endsWith('.mjs')).sort()) {
  const mod = await import(pathToFileURL(join(fakeDir, file)).href);
  plugins.push({ name: file.replace(/\.mjs$/, ''), make: mod.default });
}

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
    canvas: { width: 1920, height: 1080 },
    transformSets: 0,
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
  const input = (name) => st.inputs.find((i) => i.inputName === name);
  const sceneItem = (d) => {
    const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
    if (!item) throw [600, 'No scene item'];
    return item;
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
      const fn = vendor[d.requestType];
      if (d.vendorName !== 'ctd' || !fn) throw [100, 'No such vendor request'];
      return { vendorName: 'ctd', requestType: d.requestType, responseData: fn(d.requestData || {}) };
    },
  };

  // plugins (test/fake/*.mjs)
  const api = { state: st, emit, vendorEvent, calls };
  const loaded = {};
  for (const { name, make } of plugins) {
    const p = (typeof make === 'function' ? make(api) : make) || {};
    for (const [k, v] of Object.entries(p.state || {})) if (!(k in st)) st[k] = v;
    for (const [type, fn] of Object.entries(p.requests || {})) {
      if (type === 'CallVendorRequest') throw new Error(`fake/${name}: add vendor requests under vendor, not CallVendorRequest`);
      handlers[type] = (d) => fn(d, api);
    }
    for (const [type, fn] of Object.entries(p.vendor || {})) vendor[type] = (d) => fn(d, api);
    loaded[name] = p.helpers || {};
  }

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
    plugins: loaded,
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
