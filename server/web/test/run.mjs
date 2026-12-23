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

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

// the page's files and /ws, like Caddy in the server image
function serve(fake) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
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

// the page's own confirm dialog (js/ui/overlay.js): answer it
async function answer(page, yes) {
  await page.waitForSelector('.modal.confirm', { timeout: 3000 });
  if (yes && (await page.$('.modal.confirm [data-confirm=hold]'))) {
    // stopping a live stream: hold the button (a tap must not do it)
    const box = await page.locator('.modal.confirm [data-confirm=hold]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sleep(1800);
    await page.mouse.up();
  } else await page.click(yes ? '.modal.confirm [data-confirm]' : '.modal.confirm [data-cancel]');
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
}

// a nav panel (rail → drawer); closes whichever drawer is open first
async function openNav(page, id) {
  if (await page.$('.drawer')) {
    await page.keyboard.press('Escape');
    await page.waitForSelector('.drawer', { state: 'detached', timeout: 3000 });
  }
  await page.click(`#rail [data-nav="${id}"]`);
  await page.waitForSelector(`#drawer-${id}`, { timeout: 3000 });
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
  check(await page.isHidden('#relay-back'), 'standalone: no "← CTD Relay" link');

  await signIn(page, 'test-pass');
  check(await until(() => page.isVisible('#app')), 'signed in with the right password');
  // standalone keeps its own bar exactly as before (Relay Max only drops it in supervised mode)
  check(await until(async () => await page.isVisible('#topbar') && await page.isVisible('#stream-btn') && await page.isVisible('#record-btn')
    && await page.isVisible('#signout-btn') && await page.isVisible('#help-btn') && await page.isVisible('#conn .pill')),
  'standalone: our own bar stays (Start streaming/recording, connection chip, keyboard help, sign out)');
  check(!(await page.evaluate(() => document.documentElement.classList.contains('supervised'))) && (await page.$eval('#more-help', (e) => e.hidden)),
    'standalone: no html.supervised, no extra "Keyboard shortcuts" in More');
  check(await until(async () => (await page.$$('#scenes li')).length === 3), 'three scenes listed');
  check(await page.isHidden('#pro-topbar') && !(await page.evaluate(() => document.documentElement.classList.contains('relay-shell'))),
    'standalone: our own header, not Relay\'s');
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
  check(await until(async () => (await page.textContent('#rec-pill').catch(() => '')).startsWith('REC')), 'REC pill: colour + icon + word');
  check(await until(() => page.isVisible('#scenes-live-hint')), 'Scenes: live hint while recording outside Studio Mode');
  await page.click('#scenes-live-hint button');
  check(await page.isHidden('#scenes-live-hint') && (await page.evaluate(() => localStorage.getItem('ctd-obs-web.hint.live-click'))) === '1',
    'the hint is dismissible and remembered');
  await page.click('#record-btn');
  await answer(page, false);
  check(fake.state.recording, 'stop recording: Cancel keeps recording');
  await page.click('#record-btn');
  await answer(page, true);
  check(await until(async () => (await page.textContent('#record-btn')) === 'Start recording'), 'recording stopped');

  check((await page.$eval('#center .monitor-program .pill', (e) => getComputedStyle(e).color)) !== 'rgb(255, 0, 184)',
    'PROGRAM is neutral while not streaming');
  // streaming: going live and stopping both ask first; Cancel has focus, so Enter can't confirm by accident
  await page.click('#stream-btn');
  await page.waitForSelector('.modal.confirm');
  check(await page.evaluate(() => document.activeElement.hasAttribute('data-cancel')), 'Go live: Cancel has focus');
  await page.keyboard.press('Escape');
  await sleep(300);
  check(!asked('StartStream').length && !fake.state.streaming, 'Go live: Escape does not start streaming');
  await page.click('#stream-btn');
  await answer(page, true);
  check(await until(async () => (await page.textContent('#stream-btn')).startsWith('Stop streaming')), 'streaming started');
  check(await until(async () => (await page.textContent('#live-pill').catch(() => '')).startsWith('LIVE')), 'LIVE pill while streaming');
  check((await page.$eval('#live-pill', (e) => getComputedStyle(e).backgroundColor)) === 'rgb(255, 0, 184)', 'on air is magenta (LIVE pill)');
  check((await page.$eval('#rec-pill', (e) => getComputedStyle(e).color).catch(() => 'none')) !== 'rgb(255, 0, 184)', 'REC is not magenta');
  check(await until(async () => (await page.textContent('#center .monitor-program figcaption')).includes('LIVE')), 'Program says LIVE');
  await page.click('#stream-btn');
  check(await page.isVisible('.modal.confirm-danger'), 'Stop streaming: a danger confirm');
  await answer(page, false);
  check(fake.state.streaming, 'Stop streaming: Cancel keeps the stream');
  await page.click('#stream-btn');
  await answer(page, true);
  check(await until(async () => (await page.textContent('#stream-btn')) === 'Start streaming'), 'streaming stopped after confirming');

  // mixer
  check(await until(async () => (await page.$$('#mixer .strip')).length === 2), 'mixer: only sources with audio');
  await page.click('#mixer .strip[data-input="Mic"] .mute');
  check(await until(async () => (await page.textContent('#mixer .strip[data-input="Mic"] .mute')) === 'Muted'), 'mute');
  check(fake.state.inputs[0].muted === true, 'OBS was told to mute');
  fake.meters();
  check(await until(() => page.$eval('#mixer .strip[data-input="Mic"] canvas.mx-meter', (c) =>
    c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 60))),
  'meter moves with InputVolumeMeters');
  await page.focus('#mixer .strip[data-input="Mic"] .mx-fader');
  await page.keyboard.press('End');
  await page.keyboard.press('PageDown');
  check(await until(() => fake.state.inputs[0].volumeDb === -5), 'the fader sets the volume (full coverage: suites/w3-audio.mjs)');

  // CTD Relay pairing (a drawer from the rail)
  await openNav(page, 'relay');
  // (the full CTD Relay, Feeds, Vertical and Outputs to Relay checks are in w10.mjs)
  check(await until(async () => (await page.getAttribute('#relay-link', 'data-link')) === 'disconnected'), 'CTD Relay: not paired');
  await page.click('#relay-pair');
  check(await until(async () => (await page.textContent('#toast')).includes('address first')), 'pairing needs an address first');
  await page.fill('#relay-server', 'relay.example.invalid:30080');
  await page.click('#relay-pair');
  check(await until(() => fake.state.relay.server === 'relay.example.invalid:30080'), 'Pair saves the address');
  check(await until(async () => (await page.textContent('#relay-code').catch(() => '')) === 'K7Q2-9XMA'), 'pairing code shown');
  check((await page.getAttribute('#relay-approve', 'rel')).includes('noopener'), 'approve link opens safely');
  fake.approvePairing();
  check(await until(async () => (await page.getAttribute('#relay-link', 'data-link')) === 'connected', 4000), 'paired once approved');
  check(await until(() => page.isVisible('#relay-profile')), 'profile picker');
  await page.selectOption('#relay-profile', 'p1');
  check(await until(() => fake.state.relay.profileId === 'p1'), 'profile chosen');

  // feeds and sync
  await openNav(page, 'feeds');
  check(await page.$('#relay') === null, 'closing a drawer unmounts its panel');
  check(await until(async () => (await page.$$('#feeds li[data-feed]')).length === 2), 'feeds listed');
  check((await page.textContent('#feeds li[data-feed="CTD cam A"]')).includes('1920×1080'), 'feed picture size');
  await page.click('#feeds li[data-feed="CTD cam B"] button');
  check(await until(() => asked('ReconnectFeed').length === 1), 'reconnect a feed');
  const syncBtn = '#sync [data-group="stage"] button:has-text("Sync all")';
  check(await until(async () => (await page.textContent(syncBtn)) === 'Sync all (1)'), 'sync group with a waiting delay');
  await page.click(syncBtn);
  check(await until(() => asked('SyncGroupNow').length === 1), 'Sync all');

  // vertical: picture only, nothing that switches it
  await openNav(page, 'vertical');
  check(await until(() => page.isVisible('#vertical-monitor')), 'vertical preview shown');
  check(await until(async () => (await page.getAttribute('#vertical-img', 'src') || '').startsWith('data:image')), 'vertical picture');
  check(asked('GetSourceScreenshot').some((c) => c.requestData.sourceUuid === 'vuuid-0'), 'vertical picture by UUID');
  check(!fake.calls.some((c) => /switch/i.test(c.requestData.requestType || '')), 'no vertical switching');

  // Settings (W4; test/settings.mjs covers it in full): Stream in the shell's drawer, key hidden until asked
  await openNav(page, 'settings');
  await page.click('#w4-tab-stream');
  const sk = '[data-key="stream-key"]';
  await page.waitForSelector(sk);
  check((await page.getAttribute(sk, 'type')) === 'password', 'stream key masked');
  await page.fill('[data-key="stream-server"]', 'rtmp://new.example.invalid/app');
  await page.click('[data-action=apply]');
  check(await until(() => fake.state.service.settings.server === 'rtmp://new.example.invalid/app'), 'stream server saved');
  check(fake.state.service.settings.key === 'secret-key', 'stream key kept');
  await page.click(`${sk} + button`);
  check((await page.getAttribute(sk, 'type')) === 'text', 'Show key reveals it on request');
  await page.click(`${sk} + button`);
  check((await page.getAttribute(sk, 'type')) === 'password', 'Hide key masks it again');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('.drawer')) === null), 'Escape closes the drawer');

  await shellTests(page, fake, asked);

  // the connection drops: a banner, every control paused, then back by itself
  fake.state.recording = true;
  await until(async () => (await page.textContent('#rec-pill').catch(() => '')).startsWith('REC 0'));
  fake.dropClients();
  check(await until(async () => (await page.textContent('#rec-pill').catch(() => '')) === 'REC ?'), 'connection lost: REC shows "?" instead of a stale count');
  check(await until(() => page.isVisible('#conn-banner')), 'connection lost: a banner');
  check(await page.$eval('#app', (e) => e.inert), 'connection lost: controls are paused');
  check(await until(() => page.isHidden('#conn-banner'), 8000), 'reconnected: banner gone');
  check(!(await page.$eval('#app', (e) => e.inert)), 'reconnected: controls back');
  check(await until(async () => (await page.textContent('#rec-pill').catch(() => '')).startsWith('REC 0')), 'reconnected: REC counts again');
  fake.state.recording = false;

  // reload keeps the session; sign out forgets it
  await page.reload();
  check(await until(() => page.isVisible('#app')), 'reload: still signed in (this tab)');
  check(!(await page.evaluate(() => location.href)).includes('pass'), 'password never in the URL');
  await page.click('#signout-btn');
  check(await until(() => page.isVisible('#signin')), 'sign out');
  check((await page.evaluate(() => sessionStorage.length)) === 0, 'sign out forgets the password');

  await runSuites(browser, base, fake, asked);

  // phone
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.goto(base);
  await signIn(phone, 'test-pass');
  await until(async () => (await phone.$$('#scenes li')).length === 3);
  await sleep(500);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `phone: no sideways scrolling (${overflow}px)`);
  await phoneTests(phone);
  await phone.click('#tabbar [data-view="scenes"]');
  await sleep(400);
  await phone.screenshot({ path: join(webRoot, 'test', 'out-phone.png'), fullPage: false }).catch(() => {});
  await phone.close();
  const shot = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await shot.goto(base);
  await signIn(shot, 'test-pass');
  await until(() => shot.isVisible('#app'));
  await shot.check('#studio-mode');
  await sleep(1200);
  await shot.screenshot({ path: join(webRoot, 'test', 'out-desktop.png') }).catch(() => {});
  await shot.uncheck('#studio-mode');
  await shot.close();

  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);

  fake.close();
  server.close();
}

// lane suites: every test/suites/*.mjs, each with a fresh signed-in page (see suites/README.md)
async function runSuites(browser, base, fake, asked) {
  const dir = join(webRoot, 'test', 'suites');
  const { readdirSync } = await import('node:fs');
  const { pathToFileURL } = await import('node:url');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()) {
    const pages = [];
    const errors = [];
    const open = async (viewport, extra = {}) => {
      const p = await browser.newPage({ viewport, ...extra });
      p.on('pageerror', (e) => errors.push(e.message));
      pages.push(p);
      await p.goto(base);
      await signIn(p, 'test-pass');
      await until(() => p.isVisible('#app'));
      return p;
    };
    try {
      const run = (await import(pathToFileURL(join(dir, file)).href)).default;
      const page = await open({ width: 1440, height: 900 });
      await run({
        page, fake, check, until, sleep, answer, openNav, asked, base, browser,
        phone: () => open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true }),
      });
    } catch (err) {
      check(false, `suite ${file}: ${err.stack || err}`);
    }
    check(errors.length === 0, `suite ${file}: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
    for (const p of pages) await p.close().catch(() => {});
  }
}

// the shell and the design system: shortcuts, context menus, drag-reorder, splitters, batch, a11y basics
async function shellTests(page, fake, asked) {
  // keyboard shortcuts overlay
  await page.locator('body').click({ position: { x: 700, y: 300 } });
  await page.keyboard.press('?');
  check(await until(() => page.isVisible('#shortcuts-dialog')), '? opens the keyboard shortcuts');
  check((await page.textContent('#shortcuts-dialog')).includes('Studio Mode only'), 'shortcuts list scene keys (Studio Mode only)');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('#shortcuts-dialog')) === null), 'Escape closes the shortcuts');
  // number keys never touch Program
  const program = fake.state.program;
  await page.keyboard.press('2');
  await sleep(300);
  check(fake.state.program === program && !asked('SetCurrentProgramScene').some((c, i, a) => i === a.length - 1 && Date.now() < 0),
    'a number key outside Studio Mode changes nothing');
  await page.check('#studio-mode');
  await until(() => page.isVisible('#preview-monitor'));
  await page.locator('body').click({ position: { x: 700, y: 300 } });
  await page.keyboard.press('2');
  check(await until(() => fake.state.preview === 'Camera 2'), 'Studio Mode: 2 puts the second scene on Preview');
  check(fake.state.program === program, '… and Program is untouched');
  await page.uncheck('#studio-mode');
  await until(() => page.isHidden('#preview-monitor'));
  await page.click('#scenes li[data-scene="Camera 1"]');
  await until(async () => (await page.$$('#sources li')).length === 2);

  // sources: right-click menu like OBS's
  await page.click('#sources li[data-source="Lower third"]', { button: 'right' });
  check(await until(() => page.isVisible('.menu[role=menu]')), 'right-click opens the source menu');
  check(await page.evaluate(() => document.activeElement.classList.contains('menu-item')), 'the menu has focus');
  await page.click('.menu .menu-item:has-text("Order ▸")'); // OBS's Order submenu (lane W1)
  await page.click('.menu .menu-item:has-text("Move Down")');
  check(await until(async () => (await page.$$eval('#sources li .name', (e) => e.map((x) => x.textContent)))[0] === 'CTD cam A'),
    'Move Down reorders the sources');
  check(asked('SetSceneItemIndex').length === 1, 'OBS was told (SetSceneItemIndex)');
  // drag by the handle
  const handle = await page.$('#sources li[data-source="Lower third"] .drag-handle');
  const target = await page.$('#sources li[data-source="CTD cam A"]');
  const hb = await handle.boundingBox();
  const tb = await target.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, tb.y + 4, { steps: 6 });
  await page.mouse.up();
  check(await until(async () => (await page.$$eval('#sources li .name', (e) => e.map((x) => x.textContent)))[0] === 'Lower third'),
    'drag-and-drop reorders the sources');
  // keyboard: Alt+↓ on a row
  await sleep(300);
  await page.focus('#sources li[data-source="Lower third"]');
  const focusedRow = await page.evaluate(() => document.activeElement.dataset.source);
  await page.keyboard.press('Alt+ArrowDown');
  check(await until(async () => (await page.$$eval('#sources li .name', (e) => e.map((x) => x.textContent)))[0] === 'CTD cam A'),
    `Alt+↓ reorders from the keyboard (focus on ${focusedRow})`);
  // context menu from the keyboard; Escape gives focus back
  await page.focus('#scenes li[data-scene="Camera 2"]');
  await page.keyboard.press('Shift+F10');
  check(await until(() => page.isVisible('.menu')), 'Shift+F10 opens the scene menu');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('.menu')) === null) &&
    (await page.evaluate(() => document.activeElement.dataset.scene)) === 'Camera 2', 'Escape closes it and focus goes back');

  // resizable docks, remembered
  const before = await page.$eval('#docks', (e) => e.getBoundingClientRect().height);
  const split = await page.$('.splitter-row');
  const sb = await split.boundingBox();
  await page.mouse.move(sb.x + 200, sb.y + sb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + 200, sb.y - 80, { steps: 5 });
  await page.mouse.up();
  const after = await page.$eval('#docks', (e) => e.getBoundingClientRect().height);
  check(after > before + 60, `drag the splitter: docks taller (${Math.round(before)} → ${Math.round(after)})`);
  const w0 = await page.$eval('#dock-scenes', (e) => e.getBoundingClientRect().width);
  await page.focus('.docks .splitter-col');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  const w1 = await page.$eval('#dock-scenes', (e) => e.getBoundingClientRect().width);
  check(w1 > w0 + 30, `arrow keys resize docks (${Math.round(w0)} → ${Math.round(w1)})`);
  await page.reload();
  await until(() => page.isVisible('#app'));
  const kept = await page.$eval('#docks', (e) => e.getBoundingClientRect().height);
  check(Math.abs(kept - after) < 4, 'the layout is remembered after a reload');
  await page.dblclick('.splitter-row');
  check(await until(async () => Math.abs((await page.$eval('#docks', (e) => e.getBoundingClientRect().height)) - before) < 4),
    'double-click resets the layout');

  // tooltips on hover, the visible focus ring
  await page.hover('#rail [data-nav="relay"]');
  check(await until(async () => (await page.textContent('.tooltip').catch(() => '')) === 'CTD Relay'), 'tooltip on hover');
  await page.focus('#record-btn');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  check((await page.evaluate(() => getComputedStyle(document.activeElement).boxShadow)) !== 'none', 'keyboard focus is visible');

  // obs.batch: one RequestBatch
  const results = await page.evaluate(async () => {
    const { ObsWs } = await import('./js/core/obsws.js');
    const ws = new ObsWs(location.href.replace(/^http/, 'ws').replace(/\/?$/, '/ws'));
    await ws.connect(sessionStorage.getItem('ctd-obs-web.password'));
    const r = await ws.batch([{ requestType: 'GetVersion' }, { requestType: 'NoSuchRequest' }, { requestType: 'GetStats' }]);
    ws.close();
    return r.map((x) => [x.requestType, x.requestStatus.result]);
  });
  check(JSON.stringify(results) === JSON.stringify([['GetVersion', true], ['NoSuchRequest', false], ['GetStats', true]]),
    `batch answers each request in order (${JSON.stringify(results)})`);

  // a drawer whose panel has unapplied changes stays open (panel.beforeLeave → false)
  const guarded = await page.evaluate(async () => {
    const ui = await import('./js/ui/index.js');
    let allow = false;
    const d = ui.drawer({ id: 'guard-test', title: 'Guard', beforeClose: () => allow });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    const stayed = !!document.getElementById('guard-test');
    allow = true;
    const closed = await d.request();
    await new Promise((r) => setTimeout(r, 250));
    return [stayed, closed, !document.getElementById('guard-test')];
  });
  check(JSON.stringify(guarded) === '[true,true,true]', `beforeLeave false keeps a drawer open; true closes it (${guarded})`);

  // reduced motion
  await page.emulateMedia({ reducedMotion: 'reduce' });
  check((await page.$eval('#record-btn', (e) => getComputedStyle(e).transitionDuration)) === '0s', 'reduced motion: no transitions');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // the wordmark from the hub, the brand font
  check(await page.$eval('.wordmark', (e) => e.complete && e.naturalWidth > 0), 'CTD wordmark loads (relative URL)');
  check(await page.evaluate(async () => (await document.fonts.load('700 16px "Chakra Petch"')).length > 0), 'Chakra Petch loads');
}

async function phoneTests(phone) {
  check(await phone.isVisible('#tabbar'), 'phone: bottom tab bar');
  check(await phone.isHidden('#rail'), 'phone: no side rail');
  check(await phone.isVisible('#program-img'), 'phone: Program always on top');
  await phone.click('#tabbar [data-view="mixer"]');
  check(await until(() => phone.isVisible('#mixer .strip')), 'phone: Mixer tab');
  check(await phone.isHidden('#scenes'), 'phone: one dock at a time');
  await phone.click('#tabbar [data-view="more"]');
  check(await until(() => phone.isVisible('#transition-select')), 'phone: More has Scene Transitions');
  await phone.click('.more-item[data-nav="relay"]');
  check(await until(() => phone.isVisible('#relay-link')), 'phone: CTD Relay opens full screen');
  const dw = await phone.$eval('.drawer', (e) => e.getBoundingClientRect().width);
  check(dw >= 389, `phone: drawers are full width (${dw})`);
  await phone.keyboard.press('Escape');
  await phone.click('#tabbar [data-view="sources"]');
  await until(() => phone.isVisible('#sources li'));
  // long press opens the context menu
  await phone.$eval('#sources li[data-source="CTD cam A"]', (li) => {
    const r = li.getBoundingClientRect();
    li.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, clientX: r.x + 60, clientY: r.y + 10 }));
  });
  check(await until(() => phone.isVisible('.menu'), 2000), 'phone: long press opens the source menu');
  // the full Sources menu is taller than a phone: it stays inside the window and scrolls (W1 found it ending at 1124 px)
  await phone.waitForTimeout(300); // after the opening animation
  const fit = await phone.$eval('.menu', (m) => {
    const r = m.getBoundingClientRect();
    m.scrollTop = m.scrollHeight;
    const last = [...m.querySelectorAll('.menu-item')].pop().getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, vh: window.innerHeight, lastBottom: last.bottom };
  });
  check(fit.top >= 0 && fit.bottom <= fit.vh && fit.lastBottom <= fit.vh + 0.5,
    `phone: the source menu fits the window and its last item can be reached (${JSON.stringify(fit)})`);
  await phone.mouse.click(5, 300);
  // touch targets
  const small = await phone.$$eval('button, [role=tab], input[type=checkbox], select, input', (els) => els
    .filter((e) => e.offsetParent !== null && !e.closest('.toggle, .tooltip'))
    .map((e) => [e.id || e.className || e.tagName, e.getBoundingClientRect()])
    .filter(([, r]) => r.width > 0 && (r.height < 43.5 || r.width < 43.5))
    .map(([n, r]) => `${n} ${Math.round(r.width)}×${Math.round(r.height)}`));
  check(small.length === 0, `phone: every control is at least 44 px${small.length ? ` (${small.join(', ')})` : ''}`);
}

// Relay Max: the page under /obs/ through a stand-in for Relay Pro's proxy, which signs every request (and the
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
  // a stand-in for Relay Pro's own routes at the origin's root: its shell, its status, sign-out
  const relay = { shell: 'fail', logouts: 0, csrfOk: false };
  const SHELL = {
    brand: 'Relay Max',
    edition: 'max',
    words: { switcher: 'Switcher', video: 'video' }, // Relay-Pro #25: Relay names the page and the engine
    user: { username: 'producer', role: 'operator' },
    nav: [
      { id: 'dashboard', label: 'Dashboard', href: '/' },
      { id: 'live', label: 'Live', href: '/studio/#/live' },
      { id: 'obs', label: 'Switcher', href: '/obs/' },
      { id: 'chat', label: 'Chat <img src=x onerror=window.__xss=1>', href: '/chat' },
      { id: 'evil1', label: 'Evil 1', href: 'javascript:alert(1)' },
      { id: 'evil2', label: 'Evil 2', href: '//evil.example.invalid/' },
      { id: 'evil3', label: 'Evil 3', href: '/\\evil.example.invalid/' },
      { id: 'evil4', label: 'Evil 4', href: 'https://evil.example.invalid/' },
      { id: 'evil5', label: 'Evil 5', href: '/ok\u0000bad' },
      { id: 'profile', label: 'Profile', href: '/profile' },
    ],
    account: [],
    logout: { method: 'POST', path: '/api/auth/logout', csrf: { header: 'x-csrf-token', from: '/api/auth/csrf', field: 'csrfToken' }, next: '/login' },
    studio: { enabled: true },
    live: { path: '/api/pro/status', everyMs: 2000, profileKey: 'relay.profile', home: '/', profiles: '/profiles', pairings: '/settings/api' },
    version: { version: '0.2.130', commit: 'abc1234', buildDate: '2026-12-16T00:00:00Z', apiRevision: '1.23' },
  };
  const STATUS = {
    profiles: [
      { id: 'default', name: 'Main', color: '#39e7ff', status: 'live', startedAt: new Date(Date.now() - 65000).toISOString(), testMode: false },
      { id: 'p2', name: 'Rehearsal', color: 'red; background:url(x)', status: 'offline' },
    ],
    pairings: [{ id: 'pr1', appName: 'CTD Live Mobile', code: 'AB12', expiresAt: new Date(Date.now() + 600000).toISOString() }],
  };
  const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  function relayRoute(req, res) {
    const path = req.url.split('?')[0];
    if (path === '/api/pro/shell') {
      if (relay.shell === 'fail') return res.writeHead(500).end(), true;
      return json(res, 200, SHELL), true;
    }
    if (path === '/api/pro/status') return json(res, 200, STATUS), true;
    if (path === '/api/auth/csrf') return json(res, 200, { csrfToken: 'tok-1' }), true;
    if (path === '/api/auth/logout' && req.method === 'POST') {
      relay.logouts++;
      relay.csrfOk = req.headers['x-csrf-token'] === 'tok-1';
      return res.writeHead(204).end(), true;
    }
    if (path === '/favicon.svg') return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2" fill="#39e7ff"/></svg>'), true;
    if (path === '/login') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Relay sign-in</title><p id="relay-login">Sign in</p>'), true;
    if (path.startsWith('/fonts/')) return res.writeHead(404).end(), true;
    return false;
  }
  const proxy = createServer((req, res) => {
    if (relayRoute(req, res)) return;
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
    socket.on('error', () => up.destroy()); // the page goes away while the proxy tears down: not a test failure
  });
  await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${proxy.address().port}`;

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const csp = [];
  page.on('console', (m) => /Content Security Policy/i.test(m.text()) && csp.push(m.text()));
  await page.goto(`${base}/obs`);
  check(page.url().endsWith('/obs/'), 'supervised: /obs goes to /obs/');
  check(await until(() => page.isVisible('#app'), 8000), 'supervised: in without a sign-in screen');
  check(await page.isHidden('#signin'), 'supervised: no password asked');
  check(await page.isHidden('#signout-btn'), 'supervised: no sign-out (Relay Pro signs people out)');
  check(await until(async () => (await page.$$('#scenes li')).length === 3), 'supervised: scenes through /obs/ws');
  await page.click('#scenes li[data-scene="Camera 2"]');
  check(await until(() => fake.state.program === 'Camera 2'), 'supervised: switching scenes works');
  check(signedRequests > 3, `supervised: every request signed (${signedRequests})`);
  check(await page.$eval('.wordmark', (e) => e.complete && e.naturalWidth > 0), 'supervised: assets load under /obs/');
  // Relay Max (ONE-APP.md, "Chrome"): our own bar is gone, the "← CTD Relay" link with it; Relay's header does it all
  check(await page.isHidden('#topbar') && await page.isHidden('#relay-back') && await page.isHidden('#stream-btn') && await page.isHidden('#record-btn'),
    'supervised: our own bar is gone (Start streaming/recording, stats, connection chip, sign out, "← CTD Relay")');
  check(await page.evaluate(() => document.documentElement.classList.contains('supervised')), 'supervised: html.supervised');
  // (CTD Relay's own drawer is hidden in Relay Max: Feeds stands in for "a drawer under /obs/")
  await page.click('#rail [data-nav="feeds"]');
  check(await until(() => page.isVisible('#drawer-feeds')), 'supervised: drawers work under /obs/');
  await page.keyboard.press('Escape');
  check(await page.isHidden('#pro-topbar') && !(await page.evaluate(() => document.documentElement.classList.contains('relay-shell'))),
    'supervised: Relay\'s shell not answering → no Relay header');
  check(await page.isHidden('#topbar'), 'supervised: … and our own bar stays gone even then');

  // Relay answers its shell: the page wears Relay Pro's header and look
  relay.shell = 'ok';
  await page.reload();
  check(await until(() => page.isVisible('#pro-topbar'), 8000), 'Relay shell: Relay Pro\'s header is drawn');
  check(await page.evaluate(() => document.documentElement.classList.contains('relay-shell')), 'Relay shell: html.relay-shell (Relay\'s look)');
  check((await page.getAttribute('#pro-topbar [data-pro-item="obs"]', 'aria-current')) === 'page', 'Relay shell: the Switcher is the current menu item');
  // Relay names the page and the engine (shell → words): a word changed on Relay's side reaches this page; an unusable
  // one (markup, too long) is ignored and the default stays
  SHELL.words = { switcher: 'Studio', video: 'engine' };
  await page.reload();
  // the tab is titled as Relay titles its own pages: "<page> · <product>"
  check(await until(async () => (await page.title()) === 'Studio · Relay Max', 8000) &&
    (await page.textContent('#app h1.sr-only')) === 'Studio', `Relay shell: Relay's words are used (title "${await page.title()}")`);
  SHELL.words = { switcher: '<b>x</b>', video: 'v'.repeat(80) };
  await page.reload();
  check(await until(async () => (await page.title()) === 'Switcher · Relay Max', 8000), `Relay shell: unusable words are ignored (title "${await page.title()}")`);
  SHELL.words = { switcher: 'Switcher', video: 'video' };
  await page.reload();
  await until(() => page.isVisible('#pro-topbar'), 8000);
  const hrefs = await page.$$eval('#pro-topbar a[href]', (as) => as.map((a) => a.getAttribute('href')));
  check(hrefs.every((x) => x.startsWith('/') && !x.startsWith('//') && !x.includes('\\') && !/[\u0000-\u001f]/.test(x)),
    `Relay shell: only same-origin paths become links (${hrefs.length})`);
  check((await page.$$('#pro-topbar [data-pro-item^="evil"]')).length === 0, 'Relay shell: hostile hrefs are dropped');
  check((await page.textContent('#pro-topbar [data-pro-item="chat"]')).includes('<img') && (await page.evaluate(() => window.__xss === undefined)),
    'Relay shell: labels shown as text');
  check(await until(async () => (await page.textContent('#pro-topbar [data-pro-status]').catch(() => '')).startsWith('LIVE')),
    'Relay shell: the live side from /api/pro/status (LIVE)');
  check(await page.$eval('#pro-topbar [data-pro-status]', (e) => e.classList.contains('is-live')), 'Relay shell: on air is the magenta pill');
  check(await until(() => page.isVisible('.pro-pairing-banner')) && (await page.getAttribute('.pro-pairing-banner a', 'href')) === '/settings/api?pair=pr1',
    'Relay shell: the pairing banner');
  check(await page.isHidden('#topbar') && await page.isHidden('#stream-btn') && await page.isHidden('#record-btn') && await page.isHidden('#stats')
    && await page.isHidden('#conn'), 'Relay shell: our bar is gone under Relay\'s header (no Start streaming/recording, stats, connection chip)');
  // what sits above the page now: Relay's header and its banners (pairing), then the page, with no room left for our bar
  const gap = await page.evaluate(() => {
    const app = document.querySelector('#app');
    const above = [...document.body.children].filter((e) => e !== app && e.offsetParent !== null && (e.compareDocumentPosition(app) & Node.DOCUMENT_POSITION_FOLLOWING)
      && getComputedStyle(e).position !== 'fixed' && !e.classList.contains('skip-link'));
    const bottom = Math.max(...above.map((e) => e.getBoundingClientRect().bottom), document.querySelector('#pro-topbar').getBoundingClientRect().bottom);
    return { gap: Math.round(app.getBoundingClientRect().top - bottom), above: above.map((e) => e.id || e.className).join(', ') };
  });
  check(Math.abs(gap.gap) <= 1, `Relay shell: the page starts right under Relay's header and banners, no gap where our bar was (${gap.gap}px under ${gap.above})`);
  check(!(await page.textContent('#pro-topbar')).includes('null'), 'Relay shell: no stray "null" in the header');
  // 1280 under Relay's header: nothing past the window's right edge (W8)
  const fit = await page.evaluate(() => ({
    W: window.innerWidth, sw: document.documentElement.scrollWidth,
    docks: [...document.querySelectorAll('#docks > .dock, #center .monitor, .pe-toolbar')].map((d) => Math.round(d.getBoundingClientRect().right)),
  }));
  check(fit.sw <= fit.W && fit.docks.every((r) => r <= fit.W), `Relay shell: fits at 1280 (scroll ${fit.sw}, right edges ${Math.max(...fit.docks)})`);
  // the keyboard help stays, as a Switcher control: the rail's Help and the "?" key
  check(await page.isVisible('#rail .rail-item[aria-label="Keyboard shortcuts"]'), 'Relay shell: keyboard help in the rail');
  await page.locator('body').click({ position: { x: 700, y: 400 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.keyboard.press('?');
  check(await until(() => page.isVisible('#shortcuts-dialog')), 'Relay shell: "?" still opens the keyboard shortcuts');
  await page.keyboard.press('Escape');
  await until(async () => (await page.$('#shortcuts-dialog')) === null);
  // focus: after "Skip to Program", Tab goes into Relay's header, then the page; nothing lands on our hidden bar
  await page.focus('.skip-link');
  const order = [];
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => (document.activeElement.closest('#topbar') ? 'bar' : document.activeElement.closest('#pro-topbar') ? 'relay' : 'page')));
  }
  check(!order.includes('bar') && order.includes('relay') && order.includes('page'), `Relay shell: focus order skips the hidden bar (${[...new Set(order)].join(' → ')})`);
  // going on air is Relay's now; the page still knows it: PROGRAM turns magenta while the engine sends
  fake.state.streaming = true;
  check(await until(() => page.evaluate(() => document.body.classList.contains('on-air')), 4000), 'Relay shell: on air still marks Program (body.on-air) without our bar');
  fake.state.streaming = false;
  await until(() => page.evaluate(() => !document.body.classList.contains('on-air')), 4000);

  // Relay Max (ONE-APP.md, "CTD panels", "Settings", "Other panels"): what Relay owns is hidden here; the words of
  // GetSupervisedState's per-output states are unit-tested in suites/w9-max.mjs
  const shown = await page.$$eval('#rail [data-nav]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.nav));
  const hiddenMax = ['relay', 'outputs-relay', 'settings', 'profiles', 'collections', 'stats', 'logs', 'outputs'];
  check(hiddenMax.every((id) => !shown.includes(id)), `Relay shell: Relay's panels are hidden (${hiddenMax.filter((id) => shown.includes(id)).join(', ') || 'none left'})`);
  check(['hotkeys', 'transform', 'filters', 'studio', 'advanced-audio', 'feeds', 'vertical'].every((id) => shown.includes(id)),
    `Relay shell: the Switcher's panels stay, Hotkeys their own (${shown.join(', ')})`);
  check(await page.isHidden('.topbar .brand'), 'Relay shell: one brand (Relay\'s), not two');
  check(/Space Mono/.test(await page.evaluate(() => getComputedStyle(document.body).fontFamily)), 'Relay shell: Relay\'s body font');
  check((await page.$eval('#program-name', (e) => getComputedStyle(e).color)) !== '', 'Relay shell: the page still renders');
  await sleep(600);
  await page.screenshot({ path: join(webRoot, 'test', 'out-relay-desktop.png') }).catch(() => {});
  await page.emulateMedia({ colorScheme: 'dark' });
  await sleep(300);
  check((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())) === '#04070c',
    'Relay shell: Night when the system is dark');
  await page.screenshot({ path: join(webRoot, 'test', 'out-relay-desktop-night.png') }).catch(() => {});
  await page.emulateMedia({ colorScheme: 'light' });
  const relayPhone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await relayPhone.goto(`${base}/obs/`);
  check(await until(() => relayPhone.isVisible('#pro-topbar'), 8000), 'Relay shell: phone header');
  const relayOverflow = await relayPhone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(relayOverflow <= 0, `Relay shell: phone, no sideways scrolling (${relayOverflow}px)`);
  await sleep(800);
  await relayPhone.screenshot({ path: join(webRoot, 'test', 'out-relay-phone.png') }).catch(() => {});
  await relayPhone.close();
  // W8's bar: 0 serious/critical axe issues under Relay's look, Night and Paper. axe injects its own style
  // while it measures, so it runs in a context of its own (bypassCSP) and the page's CSP check stays honest.
  const { createRequire } = await import('node:module');
  const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  const axeContext = await browser.newContext({ viewport: { width: 1280, height: 800 }, bypassCSP: true });
  const axePage = await axeContext.newPage();
  await axePage.goto(`${base}/obs/`);
  await until(() => axePage.isVisible('#pro-topbar .pro-live-pill.is-live'), 8000);
  await axePage.evaluate(axeSource);
  for (const scheme of ['dark', 'light']) {
    await axePage.emulateMedia({ colorScheme: scheme });
    await sleep(300);
    const serious = await axePage.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } });
      return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`);
    }).catch((e) => [`axe failed: ${e.message}`]);
    check(serious.length === 0, `Relay shell: 0 serious axe issues (${scheme === 'dark' ? 'Night' : 'Paper'})${serious.length ? `: ${serious.join(' | ')}` : ''}`);
  }
  await axeContext.close();
  await page.click('#pro-topbar .pro-profile-button');
  check(await until(() => page.isVisible('.pro-profile-menu [data-pro-profile="p2"]')), 'Relay shell: the profile switcher lists profiles');
  check((await page.$eval('.pro-profile-menu [data-pro-profile="p2"] .pro-profile-dot', (e) => e.getAttribute('style') || '')) === '',
    'Relay shell: a colour that isn\'t six hex digits is not used');
  await page.keyboard.press('Escape');
  await page.click('#pro-topbar .pro-user-button');
  await page.click('[data-pro-logout]');
  check(await until(() => page.url().includes('/login?next=')), 'Relay shell: Log out goes to Relay\'s sign-in, back to /obs/ after');
  check(relay.logouts === 1 && relay.csrfOk, 'Relay shell: Log out uses Relay\'s CSRF token');
  check(csp.length === 0, `supervised: nothing refused by the CSP${csp.length ? `: ${csp[0]}` : ''}`);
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
  await answer(page, true);
  check(await until(async () => !(await call('GetRecordStatus')).outputActive, 10000), 'server: recording stopped');
  await page.click('#rail [data-nav="relay"]');
  check(await until(async () => (await page.textContent('#relay-link').catch(() => '')).length > 0 || (await page.isVisible('#relay .empty')), 10000),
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
  }
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack || err}`);
} finally {
  await browser.close();
}
console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
