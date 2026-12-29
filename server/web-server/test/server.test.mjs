// CTD OBS Web's server (supervised mode), against the fake obs-websocket the page's tests use.
//   cd server/web-server && npm ci && (cd ../web/test && npm ci) && npm test

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { createFakeObs } from '../../web/test/fake-obs.mjs';
import { createIdentityChecker, isLoopback, signIdentity } from '../identity.mjs';
import { createWebServer } from '../server.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ctd-obs-web-'));
const secret = randomBytes(32);
const secretFile = join(dir, 'identity.key');
writeFileSync(secretFile, secret.toString('hex'), { mode: 0o600 });
const passwordFile = join(dir, 'ws.password');
writeFileSync(passwordFile, 'test-pass\n', { mode: 0o600 });
const wrongPasswordFile = join(dir, 'wrong.password');
writeFileSync(wrongPasswordFile, 'not-it', { mode: 0o600 });
const quiet = () => {};

async function startFakeObs() {
  const fake = createFakeObs({ password: 'test-pass' });
  const http = createServer();
  http.on('upgrade', (req, socket, head) => fake.handleUpgrade(req, socket, head));
  await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
  return { fake, http, port: http.address().port };
}

async function startWeb(env) {
  const web = createWebServer({ env, log: quiet, obsLink: { pollMs: 200 } });
  const addr = await web.listen(0, '127.0.0.1');
  return { web, base: `http://127.0.0.1:${addr.port}`, port: addr.port };
}

const signed = (method, path, extra = {}) => ({ 'x-relaypro-identity': signIdentity(secret, { method, path, ...extra }) });
const get = (url, headers = {}) => fetch(url, { headers, redirect: 'manual' });

function wsOpen(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'obswebsocket.json', { headers });
    const messages = [];
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    ws.on('open', () => resolve({ ws, messages }));
    ws.on('unexpected-response', (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.on('error', reject);
  });
}
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 30));
  }
  return fn();
};

describe('identity header', () => {
  const check = createIdentityChecker({ file: secretFile, log: quiet });
  const req = (header, { method = 'GET', url = '/obs/', addr = '127.0.0.1' } = {}) => ({
    method, url, headers: header === undefined ? {} : { 'x-relaypro-identity': header }, socket: { remoteAddress: addr },
  });
  it('takes a good one, once', () => {
    const h = signIdentity(secret, { method: 'GET', path: '/obs/' });
    assert.equal(check(req(h)).identity.uid, 'u1');
    assert.equal(check(req(h)).error, 'replayed');
  });
  it('no header is signed out, not an error', () => assert.deepEqual(check(req(undefined)), { none: true }));
  it('refuses another request, a bad MAC, an expired or too-long one, the network', () => {
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/x' }))).error, 'another-request');
    assert.equal(check(req(signIdentity(secret, { method: 'POST', path: '/obs/' }))).error, 'another-request');
    assert.equal(check(req(signIdentity(randomBytes(32), { method: 'GET', path: '/obs/' }))).error, 'signature');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', now: Date.now() - 120_000 }))).error, 'expired');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', ttlMs: 120_000 }))).error, 'bad-time');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', now: Date.now() + 60_000 }))).error, 'bad-time');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/' }), { addr: '192.0.2.7' })).error, 'not-from-relay');
    assert.equal(check(req('v1.junk')).error, 'malformed');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', role: 'operator', owner: true }))).error, 'malformed');
  });
  it('only a header for CTD OBS: aud "ctd-obs" (Relay Pro R2)', () => {
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', aud: null }))).error, 'audience');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', aud: 'overlay' }))).error, 'audience');
    assert.equal(check(req(signIdentity(secret, { method: 'GET', path: '/obs/', aud: 'ctd-obs' }))).identity.uid, 'u1');
  });
  it('knows loopback', () => {
    for (const a of ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1']) assert.ok(isLoopback(a), a);
    for (const a of ['192.0.2.1', '::ffff:198.51.100.2', '', undefined, '10.0.0.1']) assert.ok(!isLoopback(a), a);
  });
});

describe('supervised server', () => {
  let obs;
  let w;
  before(async () => {
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile,
    });
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });

  it('/healthz: the contract shape, from CTD OBS itself', async () => {
    const body = await until(async () => {
      const r = await get(`${w.base}/healthz`);
      const b = r.status === 200 ? await r.json() : null;
      return b && b.ok ? b : null;
    });
    assert.deepEqual(Object.keys(body).filter((k) => k !== 'fpsTarget').sort(),
      ['cpu', 'encodeLagged', 'fps', 'memoryMb', 'obs', 'ok', 'outputs', 'record', 'renderLagged', 'renderTimeMs', 'skippedFrames']); // fpsTarget: optional (GetVideoSettings)
    assert.equal(body.ok, true);
    assert.equal(body.obs, 'running');
    // whatever the fake's GetStats says (other lanes extend the fake), but numbers and from CTD OBS
    assert.ok(typeof body.fps === 'number' && body.fps > 0, `fps ${body.fps}`);
    assert.ok(typeof body.cpu === 'number' && body.cpu > 0, `cpu ${body.cpu}`);
    assert.ok(Number.isInteger(body.skippedFrames), `skippedFrames ${body.skippedFrames}`);
    for (const canvas of ['landscape', 'vertical'])
      assert.ok(['live', 'reconnecting', 'stopped'].includes(body.outputs[canvas]), `${canvas}: ${body.outputs[canvas]}`);
  });
  it('the page only with a good identity header', async () => {
    assert.equal((await get(`${w.base}/obs/`)).status, 401);
    const ok = await get(`${w.base}/obs/`, signed('GET', '/obs/'));
    assert.equal(ok.status, 200);
    // marked for Relay Max: no sign-in form while it loads; html.supervised is never in the HTML
    const html = await ok.text();
    assert.match(html, /<html lang="en" data-by-relay>/);
    assert.match(html, /<title>OBS<\/title>/);
    for (const part of ['<header', '<form', '<footer']) assert.match(html, new RegExp(`${part}[^>]* data-standalone hidden>`));
    assert.match(html, /<p id="opening"(?![^>]*hidden)[^>]*>Opening video…</);
    assert.doesNotMatch(html, /class="[^"]*supervised/);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    // Relay Max's own pages show this page in a frame (/obs/?embed=1); no other site may
    assert.match(ok.headers.get('content-security-policy'), /(^|; )frame-ancestors 'self'(;|$)/);
    assert.equal(ok.headers.get('x-frame-options'), null);
    assert.equal((await get(`${w.base}/obs/js/app.js`, signed('GET', '/obs/'))).status, 401, 'header for another path');
    assert.equal((await get(`${w.base}/obs/js/app.js`, signed('GET', '/obs/js/app.js'))).status, 200);
  });
  it('a replayed header is refused', async () => {
    // config.json: always there, whatever the page's own files are called
    const h = signed('GET', '/obs/config.json');
    assert.equal((await get(`${w.base}/obs/config.json`, h)).status, 200);
    assert.equal((await get(`${w.base}/obs/config.json`, h)).status, 401);
  });
  it('/obs redirects to /obs/; a stripped prefix works too', async () => {
    const r = await get(`${w.base}/obs`, signed('GET', '/obs'));
    assert.equal(r.status, 308);
    assert.equal(r.headers.get('location'), '/obs/');
    assert.equal((await get(`${w.base}/`, signed('GET', '/'))).status, 200);
  });
  it('config.json says supervised', async () => {
    const r = await get(`${w.base}/obs/config.json`, signed('GET', '/obs/config.json'));
    assert.deepEqual(await r.json(), { supervised: true, basePath: '/obs' });
  });
  it('nothing outside the page, and not its tests', async () => {
    for (const p of ['/obs/../web-server/server.mjs', '/obs/%2e%2e/web-server/server.mjs', '/obs/test/run.mjs', '/obs/test/fake-obs.mjs']) {
      const r = await get(`${w.base}${p}`, signed('GET', p));
      assert.ok(r.status === 404 || r.status === 400 || r.status === 401, `${p}: ${r.status}`);
      assert.doesNotMatch(await r.text(), /createWebServer|createFakeObs/);
    }
    assert.equal((await fetch(`${w.base}/obs/`, { method: 'POST', headers: signed('POST', '/obs/') })).status, 405);
  });
  it('the request target is a path, never a URL: //, %2f, %5c, %00 and \\ are refused (400)', async () => {
    const { request } = await import('node:http');
    const raw = (path) => new Promise((ok, bad) => {
      const u = new URL(w.base);
      const r = request({ host: u.hostname, port: u.port, path, headers: signed('GET', path) }, (res) => { res.resume(); ok(res.statusCode); });
      r.on('error', bad);
      r.end();
    });
    for (const p of ['//evil.example/obs/', '/obs/%2fetc', '/obs/%5c..', '/obs/%00', '/obs/a\\b']) assert.equal(await raw(p), 400, p);
  });
  it('obs-websocket through the proxy: the page never sees the password challenge', async () => {
    const { ws, messages } = await wsOpen(`ws://127.0.0.1:${w.port}/obs/ws`, signed('GET', '/obs/ws'));
    const hello = await until(() => messages.find((m) => m.op === 0));
    assert.ok(hello, 'Hello');
    assert.equal(hello.d.authentication, undefined, 'no challenge for the page');
    ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } }));
    assert.ok(await until(() => messages.find((m) => m.op === 2)), 'identified without a password');
    ws.send(JSON.stringify({ op: 6, d: { requestType: 'GetVersion', requestId: 'v' } }));
    const v = await until(() => messages.find((m) => m.op === 7 && m.d.requestId === 'v'));
    assert.equal(v.d.responseData.obsVersion, '33.0.1');
    ws.close();
  });
  it('obs-websocket refused without a good header', async () => {
    await assert.rejects(wsOpen(`ws://127.0.0.1:${w.port}/obs/ws`, {}), (e) => e.status === 401);
    await assert.rejects(wsOpen(`ws://127.0.0.1:${w.port}/obs/ws`, signed('GET', '/obs/')), (e) => e.status === 401);
    await assert.rejects(wsOpen(`ws://127.0.0.1:${w.port}/obs/other`, signed('GET', '/obs/other')), (e) => e.status === 404);
  });
});

describe('supervised server with a wrong password file', () => {
  it('the page gets obs-websocket\'s refusal (4009)', async () => {
    const obs = await startFakeObs();
    const w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: wrongPasswordFile,
      CTD_OBS_IDENTITY_FILE: secretFile,
    });
    const { ws } = await wsOpen(`ws://127.0.0.1:${w.port}/obs/ws`, signed('GET', '/obs/ws'));
    const code = await new Promise((ok) => {
      ws.on('message', (raw) => {
        if (JSON.parse(raw.toString()).op === 0) ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1 } }));
      });
      ws.on('close', ok);
    });
    assert.equal(code, 4009);
    const h = await (await get(`${w.base}/healthz`)).json();
    assert.equal(h.ok, false);
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
});

describe('health in Relay Max (the plugin reports its outputs)', () => {
  it("/healthz outputs are the plugin's six states when it reports them, else read as before", async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const w = await startWeb(env);
    try {
      const sup = obs.fake.plugins['supervised-health'];
      sup.set({ landscape: 'starting', vertical: 'unset' });
      let body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.outputs.landscape === 'starting' ? b : null;
      });
      assert.deepEqual(body.outputs, { landscape: 'starting', vertical: 'unset' });
      sup.set({ landscape: 'live', vertical: 'stopped' });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.outputs.landscape === 'live' ? b : null;
      });
      assert.deepEqual(body.outputs, { landscape: 'live', vertical: 'stopped' });
      sup.set(null);
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return ['live', 'reconnecting', 'stopped'].includes(b.outputs.vertical) && b.outputs.vertical !== 'unset' && b.outputs.landscape !== 'starting' ? b : null;
      });
      assert.ok(['live', 'reconnecting', 'stopped'].includes(body.outputs.landscape));
    } finally {
      await w.web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health in Relay Max: software rendering', () => {
  it('/healthz says renderer and rendererName once the plugin reports them, and nothing else', async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const w = await startWeb(env);
    try {
      const sup = obs.fake.plugins['supervised-health'];
      sup.set({ landscape: 'live', vertical: 'live' });
      let body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.outputs.landscape === 'live' ? b : null;
      });
      assert.equal(body.renderer, undefined, 'not reported: left out');
      assert.equal(body.rendererName, undefined);
      sup.set({ landscape: 'live', vertical: 'live' }, { renderer: 'software', rendererName: 'llvmpipe (LLVM 19.1.7, 256 bits)\n' + 'x'.repeat(200) });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.renderer ? b : null;
      });
      assert.equal(body.renderer, 'software');
      assert.ok(body.rendererName.startsWith('llvmpipe (LLVM 19.1.7, 256 bits) x'), 'one printable line');
      assert.equal(body.rendererName.length, 120);
      sup.set({ landscape: 'live', vertical: 'live' }, { renderer: 'quantum', rendererName: 'nope' });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.renderer === undefined ? b : null;
      });
      assert.equal(body.rendererName, undefined, 'an unknown value: left out');
      sup.set({ landscape: 'live', vertical: 'live' }, { renderer: 'gpu', rendererName: 'NVIDIA GeForce RTX 4070/PCIe/SSE2' });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.renderer === 'gpu' ? b : null;
      });
      assert.equal(body.rendererName, 'NVIDIA GeForce RTX 4070/PCIe/SSE2');
    } finally {
      await w.web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health in Relay Max: the vertical canvas switched off', () => {
  it('/healthz says verticalCanvas and outputs.vertical "off" as the plugin reports them', async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const w = await startWeb(env);
    try {
      const sup = obs.fake.plugins['supervised-health'];
      sup.set({ landscape: 'live', vertical: 'off' }, { verticalCanvas: false });
      let body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.outputs.vertical === 'off' ? b : null;
      });
      assert.deepEqual(body.outputs, { landscape: 'live', vertical: 'off' });
      assert.equal(body.verticalCanvas, false);
      sup.set({ landscape: 'live', vertical: 'starting' }, { verticalCanvas: true });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.verticalCanvas === true ? b : null;
      });
      assert.equal(body.outputs.vertical, 'starting');
      sup.set({ landscape: 'live', vertical: 'live' });
      body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.outputs.vertical === 'live' ? b : null;
      });
      assert.equal(body.verticalCanvas, undefined, 'an older plugin: left out (Relay reads it as on)');
    } finally {
      await w.web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health follows the vertical canvas switch at once', () => {
  it("re-reads on the vertical canvas's enabled_changed event, not only at the next poll", async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const web = createWebServer({ env, log: quiet, obsLink: { pollMs: 60_000 } }); // polls once, at connect
    const addr = await web.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const sup = obs.fake.plugins['supervised-health'];
      sup.set({ landscape: 'live', vertical: 'live' }, { verticalCanvas: true });
      await until(async () => {
        const b = await (await get(`${base}/healthz`)).json();
        return b.obs === 'running' ? b : null;
      });
      // the first poll may have run before the state was set: wait for a reading with the canvas on
      obs.fake.emit('VendorEvent', { vendorName: 'aitum-vertical-canvas', eventType: 'enabled_changed', eventData: { enabled: true } });
      await until(async () => ((await (await get(`${base}/healthz`)).json()).verticalCanvas === true ? true : null));
      sup.set({ landscape: 'live', vertical: 'off' }, { verticalCanvas: false });
      const t0 = Date.now();
      obs.fake.emit('VendorEvent', { vendorName: 'aitum-vertical-canvas', eventType: 'enabled_changed', eventData: { enabled: false } });
      const body = await until(async () => {
        const b = await (await get(`${base}/healthz`)).json();
        return b.verticalCanvas === false ? b : null;
      });
      assert.ok(Date.now() - t0 < 1500, `followed the event within ${Date.now() - t0} ms (the poll is 60 s)`);
      assert.equal(body.outputs.vertical, 'off');
    } finally {
      await web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health carries the configured frame rate', () => {
  it('/healthz fpsTarget is OBS\'s configured fps (GetVideoSettings), next to fps (what it really draws)', async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const w = await startWeb(env);
    try {
      const body = await until(async () => {
        const b = await (await get(`${w.base}/healthz`)).json();
        return b.fpsTarget ? b : null;
      });
      const v = obs.fake.state.video;
      assert.equal(body.fpsTarget, Math.round((v.fpsNumerator / v.fpsDenominator) * 100) / 100);
      assert.equal(typeof body.fps, 'number');
    } finally {
      await w.web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health while CTD OBS is still loading', () => {
  it('looks again every 250 ms until the plugin reports the renderer, not only at the next poll', async () => {
    const obs = await startFakeObs();
    const env = { CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const web = createWebServer({ env, log: quiet, obsLink: { pollMs: 60_000 } }); // the regular poll: once, at connect
    const addr = await web.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const sup = obs.fake.plugins['supervised-health'];
      sup.set({ landscape: 'starting', vertical: 'starting' }); // supervised, renderer not known yet
      await until(async () => ((await (await get(`${base}/healthz`)).json()).obs === 'running' ? true : null));
      await new Promise((r) => setTimeout(r, 400));
      const t0 = Date.now();
      sup.set({ landscape: 'live', vertical: 'off' }, { renderer: 'software', rendererName: 'llvmpipe', verticalCanvas: false });
      const body = await until(async () => {
        const b = await (await get(`${base}/healthz`)).json();
        return b.renderer ? b : null;
      });
      assert.ok(Date.now() - t0 < 1500, `renderer within ${Date.now() - t0} ms (the regular poll is 60 s)`);
      assert.equal(body.verticalCanvas, false);
    } finally {
      await web.close();
      await new Promise((ok) => obs.http.close(ok));
    }
  });
});

describe('health while CTD OBS is down', () => {
  it('starting during the grace time, then crashed; still 200 while the page can serve', async () => {
    const env = { CTD_OBS_WS_PORT: '1', CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    let t = 1_000_000;
    const web = createWebServer({ env, log: quiet, obsLink: { startGraceMs: 1000, now: () => t } });
    const addr = await web.listen(0, '127.0.0.1');
    const r1 = await get(`http://127.0.0.1:${addr.port}/healthz`);
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.obs, 'starting');
    assert.equal(b1.ok, false);
    t += 5000;
    assert.equal((await (await get(`http://127.0.0.1:${addr.port}/healthz`)).json()).obs, 'crashed');
    await web.close();
  });
});

describe('health while CTD OBS is frozen', () => {
  it('is silent when nothing is answered, or no new frame drawn, for 12 s, and back when it moves', async () => {
    // an obs-websocket of our own: it answers GetStats as told
    let mode = 'moves'; // moves | mute (no answers) | stuck (answers, draws nothing) | busy (refuses)
    let frame = 0;
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: () => 'obswebsocket.json' });
    await new Promise((ok) => wss.on('listening', ok));
    wss.on('connection', (c) => {
      c.send(JSON.stringify({ op: 0, d: { rpcVersion: 1 } }));
      c.on('message', (raw) => {
        const { op, d } = JSON.parse(raw.toString());
        if (op === 1) return c.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
        if (mode === 'mute') return;
        if (mode === 'moves') frame++;
        const ok = d.requestType === 'GetStats' && mode !== 'busy';
        c.send(JSON.stringify({ op: 7, d: { requestId: d.requestId, requestType: d.requestType,
          requestStatus: ok ? { result: true, code: 100 } : { result: false, code: 207 }, responseData: ok ? { activeFps: 30, renderTotalFrames: frame } : undefined } }));
      });
    });
    let t = 1_000_000;
    const env = { CTD_OBS_WS_PORT: String(wss.address().port), CTD_OBS_WS_PASSWORD_FILE: passwordFile };
    const web = createWebServer({ env, log: quiet, obsLink: { pollMs: 20, now: () => t } });
    const { port } = await web.listen(0, '127.0.0.1');
    const health = () => get(`http://127.0.0.1:${port}/healthz`).then((r) => r.json(), () => 'silent');
    const settle = () => new Promise((r) => setTimeout(r, 150));
    try {
      assert.equal((await until(async () => { const b = await health(); return b.fps === 30 && b; })).ok, true);
      for (const bad of ['mute', 'stuck']) {
        mode = bad;
        await settle();
        t += 11_000;
        assert.equal((await health()).ok, true, `${bad} for 11 s`);
        t += 2_000;
        await settle();
        assert.equal(await health(), 'silent', `${bad} for 13 s`);
        mode = 'moves';
        assert.equal((await until(async () => { const b = await health(); return b !== 'silent' && b; })).ok, true, `after ${bad}`);
      }
      mode = 'busy';
      await settle();
      t += 13_000;
      await settle();
      assert.equal((await health()).ok, true, 'refusing requests is an answer');
    } finally {
      await web.close();
      for (const c of wss.clients) c.terminate();
      await new Promise((ok) => wss.close(ok));
    }
  });
});

describe('connections that misbehave', () => {
  let obs;
  let web;
  let port;
  before(async () => {
    obs = await startFakeObs();
    ({ web, port } = await startWeb({ CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile }));
  });
  after(async () => {
    await web.close();
    await new Promise((ok) => obs.http.close(ok));
  });

  it('a refused WebSocket that is reset does not end the server', () => {
    // when exactly the reset arrives is luck on a real connection, so the socket is a stand-in
    const socket = new PassThrough();
    web.server.emit('upgrade', { url: '/nope', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, socket, Buffer.alloc(0));
    assert.match(String(socket.read()), /^HTTP\/1\.1 404 /);
    assert.doesNotThrow(() => socket.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })));
    assert.ok(socket.destroyed);
  });

  it('a page that stops reading is disconnected before its messages fill the memory', async () => {
    const upstream = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: () => 'obswebsocket.json' });
    await new Promise((ok) => upstream.on('listening', ok));
    const other = await startWeb({ CTD_OBS_WS_PORT: String(upstream.address().port), CTD_OBS_WS_PASSWORD_FILE: passwordFile });
    try {
      const { ws, messages } = await wsOpen(`ws://127.0.0.1:${other.port}/ws`);
      ws.on('error', () => {});
      const closed = new Promise((ok) => ws.once('close', ok));
      await until(() => upstream.clients.size === 2); // the server's own connection and the page's
      ws._socket.pause();
      const event = JSON.stringify({ op: 5, d: { pad: 'x'.repeat(1024 * 1024) } });
      for (let i = 0; i < 40; i++) {
        for (const c of upstream.clients) c.send(event);
        await new Promise((r) => setTimeout(r, 5));
      }
      await until(() => upstream.clients.size === 1);
      assert.equal(upstream.clients.size, 1, 'the page was let go, the server keeps its own connection');
      ws._socket.resume();
      assert.equal(await closed, 1006);
      assert.ok(messages.length < 30, `the rest was never sent (${messages.length} of 40 came)`);
    } finally {
      await other.web.close();
      for (const c of upstream.clients) c.terminate();
      await new Promise((ok) => upstream.close(ok));
    }
  });

  it('stops at once while somebody is still connected (a recording being downloaded)', async () => {
    const other = await startWeb({ CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile });
    const s = netConnect(other.port, '127.0.0.1');
    s.on('error', () => {});
    await new Promise((ok) => s.write('GET / HTTP/1.1\r\nHost: x\r\n', ok)); // a request that never ends
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await Promise.race([other.web.close().then(() => 'stopped'), new Promise((r) => setTimeout(r, 3000, 'hangs'))]), 'stopped');
    s.destroy();
  });
});

describe('configuration', () => {
  it('supervised mode needs the identity and password files', () => {
    assert.throws(() => createWebServer({ env: { CTD_OBS_SUPERVISED: '1', CTD_OBS_WS_PASSWORD_FILE: passwordFile }, log: quiet }), /IDENTITY_FILE/);
    assert.throws(() => createWebServer({ env: { CTD_OBS_SUPERVISED: '1', CTD_OBS_IDENTITY_FILE: secretFile }, log: quiet }), /PASSWORD_FILE/);
  });
});

describe('standalone (no identity file)', () => {
  it('passes obs-websocket through untouched: the page answers the challenge itself', async () => {
    const obs = await startFakeObs();
    const w = await startWeb({ CTD_OBS_WS_PORT: String(obs.port) });
    const page = await get(`${w.base}/obs/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>CTD OBS Web<\/title>/);
    assert.doesNotMatch(html, /<html[^>]*data-by-relay|data-standalone hidden/);
    assert.match(html, /<p id="opening"[^>]* hidden>/);
    assert.deepEqual(await (await get(`${w.base}/obs/config.json`)).json(), { supervised: false, basePath: '/obs' });
    const { ws, messages } = await wsOpen(`ws://127.0.0.1:${w.port}/obs/ws`, {});
    const hello = await until(() => messages.find((m) => m.op === 0));
    assert.ok(hello.d.authentication, 'the challenge reaches the page');
    ws.close();
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
});

// The seam Relay Max calls (Relay-Pro docs/relay-pro/ONE-APP.md): loopback, the signed identity, supervised only
describe('the seam: /api/record, /api/logs and the new /healthz fields', () => {
  let obs;
  let w;
  const FAKE_KEY = 'live_8f3k2l9q0w1e2r3t4y5u6i7o8p9a0s1d';
  const FAKE_PUBLIC = '203.0.113.45';
  before(async () => {
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile,
    });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).ok);
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });

  const post = (path, body, headers = {}) => fetch(`${w.base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual',
  });

  it('each call refuses a request without the signed identity (401)', async () => {
    assert.equal((await post('/obs/api/record', { action: 'start' })).status, 401);
    assert.equal((await get(`${w.base}/obs/api/logs?tail=10`)).status, 401);
    // a header for another request (GET signed, POST sent; another path) is refused too
    assert.equal((await post('/obs/api/record', { action: 'start' }, signed('GET', '/obs/api/record'))).status, 401);
    assert.equal((await get(`${w.base}/obs/api/logs?tail=10`, signed('GET', '/obs/api/logs?tail=11'))).status, 401);
    // a header signed with another secret
    const other = { 'x-relaypro-identity': signIdentity(randomBytes(32), { method: 'GET', path: '/obs/api/logs' }) };
    assert.equal((await get(`${w.base}/obs/api/logs`, other)).status, 401);
    // and nothing happened: no recording was started
    assert.equal(obs.fake.state.recording, false);
  });

  it('POST /api/record: start, pause, resume, stop; the last file by name only', async () => {
    let r = await post('/obs/api/record', { action: 'start' }, signed('POST', '/obs/api/record'));
    assert.equal(r.status, 200);
    assert.equal(obs.fake.state.recording, true);
    let started = await r.json();
    assert.equal(started.record.active, true);
    assert.equal(started.record.bytes, 2e6); // OBS's outputBytes while it records
    r = await post('/obs/api/record', { action: 'pause' }, signed('POST', '/obs/api/record'));
    assert.equal((await r.json()).record.paused, true);
    r = await post('/obs/api/record', { action: 'resume' }, signed('POST', '/obs/api/record'));
    assert.equal((await r.json()).record.paused, false);
    r = await post('/obs/api/record', { action: 'stop' }, signed('POST', '/obs/api/record'));
    const b = await r.json();
    assert.equal(b.record.active, false);
    assert.equal(b.record.bytes, null); // not recording: no number, whatever OBS still says
    assert.equal(b.record.lastFile, 'test.mkv'); // not /recordings/test.mkv
    const h = await (await get(`${w.base}/healthz`)).json();
    assert.equal(h.record.lastFile, 'test.mkv');
  });

  it('POST /api/record: anything but the four actions is refused; GET is 405', async () => {
    assert.equal((await post('/obs/api/record', { action: 'delete' }, signed('POST', '/obs/api/record'))).status, 400);
    assert.equal((await post('/obs/api/record', { action: 'constructor' }, signed('POST', '/obs/api/record'))).status, 400);
    const notJson = await fetch(`${w.base}/obs/api/record`, { method: 'POST', headers: { 'content-type': 'text/plain', ...signed('POST', '/obs/api/record') }, body: 'start' });
    assert.equal(notJson.status, 400);
    assert.equal((await get(`${w.base}/obs/api/record`, signed('GET', '/obs/api/record'))).status, 405);
  });

  it('GET /api/logs masks keys and addresses with the Logs panel\'s rules', async () => {
    obs.fake.state.vendorLog = true;
    obs.fake.state.log = [
      '12:00:01.100: [CTD] Send stream: srt://' + FAKE_PUBLIC + ':9000?streamid=publish:cam1:key=' + FAKE_KEY,
      '12:00:01.200: [rtmp stream: \'adv_stream\'] connecting to rtmp://' + FAKE_PUBLIC + '/live/' + FAKE_KEY,
      '12:00:01.300: stream key: ' + FAKE_KEY,
      '12:00:01.400: peer ' + FAKE_PUBLIC + ':4455 connected',
      '12:00:02.000: [x264 encoder: \'simple_video_stream\'] bitrate: 4500',
    ];
    const r = await get(`${w.base}/obs/api/logs?tail=10`, signed('GET', '/obs/api/logs?tail=10'));
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/plain/);
    const text = await r.text();
    assert.ok(!text.includes(FAKE_KEY), text);
    assert.ok(!text.includes(FAKE_PUBLIC), text);
    const lines = text.trimEnd().split('\n');
    assert.equal(lines.length, 5);
    for (const l of lines) assert.match(l, /^\d\d:\d\d:\d\d\.\d{3}: /); // each line keeps its time
    assert.ok(lines[4].includes('bitrate: 4500')); // and what isn't secret stays readable
  });

  it('GET /api/logs asks the plugin its real way ({maxBytes}) and reads its text', async () => {
    obs.fake.calls.length = 0;
    obs.fake.state.log = ['12:00:00.000: first', '12:00:01.000: second'];
    const text = await (await get(`${w.base}/obs/api/logs?tail=10`, signed('GET', '/obs/api/logs?tail=10'))).text();
    assert.equal(text, '12:00:00.000: first\n12:00:01.000: second\n');
    const asked = obs.fake.calls.filter((c) => c.requestType === 'CallVendorRequest' && c.requestData.requestType === 'GetCurrentLog');
    assert.ok(asked.length && asked.every((c) => typeof c.requestData.requestData.maxBytes === 'number'), 'maxBytes, not tail');
  });

  it('GET /api/logs?tail=5000 asks for the plugin\'s full 1 MiB', async () => {
    obs.fake.calls.length = 0;
    obs.fake.state.log = Array.from({ length: 20 }, (_, i) => `12:00:${String(i).padStart(2, '0')}.000: line ${i}`);
    const r = await get(`${w.base}/obs/api/logs?tail=5000`, signed('GET', '/obs/api/logs?tail=5000'));
    assert.equal(r.status, 200);
    await r.text();
    const asked = obs.fake.calls.filter((c) => c.requestType === 'CallVendorRequest' && c.requestData.requestType === 'GetCurrentLog');
    assert.ok(asked.length, 'GetCurrentLog was asked');
    assert.equal(asked[asked.length - 1].requestData.requestData.maxBytes, 1048576);
  });

  it('GET /api/logs: no log file is a 503 with the reason, not an empty 200', async () => {
    obs.fake.state.logMissing = true;
    const r = await get(`${w.base}/obs/api/logs?tail=10`, signed('GET', '/obs/api/logs?tail=10'));
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /no log file/);
    obs.fake.state.logMissing = false;
  });

  it('GET /api/logs?tail=N: the last N lines, 1 to 5000', async () => {
    obs.fake.state.log = Array.from({ length: 20 }, (_, i) => `12:00:${String(i).padStart(2, '0')}.000: line ${i}`);
    const r = await get(`${w.base}/obs/api/logs?tail=3`, signed('GET', '/obs/api/logs?tail=3'));
    const text = await r.text();
    assert.deepEqual(text.trimEnd().split('\n').map((l) => l.split(': ')[1]), ['line 17', 'line 18', 'line 19']);
    assert.equal(r.headers.get('x-log-lines'), '3');
    assert.equal(r.headers.get('x-log-truncated'), null); // the whole log fit, nothing was cut
  });

  it('GET /api/logs: fewer lines than asked is marked', async () => {
    obs.fake.state.log = Array.from({ length: 3000 }, (_, i) => `12:00:00.000: ${'x'.repeat(480)} ${i}`);
    const r = await get(`${w.base}/obs/api/logs?tail=5000`, signed('GET', '/obs/api/logs?tail=5000'));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-log-truncated'), '1');
    const body = await r.text();
    const count = body.trimEnd().split('\n').length;
    assert.equal(r.headers.get('x-log-lines'), String(count));
    assert.ok(count < 5000 && count > 1500, `sent ${count} lines`);
  });

  it('/healthz has render time, lags, memory and the recording', async () => {
    const h = await (await get(`${w.base}/healthz`)).json();
    for (const k of ['renderTimeMs', 'renderLagged', 'encodeLagged', 'memoryMb']) assert.equal(typeof h[k], 'number', k);
    assert.deepEqual(Object.keys(h.record).filter((k) => k !== 'lastFile').sort(), ['active', 'bytes', 'paused', 'timecode']);
    assert.equal(h.record.bytes, null); // nothing is recording here
  });
});

describe('the seam outside supervised mode', () => {
  it('is not there at all (404), signed or not', async () => {
    const obs = await startFakeObs();
    const w = await startWeb({ CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port), CTD_OBS_WS_PASSWORD_FILE: passwordFile });
    try {
      assert.equal((await get(`${w.base}/obs/api/logs`)).status, 404);
      assert.equal((await fetch(`${w.base}/obs/api/record`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"start"}' })).status, 404);
      assert.equal(obs.fake.state.recording, false);
    } finally {
      await w.web.close();
      obs.fake.close();
      obs.http.close();
    }
  });
});

// Relay Max's Settings › Video (Relay-Pro docs/relay-pro/ONE-APP.md): GET/PUT /api/video
describe('the seam: /api/video', () => {
  let obs;
  let w;
  before(async () => {
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile,
    });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).ok);
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
  const health = obs => obs.fake.plugins['supervised-health'];
  const put = (body, extra = {}) => fetch(`${w.base}/obs/api/video`, {
    method: 'PUT', headers: { 'content-type': 'application/json', ...signed('PUT', '/obs/api/video', extra) }, body: JSON.stringify(body),
  });
  const read = async () => (await get(`${w.base}/obs/api/video`, signed('GET', '/obs/api/video'))).json();
  const sending = async (landscape, vertical) => {
    health(obs).set({ landscape, vertical });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).outputs.landscape === landscape);
  };

  it('refuses a request without the signed identity (401), and a PUT signed as GET', async () => {
    assert.equal((await get(`${w.base}/obs/api/video`)).status, 401);
    const r = await fetch(`${w.base}/obs/api/video`, { method: 'PUT', headers: { 'content-type': 'application/json', ...signed('GET', '/obs/api/video') }, body: '{}' });
    assert.equal(r.status, 401);
  });

  it('GET: the landscape, the encoder, audio, the vertical canvas, what is sending, and what each group needs', async () => {
    const v = await read();
    assert.deepEqual(v.video, { baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fpsNum: 30, fpsDen: 1 });
    assert.deepEqual(v.encoder, { mode: 'simple', id: 'x264', bitrateKbps: 2500, preset: 'veryfast', keyframeSec: 2 });
    assert.deepEqual(v.audio, { sampleRate: 48000, channels: 2 });
    assert.deepEqual(v.vertical, { enabled: true, warning: '', width: 1080, height: 1920 });
    assert.equal(v.recording.format, 'mkv');
    assert.equal(v.recording.quality, 'Stream');
    assert.deepEqual(v.recording.formats.map((o) => o.value), ['mkv', 'mp4', 'mov', 'hybrid_mp4', 'fragmented_mp4', 'mpegts']);
    assert.equal(v.recording.formats[0].label, 'Matroska (.mkv)');
    assert.deepEqual(v.recording.qualities.map((o) => o.value), ['Stream', 'Small', 'HQ']);
    assert.deepEqual(v.sending, { landscape: false, vertical: false, recording: false, ndi: false, ndiVertical: false });
    assert.deepEqual(v.resetNeeded, { video: 'stop', encoder: 'stop', audio: 'restart', verticalSize: 'stop-vertical', verticalEnabled: 'none',
      recording: 'stop-recording' });
  });

  it('GET: the no-GPU warning (the page\'s own words) only on software rendering', async () => {
    health(obs).set({ landscape: 'stopped', vertical: 'stopped' }, { renderer: 'software', rendererName: 'llvmpipe' });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).renderer === 'software');
    assert.match((await read()).vertical.warning, /720p camera is the supported setup/);
    health(obs).set(null);
  });

  it('PUT while stopped: size, frame rate, bitrate, preset, audio and the vertical size apply', async () => {
    const r = await put({ video: { baseWidth: 1280, baseHeight: 720, fpsNum: 25, fpsDen: 1 }, encoder: { bitrateKbps: 3500, preset: 'superfast' },
      audio: { sampleRate: 44100, channels: 1 }, vertical: { width: 720, height: 1280 } });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.deepEqual(b.groups, ['video', 'encoder', 'audio', 'verticalSize']);
    assert.equal(b.restartNeeded, true); // audio applies after Restart video
    const v = await read();
    assert.equal(v.video.baseWidth, 1280);
    assert.equal(v.video.fpsNum, 25);
    assert.equal(v.encoder.bitrateKbps, 3500);
    assert.equal(v.encoder.preset, 'superfast');
    assert.deepEqual(v.audio, { sampleRate: 44100, channels: 1 });
    assert.equal(v.vertical.width, 720);
  });

  it('PUT while the show is on: 409 in words naming what needs the stop, and nothing changes or stops', async () => {
    await sending('live', 'live');
    const before = await read();
    for (const [body, group, words] of [
      [{ video: { fpsNum: 50, fpsDen: 1 } }, 'video', /frame rate/],
      [{ encoder: { bitrateKbps: 6000 } }, 'encoder', /bitrate/],
      [{ audio: { sampleRate: 48000 } }, 'audio', /audio/],
      [{ vertical: { width: 1080, height: 1920 } }, 'verticalSize', /vertical/],
    ]) {
      const r = await put(body);
      assert.equal(r.status, 409, group);
      const b = await r.json();
      assert.equal(b.group, group);
      assert.match(b.error, words);
      assert.match(b.error, /^Stop the /);
    }
    // every value is checked before the stop rule: a bad one in the same request is 400, not 409
    assert.equal((await put({ encoder: { bitrateKbps: 6000 }, audio: { channels: 7 } })).status, 400);
    const both = await (await put({ encoder: { bitrateKbps: 6000 }, audio: { sampleRate: 48000 } })).json();
    assert.deepEqual(both.groups, ['encoder', 'audio']);
    assert.deepEqual(await read(), before); // nothing changed
    assert.equal((await (await get(`${w.base}/healthz`)).json()).outputs.landscape, 'live'); // nothing stopped
    health(obs).set(null);
  });

  it('PUT while NDI sends a picture: 409 names NDI; paused or off, it applies', async () => {
    await until(async () => { const { landscape, vertical } = (await read()).sending; return !landscape && !vertical; }); // the show before this has ended
    const st = obs.fake.state;
    Object.assign(st, { ndiConfigured: 'send', ndiProgram: true, ndiVertical: false, ndiFilters: [] });
    const v = await read();
    assert.equal(v.sending.ndi, true);
    assert.equal(v.sending.ndiVertical, false);
    const r = await put({ video: { fpsNum: 50, fpsDen: 1 } });
    assert.equal(r.status, 409);
    const b = await r.json();
    assert.equal(b.group, 'video');
    assert.match(b.error, /NDI/);
    assert.notEqual((await read()).video.fpsNum, 50);
    const size = { vertical: { width: v.vertical.width, height: v.vertical.height } };
    assert.equal((await put(size)).status, 200); // NDI doesn't send the vertical
    st.ndiVertical = true;
    const s = await (await put(size)).json();
    assert.equal(s.group, 'verticalSize');
    assert.match(s.error, /NDI/);
    // one source's sender is enough, unless it is audio only
    Object.assign(st, { ndiProgram: false, ndiVertical: false, ndiFilters: [{ sourceName: 'Mic', filterName: 'NDI', enabled: true, state: 'Sending (audio only)' }] });
    assert.equal((await read()).sending.ndi, false);
    st.ndiFilters = [{ sourceName: 'Camera', filterName: 'NDI', enabled: true, state: 'Sending' }];
    assert.equal((await read()).sending.ndi, true);
    st.ndiPaused = true;
    assert.equal((await put({ video: { fpsNum: v.video.fpsNum, fpsDen: v.video.fpsDen } })).status, 200);
    Object.assign(st, { ndiConfigured: 'off', ndiPaused: false, ndiProgram: true });
  });

  it('PUT: the vertical switch applies while live (no stop needed); its size needs only the vertical stopped', async () => {
    await sending('live', 'stopped');
    assert.equal((await put({ vertical: { enabled: false } })).status, 200);
    assert.equal(obs.fake.state.verticalEnabled, false);
    assert.equal((await put({ vertical: { enabled: true, width: 1080, height: 1920 } })).status, 200);
    assert.equal(obs.fake.state.verticalWidth, 1080);
    health(obs).set(null);
  });

  it('PUT: bad values are 400 and nothing is applied; only an admin may change; Advanced output is read-only', async () => {
    await sending('stopped', 'stopped');
    for (const body of [{ video: { baseWidth: 10, baseHeight: 10 } }, { video: { baseWidth: 1280 } }, { video: { fpsNum: 1000, fpsDen: 1 } },
      { encoder: { bitrateKbps: 99 } }, { encoder: { preset: 'placebo' } }, { encoder: { id: 'nvenc' } }, { audio: { sampleRate: 22050 } },
      { audio: { channels: 7 } }, { vertical: { enabled: 'yes' } }, { vertical: { width: 720 } }]) {
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
    }
    const before = await read();
    assert.equal((await put({ encoder: { bitrateKbps: 4000 }, audio: { channels: 7 } })).status, 400); // checked before any is applied
    assert.equal((await read()).encoder.bitrateKbps, before.encoder.bitrateKbps);
    assert.equal((await put({ encoder: { bitrateKbps: 4000 } }, { role: 'operator', owner: false })).status, 403);
    obs.fake.state.profiles[obs.fake.state.profile]['Output/Mode'] = 'Advanced';
    const r = await put({ encoder: { bitrateKbps: 4000 } });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /Advanced output/);
    assert.equal((await read()).encoder.mode, 'advanced');
    // a bad value in a later group is still 400: the Advanced-mode 409 waits until every value is checked
    const later = await put({ encoder: { bitrateKbps: 4000 }, audio: { channels: 7 } });
    assert.equal(later.status, 400);
    assert.equal((await later.json()).group, 'audio');
    obs.fake.state.profiles[obs.fake.state.profile]['Output/Mode'] = 'Simple';
  });
});

// Relay Max controls NDI (the ctd-ndi vendor; fake in server/web/test/fake/w7-ndi.mjs, whose state defaults are
// merged into the shared fake state, so obs.fake.state.ndi* reaches them the way obs.fake.plugins reaches helpers)
describe('the seam: /api/ndi', () => {
  let obs;
  let w;
  before(async () => {
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile,
    });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).ok);
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
  const ndi = () => obs.fake.state; // w7-ndi's state (ndiLast: the last SetNdiMode request)
  const put = (body, extra = {}) => fetch(`${w.base}/obs/api/ndi`, {
    method: 'PUT', headers: { 'content-type': 'application/json', ...signed('PUT', '/obs/api/ndi', extra) }, body: JSON.stringify(body),
  });
  const read = async () => (await get(`${w.base}/obs/api/ndi`, signed('GET', '/obs/api/ndi'))).json();

  it('refuses a request without the signed identity (401)', async () => {
    assert.equal((await get(`${w.base}/obs/api/ndi`)).status, 401);
  });

  it('GET: available, the status (no paths) and the per-source filters', async () => {
    const b = await read();
    assert.equal(b.available, true);
    assert.equal(b.status.mode, 'off');
    assert.equal(b.status.configured, 'off');
    assert.equal(b.status.maxSenders, 8);
    assert.equal(b.status.sendProgram, true);
    assert.equal('systemPieces' in b.status, false); // paths never reach the seam
    assert.deepEqual(b.filters, [{ sourceName: 'Camera', filterName: 'NDI® Output', enabled: true, state: 'Sending' }]);
  });

  it('PUT mode send with vertical, then pause, then off', async () => {
    const r = await put({ mode: 'send', vertical: true });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.status.configured, 'send');
    assert.equal(b.status.sendVertical, true);
    assert.deepEqual(ndi().ndiLast, { mode: 'send', vertical: true });
    const p = await put({ paused: true });
    assert.equal(p.status, 200);
    assert.equal((await p.json()).status.paused, true);
    const o = await put({ paused: false, mode: 'off' });
    assert.equal(o.status, 200);
    const ob = await o.json();
    assert.equal(ob.status.configured, 'off');
    assert.equal(ob.status.paused, false);
  });

  it('PUT program alone keeps the configured mode', async () => {
    assert.equal((await put({ mode: 'send' })).status, 200);
    assert.equal((await put({ program: false })).status, 200);
    assert.deepEqual(ndi().ndiLast, { mode: 'send', program: false });
    assert.equal((await put({ mode: 'off', program: true })).status, 200);
  });

  it('PUT setup: 200 with the message', async () => {
    const r = await put({ setup: true });
    assert.equal(r.status, 200);
    assert.match((await r.json()).message, /set up/);
  });

  it('PUT: bad bodies are 400', async () => {
    for (const body of [{ mode: 'on' }, { paused: 'yes' }, {}, { setup: false }])
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
  });

  it('PUT needs an admin (403)', async () => {
    assert.equal((await put({ mode: 'send' }, { role: 'operator', owner: false })).status, 403);
  });

  it('NDI there but not answering (CTD OBS busy or quitting): 503 with the reason, not "no NDI"', async () => {
    ndi().ndiBusy = true;
    const r = await get(`${w.base}/obs/api/ndi`, signed('GET', '/obs/api/ndi'));
    assert.equal(r.status, 503);
    assert.match((await r.json()).error, /busy/);
    assert.equal((await put({ mode: 'send' })).status, 503);
    ndi().ndiBusy = false;
  });

  it('without the NDI module: GET says available false, PUT is 404', async () => {
    ndi().ndiAvailable = false;
    assert.equal((await read()).available, false);
    assert.equal((await put({ mode: 'send' })).status, 404);
    ndi().ndiAvailable = true;
  });
});

// Relay Max's Recordings page (hub RELAY-MAX.md item V): list, download with ranges, delete, by name only
describe('the seam: /api/recordings', () => {
  let obs;
  let w;
  let rec;
  const old = new Date(Date.now() - 3600_000);
  // a minimal Matroska file: EBML header, Segment, Info { TimecodeScale 1 ms, Duration 12345 ms }
  const mkv = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x15, 0x49, 0xa9, 0x66, 0x92, 0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, 0x44, 0x89, 0x88,
    ...(() => { const b = Buffer.alloc(8); b.writeDoubleBE(12345); return b; })(), ...Buffer.alloc(200, 7)]);
  // an MP4 with moov at the end (as OBS writes it on stop): ftyp, mdat, moov { mvhd timescale 1000, duration 4500 }
  const mp4 = (() => {
    const ftyp = Buffer.alloc(16); ftyp.writeUInt32BE(16); ftyp.write('ftypisom', 4, 'latin1');
    const mdat = Buffer.alloc(8 + 1000, 1); mdat.writeUInt32BE(1008); mdat.write('mdat', 4, 'latin1');
    const mvhd = Buffer.alloc(108); mvhd.writeUInt32BE(108); mvhd.write('mvhd', 4, 'latin1'); mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(4500, 24);
    const moov = Buffer.concat([Buffer.alloc(8), mvhd]); moov.writeUInt32BE(moov.length); moov.write('moov', 4, 'latin1');
    return Buffer.concat([ftyp, mdat, moov]);
  })();
  before(async () => {
    const { mkdirSync, symlinkSync, utimesSync } = await import('node:fs');
    rec = join(dir, 'recordings');
    mkdirSync(rec);
    writeFileSync(join(rec, '2026-12-18 01-00-00.mkv'), mkv);
    writeFileSync(join(rec, 'show.mp4'), mp4);
    writeFileSync(join(rec, 'notes.txt'), 'not a recording');
    writeFileSync(join(dir, 'outside.mkv'), mkv);
    symlinkSync(join(dir, 'outside.mkv'), join(rec, 'link.mkv'));
    symlinkSync(secretFile, join(rec, 'key.mkv'));
    for (const f of ['2026-12-18 01-00-00.mkv', 'show.mp4', 'notes.txt']) utimesSync(join(rec, f), old, old);
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile, CTD_OBS_RECORDINGS_DIR: rec,
    });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).ok);
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
  const sig = (method, p, extra) => signed(method, `/obs${p}`, extra);
  const req = (method, p, headers = {}, extra = {}) => fetch(`${w.base}/obs${p}`, { method, headers: { ...sig(method, p, extra), ...headers } });
  const MKV = '/api/recordings/2026-12-18%2001-00-00.mkv';

  it('refuses every call without the signed identity (401)', async () => {
    assert.equal((await get(`${w.base}/obs/api/recordings`)).status, 401);
    assert.equal((await get(`${w.base}/obs${MKV}`)).status, 401);
    assert.equal((await fetch(`${w.base}/obs${MKV}`, { method: 'DELETE' })).status, 401);
    // a GET's header can't delete
    assert.equal((await fetch(`${w.base}/obs${MKV}`, { method: 'DELETE', headers: sig('GET', MKV) })).status, 401);
  });

  it('lists recordings by name, size, duration and created; never a path, a link or another file', async () => {
    const b = await (await req('GET', '/api/recordings')).json();
    assert.deepEqual(b.recordings.map((r) => r.name).sort(), ['2026-12-18 01-00-00.mkv', 'show.mp4']);
    const m = b.recordings.find((r) => r.name.endsWith('.mkv'));
    assert.equal(m.size, mkv.length);
    assert.equal(m.duration, 12.35); // 12345 ms (rounded to 1/100 s)
    assert.equal(b.recordings.find((r) => r.name === 'show.mp4').duration, 4.5);
    assert.ok(!Number.isNaN(Date.parse(m.created)) && m.recording === false);
    assert.deepEqual(Object.keys(m).sort(), ['created', 'duration', 'name', 'recording', 'size']);
    assert.ok(!JSON.stringify(b).includes(rec), 'no folder in the answer');
    assert.equal(typeof b.freeBytes, 'number');
  });

  it('downloads a recording whole, and in ranges (206) so big files resume', async () => {
    let r = await req('GET', MKV);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('accept-ranges'), 'bytes');
    assert.equal(r.headers.get('content-type'), 'video/x-matroska');
    assert.match(r.headers.get('content-disposition'), /^attachment; filename\*=UTF-8''2026-12-18%2001-00-00\.mkv$/);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(mkv));
    r = await req('GET', MKV, { range: 'bytes=5-16' });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), `bytes 5-16/${mkv.length}`);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(mkv.subarray(5, 17)));
    r = await req('GET', MKV, { range: 'bytes=200-' });
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(mkv.subarray(200)));
    r = await req('GET', MKV, { range: 'bytes=-10' });
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(mkv.subarray(mkv.length - 10)));
    assert.equal((await req('GET', MKV, { range: `bytes=${mkv.length}-` })).status, 416);
  });

  it('refuses traversal names, paths, links out of the folder and files that are not recordings', async () => {
    for (const p of ['/api/recordings/..%2Fidentity.key', '/api/recordings/%2e%2e', '/api/recordings/..',
      '/api/recordings/link.mkv', '/api/recordings/key.mkv', '/api/recordings/notes.txt', '/api/recordings/nope.mkv',
      '/api/recordings/%2e%2e%2fwrong.password', '/api/recordings/sub%5c..%5cx.mkv']) {
      const r = await req('GET', p);
      // 401: fetch itself resolves %2e%2e before sending, so the signed path no longer matches; refused all the same
      assert.ok([400, 401, 404].includes(r.status), `${p}: ${r.status}`);
      const body = await r.text();
      assert.ok(!body.includes(secret.toString('hex')) && !body.includes('test-pass'), p);
    }
    assert.equal((await req('DELETE', '/api/recordings/link.mkv')).status, 404);
    assert.ok((await import('node:fs')).existsSync(join(dir, 'outside.mkv')), 'the file a link points at is untouched');
  });

  it('a recording still being recorded is marked, and its download and delete are refused (409)', async () => {
    writeFileSync(join(rec, 'live now.mkv'), mkv); // just written: still being written
    const b = await (await req('GET', '/api/recordings')).json();
    assert.equal(b.recordings.find((r) => r.name === 'live now.mkv').recording, true);
    assert.equal(b.recordings.find((r) => r.name === 'show.mp4').recording, false);
    let r = await req('GET', '/api/recordings/live%20now.mkv');
    assert.equal(r.status, 409);
    assert.equal((await r.json()).recording, true);
    assert.equal((await req('DELETE', '/api/recordings/live%20now.mkv')).status, 409);
    // and while OBS records, the newest file is the one being written, however old its time
    const { utimesSync } = await import('node:fs');
    const aMinuteAgo = new Date(Date.now() - 60_000); // newer than the others, but not "just written"
    utimesSync(join(rec, 'live now.mkv'), aMinuteAgo, aMinuteAgo);
    assert.equal((await req('GET', '/api/recordings/live%20now.mkv')).status, 200); // not recording: fine
    obs.fake.state.recording = true;
    await until(async () => ((await (await get(`${w.base}/healthz`)).json()).record || {}).active === true);
    r = await req('GET', '/api/recordings/live%20now.mkv');
    assert.equal(r.status, 409);
    obs.fake.state.recording = false;
    await until(async () => ((await (await get(`${w.base}/healthz`)).json()).record || {}).active === false);
    assert.equal((await req('GET', '/api/recordings/live%20now.mkv')).status, 200);
  });

  it('deletes: admins only; the file is gone from the folder and the list', async () => {
    assert.equal((await req('DELETE', '/api/recordings/show.mp4', {}, { role: 'operator', owner: false })).status, 403);
    assert.equal((await req('DELETE', '/api/recordings/show.mp4')).status, 200);
    assert.ok(!(await import('node:fs')).existsSync(join(rec, 'show.mp4')));
    const b = await (await req('GET', '/api/recordings')).json();
    assert.ok(!b.recordings.some((r) => r.name === 'show.mp4'));
    assert.equal((await req('GET', '/api/recordings/show.mp4')).status, 404);
  });
});

describe('the seam: /api/video recording group', () => {
  let obs;
  let w;
  before(async () => {
    obs = await startFakeObs();
    w = await startWeb({
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obs.port),
      CTD_OBS_WS_PASSWORD_FILE: passwordFile, CTD_OBS_IDENTITY_FILE: secretFile,
    });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).ok);
  });
  after(async () => {
    await w.web.close();
    obs.fake.close();
    obs.http.close();
  });
  const put = (body) => fetch(`${w.base}/obs/api/video`, {
    method: 'PUT', headers: { 'content-type': 'application/json', ...signed('PUT', '/obs/api/video') }, body: JSON.stringify(body),
  });
  const read = async () => (await get(`${w.base}/obs/api/video`, signed('GET', '/obs/api/video'))).json();
  const recordingNow = async (on) => {
    obs.fake.state.recording = on;
    await until(async () => ((await (await get(`${w.base}/healthz`)).json()).record || {}).active === on);
  };

  it('format and quality apply while not recording, even while streaming', async () => {
    obs.fake.plugins['supervised-health'].set({ landscape: 'live', vertical: 'live' });
    await until(async () => (await (await get(`${w.base}/healthz`)).json()).outputs.landscape === 'live');
    const r = await put({ recording: { format: 'hybrid_mp4', quality: 'HQ' } });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).groups, ['recording']);
    const rec = (await read()).recording;
    assert.equal(rec.format, 'hybrid_mp4');
    assert.equal(rec.quality, 'HQ');
    obs.fake.plugins['supervised-health'].set(null);
  });

  it('while recording: 409 in words, nothing changes; a video reset is refused too', async () => {
    await recordingNow(true);
    assert.equal((await read()).sending.recording, true);
    let r = await put({ recording: { format: 'mkv' } });
    assert.equal(r.status, 409);
    let b = await r.json();
    assert.equal(b.group, 'recording');
    assert.equal(b.error, 'Stop the recording to change its format or quality.');
    assert.equal((await read()).recording.format, 'hybrid_mp4');
    r = await put({ video: { fpsNum: 25, fpsDen: 1 } });
    b = await r.json();
    assert.equal(r.status, 409);
    assert.equal(b.group, 'video');
    assert.equal(b.error, 'Stop the recording to change the picture size or frame rate.'); // a recording, not a show
    // the encoder too: with "Same as stream" the recording shares it
    r = await put({ encoder: { bitrateKbps: 3000 } });
    b = await r.json();
    assert.equal(r.status, 409);
    assert.equal(b.group, 'encoder');
    assert.equal(b.error, 'Stop the recording to change the encoder or bitrate.');
    await recordingNow(false);
  });

  it('bad values are 400; Advanced output has no quality to set', async () => {
    assert.equal((await put({ recording: { format: 'avi' } })).status, 400);
    assert.equal((await put({ recording: { quality: 'Lossless' } })).status, 400);
    obs.fake.state.profiles[obs.fake.state.profile]['Output/Mode'] = 'Advanced';
    const r = await put({ recording: { quality: 'Small' } });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /Advanced output/);
    assert.equal((await read()).recording.quality, null);
    assert.deepEqual((await read()).recording.qualities, []);
    assert.equal((await put({ recording: { format: 'mkv' } })).status, 200); // AdvOut/RecFormat2
    assert.equal((await put({ recording: { quality: 'Small', format: 'avi' } })).status, 400); // 400 before the 409
    obs.fake.state.profiles[obs.fake.state.profile]['Output/Mode'] = 'Simple';
  });

  it('Advanced output with Custom Output (FFmpeg): no format to show or set (it is AdvOut/FFExtension)', async () => {
    const profile = obs.fake.state.profiles[obs.fake.state.profile];
    profile['Output/Mode'] = 'Advanced';
    profile['AdvOut/RecType'] = 'FFmpeg';
    profile['AdvOut/RecFormat2'] = 'mkv';
    try {
      const rec = (await read()).recording;
      assert.equal(rec.format, null);
      assert.deepEqual(rec.formats, []);
      const r = await put({ recording: { format: 'mp4' } });
      assert.equal(r.status, 409);
      const b = await r.json();
      assert.equal(b.group, 'recording');
      assert.match(b.error, /FFmpeg/);
      assert.equal(profile['AdvOut/RecFormat2'], 'mkv'); // nothing written
      assert.equal((await put({ recording: { format: 'avi' } })).status, 400);
      profile['AdvOut/RecType'] = 'Standard';
      assert.equal((await read()).recording.format, 'mkv');
    } finally {
      delete profile['AdvOut/RecType'];
      profile['Output/Mode'] = 'Simple';
    }
  });
});

// the page's modules the server imports (redact.js for /api/logs, vertical-canvas.js for /api/video's words) load as
// ES modules on Node 20 too, which has no syntax detection: server/web/js/package.json gives them "type": "module"
describe("the page's modules load as ES modules without syntax detection", () => {
  const flag = '--no-experimental-detect-module';
  it('redact.js and vertical-canvas.js', { skip: !process.allowedNodeEnvironmentFlags.has(flag) && 'no such flag here' }, () => {
    const core = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'js', 'core');
    const code = `Promise.all(${JSON.stringify(['redact.js', 'vertical-canvas.js'].map((f) => pathToFileURL(join(core, f)).href))}`
      + '.map((u) => import(u))).then(([r]) => { if (typeof r.redact !== "function") process.exit(2); }, (e) => { console.error(e.message); process.exit(1); })';
    const run = spawnSync(process.execPath, [flag, '--input-type=module', '-e', code], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
  });
});
