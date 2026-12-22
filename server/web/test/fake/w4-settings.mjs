// Lane W4's fake obs-websocket requests: Settings, Profiles and Scene Collections (loaded by ../fake-obs.mjs).
// obs-websocket's profile, profile-parameter, video, record-directory and scene-collection requests, and the CTD
// plugin's requests from plugins/ctd-live-source/docs/api.md (W5: Properties schema for encoders and services, profiles and
// collections, capabilities, global config, ResetOutputs).
//   state.w4vendor = false  an older CTD plugin without those vendor requests
//   state.hooks = true      a CTD OBS with its frontend hooks (scene collection rename/remove, ResetOutputs)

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

export default ({ state: st, emit }) => {
  const outputsActive = () => st.streaming || st.recording || st.replay;
  const nameTaken = (list, n) => list.some((x) => x.toLowerCase() === String(n).toLowerCase());
  // the CTD plugin's requests for Settings, Profiles and Scene Collections (W5, plugins/ctd-live-source/docs/api.md)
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
    // other lanes add their names and hooks through their plugin's `capabilities` (state.capabilities, fake-obs.mjs)
    GetCapabilities: () => {
      const extra = st.capabilities || { requests: [], hooks: {} };
      const hooks = Object.fromEntries(Object.entries(extra.hooks).map(([k, v]) => [k, typeof v === 'function' ? !!v() : !!v]));
      return ok({
        requests: [...new Set(['GetKinds', 'GetPropertiesSchema', 'SetPropertiesSettings', 'GetGlobalConfig', 'SetGlobalConfig', 'ResetOutputs',
          ...extra.requests])].map((name) => ({ name })),
        hooks: { ...hooks, sceneCollectionRename: !!st.hooks, sceneCollectionRemove: !!st.hooks, resetOutputs: !!st.hooks },
      });
    },
    // W4 answers for encoders and the rtmp_common service only; every other target goes on to the lane that owns it
    GetKinds: (d, next) => (d.target === 'encoder'
      ? ok({ kinds: [
        { kind: 'obs_x264', displayName: 'x264', deprecated: false, codec: 'h264', type: 'video' },
        { kind: 'ffmpeg_aac', displayName: 'FFmpeg AAC', deprecated: false, codec: 'aac', type: 'audio' },
      ] })
      : next(d)),
    GetPropertiesSchema: (d, next) => {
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
      if (!which) return next(d);
      const e = st.encoders[which];
      return ok({ target: 'encoder', kind: e.encoderId, name: which, deferUpdate: true, properties: X264_SCHEMA(), settings: { ...e.settings }, defaults: { rate_control: 'CBR', bitrate: 2500, keyint_sec: 0, preset: 'veryfast' }, maskedKeys: [] });
    },
    SetPropertiesSettings: (d, next) => {
      const which = d.target === 'encoder' && encoderFor(d);
      if (!which) return next(d);
      if (outputsActive()) return refuse('the output is active');
      Object.assign(st.encoders[which].settings, d.settings || {});
      return w4.GetPropertiesSchema(d, next);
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
  // an older plugin answers "No such vendor request"
  const vendor = Object.fromEntries(Object.entries(w4).map(([name, fn]) => [name, (d, api, next) => {
    if (!st.w4vendor) throw [100, 'No such vendor request'];
    return fn(d, next);
  }]));

  return {
    state: {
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
    },
    requests: {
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
    },
    vendor,
  };
};
