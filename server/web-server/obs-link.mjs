// The web server's own obs-websocket connection (loopback, with the password from CTD_OBS_WS_PASSWORD_FILE), for
// /healthz (is CTD OBS up, what are its outputs doing, fps, CPU, skipped frames, render time, recording) and for the
// seam Relay Max calls (server.mjs: /api/record, /api/logs). It reconnects by itself.

import { createHash } from 'node:crypto';
import WebSocket from 'ws';

const b64sha = (s) => createHash('sha256').update(s).digest('base64');
// a recording's file name only, never its folder (the folder is the server's; Relay shows the name)
const baseName = (p) => (typeof p === 'string' ? p.split(/[\\/]/).pop().replace(/[^\x20-\x7e]/g, '').slice(0, 200) : '');

export function obsAuth(password, { challenge, salt }) {
  return b64sha(b64sha(password + salt) + challenge);
}

export function createObsLink({ url, password, log = () => {}, pollMs = 2000, soonMs = 250, startGraceMs = 120_000, frozenMs = 12_000, now = Date.now }) {
  const startedAt = now();
  let ws = null;
  let identified = false;
  let everUp = false;
  let stopped = false;
  let nextId = 1;
  const pending = new Map();
  let health = { fps: 0, cpu: 0, skippedFrames: 0, outputs: { landscape: 'stopped', vertical: 'stopped' } };
  let lastFile = ''; // the last recording's file name (RecordStateChanged / StopRecord)
  let pollTimer = null;
  let retryTimer = null;
  let supervisedSeen = false; // the plugin has answered GetSupervisedState as supervised
  // a CTD OBS that hangs keeps its connection open: when it last answered, and when it last drew a new frame
  let answeredAt = 0;
  let drewAt = 0;
  let frames = null;
  let frozenSaid = false;
  let soonTimer = null; // a quicker look while the plugin hasn't said what OBS draws with yet (CTD OBS still loading)

  const call = (requestType, requestData = {}) =>
    new Promise((resolve, reject) => {
      if (!ws || !identified) return reject(new Error('not connected'));
      const requestId = String(nextId++);
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`${requestType} timed out`));
      }, 5000);
      pending.set(requestId, { resolve, reject, timer });
      ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });

  // 'off': the vertical canvas is switched off (no GPU: Relay makes the vertical from the landscape)
  const SUPERVISED_STATES = new Set(['live', 'reconnecting', 'starting', 'stopped', 'unset', 'error', 'off']);
  const RENDERERS = new Set(['software', 'gpu']);
  // one printable line of at most 120 characters (Relay Pro's card shows it as a tooltip)
  const rendererName = (v) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, ' ').slice(0, 120) : '');

  // a canvas's stream state from the CTD plugin's GetProgramScenes entry
  const canvasState = (entry) => {
    if (!entry) return 'stopped';
    const streams = (entry.outputs || []).filter((o) => o.kind === 'stream');
    if (streams.some((o) => o.state === 'live')) return 'live';
    if (streams.some((o) => o.state === 'reconnecting')) return 'reconnecting';
    return entry.streaming ? 'live' : 'stopped';
  };

  async function poll() {
    try {
      const stats = await call('GetStats').catch((err) => {
        if (err.code !== undefined) answeredAt = drewAt = now(); // refused (busy with a scene collection): it's alive
        throw err;
      });
      answeredAt = now();
      if (stats.renderTotalFrames === undefined || stats.renderTotalFrames !== frames) drewAt = answeredAt;
      frames = stats.renderTotalFrames;
      const next = {
        fps: Math.round((stats.activeFps || 0) * 100) / 100,
        cpu: Math.round((stats.cpuUsage || 0) * 10) / 10,
        skippedFrames: (stats.renderSkippedFrames || 0) + (stats.outputSkippedFrames || 0),
        // Relay Max's health view: what OBS takes to draw a frame, frames it couldn't draw in time (render lag) or
        // encode in time (encode lag), and its memory
        renderTimeMs: Math.round((stats.averageFrameRenderTime || 0) * 100) / 100,
        renderLagged: stats.renderSkippedFrames || 0,
        encodeLagged: stats.outputSkippedFrames || 0,
        memoryMb: Math.round(stats.memoryUsage || 0),
        outputs: { ...health.outputs },
      };
      try {
        const r = await call('GetRecordStatus');
        next.record = { active: !!r.outputActive, paused: !!r.outputPaused, timecode: typeof r.outputTimecode === 'string' ? r.outputTimecode.slice(0, 16) : '',
          // OBS's outputBytes: what the recording has been given to write so far (packets handed to its file writer,
          // which buffers them), NOT what has reached the disk. It stands still when no data reaches the recording;
          // it keeps growing for a while when the disk is stuck. null when not recording or when OBS doesn't say.
          bytes: r.outputActive && Number.isSafeInteger(r.outputBytes) && r.outputBytes >= 0 ? r.outputBytes : null };
      } catch {
        // left out
      }
      // the frame rate OBS is set to (fps above is what it really draws): Relay compares the two
      try {
        const v = await call('GetVideoSettings');
        if (v && v.fpsNumerator > 0 && v.fpsDenominator > 0)
          next.fpsTarget = Math.round((v.fpsNumerator / v.fpsDenominator) * 100) / 100;
      } catch {
        // left out
      }
      // Relay Max: the CTD plugin's own state per output when it reports one (GetSupervisedState, plugin #84):
      // live | reconnecting | starting | stopped (by a person) | unset | error, as Relay's card reads them
      let supervised = null;
      try {
        const r = await call('CallVendorRequest', { vendorName: 'ctd', requestType: 'GetSupervisedState', requestData: {} });
        const d = r.responseData || {};
        const o = d.supervised && d.outputs;
        if (o && SUPERVISED_STATES.has(o.landscape && o.landscape.state) && SUPERVISED_STATES.has(o.vertical && o.vertical.state))
          supervised = { landscape: o.landscape.state, vertical: o.vertical.state };
        // what OBS draws with (plugin: renderer "software" | "gpu", rendererName): Relay's card says "Software
        // rendering (no GPU)" for "software"; anything else is left out
        if (d.supervised) supervisedSeen = true;
        if (d.supervised && typeof d.verticalCanvas === 'boolean') next.verticalCanvas = d.verticalCanvas;
        if (d.supervised && RENDERERS.has(d.renderer)) {
          next.renderer = d.renderer;
          next.rendererName = rendererName(d.rendererName);
        }
      } catch {
        // an older plugin, or not supervised: read the outputs as before
      }
      if (supervised) {
        next.outputs = supervised;
      } else try {
        const r = await call('CallVendorRequest', { vendorName: 'ctd', requestType: 'GetProgramScenes', requestData: {} });
        const scenes = (r.responseData && r.responseData.scenes) || [];
        next.outputs.landscape = canvasState(scenes.find((s) => s.canvas === 'landscape'));
        next.outputs.vertical = canvasState(scenes.find((s) => s.canvas === 'vertical'));
      } catch {
        const s = await call('GetStreamStatus').catch(() => null);
        next.outputs.landscape = s && s.outputActive ? 'live' : 'stopped';
      }
      health = next;
      // supervised and still loading (no renderer yet): look again in 250 ms, not at the next 2 s poll, so /healthz
      // has renderer and verticalCanvas as soon as CTD OBS knows them (Relay Pro decides its vertical from them)
      if (supervisedSeen && !next.renderer && !soonTimer && !stopped)
        soonTimer = setTimeout(() => {
          soonTimer = null;
          if (identified) poll();
        }, soonMs);
    } catch {
      // the connection's close handler deals with it
    }
  }

  function connect() {
    if (stopped) return;
    ws = new WebSocket(url, 'obswebsocket.json');
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.op === 0) {
        // Outputs (1 << 6): a recording's start/stop and its file; Vendors (1 << 9): the vertical canvas's
        // enabled_changed makes /healthz follow its switch at once
        const d = { rpcVersion: 1, eventSubscriptions: (1 << 6) | (1 << 9) };
        if (msg.d.authentication) d.authentication = obsAuth(password, msg.d.authentication);
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (msg.op === 2) {
        identified = true;
        answeredAt = drewAt = now();
        frames = null;
        if (!everUp) log('info', 'connected to CTD OBS (obs-websocket)');
        everUp = true;
        poll();
        pollTimer = setInterval(poll, pollMs);
      } else if (msg.op === 5 && msg.d && msg.d.eventType === 'RecordStateChanged') {
        const e = msg.d.eventData || {};
        if (e.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED' && e.outputPath) lastFile = baseName(e.outputPath);
        if (identified) poll();
      } else if (msg.op === 5) {
        // the vertical canvas switched on or off: read it now, not at the next poll (Relay Pro makes or stops its
        // own vertical from /healthz verticalCanvas)
        const e = msg.d && msg.d.eventData;
        if (msg.d && msg.d.eventType === 'VendorEvent' && e && e.vendorName === 'aitum-vertical-canvas' &&
            e.eventType === 'enabled_changed' && identified)
          poll();
      } else if (msg.op === 7) {
        const p = pending.get(msg.d.requestId);
        if (!p) return;
        pending.delete(msg.d.requestId);
        clearTimeout(p.timer);
        if (msg.d.requestStatus && msg.d.requestStatus.result) p.resolve(msg.d.responseData || {});
        else p.reject(Object.assign(new Error((msg.d.requestStatus && msg.d.requestStatus.comment) || msg.d.requestType), { code: msg.d.requestStatus && msg.d.requestStatus.code }));
      }
    });
    ws.on('close', (code) => {
      if (code === 4009) log('error', "obs-websocket refused the password in CTD_OBS_WS_PASSWORD_FILE");
      identified = false;
      clearInterval(pollTimer);
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('closed'));
      }
      pending.clear();
      if (!stopped) retryTimer = setTimeout(connect, 1000);
    });
    ws.on('error', () => {}); // close follows
  }

  connect();

  return {
    // connected, but nothing has been answered, or no new frame drawn, for frozenMs: it hangs
    frozen() {
      const is = identified && now() - Math.min(answeredAt, drewAt) > frozenMs;
      if (is && !frozenSaid) log('error', 'CTD OBS is connected but frozen: /healthz stays silent until it moves again');
      if (!is && frozenSaid && identified) log('info', 'CTD OBS moves again');
      frozenSaid = is;
      return is;
    },
    // the contract's /healthz body
    health() {
      const obs = identified ? 'running' : everUp ? 'crashed' : now() - startedAt < startGraceMs ? 'starting' : 'crashed';
      const body = { ok: obs === 'running', obs, outputs: health.outputs, fps: identified ? health.fps : 0,
        cpu: identified ? health.cpu : 0, skippedFrames: health.skippedFrames };
      if (typeof health.verticalCanvas === 'boolean') body.verticalCanvas = health.verticalCanvas; // absent: on (older)
      if (identified) {
        body.renderTimeMs = health.renderTimeMs || 0;
        body.renderLagged = health.renderLagged || 0;
        body.encodeLagged = health.encodeLagged || 0;
        body.memoryMb = health.memoryMb || 0;
        if (health.record) body.record = { ...health.record, ...(lastFile ? { lastFile } : {}) };
      }
      if (identified && health.fpsTarget) body.fpsTarget = health.fpsTarget;
      if (health.renderer) { // only once the plugin has said (missing: unknown, Relay shows nothing)
        body.renderer = health.renderer;
        body.rendererName = health.rendererName;
      }
      return body;
    },
    // one obs-websocket request (rejects when CTD OBS isn't connected); for the seam in server.mjs
    call,
    connected: () => identified,
    // after a request that changes what /healthz says (a recording started or stopped): read it again now
    refresh: () => (identified ? poll() : Promise.resolve()),
    recorded: (path) => {
      if (path) lastFile = baseName(path);
    },
    stop() {
      stopped = true;
      clearInterval(pollTimer);
      clearTimeout(retryTimer);
      clearTimeout(soonTimer);
      if (ws) ws.terminate();
    },
  };
}
