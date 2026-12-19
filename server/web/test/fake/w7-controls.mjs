// Lane W7's mock requests: Controls, Scene Transitions (add/rename/remove, T-bar), Studio Mode (duplicate scene), Logs.
// Everything here is additive; the transition list's shape (kind, fixed, configurable) lives in fake-obs.mjs.
// helpers.older(true) plays an older plugin that hasn't got those requests.

const MINE = ['GetCurrentLog', 'CreateTransition', 'RemoveTransition', 'RenameTransition'];

export default ({ state, emit }) => {
  const info = (name) => {
    const i = state.transitionInfo[name] || { kind: 'unknown_transition', fixed: false, configurable: false };
    return { transitionKind: i.kind, transitionFixed: i.fixed, transitionConfigurable: i.configurable };
  };
  return {
  // announced in the plugin's GetCapabilities; helpers.older(true) takes them away again (an older plugin)
  capabilities: { requests: MINE },
  state: {
    // what OBS says about each transition beyond its name (W7's panel shows Cut without a duration, Properties for Fade)
    transitionInfo: {
      Cut: { kind: 'cut_transition', fixed: true, configurable: false },
      Fade: { kind: 'fade_transition', fixed: false, configurable: true },
    },
    tbar: 0,
    replay: false,
    lag: false, // helpers.lag(true): GetStats reports render and encode lag (core reports none)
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
  },
  requests: {
    GetSceneTransitionList: (d, api, next) => {
      const r = next(d);
      return { ...r, transitions: r.transitions.map((t) => ({ ...t, ...info(t.transitionName) })) };
    },
    GetCurrentSceneTransition: (d, api, next) => {
      const r = next(d);
      return { ...r, ...info(r.transitionName) };
    },
    // OBS's Stats window numbers; lag only when a test asks for it (helpers.lag)
    GetStats: (d, api, next) => ({
      ...next(d), availableDiskSpace: 52000, averageFrameRenderTime: 2.4, renderTotalFrames: 1000, outputTotalFrames: 1000,
      ...(state.lag ? { renderSkippedFrames: 3, outputSkippedFrames: 1 } : {}),
    }),
    // congestion, a dropped-frames override (state.dropped) and output sizes on W10's stream and output requests
    GetStreamStatus: (d, api, next) => ({
      ...next(d), outputCongestion: state.congestion || 0,
      ...(state.dropped !== undefined ? { outputSkippedFrames: state.dropped } : {}),
    }),
    GetOutputList: (d, api, next) => ({
      outputs: next(d).outputs.map((o) => ({
        ...o, ...(o.outputName === 'vertical_canvas_stream' ? { outputWidth: 1080, outputHeight: 1920 } : { outputWidth: 1920, outputHeight: 1080 }),
      })),
    }),
    GetTransitionKindList: () => ({ transitionKinds: ['cut_transition', 'fade_transition', 'swipe_transition', 'slide_transition'] }),
    SetTBarPosition: (d) => {
      if (!state.studio) throw [506, 'Studio mode is not active'];
      state.tbar = d.position;
    },
    ReleaseTBar: () => {
      if (!state.studio) throw [506, 'Studio mode is not active'];
      if (state.tbar >= 0.98) {
        const old = state.program;
        state.program = state.preview;
        state.preview = old;
        emit('CurrentProgramSceneChanged', { sceneName: state.program });
        emit('CurrentPreviewSceneChanged', { sceneName: state.preview });
        emit('SceneTransitionEnded', { transitionName: state.transition });
        state.tbar = 0;
      }
    },
    CreateScene: (d) => {
      if (state.scenes.includes(d.sceneName)) throw [601, 'A scene with that name already exists'];
      state.scenes.push(d.sceneName);
      state.items[d.sceneName] = [];
      emit('SceneCreated', { sceneName: d.sceneName });
    },
    CreateSceneItem: (d) => {
      const list = state.items[d.sceneName];
      const sceneItemId = list.length + 1;
      list.push({
        sceneItemId, sourceName: d.sourceName, sceneItemEnabled: d.sceneItemEnabled !== false, sceneItemLocked: false,
        sceneItemIndex: list.length,
      });
      return { sceneItemId };
    },
    StartReplayBuffer: () => {
      state.replay = true;
      emit('ReplayBufferStateChanged', { outputActive: true });
    },
    StopReplayBuffer: () => {
      state.replay = false;
      emit('ReplayBufferStateChanged', { outputActive: false });
    },
    SaveReplayBuffer: () => {
      if (!state.replay) throw [501, 'The replay buffer is not active'];
      emit('ReplayBufferSaved', { savedReplayPath: '/recordings/replay.mkv' });
    },
  },
  vendor: {
    GetCurrentLog: (d) => {
      if (!state.vendorLog) throw [100, 'No such vendor request'];
      // asked the plugin's real way ({maxBytes}): its real answer, {ok, fileName, text, truncated}, or {ok: false, error}
      if (d.maxBytes !== undefined) {
        if (state.logMissing) return { ok: false, error: 'no log file' };
        const text = state.log.map((l) => `${l}\n`).join('');
        const cut = text.length > d.maxBytes ? text.slice(text.indexOf('\n', text.length - d.maxBytes) + 1) : text;
        return { ok: true, fileName: '2026-12-19 12-00-00.txt', text: cut, truncated: cut.length < text.length };
      }
      if (d.sinceOffset !== undefined) return { lines: state.log.slice(d.sinceOffset), offset: state.log.length };
      return { lines: state.log.slice(-(d.tail || 500)), offset: state.log.length };
    },
    CreateTransition: (d) => {
      if (state.transitions.includes(d.transitionName)) return { ok: false, error: 'name taken' };
      state.transitions.push(d.transitionName);
      state.transitionInfo[d.transitionName] = { kind: d.transitionKind, fixed: d.transitionKind === 'cut_transition', configurable: true };
      return { ok: true };
    },
    RemoveTransition: (d) => {
      state.transitions = state.transitions.filter((n) => n !== d.transitionName);
      delete state.transitionInfo[d.transitionName];
      if (state.transition === d.transitionName) state.transition = state.transitions[0];
      return { ok: true };
    },
    RenameTransition: (d) => {
      state.transitions = state.transitions.map((n) => (n === d.transitionName ? d.newTransitionName : n));
      state.transitionInfo[d.newTransitionName] = state.transitionInfo[d.transitionName];
      delete state.transitionInfo[d.transitionName];
      if (state.transition === d.transitionName) state.transition = d.newTransitionName;
      return { ok: true };
    },
  },
  helpers: {
    lag: (on = true) => { state.lag = !!on; },
    older: (on = true) => {
      state.vendorLog = !on;
      state.vendorTransitions = !on;
      const list = state.capabilities.requests;
      for (const name of MINE) {
        const i = list.indexOf(name);
        if (on && i >= 0) list.splice(i, 1);
        if (!on && i < 0) list.push(name);
      }
    },
  },
  };
};
