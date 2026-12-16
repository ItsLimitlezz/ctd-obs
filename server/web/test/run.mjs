// CTD OBS Web end-to-end tests (Playwright, Chromium).
//   node test/run.mjs                              the page against a fake obs-websocket (test/fake-obs.mjs)
//   node test/run.mjs --url http://127.0.0.1:8080 --password …   against a running CTD OBS Server (CI)
// Exits non-zero if any check fails.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import WebSocket from 'ws';
import { createFakeObs } from './fake-obs.mjs';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect as netConnect } from 'node:net';
import { request as httpRequest } from 'node:http';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const realUrl = opt('--url');
const realPassword = opt('--password') ?? process.env.CTD_OBS_PASSWORD ?? '';
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let passes = 0;
function check(cond, what) {
  if (cond) {
    passes++;
    console.log(`ok   ${what}`);
  } else {
    failures++;
    console.log(`FAIL ${what}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      // not yet
    }
    await sleep(100);
  }
  return false;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };

// the page's files and /ws, like Caddy in the server image
function serve(fake) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    // lane W1's harness page (stands in for W0's shell in the tests)
    if (path === '/__w1/harness.html') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(await readFile(join(webRoot, 'test', 'w1-harness.html')));
      return;
    }
    const file = join(webRoot, path === '/' ? 'index.html' : path);
    if (!file.startsWith(webRoot) || file.includes(`${join(webRoot, 'test')}`)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws') fake.handleUpgrade(req, socket, head);
    else socket.destroy();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function signIn(page, password) {
  await page.fill('#password', password);
  await page.click('#signin-btn');
}

async function fakeTests(browser) {
  const fake = createFakeObs({ password: 'test-pass' });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const asked = (type) => fake.calls.filter((c) => c.requestType === type || c.requestData.requestType === type);

  await page.goto(base);
  check(await page.isVisible('#signin'), 'sign-in screen first');
  await signIn(page, 'wrong');
  check(await until(async () => (await page.textContent('#signin-error')).includes('Wrong password')), 'a wrong password is refused');
  check(await page.isHidden('#app'), 'nothing shown without the password');

  await signIn(page, 'test-pass');
  check(await until(() => page.isVisible('#app')), 'signed in with the right password');
  check(await until(async () => (await page.$$('#scenes li')).length === 3), 'three scenes listed');
  const order = await page.$$eval('#scenes li .name', (els) => els.map((e) => e.textContent));
  check(order[0].startsWith('Wide') && order[2] === 'Camera 1', `top scene first (${order.join(' | ')})`);
  check(await page.evaluate(() => window.__xss === undefined) && order[0].includes('<img'), 'scene names shown as text');
  check((await page.textContent('#program-name')) === 'Camera 1', 'program scene named');
  check(await until(async () => (await page.getAttribute('#program-img', 'src') || '').startsWith('data:image/jpeg')), 'program picture');

  await page.click('#scenes li[data-scene="Camera 2"]');
  check(await until(async () => (await page.textContent('#program-name')) === 'Camera 2'), 'click a scene: it goes to program');
  check(await until(async () => (await page.$$('#sources li')).length === 1), 'sources follow the program scene');

  // Studio Mode
  await page.check('#studio-mode');
  check(await until(() => page.isVisible('#preview-monitor')), 'Studio Mode shows preview');
  await page.click('#scenes li[data-scene="Camera 1"]');
  check(await until(async () => (await page.textContent('#preview-name')) === 'Camera 1'), 'in Studio Mode a click goes to preview');
  check((await page.textContent('#program-name')) === 'Camera 2', 'program unchanged until Transition');
  await page.click('#transition-btn');
  check(await until(async () => (await page.textContent('#program-name')) === 'Camera 1'), 'Transition puts preview on program');
  await page.uncheck('#studio-mode');
  check(await until(() => page.isHidden('#preview-monitor')), 'Studio Mode off hides preview');

  // sources
  await until(async () => (await page.$$('#sources li')).length === 2);
  await page.click('#sources li[data-source="Lower third"] .eye');
  check(await until(() => page.$eval('#sources li[data-source="Lower third"]', (e) => e.classList.contains('hidden-item'))),
    'hide a source');
  check(fake.state.items['Camera 1'][1].sceneItemEnabled === false, 'OBS was told to hide it');

  // transitions
  await page.selectOption('#transition-select', 'Cut');
  check(await until(() => fake.state.transition === 'Cut'), 'transition chosen');

  // recording
  await page.click('#record-btn');
  check(await until(async () => (await page.textContent('#record-btn')).startsWith('Stop recording')), 'recording started');
  await page.click('#pause-btn');
  check(await until(() => fake.state.paused), 'recording paused');
  await page.click('#record-btn');
  check(await until(async () => (await page.textContent('#record-btn')) === 'Start recording'), 'recording stopped');

  // streaming (stopping asks first)
  await page.click('#stream-btn');
  check(await until(async () => (await page.textContent('#stream-btn')).startsWith('Stop streaming')), 'streaming started');
  page.once('dialog', (d) => d.accept());
  await page.click('#stream-btn');
  check(await until(async () => (await page.textContent('#stream-btn')) === 'Start streaming'), 'streaming stopped after confirming');

  // mixer
  check(await until(async () => (await page.$$('#mixer .strip')).length === 2), 'mixer: only sources with audio');
  await page.click('#mixer .strip[data-input="Mic"] .mute');
  check(await until(async () => (await page.textContent('#mixer .strip[data-input="Mic"] .mute')) === 'Muted'), 'mute');
  check(fake.state.inputs[0].muted === true, 'OBS was told to mute');
  fake.meters();
  check(await until(() => page.$eval('#mixer .strip[data-input="Mic"] .meter i', (e) => parseFloat(e.style.width) > 50)),
    'meter moves with InputVolumeMeters');
  await page.$eval('#mixer .strip[data-input="Mic"] input[type=range]', (e) => {
    e.value = '-20';
    e.dispatchEvent(new Event('input'));
  });
  check(await until(() => fake.state.inputs[0].volumeDb === -20), 'volume slider sets the volume');

  // CTD Relay pairing
  check(await until(async () => (await page.textContent('#relay-link')) === 'disconnected'), 'CTD Relay: not paired');
  await page.click('#relay-pair');
  check(await until(async () => (await page.textContent('#toast')).includes('address first')), 'pairing needs an address first');
  await page.fill('#relay-server', 'relay.example.invalid:30080');
  await page.click('#relay-save');
  check(await until(() => fake.state.relay.server === 'relay.example.invalid:30080'), 'address saved');
  await page.click('#relay-pair');
  check(await until(async () => (await page.textContent('#relay-code').catch(() => '')) === 'K7Q2-9XMA'), 'pairing code shown');
  check((await page.getAttribute('#relay-approve', 'rel')).includes('noopener'), 'approve link opens safely');
  fake.approvePairing();
  check(await until(async () => (await page.textContent('#relay-link')) === 'connected', 4000), 'paired once approved');
  check(await until(() => page.isVisible('#relay-profile')), 'profile picker');
  await page.selectOption('#relay-profile', 'p1');
  check(await until(() => fake.state.relay.profileId === 'p1'), 'profile chosen');

  // feeds and sync
  check(await until(async () => (await page.$$('#feeds tbody tr')).length === 2), 'feeds listed');
  check((await page.textContent('#feeds tr[data-feed="CTD cam A"]')).includes('1920×1080'), 'feed picture size');
  await page.click('#feeds tr[data-feed="CTD cam B"] button');
  check(await until(() => asked('ReconnectFeed').length === 1), 'reconnect a feed');
  const syncBtn = '#sync [data-group="stage"] button:has-text("Sync all")';
  check(await until(async () => (await page.textContent(syncBtn)) === 'Sync all (1)'), 'sync group with a waiting delay');
  await page.click(syncBtn);
  check(await until(() => asked('SyncGroupNow').length === 1), 'Sync all');

  // vertical: picture only, nothing that switches it
  check(await until(() => page.isVisible('#vertical-monitor')), 'vertical preview shown');
  check(await until(async () => (await page.getAttribute('#vertical-img', 'src') || '').startsWith('data:image')), 'vertical picture');
  check(asked('GetSourceScreenshot').some((c) => c.requestData.sourceUuid === 'vuuid-0'), 'vertical picture by UUID');
  check(!fake.calls.some((c) => /switch/i.test(c.requestData.requestType || '')), 'no vertical switching');

  // stream settings: key hidden until asked
  check((await page.getAttribute('#stream-key', 'type')) === 'password', 'stream key masked');
  await page.fill('#stream-server', 'rtmp://new.example.invalid/app');
  await page.click('#stream-save');
  check(await until(() => fake.state.service.settings.server === 'rtmp://new.example.invalid/app'), 'stream server saved');
  check(fake.state.service.settings.key === 'secret-key', 'stream key kept');

  // reload keeps the session; sign out forgets it
  await page.reload();
  check(await until(() => page.isVisible('#app')), 'reload: still signed in (this tab)');
  check(!(await page.evaluate(() => location.href)).includes('pass'), 'password never in the URL');
  await page.click('#signout-btn');
  check(await until(() => page.isVisible('#signin')), 'sign out');
  check((await page.evaluate(() => sessionStorage.length)) === 0, 'sign out forgets the password');

  // phone
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.goto(base);
  await signIn(phone, 'test-pass');
  await until(async () => (await phone.$$('#scenes li')).length === 3);
  await sleep(500);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `phone: no sideways scrolling (${overflow}px)`);
  await phone.screenshot({ path: join(webRoot, 'test', 'out-phone.png'), fullPage: false }).catch(() => {});
  await page.goto(base);
  await signIn(page, 'test-pass');
  await until(() => page.isVisible('#app'));
  await sleep(800);
  await page.screenshot({ path: join(webRoot, 'test', 'out-desktop.png') }).catch(() => {});

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  fake.close();
  server.close();
}

// Relay Pro Max: the page under /obs/ through a stand-in for Relay Pro's proxy, which signs every request (and the
// WebSocket upgrade) with the identity header; CTD OBS Web's server (server/web-server) checks it and answers
// obs-websocket's challenge itself, so there is no sign-in screen
async function supervisedTests(browser) {
  const { createWebServer } = await import('../../web-server/server.mjs');
  const { signIdentity } = await import('../../web-server/identity.mjs');
  const fake = createFakeObs({ password: 'test-pass' });
  const obsHttp = createServer();
  obsHttp.on('upgrade', (req, socket, head) => fake.handleUpgrade(req, socket, head));
  await new Promise((ok) => obsHttp.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(join(tmpdir(), 'ctd-obs-web-e2e-'));
  const secret = randomBytes(32);
  writeFileSync(join(dir, 'id.key'), secret.toString('hex'), { mode: 0o600 });
  writeFileSync(join(dir, 'ws.pw'), 'test-pass', { mode: 0o600 });
  const web = createWebServer({
    env: {
      CTD_OBS_SUPERVISED: '1', CTD_OBS_WEB_BASE_PATH: '/obs', CTD_OBS_WS_PORT: String(obsHttp.address().port),
      CTD_OBS_WS_PASSWORD_FILE: join(dir, 'ws.pw'), CTD_OBS_IDENTITY_FILE: join(dir, 'id.key'),
    },
    log: () => {},
  });
  const webAddr = await web.listen(0, '127.0.0.1');
  let signedRequests = 0;
  const header = (req) => {
    signedRequests++;
    return signIdentity(secret, { method: req.method, path: req.url, role: 'operator', owner: false, name: 'producer' });
  };
  const proxy = createServer((req, res) => {
    const headers = { ...req.headers, 'x-relaypro-identity': header(req) };
    const up = httpRequest({ host: '127.0.0.1', port: webAddr.port, path: req.url, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  proxy.on('upgrade', (req, socket, head) => {
    const up = netConnect(webAddr.port, '127.0.0.1', () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (req.rawHeaders[i].toLowerCase() !== 'x-relaypro-identity') lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`x-relaypro-identity: ${header(req)}`);
      up.write(`${lines.join('\r\n')}\r\n\r\n`);
      up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
  });
  await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${proxy.address().port}`;

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/obs`);
  check(page.url().endsWith('/obs/'), 'supervised: /obs goes to /obs/');
  check(await until(() => page.isVisible('#app'), 8000), 'supervised: in without a sign-in screen');
  check(await page.isHidden('#signin'), 'supervised: no password asked');
  check(await page.isHidden('#signout-btn'), 'supervised: no sign-out (Relay Pro signs people out)');
  check(await until(async () => (await page.$$('#scenes li')).length === 3), 'supervised: scenes through /obs/ws');
  await page.click('#scenes li[data-scene="Camera 2"]');
  check(await until(() => fake.state.program === 'Camera 2'), 'supervised: switching scenes works');
  check(signedRequests > 3, `supervised: every request signed (${signedRequests})`);
  // straight to CTD OBS Web, without Relay Pro: refused
  const direct = await fetch(`http://127.0.0.1:${webAddr.port}/obs/`);
  check(direct.status === 401, 'supervised: refused without Relay Pro\'s header');
  check(errors.length === 0, `supervised: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();
  await web.close();
  proxy.close();
  fake.close();
  obsHttp.close();
}

// against a running CTD OBS Server: drive the page, check what OBS did through obs-websocket itself
async function realTests(browser) {
  const wsUrl = realUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';
  const obs = await connectObs(wsUrl, realPassword);
  const call = (requestType, requestData = {}) => obs.call(requestType, requestData);
  // a scene of our own with a colour source
  await call('CreateScene', { sceneName: 'Web Test' }).catch(() => {});
  await call('CreateInput', {
    sceneName: 'Web Test', inputName: 'Web Test Colour', inputKind: 'color_source_v3',
    inputSettings: { color: 4278255360, width: 1280, height: 720 },
  }).catch(() => {});

  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(realUrl);
  await signIn(page, 'not-the-password');
  check(await until(async () => (await page.textContent('#signin-error')).includes('Wrong password')), 'server: wrong password refused');
  await signIn(page, realPassword);
  check(await until(() => page.isVisible('#app'), 15000), 'server: signed in');
  check(await until(async () => (await page.$('#scenes li[data-scene="Web Test"]')) !== null), 'server: our scene listed');
  await page.click('#scenes li[data-scene="Web Test"]');
  check(await until(async () => (await call('GetCurrentProgramScene')).currentProgramSceneName === 'Web Test'),
    'server: clicking the scene put it on program');
  check(await until(async () => (await page.getAttribute('#program-img', 'src') || '').startsWith('data:image'), 10000),
    'server: program picture');
  await page.click('#record-btn');
  check(await until(async () => (await call('GetRecordStatus')).outputActive, 10000), 'server: recording started from the page');
  await sleep(3000);
  await page.click('#record-btn');
  check(await until(async () => !(await call('GetRecordStatus')).outputActive, 10000), 'server: recording stopped');
  check(await until(async () => (await page.textContent('#relay-link').catch(() => '')).length > 0, 10000),
    'server: CTD Relay panel answers (plugin vendor requests)');
  check(await until(async () => (await page.textContent('#stats')).includes('fps')), 'server: stats');
  await page.screenshot({ path: join(webRoot, 'test', 'out-server.png') }).catch(() => {});
  check(errors.length === 0, `server: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  obs.close();
}

function connectObs(url, password) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, 'obswebsocket.json');
    const pending = new Map();
    let id = 1;
    const sha = async (s) => (await import('node:crypto')).createHash('sha256').update(s).digest('base64');
    ws.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.op === 0) {
        const auth = msg.d.authentication;
        const d = { rpcVersion: 1, eventSubscriptions: 0 };
        if (auth) d.authentication = await sha((await sha(password + auth.salt)) + auth.challenge);
        ws.send(JSON.stringify({ op: 1, d }));
      } else if (msg.op === 2) {
        resolve({
          call(requestType, requestData) {
            const requestId = String(id++);
            ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
            return new Promise((res, rej) => pending.set(requestId, { res, rej }));
          },
          close: () => ws.close(),
        });
      } else if (msg.op === 7) {
        const p = pending.get(msg.d.requestId);
        pending.delete(msg.d.requestId);
        if (msg.d.requestStatus.result) p.res(msg.d.responseData || {});
        else p.rej(new Error(msg.d.requestStatus.comment || msg.d.requestType));
      }
    });
    ws.on('close', (code) => reject(new Error(`obs-websocket closed (${code})`)));
    ws.on('error', reject);
  });
}

const browser = await chromium.launch();
try {
  if (realUrl) await realTests(browser);
  else {
    await fakeTests(browser);
    await supervisedTests(browser);
    const { w1Tests } = await import('./w1.test.mjs');
    await w1Tests(browser, { check, until, sleep, serve, webRoot, createFakeObs });
  }
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack || err}`);
} finally {
  await browser.close();
}
console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
