// Shared OBS state in the store, kept current from events (and light polling for outputs and stats).
// Keys: studio, program, preview, scenes, stream, record, replay, stats. Panels read these instead of asking
// OBS again; anything panel-specific stays in the panel.

export function syncObsState({ obs, store }) {
  let timers = [];
  let lastStreamBytes = null;

  async function loadScenes() {
    const r = await obs.call('GetSceneList').catch(() => null);
    if (!r) return;
    store.set('program', r.currentProgramSceneName || '');
    store.set('preview', store.get('studio') ? r.currentPreviewSceneName || '' : '');
    // OBS lists the top scene last; show it first, as OBS's own Scenes dock does
    store.set('scenes', [...(r.scenes || [])].sort((a, b) => b.sceneIndex - a.sceneIndex));
  }

  async function loadStudio() {
    const r = await obs.call('GetStudioModeEnabled').catch(() => null);
    if (r) setStudio(r.studioModeEnabled);
  }

  function setStudio(on) {
    store.set('studio', !!on);
    if (on) loadScenes();
    else store.set('preview', '');
  }

  async function loadOutputs() {
    const [stream, record, replay] = await Promise.all([
      obs.call('GetStreamStatus').catch(() => null),
      obs.call('GetRecordStatus').catch(() => null),
      obs.call('GetReplayBufferStatus').catch(() => null),
    ]);
    if (stream) {
      let kbps = 0;
      if (stream.outputActive) {
        if (lastStreamBytes !== null) kbps = Math.max(0, ((stream.outputBytes - lastStreamBytes) * 8) / 1000);
        lastStreamBytes = stream.outputBytes;
      } else lastStreamBytes = null;
      store.set('stream', {
        active: !!stream.outputActive, reconnecting: !!stream.outputReconnecting, timecode: stream.outputTimecode || '',
        kbps, skipped: stream.outputSkippedFrames || 0, total: stream.outputTotalFrames || 0,
        congestion: stream.outputCongestion || 0,
      });
    }
    if (record) {
      store.set('record', {
        active: !!record.outputActive, paused: !!record.outputPaused, timecode: record.outputTimecode || '',
        bytes: record.outputBytes || 0,
      });
    }
    store.set('replay', { active: !!(replay && replay.outputActive) });
  }

  async function loadStats() {
    const s = await obs.call('GetStats').catch(() => null);
    if (s) store.set('stats', s);
  }

  obs.on('CurrentProgramSceneChanged', (d) => store.set('program', d.sceneName));
  obs.on('CurrentPreviewSceneChanged', (d) => store.set('preview', d.sceneName));
  for (const e of ['SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged']) obs.on(e, loadScenes);
  obs.on('StudioModeStateChanged', (d) => setStudio(d.studioModeEnabled));
  for (const e of ['StreamStateChanged', 'RecordStateChanged', 'ReplayBufferStateChanged']) obs.on(e, loadOutputs);

  obs.on('@connected', () => {
    loadStudio();
    loadScenes();
    loadOutputs();
    loadStats();
    for (const t of timers) clearInterval(t);
    timers = [setInterval(loadOutputs, 1000), setInterval(loadStats, 2000)];
  });
  obs.on('@disconnected', () => {
    for (const t of timers) clearInterval(t);
    timers = [];
  });

  return { loadScenes, loadOutputs };
}
