#!/usr/bin/env node
// The Overlay source in a real engine, against a stand-in Relay (docs/supervised.md section 9). Run by run.sh inside
// a container that has the engine at /opt/ctd-obs (a Relay Max or CTD OBS Server image) with this branch's plugin.
// No dependencies: Node 22 or newer (its own WebSocket client).
//
// This one process is:
//   - Relay's internal link (GET /api/v1/video/overlays with the built-in token, the event stream with
//     video.overlays.changed, and the few other routes the engine asks),
//   - the overlay server (GET /o/<id>?…&key=…: a page whose left half is one colour and whose right half is
//     transparent; it writes JavaScript errors that carry its address, says when the engine shows, hides, activates
//     or deactivates it, and can play a tone),
//   - the driver: it starts the engine (the supervised launcher), talks to it over obs-websocket and checks.
// Every key is made up at start. Every obs-websocket message, every file the engine wrote and its log are searched
// for the keys and the pages' addresses.
//
//   node engine-test.mjs            the whole run
//   OVS_NO_BROWSER=1 node …         an engine without a browser source (run.sh hides the module): it must say so
// Prints "ok …" or "FAIL …" per check, then a summary line; exit 1 when a check failed.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';

const WORK = process.env.OVS_WORK || '/tmp/ovs-engine-test';
const LAUNCHER = process.env.OVS_LAUNCHER || '/opt/ctd-obs/bin/ctd-obs-server';
const WS_PORT = Number(process.env.OVS_WS_PORT || 24455);
const RELAY_PORT = Number(process.env.OVS_RELAY_PORT || 24456);
const OVERLAY_PORTS = [Number(process.env.OVS_OVERLAY_PORT || 24457), Number(process.env.OVS_OVERLAY_PORT2 || 24458)];
const NO_BROWSER = process.env.OVS_NO_BROWSER === '1';
const KIND = 'ctd_overlay_source';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const newKey = () => `ovk${randomBytes(15).toString('hex')}`;

let failed = 0;
let passed = 0;
function check(cond, what) {
  if (cond) passed++;
  else failed++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  return !!cond;
}
async function until(fn, ms = 20000, every = 250) {
  const end = Date.now() + ms;
  for (;;) {
    let v;
    try {
      v = await fn();
    } catch {
      v = false;
    }
    if (v) return v;
    if (Date.now() > end) return false;
    await sleep(every);
  }
}

// ------------------------------------------------------------------------------------------------ the stand-in Relay
const relay = {
  token: `ctd_pat_${randomBytes(20).toString('hex')}`,
  mode: 'list', // 'list', or the status the list answers instead: 503, 404, 403
  key: newKey(),
  keys: new Set(), // every key ever given out
  port: OVERLAY_PORTS[0],
  overlays: [
    { id: 'scoreboard', name: 'Scoreboard', problem: null, color: [255, 0, 0], canvases: [{ id: 'landscape', width: 1920, height: 1080 }] },
    { id: 'lower-3rd', name: 'Lower third', problem: null, color: [0, 0, 255], canvases: [{ id: 'main', width: null, height: null }] },
    { id: 'tall', name: 'Tall', problem: null, color: [0, 255, 0],
      canvases: [{ id: 'vertical', width: 1080, height: 1920 }, { id: 'landscape', width: 1280, height: 720 }] },
    { id: 'beeper', name: 'Beeper', problem: null, color: [255, 255, 0], sound: true, canvases: [{ id: 'main', width: 640, height: 360 }] },
  ],
  lists: 0, // GET /video/overlays answered
  loads: {}, // id → pages served
  wrongKey: 0,
  notes: {}, // id → what its page said ("visible:true", "active:false", …)
  streams: new Set(),
  types: '',
  eventId: 0,
};
relay.keys.add(relay.key);
const address = (o, c) => `http://127.0.0.1:${relay.port}/o/${o.id}?c=${c.id}&key=${c.key || relay.key}`;
const listBody = () => ({
  overlays: relay.overlays.map((o) => ({ id: o.id, name: o.name, problem: o.problem,
    canvases: o.canvases.map((c) => ({ id: c.id, width: c.width, height: c.height, url: address(o, c) })) })),
});
const json = (res, status, body, type = 'application/json') => {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' }).end(text);
};
const problem = (res, status, code, detail) => json(res, status, { type: 'about:blank', title: code, status, detail, code }, 'application/problem+json');

function relayApi(req, res) {
  const url = new URL(req.url, 'http://relay');
  if (!url.pathname.startsWith('/api/v1')) return problem(res, 404, 'not_found', 'Not in this stand-in');
  if (req.headers.authorization !== `Bearer ${relay.token}`) return problem(res, 401, 'unauthenticated', 'Unknown token');
  const route = url.pathname.slice('/api/v1'.length) || '/';
  req.resume();
  if (req.method === 'PUT' && route === '/apps/ctd-obs-server') return json(res, 200, { id: 'ctd-obs-server', kind: 'ctd-obs-plugin' });
  if (req.method === 'POST' && route === '/apps/ctd-obs-server/events') return json(res, 200, { accepted: 0 });
  if (req.method !== 'GET') return problem(res, 404, 'not_found', 'Not in this stand-in');
  if (route === '/') {
    return json(res, 200, { token: { name: 'Relay Max OBS (built in)', scopes: ['status:read', 'ingest:read', 'apps:read', 'apps:write',
      'obs:write', 'feeds:watch', 'overlays:render'] }, apiRevision: '1.23' });
  }
  if (route === '/profiles') return json(res, 200, { items: [{ id: 'default', name: 'Show' }] });
  if (route === '/status') return json(res, 200, { profileId: 'default', feeds: [] });
  if (route === '/events/poll') return json(res, 200, { items: [], cursor: null });
  if (route === '/profiles/default/guest-feeds') return json(res, 200, { maxSlots: 4, maxViewers: 2, guestFeeds: [] });
  if (route === '/profiles/default/ingest') {
    return json(res, 200, { profileId: 'default', serverUrl: '', feeds: ['landscape', 'vertical'].map((feed) => ({ feed, streamKey: '', fullUrl: '',
      srtUrl: null, srtla: null, srtUrlReason: 'This input is not marked as fed by the engine.' })), srt: { enabled: false } });
  }
  if (route === '/events') {
    relay.types = url.searchParams.get('types') || '';
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': hello\n\n');
    relay.streams.add(res);
    res.on('close', () => relay.streams.delete(res));
    return undefined;
  }
  if (route === '/video/overlays') {
    relay.lists++;
    if (relay.mode === 503) return problem(res, 503, 'overlays_unavailable', 'The overlay server is restarting');
    if (relay.mode === 404) return problem(res, 404, 'not_found', 'No such route');
    if (relay.mode === 403) return problem(res, 403, 'missing_scope', 'This token needs overlays:render');
    return json(res, 200, listBody());
  }
  return problem(res, 404, 'not_found', 'Not in this stand-in');
}
// "video.overlays.changed", no content, to the streams that named it
function announce() {
  const event = JSON.stringify({ id: `e${++relay.eventId}`, type: 'video.overlays.changed' });
  for (const res of relay.streams) res.write(`id: e${relay.eventId}\nevent: video.overlays.changed\ndata: ${event}\n\n`);
}
setInterval(() => {
  for (const res of relay.streams) res.write(': ping\n\n');
}, 5000).unref();

function overlayPage(o) {
  const [r, g, b] = o.color;
  // the script's errors reach the engine's log with this page's address (the browser source writes them); the page
  // also prints its own key, as a careless template might
  return `<!doctype html><html><head><meta charset="utf-8"><title>${o.name}</title>
<style>html,body{margin:0;height:100%;background:transparent;overflow:hidden}#half{position:absolute;left:0;top:0;width:50%;height:100%;background:rgb(${r},${g},${b})}</style>
</head><body><div id="half"></div><script>
const key = new URLSearchParams(location.search).get('key');
const note = (what) => fetch('/o/${o.id}/note?what=' + encodeURIComponent(what) + '&key=' + key).catch(() => {});
window.addEventListener('obsSourceVisibleChanged', (e) => note('visible:' + e.detail.visible));
window.addEventListener('obsSourceActiveChanged', (e) => note('active:' + e.detail.active));
console.error('overlay page: my key is ' + key);
${o.sound ? `const audio = new AudioContext(); const tone = audio.createOscillator(); const gain = audio.createGain();
tone.frequency.value = 440; gain.gain.value = 0.4; tone.connect(gain).connect(audio.destination); tone.start(); audio.resume();` : ''}
setTimeout(() => { thisFunctionDoesNotExist(); }, 100);
</script></body></html>`;
}
function overlayServer(req, res) {
  const url = new URL(req.url, 'http://overlay');
  const m = /^\/o\/([A-Za-z0-9_-]+)(\/note)?$/.exec(url.pathname);
  const o = m && relay.overlays.find((x) => x.id === m[1]);
  if (!o && !(m && m[2])) return res.writeHead(404).end('no such overlay');
  if (url.searchParams.get('key') !== relay.key) {
    relay.wrongKey++;
    return res.writeHead(403).end('wrong key');
  }
  if (m[2]) {
    (relay.notes[m[1]] ||= []).push(url.searchParams.get('what') || '');
    return res.writeHead(204).end();
  }
  relay.loads[o.id] = (relay.loads[o.id] || 0) + 1;
  return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(overlayPage(o));
}
let pages = null;
async function servePages(port) {
  if (pages) {
    pages.closeAllConnections();
    await new Promise((ok) => pages.close(ok));
  }
  relay.port = port;
  pages = createServer(overlayServer);
  await new Promise((ok) => pages.listen(port, '127.0.0.1', ok));
}

// ------------------------------------------------------------------------------------------------ obs-websocket
const leaks = []; // obs-websocket messages that held a key or a page's address
// A key anywhere, or a page's address. The one place an address may be is a line of the log, written by the browser
// source with a page's JavaScript error, and there its key must be masked: such an address is taken out first.
const MASKED_ADDRESS = /http:\/\/127\.0\.0\.1:\d+\/o\/[A-Za-z0-9_-]+\?(?:[a-z]+=[A-Za-z0-9_-]*&)*key=\[redacted\]/g;
const secretIn = (text) => [...relay.keys].some((k) => text.includes(k)) || /127\.0\.0\.1:\d+\/o\//.test(text.replace(MASKED_ADDRESS, ''));
const addressIn = (text) => /127\.0\.0\.1:\d+\/o\//.test(text);
let messages = 0;
class Obs {
  constructor() {
    this.waiting = new Map();
    this.handlers = [];
    this.next = 0;
  }
  connect(port, password, subscriptions = 0x7ff) {
    return new Promise((ok, no) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      this.ws = ws;
      const timer = setTimeout(() => no(new Error('timeout')), 5000);
      ws.onerror = () => no(new Error('no connection'));
      ws.onclose = () => {
        for (const [, w] of this.waiting) w.no(new Error('closed'));
        this.waiting.clear();
      };
      ws.onmessage = (e) => {
        const text = String(e.data);
        messages++;
        if (secretIn(text) || (addressIn(text) && !text.includes('"GetCurrentLog"'))) leaks.push(text.slice(0, 300));
        const msg = JSON.parse(text);
        if (msg.op === 0) {
          const d = { rpcVersion: 1, eventSubscriptions: subscriptions };
          if (msg.d.authentication) {
            const { challenge, salt } = msg.d.authentication;
            const secret = createHash('sha256').update(password + salt).digest('base64');
            d.authentication = createHash('sha256').update(secret + challenge).digest('base64');
          }
          ws.send(JSON.stringify({ op: 1, d }));
        } else if (msg.op === 2) {
          clearTimeout(timer);
          ok(this);
        } else if (msg.op === 5) {
          for (const fn of this.handlers) fn(msg.d.eventType, msg.d.eventData || {});
        } else if (msg.op === 7) {
          const w = this.waiting.get(msg.d.requestId);
          this.waiting.delete(msg.d.requestId);
          if (!w) return;
          if (msg.d.requestStatus.result) w.ok(msg.d.responseData || {});
          else w.no(new Error(`${msg.d.requestType}: ${msg.d.requestStatus.code} ${msg.d.requestStatus.comment || ''}`));
        }
      };
    });
  }
  call(requestType, requestData = {}) {
    const requestId = `r${++this.next}`;
    return new Promise((ok, no) => {
      // an engine that stops answering fails the run instead of hanging it
      const timer = setTimeout(() => no(new Error(`${requestType}: no answer in 60 s`)), 60000);
      const done = (fn) => (v) => { clearTimeout(timer); fn(v); };
      this.waiting.set(requestId, { ok: done(ok), no: done(no) });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }
  async vendor(requestType, requestData = {}) {
    const r = await this.call('CallVendorRequest', { vendorName: 'ctd', requestType, requestData });
    return r.responseData || {};
  }
  on(fn) {
    this.handlers.push(fn);
  }
  close() {
    try {
      this.ws.close();
    } catch {
      // closed already
    }
  }
}

// a PNG (8-bit RGB or RGBA, not interlaced: what obs-websocket's screenshots are) → pixel(x, y) → [r, g, b, a]
function png(buffer) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const data = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString('latin1', at + 4, at + 8);
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || (body[9] !== 6 && body[9] !== 2) || body[12] !== 0) throw new Error(`PNG kind ${body[8]}/${body[9]}/${body[12]}`);
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y ? out[(y - 1) * stride + x] : 0;
      const c = y && x >= channels ? out[(y - 1) * stride + x - channels] : 0;
      let p = 0;
      if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) {
        const e = a + b - c;
        const pa = Math.abs(e - a);
        const pb = Math.abs(e - b);
        const pc = Math.abs(e - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = (v + p) & 255;
    }
  }
  return { width, height, pixel: (x, y) => [0, 1, 2].map((i) => out[y * stride + x * channels + i]).concat(channels === 4 ? out[y * stride + x * channels + 3] : 255) };
}

// ------------------------------------------------------------------------------------------------ the engine
const DATA = join(WORK, 'data');
const PASSWORD = randomBytes(12).toString('hex');
let engine = null;
let engineLog = '';
function startEngine() {
  mkdirSync(DATA, { recursive: true, mode: 0o700 });
  writeFileSync(join(WORK, 'relay.token'), `${relay.token}\n`, { mode: 0o600 });
  writeFileSync(join(WORK, 'ws.password'), `${PASSWORD}\n`, { mode: 0o600 });
  engine = spawn(LAUNCHER, [], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    CTD_OBS_DATA_DIR: DATA, CTD_OBS_WS_PORT: String(WS_PORT), CTD_OBS_WS_PASSWORD_FILE: join(WORK, 'ws.password'), CTD_OBS_NO_WEB: '1',
    CTD_OBS_LOG_STDOUT: '1', CTD_OBS_RELAY_URL: `http://127.0.0.1:${RELAY_PORT}/api/v1`, CTD_OBS_RELAY_TOKEN_FILE: join(WORK, 'relay.token'),
    CTD_OBS_RELAY_PROFILE: 'default' } });
  // with CTD_OBS_LOG_STDOUT the engine's own log comes here too: what `docker logs` would show
  engine.stdout.on('data', (d) => { engineLog += d; });
  engine.stderr.on('data', (d) => { engineLog += d; });
  engine.exited = new Promise((ok) => engine.on('exit', (code, signal) => ok({ code, signal })));
}
async function stopEngine() {
  engine.kill('SIGTERM');
  const how = await Promise.race([engine.exited, sleep(40000).then(() => null)]);
  if (!how) engine.kill('SIGKILL');
  return how;
}
async function connect(subscriptions) {
  return until(async () => new Obs().connect(WS_PORT, PASSWORD, subscriptions).catch(() => null), 180000, 1000);
}
function filesUnder(dir) {
  const out = [];
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const path = join(dir, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) out.push(...filesUnder(path));
    else if (st.isFile()) out.push(path);
  }
  return out;
}
// files under the data folder that hold a key or a page's address; the browser's own profile is listed apart
function searchFiles() {
  const found = { engine: [], browser: [] };
  for (const path of filesUnder(DATA)) {
    let text;
    try {
      text = readFileSync(path).toString('latin1');
    } catch {
      continue;
    }
    const browser = path.includes('/plugin_config/obs-browser/');
    const log = path.includes('/ctd-obs/logs/');
    if (secretIn(text) || (addressIn(text) && !log)) (browser ? found.browser : found.engine).push(path.slice(DATA.length + 1));
  }
  return found;
}

// ------------------------------------------------------------------------------------------------ the run
const SCENE = 'Overlay test';
async function shot(obs, sourceName, width, height) {
  const r = await obs.call('GetSourceScreenshot', { sourceName, imageFormat: 'png', imageWidth: width, imageHeight: height });
  return png(Buffer.from(r.imageData.replace(/^data:image\/png;base64,/, ''), 'base64'));
}
const isColor = (p, [r, g, b]) => p[3] > 200 && Math.abs(p[0] - r) < 60 && Math.abs(p[1] - g) < 60 && Math.abs(p[2] - b) < 60;
const isClear = (p) => p[3] < 20;
// the left half is the overlay's colour, the right half is see-through
async function draws(obs, sourceName, color, ms = 45000) {
  let last = null;
  const ok = await until(async () => {
    const img = await shot(obs, sourceName, 192, 108);
    last = [img.pixel(40, 54), img.pixel(150, 54)];
    return isColor(last[0], color) && isClear(last[1]);
  }, ms, 500);
  return { ok, last: JSON.stringify(last) };
}
async function drawsNothing(obs, sourceName, ms = 20000) {
  let last = null;
  const ok = await until(async () => {
    const img = await shot(obs, sourceName, 192, 108);
    last = [img.pixel(40, 54), img.pixel(150, 54)];
    return isClear(last[0]) && isClear(last[1]);
  }, ms, 500);
  return { ok, last: JSON.stringify(last) };
}
const state = async (obs, sourceName) => obs.vendor('GetOverlayState', { sourceName });
const stateIs = (obs, sourceName, want, ms = 20000) => until(async () => (await state(obs, sourceName)).state === want, ms);

async function main() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  const api = createServer(relayApi);
  await new Promise((ok) => api.listen(RELAY_PORT, '127.0.0.1', ok));
  await servePages(OVERLAY_PORTS[0]);
  startEngine();
  let obs = await connect();
  if (!check(!!obs, 'the engine started and obs-websocket answers')) return;

  const kinds = (await obs.call('GetInputKindList', { unversioned: true })).inputKinds;
  check(kinds.includes(KIND), `the engine has the kind ${KIND} (supervised mode)`);
  const caps = await obs.vendor('GetCapabilities').catch(() => ({}));
  check(JSON.stringify(caps).includes('GetOverlayChoices') && JSON.stringify(caps).includes('GetOverlayState'), 'the vendor announces GetOverlayChoices and GetOverlayState');
  check(await until(() => relay.types.split(',').includes('video.overlays.changed'), 30000), 'the event stream names video.overlays.changed');

  // Properties by kind: no source behind them (libobs passes NULL); the engine must still be there afterwards
  const byKind = await obs.vendor('GetPropertiesSchema', { target: 'input', kind: KIND }).catch((e) => ({ ok: false, error: e.message }));
  const names = ((byKind.properties || []).find((p) => p.name === 'overlay_id') || {}).items || [];
  check(byKind.ok !== false && (await obs.call('GetVersion').then(() => true, () => false)), `GetPropertiesSchema by kind answers and the engine lives (${byKind.error || 'ok'})`);

  // The engine builds its first scenes on its main thread once Relay's feeds are known. A scene made from here at
  // that very moment stops the engine for good (libobs holds the "source_create" signal while OBS's own handler
  // waits for the main thread, which waits for that signal: found with this test, not the overlay source's doing).
  check(await until(() => /supervised: default scene collection|left as it is/.test(engineLog), 90000), 'the engine built its first scenes');
  await sleep(1000);
  await obs.call('CreateScene', { sceneName: SCENE });
  await obs.call('SetCurrentProgramScene', { sceneName: SCENE });

  if (NO_BROWSER) {
    check(!kinds.includes('browser_source'), 'this engine has no browser source');
    await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay A', inputKind: KIND, inputSettings: { overlay_id: 'scoreboard' } });
    check(await stateIs(obs, 'Overlay A', 'problem'), 'without a browser source the state is "problem"');
    const said = await state(obs, 'Overlay A');
    check(/web pages/.test(said.text), `… and it says why (${said.text})`);
    check((await shot(obs, 'Overlay A', 192, 108)).width === 192 && (await obs.call('GetVersion').then(() => true, () => false)), 'it draws nothing and the engine lives');
    obs.close();
    await stopEngine();
    return;
  }

  check(await until(async () => (await obs.vendor('GetOverlayChoices')).known === true, 30000), 'GetOverlayChoices: known once the list arrived');
  const choices = await obs.vendor('GetOverlayChoices');
  check(choices.ok && choices.overlays.length === 4 && choices.overlays[0].id === 'scoreboard' && choices.overlays[0].width === 1920
    && choices.overlays[1].width === 1920 && choices.overlays[1].height === 1080 && choices.overlays[2].width === 1280 && choices.overlays[0].problem === ''
    && Object.keys(choices.overlays[0]).sort().join() === 'height,id,name,problem,width',
  `GetOverlayChoices: id, name, size (1920x1080 for null; the landscape canvas of two), problem; nothing else (${JSON.stringify(choices.overlays.map((o) => [o.id, o.width, o.height]))})`);
  const again = await obs.vendor('GetPropertiesSchema', { target: 'input', kind: KIND });
  const listed = ((again.properties || []).find((p) => p.name === 'overlay_id') || {}).items || names;
  check(['Scoreboard', 'Lower third', 'Tall', 'Beeper'].every((n) => listed.some((i) => i.name === n)), `Properties by kind list the overlays by name (${listed.map((i) => i.name).join(', ')})`);

  // ---- create, as Relay does, and draw
  const made = await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay A', inputKind: KIND, inputSettings: { overlay_id: 'scoreboard' } });
  const first = await state(obs, 'Overlay A'); // asked in the same breath, as Relay does after making one
  check(['loading', 'drawing'].includes(first.state) && first.name === 'Scoreboard', `asked at once, it already knows its overlay (${first.state}, ${first.name})`);
  check(await stateIs(obs, 'Overlay A', 'drawing', 30000), 'created with { overlay_id }: the state becomes "drawing"');
  let look = await draws(obs, 'Overlay A', [255, 0, 0]);
  check(look.ok, `the screenshot shows the overlay's colour on the left and is see-through on the right (${look.last})`);
  check(relay.loads.scoreboard === 1, `the page was opened once (${relay.loads.scoreboard})`);
  let transform = await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: made.sceneItemId });
  check(transform.sceneItemTransform.sourceWidth === 1920 && transform.sceneItemTransform.sourceHeight === 1080, 'its size is the overlay canvas\'s (1920x1080)');
  check(await until(async () => (await obs.call('GetInputSettings', { inputName: 'Overlay A' })).inputSettings.overlay_name === 'Scoreboard', 10000),
    'the engine keeps overlay_name current');
  const settings = (await obs.call('GetInputSettings', { inputName: 'Overlay A' })).inputSettings;
  check(Object.keys(settings).sort().join() === 'overlay_id,overlay_name', `its settings are overlay_id and overlay_name, nothing else (${Object.keys(settings).sort().join()})`);
  const said = await state(obs, 'Overlay A');
  check(said.ok && said.overlayId === 'scoreboard' && said.name === 'Scoreboard' && typeof said.text === 'string' && said.text.length > 0, `GetOverlayState: ${JSON.stringify(said)}`);
  const inputs = (await obs.call('GetInputList')).inputs;
  check(inputs.filter((i) => i.inputKind === 'browser_source').length === 0 && inputs.some((i) => i.inputName === 'Overlay A'), 'the page is not in the input list: only the Overlay source is');

  // what a person does to it must survive every change of address
  await obs.call('SetSceneItemTransform', { sceneName: SCENE, sceneItemId: made.sceneItemId, sceneItemTransform: { positionX: 100, positionY: 50, scaleX: 0.5, scaleY: 0.5 } });
  await obs.call('CreateSourceFilter', { sourceName: 'Overlay A', filterName: 'Tint', filterKind: 'color_filter_v2', filterSettings: {} });
  const kept = async () => {
    const items = (await obs.call('GetSceneItemList', { sceneName: SCENE })).sceneItems;
    const t = (await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: made.sceneItemId })).sceneItemTransform;
    const filters = (await obs.call('GetSourceFilterList', { sourceName: 'Overlay A' })).filters;
    return items.some((i) => i.sceneItemId === made.sceneItemId && i.sourceName === 'Overlay A') && t.positionX === 100 && t.positionY === 50
      && t.scaleX === 0.5 && filters.length === 1 && filters[0].filterName === 'Tint';
  };

  // ---- nothing changed: events and a periodic poll must not touch the page
  const listsBefore = relay.lists;
  for (let i = 0; i < 6; i++) {
    announce();
    await sleep(i < 3 ? 50 : 700);
  }
  await until(() => relay.lists > listsBefore, 10000);
  await sleep(2500);
  const asked = relay.lists - listsBefore;
  check(asked >= 1 && asked <= 4, `six events in a burst and after: the list was asked ${asked} time(s) (bursts are one ask)`);
  check(relay.loads.scoreboard === 1, 'the same list again: the page was not reloaded');
  const beforePoll = relay.lists;
  check(await until(() => relay.lists > beforePoll, 70000, 1000), 'the list is asked again by itself within 60 s');
  await sleep(1500);
  check(relay.loads.scoreboard === 1 && (await state(obs, 'Overlay A')).state === 'drawing', 'after the periodic ask: still one page load, still drawing');

  // ---- a new key
  const oldKey = relay.key;
  relay.key = newKey();
  relay.keys.add(relay.key);
  relay.overlays[0].color = [0, 200, 200];
  // and a long list from here on, each overlay with a key of its own: the key of a page that runs is still taken out
  // of the log when the page prints it (the search at the end)
  for (let i = 0; i < 90; i++) {
    const key = newKey();
    relay.keys.add(key);
    relay.overlays.push({ id: `other-${i}`, name: `Other ${i}`, problem: null, color: [9, 9, 9], canvases: [{ id: 'main', width: 640, height: 360, key }] });
  }
  announce();
  check(await until(() => relay.loads.scoreboard === 2, 20000), `a new key: the page is opened again at the new address, once (${relay.loads.scoreboard})`);
  look = await draws(obs, 'Overlay A', [0, 200, 200]);
  check(look.ok, `… and the new page is drawn (${look.last})`);
  check(await kept(), 'the same scene item, its position and scale, and the filter are untouched');
  check(oldKey !== relay.key && (await state(obs, 'Overlay A')).state === 'drawing', 'the state is "drawing" again');

  // ---- a new port (the overlay server restarted)
  await servePages(OVERLAY_PORTS[1]);
  relay.overlays[0].color = [200, 0, 200];
  announce();
  check(await until(() => relay.loads.scoreboard === 3, 20000), `a new port: opened again there, once (${relay.loads.scoreboard})`);
  look = await draws(obs, 'Overlay A', [200, 0, 200]);
  check(look.ok && await kept(), `… drawn from the new port, the scene item as it was (${look.last})`);

  // ---- a new size at the same address: no reload
  relay.overlays[0].canvases[0].width = 1280;
  relay.overlays[0].canvases[0].height = 720;
  announce();
  check(await until(async () => (await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: made.sceneItemId })).sceneItemTransform.sourceWidth === 1280, 20000),
    'a new size: the source is 1280x720');
  await sleep(1500);
  look = await draws(obs, 'Overlay A', [200, 0, 200]);
  check(relay.loads.scoreboard === 3 && look.ok, `… without reloading the page (${relay.loads.scoreboard} loads)`);

  // ---- 503: the overlays are off or restarting
  relay.mode = 503;
  announce();
  check(await stateIs(obs, 'Overlay A', 'waiting'), '503: the state is "waiting"');
  look = await draws(obs, 'Overlay A', [200, 0, 200], 5000);
  check(look.ok && relay.loads.scoreboard === 3, '… and what was drawn stays');
  const during = relay.lists;
  check(await until(() => relay.lists >= during + 2, 15000), 'it is asked again while it waits (a backoff)');
  const link = await obs.vendor('GetRelayStatus');
  check(link.link === 'connected', `the rest of the link is not upset (${link.link}: ${link.message})`);
  // a source made while Relay can't say where the page is: nothing is opened, nothing breaks
  await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay Late', inputKind: KIND, inputSettings: { overlay_id: 'lower-3rd' } });
  check(await stateIs(obs, 'Overlay Late', 'waiting') && !relay.loads['lower-3rd'], 'a source made meanwhile waits');
  relay.mode = 'list';
  check(await stateIs(obs, 'Overlay A', 'drawing', 40000), 'back: "drawing" by itself');
  check(relay.loads.scoreboard === 3, '… without a reload: the address did not change');
  check(await stateIs(obs, 'Overlay Late', 'drawing') && (await draws(obs, 'Overlay Late', [0, 0, 255])).ok, 'the source made meanwhile draws now');
  const late = (await obs.call('GetSceneItemList', { sceneName: SCENE })).sceneItems.find((i) => i.sourceName === 'Overlay Late');
  transform = await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: late.sceneItemId });
  check(transform.sceneItemTransform.sourceWidth === 1920 && transform.sceneItemTransform.sourceHeight === 1080, 'an overlay without a size is 1920x1080');

  // ---- 404 and 403 for the list: said, the picture stays, the link stays
  for (const [mode, words] of [[404, /Update Relay/], [403, /allow/]]) {
    relay.mode = mode;
    announce();
    check(await stateIs(obs, 'Overlay A', 'problem'), `${mode}: the state is "problem"`);
    let text = '';
    const told = await until(async () => words.test((text = (await state(obs, 'Overlay A')).text)), 20000); // the 403 follows the 404: same state, other words
    check(told && (await draws(obs, 'Overlay A', [200, 0, 200], 5000)).ok, `… it says why, and what was drawn stays (${text})`);
    check((await obs.vendor('GetRelayStatus')).link === 'connected', `… and the link stays connected after a ${mode}`);
  }
  relay.mode = 'list';
  announce();
  check(await stateIs(obs, 'Overlay A', 'drawing', 70000) && relay.loads.scoreboard === 3, 'the list is back: drawing, no reload');

  // ---- deleted, and back
  const scoreboard = relay.overlays.shift();
  announce();
  check(await stateIs(obs, 'Overlay A', 'removed'), 'missing from the list: the state is "removed"');
  look = await drawsNothing(obs, 'Overlay A');
  check(look.ok, `… and nothing is drawn (${look.last})`);
  check(/deleted/.test((await state(obs, 'Overlay A')).text) && (await state(obs, 'Overlay A')).name === 'Scoreboard', 'it says the overlay was deleted, and still names it');
  const props = await obs.vendor('GetPropertiesSchema', { target: 'input', sourceName: 'Overlay A' });
  const rows = ((props.properties || []).find((p) => p.name === 'overlay_id') || {}).items || [];
  check(rows.some((r) => r.value === 'scoreboard' && /not found/.test(r.name)), `Properties keep a "not found" row for it (${rows.map((r) => r.name).join(', ')})`);
  check((props.properties || []).some((p) => p.name === 'status' && p.type === 'text') && !JSON.stringify(props).includes('"url"'), 'Properties have a status line and no address');
  relay.overlays.unshift(scoreboard);
  announce();
  check(await stateIs(obs, 'Overlay A', 'drawing') && (await draws(obs, 'Overlay A', [200, 0, 200])).ok && relay.loads.scoreboard === 4, 'it is back in the list: drawn again');
  check(await kept(), 'the scene item, its transform and its filter outlived the deletion');

  // ---- two sources, one overlay
  await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay B', inputKind: KIND, inputSettings: { overlay_id: 'scoreboard' } });
  check(await stateIs(obs, 'Overlay B', 'drawing') && (await draws(obs, 'Overlay B', [200, 0, 200])).ok && (await draws(obs, 'Overlay A', [200, 0, 200], 5000)).ok,
    'a second source with the same overlay: both draw');
  await obs.call('RemoveInput', { inputName: 'Overlay B' });
  await sleep(1500);
  check((await draws(obs, 'Overlay A', [200, 0, 200], 5000)).ok, 'the second removed: the first still draws');

  // ---- a canvas by name, and the choice in Properties
  const tallMade = await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay Tall', inputKind: KIND, inputSettings: { overlay_id: 'tall' } });
  const atOnce = (await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: tallMade.sceneItemId })).sceneItemTransform;
  check(atOnce.sourceWidth === 1280 && atOnce.sourceHeight === 720, `a source just made has its canvas's size at once, to be fitted by (${atOnce.sourceWidth}x${atOnce.sourceHeight})`);
  check(await stateIs(obs, 'Overlay Tall', 'drawing'), 'an overlay with two canvases draws');
  const tall = (await obs.call('GetSceneItemList', { sceneName: SCENE })).sceneItems.find((i) => i.sourceName === 'Overlay Tall');
  const size = async () => {
    const t = (await obs.call('GetSceneItemTransform', { sceneName: SCENE, sceneItemId: tall.sceneItemId })).sceneItemTransform;
    return `${t.sourceWidth}x${t.sourceHeight}`;
  };
  check(await until(async () => (await size()) === '1280x720', 10000), `no canvas named: the landscape one, though the vertical one is listed first (${await size()})`);
  const tallProps = await obs.vendor('GetPropertiesSchema', { target: 'input', sourceName: 'Overlay Tall' });
  const canvas = (tallProps.properties || []).find((p) => p.name === 'canvas') || {};
  const oneCanvas = ((await obs.vendor('GetPropertiesSchema', { target: 'input', sourceName: 'Overlay A' })).properties || []).find((p) => p.name === 'canvas') || {};
  check(canvas.visible === true && (canvas.items || []).length === 3 && oneCanvas.visible === false, `Properties offer the canvases only where there are two (${(canvas.items || []).map((i) => i.name).join(' | ')})`);

  // ---- the canvas that is drawn already, now chosen by name; then the overlay gets a problem and comes without a page
  const tallOverlay = relay.overlays.find((o) => o.id === 'tall');
  const autoLoads = relay.loads.tall;
  await obs.call('SetInputSettings', { inputName: 'Overlay Tall', inputSettings: { canvas: 'landscape' }, overlay: true });
  await sleep(1500);
  const tallCanvases = tallOverlay.canvases;
  tallOverlay.problem = 'Its template is missing.';
  tallOverlay.canvases = [];
  announce();
  check(await stateIs(obs, 'Overlay Tall', 'problem'), 'an overlay with a problem and no page says so');
  await sleep(1500);
  look = await draws(obs, 'Overlay Tall', [0, 255, 0], 5000);
  check(look.ok && relay.loads.tall === autoLoads && (await size()) === '1280x720', `… and the page that runs stays on screen, also with its canvas chosen by name since (${look.last}, ${relay.loads.tall - autoLoads} reloads)`);
  tallOverlay.problem = null;
  tallOverlay.canvases = tallCanvases;
  announce();
  check(await stateIs(obs, 'Overlay Tall', 'drawing') && relay.loads.tall === autoLoads, 'the problem gone: drawing, without a reload');
  await obs.call('SetInputSettings', { inputName: 'Overlay Tall', inputSettings: { canvas: 'vertical' }, overlay: true });
  check(await until(async () => (await size()) === '1080x1920', 10000), `canvas "vertical": ${await size()}`);

  // ---- an overlay that gets a problem and comes without a size: what runs keeps its size and its page
  const tallSizes = tallOverlay.canvases.map((c) => [c.width, c.height]);
  const tallLoads = relay.loads.tall;
  tallOverlay.problem = 'Its template is missing.';
  for (const c of tallOverlay.canvases) c.width = c.height = null;
  announce();
  check(await stateIs(obs, 'Overlay Tall', 'problem') && (await state(obs, 'Overlay Tall')).text.endsWith('Its template is missing.'), 'an overlay with a problem says so, with Relay\'s words');
  await sleep(1500);
  check((await size()) === '1080x1920' && relay.loads.tall === tallLoads, `… and with no size from Relay it stays as large as it was, without a reload (${await size()})`);
  tallOverlay.problem = null;
  tallOverlay.canvases.forEach((c, i) => { [c.width, c.height] = tallSizes[i]; });
  announce();
  check(await stateIs(obs, 'Overlay Tall', 'drawing') && (await size()) === '1080x1920', 'the problem gone: drawing again, the same size');

  // ---- shown, hidden, active: the page is told as a browser source's page is
  // only what the page says after each change counts: an earlier page of this overlay (the second source's, as it
  // was removed) may have said "not visible" last
  let from = (relay.notes.scoreboard || []).length;
  const visible = () => (relay.notes.scoreboard || []).slice(from).filter((n) => n.startsWith('visible:')).pop();
  const active = () => (relay.notes.scoreboard || []).slice(from).filter((n) => n.startsWith('active:')).pop();
  await obs.call('SetSceneItemEnabled', { sceneName: SCENE, sceneItemId: made.sceneItemId, sceneItemEnabled: false });
  check(await until(() => visible() === 'visible:false' && active() === 'active:false', 15000), `hidden in the scene: the page hears it is not visible and not active (${visible()}, ${active()})`);
  from = (relay.notes.scoreboard || []).length;
  await obs.call('SetSceneItemEnabled', { sceneName: SCENE, sceneItemId: made.sceneItemId, sceneItemEnabled: true });
  check(await until(() => visible() === 'visible:true' && active() === 'active:true', 15000), `shown again: visible and active (${visible()}, ${active()})`);
  check(relay.loads.scoreboard === 4 + 1, `hiding and showing reloaded nothing (${relay.loads.scoreboard} loads, one of them the second source's)`);

  // ---- sound
  const meters = await connect(1 << 16);
  let loudest = 0;
  const heard = new Set();
  meters.on((type, data) => {
    if (type !== 'InputVolumeMeters') return;
    for (const input of data.inputs || []) {
      heard.add(input.inputName);
      // [0] is the loudness of the samples themselves. Not the peaks ([1], [2]): obs-websocket starts a new meter's
      // peak from memory it never set, so an input's first peak can be any number.
      if (input.inputName === 'Overlay Sound') for (const channel of input.inputLevelsMul || []) loudest = Math.max(loudest, channel[0]);
    }
  });
  await obs.call('CreateInput', { sceneName: SCENE, inputName: 'Overlay Sound', inputKind: KIND, inputSettings: { overlay_id: 'beeper' } });
  check(await stateIs(obs, 'Overlay Sound', 'drawing'), 'an overlay that plays a tone draws');
  check(await until(() => loudest > 0.01, 40000) && loudest <= 1, `its sound comes out of the Overlay source, in the mixer (loudness ${loudest.toFixed(3)})`);
  const tracks = await obs.call('GetInputAudioTracks', { inputName: 'Overlay Sound' }).catch(() => null);
  const known = new Set((await obs.call('GetInputList')).inputs.map((i) => i.inputName));
  check(!!tracks && heard.has('Overlay Sound') && [...heard].every((n) => known.has(n)), `the mixer has the Overlay source, with tracks like any input, and nothing that isn't in the input list (${[...heard].join(', ')})`);
  await obs.call('SetInputMute', { inputName: 'Overlay Sound', inputMuted: true });
  await sleep(1500);
  loudest = 0;
  await sleep(1500);
  check((await obs.call('GetInputMute', { inputName: 'Overlay Sound' })).inputMuted === true, 'it mutes like any input');
  await obs.call('SetInputMute', { inputName: 'Overlay Sound', inputMuted: false });
  await obs.call('RemoveInput', { inputName: 'Overlay Sound' });
  meters.close();

  // ---- every answer obs-websocket gives about it
  const asks = [['GetInputList'], ['GetInputSettings', { inputName: 'Overlay A' }], ['GetInputDefaultSettings', { inputKind: KIND }],
    ['GetInputPropertiesListPropertyItems', { inputName: 'Overlay A', propertyName: 'overlay_id' }], ['GetSourceFilterList', { sourceName: 'Overlay A' }],
    ['GetSceneItemList', { sceneName: SCENE }], ['GetSourceActive', { sourceName: 'Overlay A' }], ['GetSceneList'], ['GetGroupList'], ['GetHotkeyList'],
    ['GetSpecialInputs'], ['GetStats'], ['GetInputKindList'], ['GetSourceFilterDefaultSettings', { filterKind: 'color_filter_v2' }],
    ['GetInputAudioMonitorType', { inputName: 'Overlay A' }], ['GetInputVolume', { inputName: 'Overlay A' }]];
  const vendorAsks = [['GetOverlayChoices'], ['GetOverlayState', { sourceName: 'Overlay A' }], ['GetPropertiesSchema', { target: 'input', sourceName: 'Overlay A' }],
    ['GetPropertiesSchema', { target: 'input', kind: KIND }], ['GetMissingFiles'], ['GetCurrentLog'], ['GetFeeds'], ['GetIssues'], ['GetCapabilities'],
    ['GetSupervisedState'], ['GetRelayStatus'], ['GetSceneItemOptionsList', { sceneName: SCENE }]];
  let answered = 0;
  for (const [type, data] of asks) answered += await obs.call(type, data).then(() => 1, () => 0);
  for (const [type, data] of vendorAsks) answered += await obs.vendor(type, data).then(() => 1, () => 0);
  const log = await obs.vendor('GetCurrentLog').catch(() => ({}));
  const logText = JSON.stringify(log);
  check(answered >= asks.length + vendorAsks.length - 4, `${answered} of ${asks.length + vendorAsks.length} requests about it answered`);
  check(logText.includes('obs-browser') && logText.includes('thisFunctionDoesNotExist'), 'the browser source wrote the page\'s JavaScript errors into the log (GetCurrentLog)');
  check(logText.includes('key=[redacted]') && logText.includes('my key is [redacted]'), '… with the key taken out of the address and of the line that printed it');

  // ---- restart: the saved scene holds the id only, and the overlay comes back by itself
  obs.close();
  const how = await stopEngine();
  check(!!how && how.code === 0, `the engine stops cleanly (${JSON.stringify(how)})`);
  const scenes = filesUnder(DATA).filter((f) => f.endsWith('.json') && !f.includes('/plugin_config/') && readFileSync(f, 'utf8').includes(KIND));
  const saved = scenes.map((f) => readFileSync(f, 'utf8')).join('\n');
  check(scenes.length > 0 && saved.includes('"overlay_id"') && saved.includes('scoreboard') && saved.includes(KIND), `the scene collection holds the Overlay source and its overlay_id (${scenes.length} file(s))`);
  check(!saved.includes('browser_source') && !/"url"\s*:/.test(saved) && !secretIn(saved) && !addressIn(saved), 'no browser source, no address and no key in the scene collection');
  const loadsBefore = relay.loads.scoreboard;
  relay.key = newKey(); // Relay restarted too: the overlay server has a new key
  relay.keys.add(relay.key);
  startEngine();
  obs = await connect();
  check(!!obs, 'the engine starts again');
  await obs.call('SetCurrentProgramScene', { sceneName: SCENE }).catch(() => {});
  check(await stateIs(obs, 'Overlay A', 'drawing', 60000) && (await draws(obs, 'Overlay A', [200, 0, 200])).ok && relay.loads.scoreboard > loadsBefore,
    'after the restart the source draws again by itself, at the address Relay gives now');
  check(await kept(), 'its scene item, transform and filter were saved and loaded');
  check((await size()) === '1080x1920', 'the canvas choice was saved and loaded');
  const after = (await obs.call('GetInputSettings', { inputName: 'Overlay A' })).inputSettings;
  check(Object.keys(after).sort().join() === 'overlay_id,overlay_name', 'its settings are still the id and the name only');
  await obs.vendor('GetCurrentLog').catch(() => ({}));
  obs.close();
  const stopped = await stopEngine();
  check(!!stopped && stopped.code === 0, 'the engine stops cleanly again');

  // ---- the key: nowhere but in memory
  check(leaks.length === 0, `no key in any of ${messages} obs-websocket messages, and no page address outside the log's own lines${leaks.length ? `: ${leaks[0]}` : ''}`);
  const found = searchFiles();
  check(found.engine.length === 0, `no key in the engine's files (settings, scenes, logs), and no page address outside the logs${found.engine.length ? `: ${found.engine.join(', ')}` : ''}`);
  check(!secretIn(engineLog), 'no key in what the engine printed (its log on stdout): an address there has its key masked');
  check(/key=\[redacted\]/.test(engineLog), '… where the browser source\'s lines are, masked');
  console.log(`note the browser's own profile (plugin_config/obs-browser) holds the address in ${found.browser.length} file(s)${found.browser.length ? `: ${found.browser.slice(0, 6).join(', ')}` : ''}`);
  console.log(`note page loads: ${JSON.stringify(relay.loads)}; wrong-key requests: ${relay.wrongKey}; list asked ${relay.lists} times`);
}

main().catch((err) => {
  failed++;
  console.log(`FAIL the run stopped: ${err.stack || err}`);
}).finally(async () => {
  if (engine && engine.exitCode === null && engine.signalCode === null) await stopEngine();
  if (failed) writeFileSync(join(WORK, 'engine.log'), engineLog.replace(new RegExp([...relay.keys].join('|'), 'g'), '[key]'));
  console.log(`${failed ? 'FAILED' : 'PASSED'}: ${passed} ok, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
