// CTD OBS Web's server for supervised mode (Relay Max; contract in the hub, team/plans/RELAY-PRO-MAX.md):
// Relay Pro runs CTD OBS as a child and proxies /obs/ to this server over loopback, adding its signed identity header.
//
//   GET  /healthz            {ok, obs: running|starting|crashed, outputs:{landscape,vertical}, fps, cpu, skippedFrames,
//                            and once known renderer: software|gpu, rendererName, verticalCanvas: true|false,
//                            fpsTarget (the configured rate; fps is what OBS really draws)
//                            (false: outputs.vertical is "off")}
//   GET  <base>/…            the page (server/web/), only with a valid identity header in supervised mode
//                            (index.html is marked then, <html data-by-relay>: it never shows its sign-in form)
//   GET  <base>/config.json  {supervised, basePath}: the page skips its own sign-in when supervised
//   WS   <base>/ws           obs-websocket on loopback; in supervised mode this server answers obs-websocket's
//                            sign-in challenge itself with the password from CTD_OBS_WS_PASSWORD_FILE, so the page
//                            never sees the password
//
// The seam (Relay Max, docs/relay-pro/ONE-APP.md in Relay-Pro): calls Relay's own server makes over loopback, with
// the same signed identity as the page. Supervised mode only (404 otherwise); never meant for the browser.
//   POST <base>/api/record   {action: start|stop|pause|resume} → {ok, record}; 409 {error} when OBS says no,
//                            503 {error} when CTD OBS isn't running
//   GET  <base>/api/video    Settings › Video: {video, encoder, audio, vertical, sending, resetNeeded} (see video())
//   PUT  <base>/api/video    any part of it (admin only); 409 {error, group} when that part can't change now, in
//                            words for the person; nothing is ever stopped to apply it
//   GET  <base>/api/ndi      NDI (CTD OBS's NDI module, vendor ctd-ndi): {available, status, filters}; available false
//                            when this CTD OBS has no NDI module
//   PUT  <base>/api/ndi      admin only: any of {mode: off|send, program, vertical, paused, setup: true} → the same
//                            body (+ message after setup); 409 {error} when NDI says no, 404 without the NDI module
//   GET  <base>/api/recordings        {recordings: [{name, size, duration, created, recording}], freeBytes,
//                            totalBytes}: the recordings folder (CTD_OBS_RECORDINGS_DIR), by name only, never a path
//   GET  <base>/api/recordings/<name> the file, with single byte ranges (206) so big downloads resume; 409 while
//                            it is still being recorded
//   DELETE <base>/api/recordings/<name>  admin only; 409 while it is still being recorded
//   GET  <base>/api/logs?tail=N   CTD OBS's current log (the last N lines, 1–5000, default 500), text/plain, one line
//                            each with its time, masked with the Logs panel's rules (web/js/core/redact.js)
// <base> is CTD_OBS_WEB_BASE_PATH (/obs). Paths without it are accepted too, in case the proxy strips the prefix.
//
// Environment: CTD_OBS_WEB_PORT (4860), CTD_OBS_WEB_HOST (127.0.0.1), CTD_OBS_WEB_BASE_PATH (/obs), CTD_OBS_WS_PORT
// (4455), CTD_OBS_WS_PASSWORD_FILE, CTD_OBS_IDENTITY_FILE (turns the identity check on; required when
// CTD_OBS_SUPERVISED=1), CTD_OBS_WEB_ROOT (../web next to this file).

import { readFile, stat, unlink } from 'node:fs/promises';
import { createReadStream, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { createIdentityChecker, isLoopback } from './identity.mjs';
import { createObsLink, obsAuth } from './obs-link.mjs';
import * as recordings from './recordings.mjs';

// what may wait for a page that doesn't read (it gets some 100 kB a second at most)
const MAX_UNSENT_BYTES = 8 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'self'",
  'cache-control': 'no-store',
};

// index.html under Relay Max: marked and titled as there (js/core/words.js), and in the HTML itself, so that no lost
// stylesheet can show it, without the standalone page's header, sign-in form and footer: it says "Opening video…" until
// config.json has answered (js/core/auth.js). html.supervised is the page's own, set then.
export const byRelay = (html) => html
  .replace('<html lang="en">', '<html lang="en" data-by-relay>')
  .replace('<title>CTD OBS Web</title>', '<title>OBS</title>')
  .replace(/ data-standalone>/g, ' data-standalone hidden>')
  .replace(/(<p id="opening"[^>]*) hidden>/, '$1>');

const log = (level, message) => process.stdout.write(`${JSON.stringify({ level, msg: message, at: new Date().toISOString() })}\n`);

function readPassword(file) {
  if (!file) return '';
  const text = readFileSync(file, 'utf8').trim();
  if (!text) throw new Error(`${file} is empty`);
  return text;
}

export function createWebServer(opts = {}) {
  const env = opts.env || process.env;
  const here = dirname(fileURLToPath(import.meta.url));
  const supervised = env.CTD_OBS_SUPERVISED === '1';
  const basePath = (env.CTD_OBS_WEB_BASE_PATH || '/obs').replace(/\/+$/, '') || '';
  const webRoot = resolve(env.CTD_OBS_WEB_ROOT || join(here, '..', 'web'));
  const wsUrl = `ws://127.0.0.1:${Number(env.CTD_OBS_WS_PORT) || 4455}`;
  const passwordFile = env.CTD_OBS_WS_PASSWORD_FILE || '';
  const identityFile = env.CTD_OBS_IDENTITY_FILE || '';
  const recordingsDir = env.CTD_OBS_RECORDINGS_DIR ? resolve(env.CTD_OBS_RECORDINGS_DIR) : '';
  const logf = opts.log || log;
  if (supervised && !identityFile) throw new Error('CTD_OBS_SUPERVISED=1 needs CTD_OBS_IDENTITY_FILE');
  if (supervised && !passwordFile) throw new Error('CTD_OBS_SUPERVISED=1 needs CTD_OBS_WS_PASSWORD_FILE');
  const checkIdentity = identityFile ? createIdentityChecker({ file: identityFile, log: logf, now: opts.now }) : null;
  // the password is read per connection, so Relay Pro can change it (and restart CTD OBS) without restarting us
  const password = () => readPassword(passwordFile);
  const obsLink = passwordFile ? createObsLink({ url: wsUrl, password: password(), log: logf, ...(opts.obsLink || {}) }) : null;
  // /api/logs masks with the page's own rules (one source). If they can't be loaded the log is never sent unmasked:
  // /api/logs answers 503 instead.
  const redactor = import(pathToFileURL(join(webRoot, 'js', 'core', 'redact.js')).href)
    .then((m) => (typeof m.redact === 'function' ? m.redact : null))
    .catch(() => null);

  // "/obs/js/app.js" → "/js/app.js"; also takes paths the proxy already stripped
  // The request target as a path (never resolved as a URL against a base, Relay Pro's R2 rule): the part before
  // '?', which must start with one '/' and hold no backslash, NUL or encoded slash. null when it doesn't.
  const splitTarget = (target) => {
    if (typeof target !== 'string' || target.length > 2048) return null;
    const q = target.indexOf('?');
    const pathname = q < 0 ? target : target.slice(0, q);
    const search = q < 0 ? '' : target.slice(q);
    if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\0]|%(2f|5c|00)/i.test(pathname)) return null;
    return { pathname, search };
  };

  const localPath = (pathname) => {
    if (basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))) return pathname.slice(basePath.length) || '/';
    return pathname;
  };

  // the identity check for one request: null when it may go on, else the refusal already sent
  const gate = (req) => {
    if (!checkIdentity) return null;
    const r = checkIdentity(req);
    if (r.identity) {
      req.identity = r.identity;
      return null;
    }
    return r.none ? 'signed-out' : r.error;
  };

  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, ...SECURITY_HEADERS, ...extra });
    res.end(body);
  };

  const json = (res, status, body) => send(res, status, JSON.stringify(body), 'application/json');

  // a small JSON body (the seam's POSTs): null when it isn't one
  const readJson = (req, limit = 1024) => new Promise((ok) => {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return ok(null);
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        ok(null);
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
        ok(v && typeof v === 'object' && !Array.isArray(v) ? v : null);
      } catch {
        ok(null);
      }
    });
    req.on('error', () => ok(null));
  });

  const RECORD = { start: 'StartRecord', stop: 'StopRecord', pause: 'PauseRecord', resume: 'ResumeRecord' };

  // ---------------------------------------------------------------- /api/video (Relay Max's Settings › Video)
  // The landscape is OBS's own video (GetVideoSettings) and the profile's stream encoder; the vertical canvas has its
  // own size (Aitum Vertical's status / set_size) and shares the landscape's encoder ("Use main OBS settings").
  const VERTICAL = 'aitum-vertical-canvas';
  const words = import(pathToFileURL(join(webRoot, 'js', 'core', 'vertical-canvas.js')).href).catch(() => ({}));
  // what each group needs before it can change (Relay warns before Save): stop = both outputs stopped and no recording
  // running,
  // stop-vertical = the vertical stopped, stop-recording = no recording running, restart = applies after Restart video,
  // none = applies live
  const RESET_NEEDED = { video: 'stop', encoder: 'stop', audio: 'restart', verticalSize: 'stop-vertical', verticalEnabled: 'none',
    recording: 'stop-recording' };
  const STOP_WORDS = {
    video: 'Stop the show to change the picture size or frame rate.',
    encoder: 'Stop the show to change the encoder or bitrate.',
    audio: 'Stop the show to change the audio. It applies after Restart video.',
    verticalSize: 'Stop the vertical to change its size.',
    videoWhileNdi: 'Pause NDI or turn it off to change the picture size or frame rate.',
    verticalSizeWhileNdi: 'Pause NDI or turn it off to change the size of the vertical.',
    recording: 'Stop the recording to change its format or quality.',
    videoWhileRecording: 'Stop the recording to change the picture size or frame rate.',
    encoderWhileRecording: 'Stop the recording to change the encoder or bitrate.',
  };
  // what a recording is written as (OBS's RecFormat2) and, in Simple output, its quality (RecQuality: the stream's
  // own encoding, or a smaller or higher-quality file from a second encoder)
  // the choices, with the words a person reads (OBS's own names), so Relay shows them without its own list
  const REC_FORMAT_OPTIONS = [['mkv', 'Matroska (.mkv)'], ['mp4', 'MP4 (.mp4)'], ['mov', 'QuickTime (.mov)'],
    ['hybrid_mp4', 'Hybrid MP4 (.mp4)'], ['fragmented_mp4', 'Fragmented MP4 (.mp4)'], ['mpegts', 'MPEG-TS (.ts)']];
  const REC_QUALITY_OPTIONS = [['Stream', 'Same as stream'], ['Small', 'High quality, medium file size'],
    ['HQ', 'Indistinguishable quality, large file size']];
  const REC_FORMATS = REC_FORMAT_OPTIONS.map(([v]) => v);
  const REC_QUALITIES = REC_QUALITY_OPTIONS.map(([v]) => v);
  const options = (list) => list.map(([value, label]) => ({ value, label }));
  const CHANNELS = { Mono: 1, Stereo: 2, '2.1': 3, '4.0': 4, '4.1': 5, '5.1': 6, '7.1': 8 };
  const CHANNEL_SETUP = Object.fromEntries(Object.entries(CHANNELS).map(([k, v]) => [v, k]));
  const SAMPLE_RATES = [44100, 48000];
  const X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow'];
  const ON_AIR = new Set(['live', 'reconnecting', 'starting']);
  const call = (...a) => obsLink.call(...a);
  const param = async (parameterCategory, parameterName) => {
    const r = await call('GetProfileParameter', { parameterCategory, parameterName });
    return r.parameterValue ?? r.defaultParameterValue ?? null;
  };
  const setParam = (parameterCategory, parameterName, parameterValue) =>
    call('SetProfileParameter', { parameterCategory, parameterName, parameterValue: String(parameterValue) });
  const vertical = (requestType, requestData = {}) =>
    call('CallVendorRequest', { vendorName: VERTICAL, requestType, requestData }).then((r) => r.responseData || {});
  const sendingNow = () => {
    const o = obsLink.health().outputs || {};
    return { landscape: ON_AIR.has(o.landscape), vertical: ON_AIR.has(o.vertical), recording: !!(obsLink.health().record || {}).active };
  };
  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

  async function video() {
    const v = await call('GetVideoSettings');
    const mode = String((await param('Output', 'Mode')) || 'Simple').toLowerCase() === 'advanced' ? 'advanced' : 'simple';
    const encoder = mode === 'simple'
      ? { mode, id: (await param('SimpleOutput', 'StreamEncoder')) || 'x264', bitrateKbps: Number(await param('SimpleOutput', 'VBitrate')) || null,
        preset: (await param('SimpleOutput', 'Preset')) || null, keyframeSec: 2 } // Simple output: keyframes every 2 s
      : { mode, id: (await param('AdvOut', 'Encoder')) || null, bitrateKbps: null, preset: null, keyframeSec: null };
    const setup = (await param('Audio', 'ChannelSetup')) || 'Stereo';
    const recSection = mode === 'simple' ? 'SimpleOutput' : 'AdvOut';
    // Advanced output's "Custom Output (FFmpeg)" recording writes AdvOut/FFExtension, not RecFormat2: no format to show
    // or set here (format null, no choices)
    const ffmpeg = mode === 'advanced' && String((await param('AdvOut', 'RecType')) || 'Standard') === 'FFmpeg';
    const recording = { format: ffmpeg ? null : (await param(recSection, 'RecFormat2')) || 'mkv',
      quality: mode === 'simple' ? (await param('SimpleOutput', 'RecQuality')) || 'Stream' : null,
      formats: ffmpeg ? [] : options(REC_FORMAT_OPTIONS), qualities: mode === 'simple' ? options(REC_QUALITY_OPTIONS) : [] };
    const vs = await vertical('status').catch(() => ({}));
    const software = obsLink.health().renderer === 'software';
    return {
      video: { baseWidth: v.baseWidth, baseHeight: v.baseHeight, outputWidth: v.outputWidth, outputHeight: v.outputHeight,
        fpsNum: v.fpsNumerator, fpsDen: v.fpsDenominator },
      encoder,
      audio: { sampleRate: Number(await param('Audio', 'SampleRate')) || 48000, channels: CHANNELS[setup] || 2 },
      vertical: vs.success
        ? { enabled: vs.enabled !== false, warning: software ? (await words).SOFTWARE_WARNING || '' : '', width: vs.width ?? null, height: vs.height ?? null }
        : null, // no vertical canvas
      recording,
      sending: { ...sendingNow(), ...(await ndiSending()) },
      resetNeeded: RESET_NEEDED,
    };
  }

  // ---------------------------------------------------------------- /api/ndi (Relay Max controls NDI, #134)
  // CTD OBS's NDI module (vendor "ctd-ndi"); a CTD OBS without it: available false
  const ndiCall = async (requestType, requestData = {}) => {
    const r = await obsLink.call('CallVendorRequest', { vendorName: 'ctd-ndi', requestType, requestData });
    return (r && r.responseData) || {};
  };
  const NDI_STATUS_KEYS = ['mode', 'configured', 'paused', 'launchDisabled', 'loaded', 'version', 'installed', 'message',
    'senders', 'maxSenders', 'dropped', 'program', 'vertical', 'sendProgram', 'sendVertical'];
  const ndiStatus = (d) => Object.fromEntries(NDI_STATUS_KEYS.filter((k) => k in d).map((k) => [k, d[k]]));
  // throws when the module is there but doesn't answer (CTD OBS busy or quitting)
  async function ndi() {
    let status;
    try {
      status = await ndiCall('GetNdiStatus');
    } catch (err) {
      if (err.code === 600) return { available: false }; // obs-websocket: no vendor by that name
      throw err;
    }
    if (status.ok === false) throw new Error(status.error || 'NDI gave no answer');
    let filters = [];
    try {
      const f = await ndiCall('GetNdiFilters');
      if (Array.isArray(f.filters)) filters = f.filters.map((x) => ({ sourceName: String(x.sourceName || ''), filterName: String(x.filterName || ''), enabled: x.enabled === true, state: String(x.state || '') }));
    } catch {
      // left empty
    }
    return { available: true, status: ndiStatus(status), filters };
  }
  // An NDI sender with a picture is an active output to OBS, which then refuses a video reset. An audio-only one isn't.
  async function ndiSending() {
    const { status, filters } = await ndi().catch(() => ({}));
    const on = !!status && status.mode === 'send' && !status.paused;
    return { ndi: on && (!!status.program || !!status.vertical || filters.some((f) => f.state === 'Sending')), ndiVertical: on && !!status.vertical };
  }

  // check a PUT body: { plan: [[group, apply()]] } or { error, status, group }
  function planVideo(body, current, sending) {
    const plan = [];
    const bad = (error, group) => ({ error, group, status: 400 });
    const needStop = []; // groups that can't change while sending: checked after every value is (400 before 409)
    let conflict = null; // the profile's mode can't take a change: also returned only after every value is checked
    const refuse = (error, group) => { conflict = conflict || { error, group, status: 409 }; };
    const live = sending.landscape || sending.vertical;
    if (body.video !== undefined) {
      const v = body.video || {};
      const d = {};
      if (v.baseWidth !== undefined || v.baseHeight !== undefined) {
        d.baseWidth = int(v.baseWidth, 64, 8192);
        d.baseHeight = int(v.baseHeight, 64, 8192);
        if (d.baseWidth === null || d.baseHeight === null) return bad('baseWidth and baseHeight go together, 64 to 8192', 'video');
      }
      if (v.outputWidth !== undefined || v.outputHeight !== undefined) {
        d.outputWidth = int(v.outputWidth, 64, 8192);
        d.outputHeight = int(v.outputHeight, 64, 8192);
        if (d.outputWidth === null || d.outputHeight === null) return bad('outputWidth and outputHeight go together, 64 to 8192', 'video');
      }
      if (v.fpsNum !== undefined || v.fpsDen !== undefined) {
        d.fpsNumerator = int(v.fpsNum, 1, 240000);
        d.fpsDenominator = int(v.fpsDen, 1, 1001);
        if (d.fpsNumerator === null || d.fpsDenominator === null || d.fpsNumerator / d.fpsDenominator > 240)
          return bad('fpsNum and fpsDen go together, at most 240 fps', 'video');
      }
      if (Object.keys(d).length) {
        // OBS refuses a video reset while any output runs; the words say which one to stop
        if (live) needStop.push('video');
        else if (sending.recording) needStop.push('videoWhileRecording');
        else if (sending.ndi) needStop.push('videoWhileNdi');
        plan.push(['video', () => call('SetVideoSettings', d)]);
      }
    }
    if (body.encoder !== undefined) {
      const e = body.encoder || {};
      if (e.id !== undefined && e.id !== current.encoder.id) return bad("The encoder itself can't be changed here yet.", 'encoder');
      const steps = [];
      if (e.bitrateKbps !== undefined) {
        const k = int(e.bitrateKbps, 300, 50000);
        if (k === null) return bad('bitrateKbps is 300 to 50000', 'encoder');
        steps.push(() => setParam('SimpleOutput', 'VBitrate', k));
      }
      if (e.preset !== undefined) {
        if (!X264_PRESETS.includes(e.preset) || current.encoder.id !== 'x264') return bad(`preset is one of ${X264_PRESETS.join(', ')} (x264 only)`, 'encoder');
        steps.push(() => setParam('SimpleOutput', 'Preset', e.preset));
      }
      if (steps.length) {
        if (current.encoder.mode !== 'simple') refuse("This profile uses Advanced output; its encoder can't be changed here.", 'encoder');
        // a recording can share the stream's encoder ("Same as stream"): a change written while it runs would reach that
        // encoder when the stream next starts, mid-recording. So a recording holds the encoder too.
        if (live) needStop.push('encoder');
        else if (sending.recording) needStop.push('encoderWhileRecording');
        plan.push(['encoder', async () => { for (const f of steps) await f(); }]);
      }
    }
    if (body.audio !== undefined) {
      const a = body.audio || {};
      const steps = [];
      if (a.sampleRate !== undefined) {
        if (!SAMPLE_RATES.includes(a.sampleRate)) return bad('sampleRate is 44100 or 48000', 'audio');
        steps.push(() => setParam('Audio', 'SampleRate', a.sampleRate));
      }
      if (a.channels !== undefined) {
        if (!CHANNEL_SETUP[a.channels]) return bad('channels is 1, 2, 3, 4, 5, 6 or 8', 'audio');
        steps.push(() => setParam('Audio', 'ChannelSetup', CHANNEL_SETUP[a.channels]));
      }
      if (steps.length) {
        if (live) needStop.push('audio');
        plan.push(['audio', async () => { for (const f of steps) await f(); }]);
      }
    }
    if (body.recording !== undefined) {
      const r = body.recording || {};
      const steps = [];
      const section = current.encoder.mode === 'simple' ? 'SimpleOutput' : 'AdvOut';
      if (r.format !== undefined) {
        if (!REC_FORMATS.includes(r.format)) return bad(`format is one of ${REC_FORMATS.join(', ')}`, 'recording');
        if (!current.recording.formats.length)
          refuse("This profile records with Custom Output (FFmpeg); its format can't be changed here.", 'recording');
        steps.push(() => setParam(section, 'RecFormat2', r.format));
      }
      if (r.quality !== undefined) {
        if (!REC_QUALITIES.includes(r.quality)) return bad(`quality is one of ${REC_QUALITIES.join(', ')}`, 'recording');
        if (current.encoder.mode !== 'simple')
          refuse("This profile uses Advanced output; its recording quality can't be changed here.", 'recording');
        steps.push(() => setParam('SimpleOutput', 'RecQuality', r.quality));
      }
      if (steps.length) {
        if (sending.recording) needStop.push('recording'); // streaming doesn't matter: the next recording uses it
        plan.push(['recording', async () => { for (const f of steps) await f(); }]);
      }
    }
    if (body.vertical !== undefined) {
      const v = body.vertical || {};
      if (!current.vertical && (v.enabled !== undefined || v.width !== undefined || v.height !== undefined))
        return bad('There is no vertical canvas.', 'vertical');
      if (v.width !== undefined || v.height !== undefined) {
        const w = int(v.width, 64, 8192);
        const h = int(v.height, 64, 8192);
        if (w === null || h === null) return bad('width and height go together, 64 to 8192', 'verticalSize');
        if (sending.vertical) needStop.push('verticalSize');
        else if (sending.ndiVertical) needStop.push('verticalSizeWhileNdi');
        plan.push(['verticalSize', async () => {
          const r = await vertical('set_size', { width: w, height: h });
          if (!r.success) throw new Error(r.error || 'the vertical size was not set');
        }]);
      }
      if (v.enabled !== undefined) {
        if (typeof v.enabled !== 'boolean') return bad('enabled is true or false', 'verticalEnabled');
        plan.push(['verticalEnabled', async () => {
          const r = await vertical('set_enabled', { enabled: v.enabled });
          if (r.success === false) throw new Error(r.error || 'the vertical was not switched');
        }]);
      }
    }
    if (conflict) return conflict;
    if (needStop.length) {
      const groups = needStop.map((g) => ({ videoWhileRecording: 'video', encoderWhileRecording: 'encoder', videoWhileNdi: 'video', verticalSizeWhileNdi: 'verticalSize' })[g] || g);
      return { error: STOP_WORDS[needStop[0]], group: groups[0], groups, status: 409 };
    }
    return { plan };
  }

  // the seam: loopback + signed identity, supervised mode only
  async function api(req, res, path, search) {
    if (!checkIdentity) return send(res, 404, 'Not found');
    if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, 'Forbidden');
    if (gate(req)) return json(res, 401, { error: 'Sign in to Relay Max first.' });

    if (path === '/api/record') {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed', undefined, { allow: 'POST' });
      const body = await readJson(req);
      const request = body && Object.hasOwn(RECORD, body.action) ? RECORD[body.action] : null;
      if (!request) return json(res, 400, { error: 'action is start, stop, pause or resume' });
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      try {
        const r = await obsLink.call(request);
        if (request === 'StopRecord') obsLink.recorded(r.outputPath);
      } catch (err) {
        return json(res, 409, { error: String(err.message || 'refused').slice(0, 200) });
      }
      await obsLink.refresh();
      logf('info', `recording: ${body.action} (${req.identity && req.identity.role})`);
      return json(res, 200, { ok: true, record: obsLink.health().record || null });
    }

    if (path === '/api/video') {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PUT')
        return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD, PUT' });
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      if (req.method === 'PUT' && (!req.identity || req.identity.role !== 'admin'))
        return json(res, 403, { error: 'Only an admin can change the video settings.' });
      const body = req.method === 'PUT' ? await readJson(req, 4096) : null;
      if (req.method === 'PUT' && !body) return json(res, 400, { error: 'The body is a JSON object.' });
      let current;
      try {
        current = await video();
      } catch (err) {
        return json(res, 503, { error: String(err.message || 'no answer').slice(0, 200) });
      }
      if (req.method !== 'PUT') return json(res, 200, current);
      const checked = planVideo(body, current, current.sending);
      if (checked.error) return json(res, checked.status, { error: checked.error, group: checked.group, ...(checked.groups ? { groups: checked.groups } : {}) });
      const applied = [];
      for (const [group, apply] of checked.plan) {
        try {
          await apply();
          applied.push(group);
        } catch (err) {
          return json(res, 409, { error: String(err.message || 'refused').slice(0, 200), group, applied });
        }
      }
      if (applied.length) logf('info', `video settings changed: ${applied.join(', ')}`);
      await obsLink.refresh();
      return json(res, 200, { applied: true, groups: applied, restartNeeded: applied.includes('audio'), video: await video().catch(() => null) });
    }

    if (path === '/api/ndi') {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'PUT')
        return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD, PUT' });
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      if (req.method === 'PUT' && (!req.identity || req.identity.role !== 'admin'))
        return json(res, 403, { error: 'Only an admin can change NDI.' });
      if (req.method !== 'PUT') {
        try {
          return json(res, 200, await ndi());
        } catch (err) {
          return json(res, 503, { error: String(err.message || 'no answer').slice(0, 200) });
        }
      }
      const body = await readJson(req, 1024);
      if (!body) return json(res, 400, { error: 'The body is a JSON object.' });
      const { mode, program, vertical, paused, setup } = body;
      if (mode !== undefined && mode !== 'off' && mode !== 'send') return json(res, 400, { error: 'mode is "off" or "send".' });
      for (const [k, v] of [['program', program], ['vertical', vertical], ['paused', paused]])
        if (v !== undefined && typeof v !== 'boolean') return json(res, 400, { error: `${k} is true or false.` });
      if (setup !== undefined && setup !== true) return json(res, 400, { error: 'setup is true.' });
      if (mode === undefined && program === undefined && vertical === undefined && paused === undefined && setup === undefined)
        return json(res, 400, { error: 'Nothing to change.' });
      let message;
      let after;
      try {
        const before = await ndi();
        if (!before.available) return json(res, 404, { error: 'This CTD OBS has no NDI.' });
        if (setup) {
          const r = await ndiCall('SetupNdi');
          message = typeof r.message === 'string' ? r.message.slice(0, 300) : undefined;
          if (r.ok === false) return json(res, 409, { error: message || String(r.error || 'NDI could not be set up.').slice(0, 200) });
        }
        if (mode !== undefined || program !== undefined || vertical !== undefined) {
          const data = { mode: mode !== undefined ? mode : before.status.configured };
          if (program !== undefined) data.program = program;
          if (vertical !== undefined) data.vertical = vertical;
          const r = await ndiCall('SetNdiMode', data);
          if (r.ok === false) return json(res, 409, { error: String(r.error || 'refused').slice(0, 200) });
        }
        if (paused !== undefined) {
          const r = await ndiCall('SetNdiPaused', { paused });
          if (r.ok === false) return json(res, 409, { error: String(r.error || 'refused').slice(0, 200) });
        }
        after = await ndi();
      } catch (err) {
        return json(res, 503, { error: String(err.message || 'no answer').slice(0, 200) });
      }
      logf('info', `NDI changed: ${JSON.stringify({ mode, program, vertical, paused, setup })} (${req.identity && req.identity.role})`);
      return json(res, 200, { ...after, ...(message ? { message } : {}) });
    }

    if (path === '/api/recordings' || path.startsWith('/api/recordings/')) {
      if (!recordingsDir) return json(res, 503, { error: 'No recordings folder is set.' });
      const recordingNow = !!(obsLink && obsLink.connected() && (obsLink.health().record || {}).active);
      if (path === '/api/recordings') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD' });
        return json(res, 200, await recordings.list(recordingsDir, { recordingNow }));
      }
      let name;
      try {
        name = decodeURIComponent(path.slice('/api/recordings/'.length));
      } catch {
        return json(res, 400, { error: 'Not a recording.' });
      }
      const found = await recordings.resolve(recordingsDir, name);
      if (!found) return json(res, 404, { error: 'No such recording.' });
      if (await recordings.isBusy(recordingsDir, name, recordingNow))
        return json(res, 409, { error: 'This recording is still being recorded. Stop it first.', recording: true });
      if (req.method === 'DELETE') {
        if (!req.identity || req.identity.role !== 'admin') return json(res, 403, { error: 'Only an admin can delete recordings.' });
        try {
          await unlink(found.file);
        } catch (err) {
          return json(res, 409, { error: `Not deleted (${err.code || 'error'}).` });
        }
        logf('info', `recording deleted (${name.length} characters, by ${req.identity.role})`);
        return json(res, 200, { deleted: true });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD, DELETE' });
      const size = found.st.size;
      const r = recordings.range(req.headers.range, size);
      if (r === 'bad') return send(res, 416, '', undefined, { 'content-range': `bytes */${size}` });
      const start = r ? r.start : 0;
      const end = r ? r.end : size - 1;
      const headers = {
        'content-type': recordings.TYPES[extname(name).toLowerCase()] || 'application/octet-stream',
        'content-length': String(size === 0 ? 0 : end - start + 1),
        'accept-ranges': 'bytes',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        ...(r ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      };
      res.writeHead(r ? 206 : 200, { ...SECURITY_HEADERS, ...headers });
      if (req.method === 'HEAD' || size === 0) return res.end();
      const stream = createReadStream(found.file, { start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      return stream.pipe(res);
    }

    if (path === '/api/logs') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD' });
      const redact = await redactor;
      if (!redact) return json(res, 503, { error: "The log can't be masked, so it isn't sent." });
      const m = /[?&]tail=(\d{1,6})(?:&|$)/.exec(search);
      const tail = Math.max(1, Math.min(5000, m ? Number(m[1]) : 500));
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      // the plugin's GetCurrentLog {maxBytes} → {ok, fileName, text, truncated} (the end of OBS's newest log, from a
      // whole line), or {ok: false, error} (e.g. "no log file"). About 1 KiB a line, never less than 64 KiB, never
      // more than the plugin's 1 MiB.
      let lines;
      let truncated = false;
      try {
        const maxBytes = Math.min(1024 * 1024, Math.max(64 * 1024, tail * 1024));
        const r = await obsLink.call('CallVendorRequest', { vendorName: 'ctd', requestType: 'GetCurrentLog', requestData: { maxBytes } });
        const d = r.responseData || {};
        if (d.ok === false) return json(res, 503, { error: `The video log can't be read (${String(d.error || 'no reason given').slice(0, 120)}).` });
        truncated = d.truncated === true;
        if (Array.isArray(d.lines)) lines = d.lines; // an older answer shape
        else if (typeof d.text === 'string') lines = d.text.split(/\r?\n/);
        else return json(res, 503, { error: "The video log can't be read (no text in the answer)." });
        while (lines.length && lines[lines.length - 1] === '') lines.pop();
      } catch (err) {
        return json(res, 503, { error: String(err.message || 'no log').slice(0, 200) });
      }
      const sent = lines.slice(-tail);
      const text = sent.map((l) => redact(String(l)).replace(/[\r\n]+/g, ' ')).join('\n');
      const headers = { 'x-log-lines': String(sent.length) };
      if (truncated && sent.length < tail) headers['x-log-truncated'] = '1'; // the log had more lines than we could send
      return send(res, 200, req.method === 'HEAD' ? '' : `${text}\n`, undefined, headers);
    }

    return send(res, 404, 'Not found');
  }

  const server = createServer(async (req, res) => {
    const url = splitTarget(req.url);
    if (!url) return send(res, 400, 'Bad request');
    const path = localPath(url.pathname);
    if (path === '/api' || path.startsWith('/api/')) return api(req, res, path, url.search);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD' });

    // health: loopback only, no identity (Relay Pro's supervisor asks it); nothing secret in it
    if (path === '/healthz') {
      if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, 'Forbidden');
      // A frozen CTD OBS: no answer at all. That is what Relay Pro's supervisor takes for a hung child (it restarts
      // one that is silent and sends nothing); any status, a 503 too, would count as alive.
      if (obsLink && obsLink.frozen()) return req.socket.destroy();
      const body = obsLink ? obsLink.health() : { ok: false, obs: 'starting', outputs: { landscape: 'stopped', vertical: 'stopped' }, fps: 0, cpu: 0, skippedFrames: 0 };
      // 200 whenever this page can serve (Relay Pro proxies /obs/ only after that); whether CTD OBS itself is up is
      // in the body (ok, obs), which Relay Pro's status shows.
      return send(res, 200, JSON.stringify(body), 'application/json');
    }

    const refused = gate(req);
    if (refused) return send(res, 401, 'Sign in to Relay Max first.');

    // the page under the base path needs its trailing slash, so its relative links resolve
    if (basePath && url.pathname === basePath) return send(res, 308, '', undefined, { location: `${basePath}/${url.search}` });

    if (path === '/config.json')
      return send(res, 200, JSON.stringify({ supervised: !!checkIdentity, basePath }), 'application/json');

    // static files, inside the web root only, never the tests
    let file;
    try {
      const rel = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
      file = resolve(webRoot, rel === '' || rel === '.' ? 'index.html' : rel);
    } catch {
      return send(res, 400, 'Bad request');
    }
    if (!(file === webRoot || file.startsWith(webRoot + sep)) || file.startsWith(join(webRoot, 'test') + sep))
      return send(res, 404, 'Not found');
    try {
      const st = await stat(file);
      if (st.isDirectory()) file = join(file, 'index.html');
      let body = await readFile(file);
      if (checkIdentity && file === join(webRoot, 'index.html')) body = byRelay(body.toString('utf8'));
      return send(res, 200, req.method === 'HEAD' ? '' : body, TYPES[extname(file)] || 'application/octet-stream');
    } catch {
      return send(res, 404, 'Not found');
    }
  });

  // the page's obs-websocket, proxied to CTD OBS over loopback
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('obswebsocket.json') ? 'obswebsocket.json' : false) });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy()); // reset while it is refused: without this the whole server ends
    const target = splitTarget(req.url);
    const path = target ? localPath(target.pathname) : null;
    const refuse = (status, text) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!target) return refuse(400, 'Bad Request');
    if (path !== '/ws') return refuse(404, 'Not Found');
    if (gate(req)) return refuse(401, 'Unauthorized');
    wss.handleUpgrade(req, socket, head, (client) => proxyObs(client));
  });

  function proxyObs(client) {
    const upstream = new WebSocket(wsUrl, 'obswebsocket.json');
    const queue = [];
    let challenge = null;
    const closeCode = (code) => (code >= 4000 && code < 5000) || code === 1000 ? code : 1011;
    upstream.on('open', () => {
      for (const m of queue.splice(0)) upstream.send(m);
    });
    upstream.on('message', (data) => {
      let text = data.toString();
      // Hello: in supervised mode we answer the challenge, so the page is told there's none
      if (checkIdentity) {
        try {
          const msg = JSON.parse(text);
          if (msg.op === 0 && msg.d && msg.d.authentication) {
            challenge = msg.d.authentication;
            delete msg.d.authentication;
            text = JSON.stringify(msg);
          }
        } catch {
          // passed on as is
        }
      }
      if (client.readyState !== WebSocket.OPEN) return;
      // a page that stopped reading (a phone asleep with its connection open) would pile up the audio meters here
      // until the server is out of memory; it connects again by itself
      if (client.bufferedAmount > MAX_UNSENT_BYTES) return client.terminate();
      client.send(text);
    });
    client.on('message', (data) => {
      let text = data.toString();
      if (checkIdentity) {
        try {
          const msg = JSON.parse(text);
          if (msg.op === 1 && msg.d) {
            delete msg.d.authentication;
            if (challenge) msg.d.authentication = obsAuth(password(), challenge);
            text = JSON.stringify(msg);
          }
        } catch {
          // passed on as is
        }
      }
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
      else if (upstream.readyState === WebSocket.CONNECTING) queue.push(text);
    });
    upstream.on('close', (code, reason) => {
      if (client.readyState === WebSocket.OPEN) client.close(closeCode(code), reason.toString().slice(0, 120));
    });
    client.on('close', (code) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.close(closeCode(code));
      else if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
    });
    upstream.on('error', () => {
      if (client.readyState === WebSocket.OPEN) client.close(1011, 'CTD OBS is not answering');
    });
    client.on('error', () => upstream.terminate());
  }

  return {
    server,
    basePath,
    listen(port = Number(env.CTD_OBS_WEB_PORT) || 4860, host = env.CTD_OBS_WEB_HOST || '127.0.0.1') {
      return new Promise((ok) => server.listen(port, host, () => ok(server.address())));
    },
    close() {
      if (obsLink) obsLink.stop();
      for (const c of wss.clients) c.terminate();
      return new Promise((ok) => {
        server.close(() => ok());
        server.closeAllConnections(); // a recording being downloaded would hold up the stop
      });
    },
  };
}

// run as a program
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let web;
  try {
    web = createWebServer();
  } catch (err) {
    log('error', err.message);
    process.exit(78); // configuration error: restarting won't fix it (same code Overlay uses)
  }
  const addr = await web.listen();
  log('info', `CTD OBS Web on ${addr.address}:${addr.port}${web.basePath}/`);
  const stop = () => web.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
