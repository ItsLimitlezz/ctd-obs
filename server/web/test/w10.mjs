// Lane W10 tests: the CTD panels in the real shell (js/panels/relay.js with the Outputs to Relay card, feeds.js,
// vertical.js) against the fake obs-websocket (fake-obs.mjs).
//   node w10.mjs     standalone, Relay Pro Max (config.json supervised), managed-only, desktop 1440×900 and phone 390×844
// Fake values only. The pairing code is masked in every screenshot and must never reach the console.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const testDir = join(webRoot, 'test');
const PASSWORD = 'test-pass';
const FAKE_CODE = 'K7Q2-9XMA';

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

// the page's files and /ws, like Caddy; supervised: a config.json like CTD OBS Web's server (Relay Pro Max)
function serve(fake, { supervised = false } = {}) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    if (supervised && path === '/config.json') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ supervised: true, basePath: '' }));
      return;
    }
    const file = join(webRoot, path === '/' ? 'index.html' : path);
    if (!file.startsWith(webRoot) || file.startsWith(testDir)) {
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

async function open(browser, base, { phone = false, password = PASSWORD } = {}) {
  const page = await browser.newPage(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 } });
  const errors = [];
  const consoleText = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => consoleText.push(m.text()));
  await page.goto(base);
  if (password !== null) {
    await page.fill('#password', password);
    await page.click('#signin-btn');
  }
  await page.waitForSelector('#app:not([hidden])', { timeout: 8000 });
  return { page, errors, consoleText };
}

// a nav panel: rail → drawer on desktop, More → full-screen drawer on a phone
async function openNav(page, id) {
  if (await page.$('.drawer')) {
    await page.keyboard.press('Escape');
    await page.waitForSelector('.drawer', { state: 'detached', timeout: 3000 });
  }
  if (await page.isVisible('#rail')) await page.click(`#rail [data-nav="${id}"]`);
  else {
    await page.click('#tabbar [data-view="more"]');
    await page.click(`.more-item[data-nav="${id}"]`);
  }
  await page.waitForSelector(`#drawer-${id}`, { timeout: 3000 });
}

async function answer(page, yes) {
  await page.waitForSelector('.modal.confirm', { timeout: 3000 });
  await page.click(yes ? '.modal.confirm [data-confirm]' : '.modal.confirm [data-cancel]');
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
}

const text = (page, sel) => page.textContent(sel).catch(() => null);
const pill = async (page, sel) => page.$eval(sel, (el) => ({
  word: el.querySelector('.pill-text')?.textContent || '',
  icon: !!el.querySelector('svg'),
  kind: [...el.classList].find((c) => c.startsWith('pill-')) || '',
})).catch(() => ({ word: '', icon: false, kind: '' }));

// every visible control in the CTD panels is at least 44×44
async function targets(page) {
  return page.evaluate(() => [...document.querySelectorAll('.ctd-panel :is(button, a.btn, input, select)')]
    .filter((el) => el.offsetParent !== null)
    .map((el) => ({ id: el.id || el.textContent.trim().slice(0, 24), ...el.getBoundingClientRect().toJSON() }))
    .filter((r) => r.height < 43.5 || r.width < 43.5));
}

// WCAG AA (4.5:1) for text in the CTD panels, against the nearest painted background (each stop of a gradient)
async function contrastFailures(page) {
  return page.evaluate(() => {
    const parse = (c) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r, g, b, a };
    };
    const lum = ({ r, g, b }) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
    const backgrounds = (el) => {
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) {
          const stops = [...cs.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0]));
          if (stops.length) return stops.map((s) => layers.reduceRight((acc, l) => over(l, acc), s));
        }
        const bg = parse(cs.backgroundColor);
        if (bg && bg.a > 0) {
          if (bg.a >= 0.99) return [layers.reduceRight((acc, l) => over(l, acc), bg)];
          layers.push(bg);
        }
      }
      return [layers.reduceRight((acc, l) => over(l, acc), { r: 4, g: 7, b: 12, a: 1 })];
    };
    const out = [];
    const els = document.querySelectorAll('.ctd-panel :is(.pill-text, .btn-label, .ctd-name, .ctd-meta span, .field-hint, .field-label, p.dim, dt, dd, .code, .badge, .empty-title, .empty-text, .ctd-readonly)');
    for (const el of els) {
      if (el.offsetParent === null || !el.textContent.trim() || el.closest('[disabled]')) continue;
      const fg = parse(getComputedStyle(el).color);
      for (const bg of backgrounds(el)) {
        const r = ratio(fg, bg);
        if (r < 4.5) out.push(`${el.closest('.btn-primary') ? 'primary ' : ''}${el.className || el.tagName} "${el.textContent.trim().slice(0, 20)}" ${r.toFixed(2)}`);
      }
    }
    return out;
  });
}

// The CTD panels use no white-on-gradient text (W8 A-2), so every contrast miss fails.
const UPSTREAM = [];
function contrastCheck(low, what) {
  const upstream = low.filter((l) => UPSTREAM.some((re) => re.test(l)));
  const ours = low.filter((l) => !upstream.includes(l));
  if (upstream.length) console.log(`warn ${what}: shared design system (reported to W0): ${[...new Set(upstream)].slice(0, 3).join('; ')}`);
  check(ours.length === 0, `${what}${ours.length ? `: ${ours.slice(0, 5).join('; ')}` : ''}`);
}

async function standalone(browser) {
  const fake = createFakeObs({ password: PASSWORD });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const asked = (type) => fake.calls.filter((c) => c.requestType === type || c.requestData.requestType === type);
  const vend = (type) => fake.calls.filter((c) => c.requestData.requestType === type).map((c) => c.requestData.requestData || {});
  const { page, errors, consoleText } = await open(browser, base);

  // ---- CTD Relay: not paired, pair, new code, disconnect, pair, approve, profile, re-pair, unpair
  await openNav(page, 'relay');
  check(await until(async () => (await page.getAttribute('#relay-link', 'data-link')) === 'disconnected'), 'relay: not paired');
  const p0 = await pill(page, '#relay-link');
  check(p0.word === 'Not paired' && p0.icon && p0.kind === 'pill-idle', 'relay: status is colour + icon + word');
  check((await page.$('#relay-code')) === null, 'relay: no pairing code while not pairing');
  check((await page.$('#relay-outputs')) === null, 'relay: no Outputs to Relay card outside Relay Pro Max');
  check((await page.$('#rail [data-nav="outputs-relay"]')) === null || await page.isHidden('#rail [data-nav="outputs-relay"]'),
    'standalone: no Outputs to Relay entry in the rail (panel.when)');
  check(await page.$eval('#relay-pair', (b) => b.classList.contains('btn-primary')), 'relay: Pair is the shared primary button');
  await page.click('#relay-pair');
  check(await until(async () => ((await text(page, '#toast')) || '').includes('address first')), 'relay: Pair needs an address first');
  check(vend('StartRelayPairing').length === 0, 'relay: nothing asked without an address');
  await page.fill('#relay-server', 'relay.example.invalid:30080');
  await page.click('#relay-pair');
  check(await until(() => fake.state.relay.server === 'relay.example.invalid:30080'), 'relay: Pair saves the address');
  check(await until(async () => (await text(page, '#relay-code')) === FAKE_CODE), 'relay: pairing code shown while pairing');
  check((await pill(page, '#relay-link')).word === 'Waiting for approval', 'relay: waiting for approval');
  check((await page.getAttribute('#relay-approve', 'rel')).includes('noopener'), 'relay: approve link opens safely');
  check((await page.getAttribute('#relay-approve', 'target')) === '_blank', 'relay: approve link in a new tab');
  check((await page.$('#relay-cancel')) === null, 'relay: no plain Cancel (the plugin has none)');
  await page.click('#relay-newcode');
  check(await until(() => vend('StartRelayPairing').length === 2), 'relay: Get a new code asks StartRelayPairing again');
  await page.click('#relay-disconnect');
  check(await until(() => vend('DisconnectRelay').length === 1), 'relay: Disconnect while not yet paired');
  check(await until(async () => (await page.$('#relay-code')) === null), 'relay: the code leaves the page on disconnect');
  check(await until(async () => (await page.getAttribute('#relay-link', 'data-link')) === 'disconnected'), 'relay: back to not paired');
  await page.click('#relay-pair');
  check(await until(async () => (await text(page, '#relay-code')) === FAKE_CODE), 'relay: pair again');
  fake.approvePairing();
  check(await until(async () => (await pill(page, '#relay-link')).word === 'Paired', 3000), 'relay: paired within a 2 s poll once approved');
  check((await page.$('#relay-code')) === null, 'relay: the code leaves the page once paired');
  check(await until(() => page.isVisible('#relay-profile')), "relay: this OBS's profile picker");
  await page.selectOption('#relay-profile', 'p1');
  check(await until(() => fake.state.relay.profileId === 'p1'), 'relay: profile chosen');
  check((await page.$('#relay-server')) === null, 'relay: no address box once paired');
  await page.click('#relay-repair');
  await answer(page, true);
  check(await until(async () => (await text(page, '#relay-code')) === FAKE_CODE), 'relay: Re-pair (after confirming) gives a new code');
  check((await pill(page, '#relay-link')).word === 'Paired', 'relay: still paired while re-pairing (old token kept)');
  check((await text(page, '#relay-pairing')).includes('current pairing keeps working'), 'relay: re-pair says the old pairing keeps working');
  check((await text(page, '#relay-disconnect')) === 'Unpair', 'relay: during a re-pair the way out is Unpair, not Disconnect');
  fake.approvePairing();
  check(await until(async () => (await page.$('#relay-code')) === null, 3000), 'relay: the new code is approved');
  await page.click('#relay-disconnect');
  await answer(page, false);
  check(vend('DisconnectRelay').length === 1, 'relay: Unpair asks first (Cancel keeps the pairing)');
  await page.click('#relay-disconnect');
  await answer(page, true);
  check(await until(() => vend('DisconnectRelay').length === 2), 'relay: Unpair (after confirming)');
  check(await until(async () => (await page.getAttribute('#relay-link', 'data-link')) === 'disconnected'), 'relay: unpaired');
  check(fake.calls.every((c) => c.requestData.requestType !== 'CancelRelayPairing'), 'relay: never asks CancelRelayPairing (not in the plugin)');
  check(!fake.calls.some((c) => /token/i.test(JSON.stringify(c.requestData))), 'relay: the page never asks for or sends a token');
  let small = await targets(page);
  check(small.length === 0, `relay: 44 px targets${small.length ? `: ${JSON.stringify(small.slice(0, 4))}` : ''}`);
  let low = await contrastFailures(page);
  contrastCheck(low, 'relay: WCAG AA contrast');

  // closing the drawer stops the polling
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached', timeout: 3000 });
  const before = vend('GetRelayStatus').length;
  await sleep(5500);
  check(vend('GetRelayStatus').length === before, 'relay: closing the drawer stops asking');

  // ---- feeds
  await openNav(page, 'feeds');
  check(await until(async () => (await page.$$('#feeds li[data-feed]')).length === 2), 'feeds: CTD sources listed');
  const camA = await text(page, '#feeds li[data-feed="CTD cam A"]');
  check(camA.includes('Receiving') && camA.includes('1920×1080') && camA.includes('TC 10:00:00:00'), 'feeds: state, picture and timecode');
  const camB = await pill(page, '#feeds li[data-feed="CTD cam B"] .pill');
  check(camB.word === 'No signal' && camB.icon && camB.kind === 'pill-error', 'feeds: no signal, colour + icon + word');
  await page.click('#feeds li[data-feed="CTD cam B"] button');
  check(await until(() => vend('ReconnectFeed').some((d) => d.sourceName === 'CTD cam B')), 'feeds: Reconnect one feed');
  fake.plugins['w10-ctd'].setFeedState('CTD cam B', 'CONNECTING');
  check(await until(async () => (await pill(page, '#feeds li[data-feed="CTD cam B"] .pill')).word === 'Connecting', 1500),
    'feeds: follows FeedStateChanged at once');

  // ---- sync groups (with F6 timecode sync state)
  const syncAll = '[data-sync-all="stage"]';
  check(await until(async () => (await text(page, syncAll)) === 'Sync all (1)'), 'sync: Sync all shows the waiting delays');
  const camBRow = await text(page, '#sync li[data-member="CTD cam B"]');
  check(camBRow.includes('Lost timecode') && camBRow.includes('The feed is offline.'), 'sync: lost timecode, with the reason in plain words');
  check((await text(page, '#sync li[data-member="Mic"]')).includes('→ 140 ms waiting'), 'sync: a waiting delay is shown');
  await page.click('#sync li[data-member="Mic"] [data-nudge="1"]');
  check(await until(() => fake.state.sync.nudgeMs === 33), 'sync: nudge one frame later');
  check(await until(async () => (await text(page, '#sync li[data-member="Mic"] .ctd-nudge-value')) === '+33 ms'), 'sync: nudge value shown');
  await page.click('#sync li[data-member="Mic"] [data-nudge="-1"]');
  check(await until(() => fake.state.sync.nudgeMs === 0), 'sync: nudge one frame earlier');
  await page.click(syncAll);
  check(await until(() => vend('SyncGroupNow').some((d) => d.group === 'stage')), 'sync: Sync all');
  check(await until(async () => (await text(page, syncAll)) === 'In sync' && (await page.isDisabled(syncAll))), 'sync: nothing waiting after Sync all');
  small = await targets(page);
  check(small.length === 0, `feeds: 44 px targets${small.length ? `: ${JSON.stringify(small.slice(0, 4))}` : ''}`);
  low = await contrastFailures(page);
  contrastCheck(low, 'feeds: WCAG AA contrast');
  await page.screenshot({ path: join(testDir, 'out-w10-feeds.png') }).catch(() => {});

  // ---- vertical
  await openNav(page, 'vertical');
  check(await until(async () => ((await page.getAttribute('#vertical-img', 'src')) || '').startsWith('data:image')), 'vertical: picture');
  check(await page.isHidden('#vertical-waiting') && await page.isVisible('#vertical-img'), 'vertical: "No picture yet" gives way to the picture');
  check(asked('GetSourceScreenshot').some((c) => c.requestData.sourceUuid === 'vuuid-0'), 'vertical: picture by UUID, not name');
  check((await text(page, '#vertical-name')) === 'Vertical Cam', 'vertical: shows the vertical program scene');
  check((await text(page, '#vertical-help')).includes('follows the landscape scene'), 'vertical: one line of help says it follows landscape');
  check((await page.$$('#drawer-vertical select, #drawer-vertical [data-scene]')).length === 0, 'vertical: nothing to switch');
  check(await until(async () => (await page.getAttribute('#vertical-state', 'data-state')) === 'stopped'), 'vertical: off air');
  fake.plugins['w10-ctd'].setVerticalStream('live');
  check(await until(async () => (await pill(page, '#vertical-state')).word === 'On air', 1500), 'vertical: on air from OutputStateChanged');
  check((await pill(page, '#vertical-state')).kind === 'pill-live', 'vertical: On air uses the shared LIVE pill (not success green)');
  check((await page.$('#vertical-encoder')) === null, 'vertical: no Encoder settings button until the properties form exists (never a broken control)');
  check(!fake.calls.some((c) => /switch|SetCurrentProgramScene/i.test(c.requestData.requestType || '') && c.requestData.requestData?.canvas === 'vertical'), 'vertical: no vertical switching');
  await page.screenshot({ path: join(testDir, 'out-w10-vertical.png') }).catch(() => {});
  fake.state.vertical = false;
  fake.vendorEvent('ProgramSceneChanged', { canvas: 'vertical', scene: '', sceneUuid: '' });
  check(await until(() => page.isVisible('#vertical-none'), 2000), 'vertical: no vertical canvas, said plainly');
  fake.state.vertical = true;

  check(!consoleText.some((t) => t.includes(FAKE_CODE)), 'the pairing code never reaches the console');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();

  // ---- phone, mid-pairing (code masked in the screenshot)
  fake.state.relay = { ...fake.state.relay, link: 'disconnected', server: 'relay.example.invalid', pairingPending: false };
  const phone = await open(browser, base, { phone: true });
  await openNav(phone.page, 'relay');
  await until(async () => (await phone.page.getAttribute('#relay-link', 'data-link')) === 'disconnected');
  await phone.page.click('#relay-pair');
  check(await until(async () => (await text(phone.page, '#relay-code')) === FAKE_CODE), 'phone: pairing in the full-screen drawer');
  await sleep(300);
  const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `phone: no sideways scrolling (${overflow}px)`);
  small = await targets(phone.page);
  check(small.length === 0, `phone: 44 px targets in CTD Relay${small.length ? `: ${JSON.stringify(small.slice(0, 4))}` : ''}`);
  await phone.page.screenshot({ path: join(testDir, 'out-w10-phone.png'), mask: [phone.page.locator('[data-private]')] }).catch(() => {});
  await openNav(phone.page, 'feeds');
  await until(async () => (await phone.page.$$('#feeds li[data-feed]')).length === 2);
  small = await targets(phone.page);
  check(small.length === 0, `phone: 44 px targets in Feeds${small.length ? `: ${JSON.stringify(small.slice(0, 4))}` : ''}`);
  const overflow2 = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow2 <= 0, `phone: Feeds fits (${overflow2}px)`);
  check(phone.errors.length === 0, `phone: no page errors${phone.errors.length ? `: ${phone.errors.join('; ')}` : ''}`);
  await phone.page.close();

  fake.close();
  server.close();
}

// Relay Pro Max: config.json says supervised; the server answers obs-websocket's challenge, so the page sees none
async function supervised(browser) {
  const fake = createFakeObs({ auth: false });
  fake.plugins['w10-ctd'].linkSupervised();
  fake.state.streaming = true;
  fake.state.verticalStream = 'live';
  const server = await serve(fake, { supervised: true });
  const base = `http://127.0.0.1:${server.address().port}/`;
  const vend = (type) => fake.calls.filter((c) => c.requestData.requestType === type).map((c) => c.requestData.requestData || {});
  const { page, errors } = await open(browser, base, { password: null });

  await openNav(page, 'relay');
  check(await until(async () => (await pill(page, '#relay-link')).word === "Linked to this server's Relay"), "supervised: Linked to this server's Relay");
  check((await page.$('#relay-server')) === null && (await page.$('#relay-pair')) === null, 'supervised: no address, no Pair');
  check((await page.$('#relay-disconnect')) === null && (await page.$('#relay-repair')) === null, 'supervised: no Unpair or Re-pair');
  check((await page.$('#relay-profile')) === null, 'supervised: no profile picker (Relay Pro sets it)');
  check(await until(async () => (await text(page, '#relay-profile-name')) === 'Sunday service · live'), 'supervised: the profile name, read-only');
  check(['StartRelayPairing', 'SetRelayServer', 'DisconnectRelay', 'SetRelayProfile'].every((t) => vend(t).length === 0),
    'supervised: never asks a changing CTD Relay request');

  check(await until(() => page.isVisible('#relay-open-outputs')), 'supervised: the Relay drawer links to Outputs to Relay');
  check((await page.$('#relay-outputs')) === null, 'supervised: no duplicate card in the Relay drawer');
  check(await page.isVisible('#rail [data-nav="outputs-relay"]'), 'supervised: Outputs to Relay has its own rail entry (panel.when)');
  await page.click('#relay-open-outputs');
  await page.waitForSelector('#drawer-outputs-relay', { timeout: 3000 });
  check(await until(() => page.isVisible('#outrelay-head')), "supervised: Outputs to Relay says they go to this server's Relay");
  const land = '#relay-outputs [data-out="landscape"]';
  const vert = '#relay-outputs [data-out="vertical"]';
  check(await until(async () => (await pill(page, `${land} .pill`)).word === 'Sending'), 'supervised: landscape sending to Relay');
  check(await until(async () => /\d(\.\d)? [kM]b\/s/.test(await text(page, `${land} [data-stat="bitrate"]`)), 4000), 'supervised: landscape bitrate');
  check((await text(page, `${land} [data-stat="dropped"]`)) === '3 (0.2%)', 'supervised: landscape dropped frames');
  check(await until(async () => (await pill(page, `${vert} .pill`)).word === 'Sending'), 'supervised: vertical sending to Relay');
  check(await until(async () => /b\/s/.test(await text(page, `${vert} [data-stat="bitrate"]`)), 4000), 'supervised: vertical bitrate');
  check((await text(page, `${vert} [data-stat="dropped"]`)) === '30 (2.0%)', 'supervised: vertical dropped frames');
  check(await page.$eval(`${vert} [data-stat="dropped"]`, (el) => el.classList.contains('ctd-warn-text')), 'supervised: over 1% dropped is flagged');
  check(vend('GetRelaySendStatus').length === 0 && vend('SendStreamToRelay').length === 0, 'supervised: reads output status only (no stub, never re-points the outputs)');
  await page.screenshot({ path: join(testDir, 'out-w10-supervised.png') }).catch(() => {});
  fake.plugins['w10-ctd'].setVerticalStream('stopped');
  check(await until(async () => (await pill(page, `${vert} .pill`)).word === 'Off air', 2000), 'supervised: vertical off air');

  // the plugin's GetSupervisedState (W0, js/core/supervised-state.js): when it answers, its state wins; bitrate and
  // dropped frames still come from the outputs. Fake values only.
  const detail = (sel) => page.$eval(`${sel} .ctd-out-detail`, (el) => (el.hidden ? '' : el.textContent)).catch(() => '');
  fake.state.supervisedOutputs = {
    landscape: { state: 'live', reason: '', paused_by_user: false, set: true },
    vertical: { state: 'stopped', reason: '', paused_by_user: true, set: true },
  };
  check(await until(async () => { const p = await pill(page, `${land} .pill`); return p.word === 'Sending' && p.kind === 'pill-live' && p.icon; }, 3000),
    'supervised state: landscape "Sending" (magenta, icon + word)');
  check(/\d(\.\d)? [kM]b\/s/.test(await text(page, `${land} [data-stat="bitrate"]`)), 'supervised state: bitrate still shown');
  check(await until(async () => (await pill(page, `${vert} .pill`)).word === 'Stopped' && (await detail(vert)).includes('Stopped by a person'), 3000),
    'supervised state: vertical stopped by a person, and says it stays off');
  fake.state.supervisedOutputs = {
    landscape: { state: 'error', reason: 'Relay refused the stream', paused_by_user: false, set: true },
    vertical: { state: 'unset', reason: '', paused_by_user: false, set: false },
  };
  check(await until(async () => { const p = await pill(page, `${land} .pill`); return p.word === 'Error' && p.kind === 'pill-error'; }, 3000)
    && (await detail(land)) === 'Relay refused the stream', 'supervised state: an error shows its reason');
  check(await until(async () => (await pill(page, `${vert} .pill`)).word === 'Not set up' && (await detail(vert)).length > 0, 3000),
    'supervised state: vertical not set up, with a plain-language line');
  fake.state.supervisedOutputs = undefined;
  check(await until(async () => (await pill(page, `${land} .pill`)).word === 'Sending' && (await detail(land)) === '', 4000),
    'supervised state: an older plugin (no answer) falls back to the outputs, same words');
  const small = await targets(page);
  check(small.length === 0, `supervised: 44 px targets${small.length ? `: ${JSON.stringify(small.slice(0, 4))}` : ''}`);
  const low = await contrastFailures(page);
  contrastCheck(low, 'supervised: WCAG AA contrast');
  check(errors.length === 0, `supervised: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();
  fake.close();
  server.close();
}

// the plugin says managed: true where config.json didn't say supervised: still no pairing
async function managedOnly(browser) {
  const fake = createFakeObs({ password: PASSWORD });
  fake.plugins['w10-ctd'].linkSupervised();
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const { page, errors } = await open(browser, base);
  await openNav(page, 'relay');
  check(await until(async () => (await pill(page, '#relay-link')).word === "Linked to this server's Relay"), "managed: Linked to this server's Relay");
  check((await page.$('#relay-pair')) === null && (await page.$('#relay-disconnect')) === null, 'managed: no pairing controls');
  check(await until(async () => (await text(page, '#relay-profile-name')) === 'Sunday service · live'), 'managed: profile read-only');
  check(await until(() => page.isVisible('#relay-outputs #outrelay-head')), 'managed only: the Outputs to Relay card sits in the Relay drawer');
  check(errors.length === 0, `managed: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();
  fake.close();
  server.close();
}

let browser;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
}
try {
  await standalone(browser);
  await supervised(browser);
  await managedOnly(browser);
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack || err}`);
} finally {
  await browser.close();
}
console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
