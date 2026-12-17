// CTD OBS Web's server (supervised mode), against the fake obs-websocket the page's tests use.
//   cd server/web-server && npm ci && (cd ../web/test && npm ci) && npm test

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';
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
    assert.deepEqual(Object.keys(body).filter((k) => k !== 'fpsTarget').sort(), ['cpu', 'fps', 'obs', 'ok', 'outputs', 'skippedFrames']); // fpsTarget: optional (GetVideoSettings)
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
    assert.match(await ok.text(), /CTD OBS Web/);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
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

describe('health in Relay Pro Max (the plugin reports its outputs)', () => {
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

describe('health in Relay Pro Max: software rendering', () => {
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

describe('health in Relay Pro Max: the vertical canvas switched off', () => {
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
    assert.equal((await get(`${w.base}/obs/`)).status, 200);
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
