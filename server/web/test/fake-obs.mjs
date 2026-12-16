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
    const item = (st.items[d.sceneName] || []).find((i) => i.sceneItemId === d.sceneItemId);
    if (!item) throw [600, 'No scene item'];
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
    GetStats: () => ({
      cpuUsage: 12.5, memoryUsage: 812, availableDiskSpace: 52000, activeFps: 29.97, averageFrameRenderTime: 2.4,
      renderSkippedFrames: 3, renderTotalFrames: 1000, outputSkippedFrames: 1, outputTotalFrames: 1000,
    }),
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
      if (!st.studio) throw [506, 'Studio mode is not active'];
      const old = st.program;
      st.program = st.preview;
      st.preview = old;
      emit('CurrentProgramSceneChanged', { sceneName: st.program });
      emit('CurrentPreviewSceneChanged', { sceneName: st.preview });
      emit('SceneTransitionEnded', { transitionName: st.transition });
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
      list.push({ sceneItemId, sourceName: d.sourceName, sceneItemEnabled: d.sceneItemEnabled !== false, sceneItemLocked: false, sceneItemIndex: list.length, sceneItemTransform: makeTransform({}) });
      return { sceneItemId };
    },
    GetSourceScreenshot: () => ({ imageData: JPEG }),
    GetStreamStatus: () => {
      // about 6 Mb/s since the fake started, whoever asks and how often
      if (st.streaming) st.streamBytes = Math.round(((Date.now() - started) / 1000) * 750000);
      return {
        outputActive: st.streaming, outputReconnecting: false, outputTimecode: '00:00:05.000',
        outputCongestion: st.congestion || 0,
        outputBytes: st.streaming ? st.streamBytes : 1000, outputSkippedFrames: st.dropped !== undefined ? st.dropped : st.streaming ? 3 : 0,
        outputTotalFrames: st.streaming ? 1500 : 150,
      };
    },
    GetOutputList: () => ({
      outputs: [
        { outputName: 'simple_stream', outputKind: 'rtmp_output', outputWidth: 1920, outputHeight: 1080, outputActive: st.streaming },
        ...(st.verticalStream ? [{ outputName: 'vertical_canvas_stream', outputKind: 'rtmp_output', outputWidth: 1080, outputHeight: 1920,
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
