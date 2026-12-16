// CTD OBS Web: Audio Mixer, Advanced Audio Properties and Audio settings (lane W3).
//   node test/audio.mjs            against test/fake-obs.mjs, in a small harness page (no sign-in UI needed)
//   node test/audio.mjs --shots DIR   also writes phone and desktop screenshots into DIR
// Exits non-zero if any check fails.

import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const args = process.argv.slice(2);
const shotsDir = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const PASS = 'test-pass';

let failures = 0;
function check(cond, what) {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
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
    await sleep(50);
  }
  return false;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>W3 harness</title>
<style>body{margin:0;padding:12px;background:#07080d;color:#e8ecf5}#root{max-width:1100px}</style></head>
<body><main id="root"></main>
<script type="module">
import { ObsWs } from '/js/obsws.js';
import * as mixer from '/js/panels/mixer.js';
import * as adv from '/js/panels/advanced-audio.js';
const obs = new ObsWs((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
await obs.connect('${PASS}');
const ctx = { obs, store: {}, ui: { openPanel: (id, args) => (window.__opened = [id, args]) }, t: (s) => s };
const root = document.getElementById('root');
window.__obs = obs;
window.__mount = (which) => {
  const p = { mixer: mixer.panel, advanced: adv.panel, settings: adv.audioSettings }[which];
  mixer.panel.unmount(); adv.panel.unmount(); adv.audioSettings.unmount();
  p.mount(root, ctx);
};
window.__noOpenPanel = () => { delete ctx.ui.openPanel; };
window.__ready = true;
</script></body></html>`;

function serve(fake) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__harness.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(HARNESS);
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(webRoot, path);
    if (!file.startsWith(webRoot) || file.startsWith(join(webRoot, 'test'))) return res.writeHead(404).end();
    try {
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function open(browser, fake, server, { viewport = { width: 1280, height: 900 }, which = 'mixer', ctxOpts = {} } = {}) {
  const context = await browser.newContext({ viewport, ...ctxOpts });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/__harness.html`);
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate((w) => window.__mount(w), which);
  page.errors = errors;
  return page;
}
const asked = (fake, type) => fake.calls.filter((c) => c.requestType === type);
const strip = (name) => `.mx-strip[data-input="${name}"]`;

async function mixerTests(browser) {
  const fake = createFakeObs({ password: PASS });
  const server = await serve(fake);
  let page = await open(browser, fake, server);

  // ---- what is listed
  check(await until(async () => (await page.$$('.mx-strip')).length === 2), 'mixer lists only inputs with audio');
  const names = await page.$$eval('.mx-name', (els) => els.map((e) => e.textContent));
  check(names.join() === 'Mic,CTD cam A', `strips in OBS order (${names})`);
  const fader = page.locator(`${strip('Mic')} .mx-fader`);
  check((await fader.getAttribute('aria-valuenow')) === '-6' && (await fader.getAttribute('role')) === 'slider', 'fader is a slider at -6 dB');
  check((await page.textContent(`${strip('Mic')} .mx-db`)) === '-6.0 dB', 'dB readout');
  check((await fader.getAttribute('aria-label')) === 'Mic volume', 'fader has an accessible name');

  // ---- meters: one canvas per strip, coloured pixels when OBS sends levels
  const lit = (name) => page.$eval(`${strip(name)} .mx-meter`, (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let on = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) on++;
    return on;
  });
  const before = await lit('Mic');
  fake.metersAll({ magnitude: 0.1, peak: 0.2 });
  check(await until(async () => (await lit('Mic')) > before), 'meter paints when InputVolumeMeters arrive');
  check(await page.$eval(`${strip('Mic')} .mx-clip`, (e) => e.hidden), 'no clip indicator below 0 dBFS');
  fake.metersAll({ magnitude: 0.9, peak: 1 });
  check(await until(() => page.isVisible(`${strip('Mic')} .mx-clip`)), 'clip indicator appears at 0 dBFS');
  check((await page.textContent(`${strip('Mic')} .mx-clip`)) === 'CLIP', 'the clip indicator says CLIP in words');
  fake.metersAll({ magnitude: 0.001, peak: 0.001 });
  check(await page.isVisible(`${strip('Mic')} .mx-clip`), 'clip stays latched after the signal drops');
  await page.click(`${strip('Mic')} .mx-clip`);
  check(await until(async () => !(await page.isVisible(`${strip('Mic')} .mx-clip`))), 'clicking CLIP clears it');

  // ---- fader by keyboard: OBS is told, the value follows
  await fader.focus();
  await page.keyboard.press('ArrowUp');
  check(await until(() => fake.state.inputs[0].volumeDb === -5), 'ArrowUp raises 1 dB');
  await page.keyboard.press('Shift+ArrowDown');
  check(await until(() => Math.abs(fake.state.inputs[0].volumeDb - -5.1) < 0.001), 'Shift+ArrowDown lowers 0.1 dB');
  await page.keyboard.press('End');
  check(await until(() => fake.state.inputs[0].volumeDb === 0), 'End goes to 0 dB');
  await page.keyboard.press('Home');
  check(await until(() => fake.state.inputs[0].volumeDb === -100), 'Home goes to -inf');
  check((await page.textContent(`${strip('Mic')} .mx-db`)) === '-inf dB', '-inf shown as -inf dB');
  await page.keyboard.press('ArrowUp');
  check(await until(() => fake.state.inputs[0].volumeDb > -100), 'ArrowUp comes back up from -inf');
  await page.keyboard.press('PageUp');

  // ---- fader by pointer
  fake.state.inputs[0].volumeDb = -20;
  const box = await fader.boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.move(box.x + 8 + 0.9 * (box.width - 16), box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  check(await until(() => Math.abs(fake.state.inputs[0].volumeDb) < 0.01), 'dragging to the 0 dB mark snaps to 0 dB');

  // ---- a value typed after a double click
  const volBefore = fake.state.inputs[0].volumeDb;
  await fader.dblclick();
  check(await page.isVisible('.mx-db-edit'), 'double-click opens a number field');
  check(fake.state.inputs[0].volumeDb === volBefore, 'and the double-click itself does not move the level');
  await page.fill('.mx-db-edit', '-12.5');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -12.5), 'typed -12.5 reaches OBS');
  check((await page.textContent(`${strip('Mic')} .mx-db`)) === '-12.5 dB', 'readout follows the typed value');
  await sleep(150);
  const callsBefore = asked(fake, 'SetInputVolume').length;
  await fader.dblclick();
  await page.fill('.mx-db-edit', 'loud');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent('.mx-status')).includes('Not a level')), 'nonsense is refused with a message');
  check(asked(fake, 'SetInputVolume').length === callsBefore, 'and nothing is sent to OBS');
  await fader.dblclick();
  await page.fill('.mx-db-edit', '-inf');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -100), 'typing -inf works');
  await page.keyboard.press('Escape').catch(() => {});
  fake.state.inputs[0].volumeDb = -6;
  fake.emit('InputVolumeChanged', { inputName: 'Mic', inputVolumeDb: -6 });
  check(await until(async () => (await fader.getAttribute('aria-valuenow')) === '-6'), 'a change made elsewhere moves the fader');

  // ---- mute
  await page.click(`${strip('Mic')} .mx-mute`);
  check(await until(() => fake.state.inputs[0].muted === true), 'mute reaches OBS');
  check(await until(async () => (await page.getAttribute(`${strip('Mic')} .mx-mute`, 'aria-pressed')) === 'true'), 'mute button is pressed');
  fake.emit('InputMuteStateChanged', { inputName: 'Mic', inputMuted: false });
  check(await until(async () => (await page.getAttribute(`${strip('Mic')} .mx-mute`, 'aria-pressed')) === 'false'), 'unmute from elsewhere shows');

  // ---- gear menu
  await page.click(`${strip('Mic')} .mx-gear`);
  const items = await page.$$eval('.mx-menu-item', (els) => els.map((e) => e.textContent));
  check(items.join('|') === 'Properties|Filters|Rename|Hide|Advanced Audio Properties', `menu has OBS's items (${items.join('|')})`);
  await page.click('.mx-menu-item:text("Filters")');
  check(await page.evaluate(() => window.__opened?.[0] === 'filters' && window.__opened[1].inputName === 'Mic'), 'Filters opens the Filters panel for that input');
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$$('.mx-menu')).length === 0), 'Escape closes the menu');

  // ---- rename
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.mx-menu-item:text("Rename")');
  check(await page.isVisible('dialog[open] .mx-input'), 'Rename asks for a name');
  await page.fill('dialog[open] .mx-input', 'Host mic <b>x</b>');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].inputName === 'Host mic <b>x</b>'), 'rename reaches OBS');
  check(await until(async () => (await page.$$(strip('Host mic <b>x</b>'))).length === 1), 'strip renamed in place');
  check(await page.$$eval('.mx-name b', (e) => e.length) === 0, 'names are text, never HTML');
  await page.click(`${strip('Host mic <b>x</b>')} .mx-gear`);
  await page.click('.mx-menu-item:text("Rename")');
  await page.fill('dialog[open] .mx-input', 'CTD cam A');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent('.mx-status')).includes('already exists')), 'a taken name shows OBS\'s error');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('mixer'));
  fake.state.inputs[0].inputName = 'Mic';
  await page.evaluate(() => window.__mount('mixer'));

  // ---- hide, hidden, show all
  await until(async () => (await page.$$('.mx-strip')).length === 2);
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.mx-menu-item:text("Hide")');
  check(await until(() => page.isHidden(strip('Mic'))), 'Hide takes the strip out of the mixer');
  check((await page.textContent('.mx-bar .mx-btn:nth-of-type(1)')).includes('Hidden (1)'), 'a Hidden (1) button appears');
  await page.click('button:text-matches("Hidden \\\\(1\\\\)")');
  check(await page.isVisible(strip('Mic')), 'Hidden shows it again, dimmed');
  check(await page.$eval(strip('Mic'), (e) => e.classList.contains('is-hidden-input')), 'hidden strips are marked');
  await page.click('button:text("Show all")');
  check(await until(async () => (await page.$$('.mx-strip.is-hidden-input')).length === 0), 'Show all unhides everything');
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.mx-menu-item:text("Hide")');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('mixer'));
  check(await until(async () => (await page.$$('.mx-strip')).length === 2) && (await page.isHidden(strip('Mic'))), 'hidden inputs stay hidden after a reload');
  await page.click('button:text("Show all")');

  // ---- layout toggle
  check((await page.getAttribute('.mx', 'data-layout')) === 'horizontal', 'horizontal layout by default');
  await page.click('.mx-seg[data-layout="vertical"]');
  check((await page.getAttribute('.mx', 'data-layout')) === 'vertical', 'vertical layout on request');
  check((await page.getAttribute(`${strip('Mic')} .mx-fader`, 'aria-orientation')) === 'vertical', 'faders turn vertical');
  const vb = await page.locator(`${strip('Mic')} .mx-fader`).boundingBox();
  check(vb.height > vb.width * 2, 'vertical faders are tall');
  await page.locator(`${strip('Mic')} .mx-fader`).focus();
  await page.keyboard.press('ArrowUp');
  check(await until(() => fake.state.inputs[0].volumeDb === -5), 'vertical fader works by keyboard');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('mixer'));
  check((await page.getAttribute('.mx', 'data-layout')) === 'vertical', 'layout choice is remembered');
  await page.click('.mx-seg[data-layout="horizontal"]');

  // ---- no Filters/Properties without somewhere to open them
  await page.evaluate(() => window.__noOpenPanel());
  await page.evaluate(() => window.__mount('mixer'));
  await until(async () => (await page.$$('.mx-strip')).length === 2);
  await page.click(`${strip('Mic')} .mx-gear`);
  const bare = await page.$$eval('.mx-menu-item', (els) => els.map((e) => e.textContent));
  check(!bare.includes('Filters') && !bare.includes('Properties'), 'no dead Filters/Properties items when the shell cannot open them');
  await page.keyboard.press('Escape');

  // ---- Advanced Audio Properties from the menu
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.mx-menu-item:text("Advanced Audio Properties")');
  check(await until(() => page.isVisible('dialog[open] .aa-table')), 'Advanced Audio Properties opens as a dialog');
  check(await until(async () => (await page.$$('dialog[open] .aa-table tbody tr')).length === 2), 'one row per audio input');
  await page.click('dialog[open] button:text("Close")');
  check(await until(async () => (await page.$$('dialog')).length === 0), 'and closes');

  check(page.errors.length === 0, `no page errors (${page.errors.join(' / ')})`);
  await page.context().close();
  server.close();
  fake.close();
}

async function advancedTests(browser) {
  const fake = createFakeObs({ password: PASS });
  const server = await serve(fake);
  const page = await open(browser, fake, server, { which: 'advanced' });
  const row = (name) => `.aa-table tr[data-input="${name}"]`;
  check(await until(async () => (await page.$$('.aa-table tbody tr')).length === 2), 'a row per audio input (no row for the image)');
  check((await page.inputValue(`${row('Mic')} input[aria-label^="Volume in dB"]`)) === '-6.0', 'volume in dB');
  check((await page.inputValue(`${row('Mic')} input[aria-label^="Volume in percent"]`)) === '50.1', 'volume in %');

  await page.fill(`${row('Mic')} input[aria-label^="Volume in dB"]`, '-20');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -20), 'typing dB reaches OBS');
  check(await until(async () => (await page.inputValue(`${row('Mic')} input[aria-label^="Volume in percent"]`)) === '10'), '% follows dB');
  await page.fill(`${row('Mic')} input[aria-label^="Volume in percent"]`, '100');
  await page.keyboard.press('Enter');
  check(await until(() => Math.abs(fake.state.inputs[0].volumeDb) < 0.001), 'typing 100% sets 0 dB');
  await page.fill(`${row('Mic')} input[aria-label^="Volume in percent"]`, '0');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -100), '0% sets -inf');
  check((await page.inputValue(`${row('Mic')} input[aria-label^="Volume in dB"]`)) === '-inf', '-inf shown');
  fake.emit('InputVolumeChanged', { inputName: 'Mic', inputVolumeDb: -3 });
  check(await until(async () => (await page.inputValue(`${row('Mic')} input[aria-label^="Volume in dB"]`)) === '-3.0'), 'volume changes made elsewhere show');

  // mono (the CTD plugin's request)
  check(await page.isVisible(`${row('Mic')} .aa-check`), 'Mono column shown when the plugin supports it');
  await page.check(`${row('Mic')} .aa-check`);
  check(await until(() => fake.state.inputs[0].mono === true), 'Mono sent');

  // balance
  await page.fill(`${row('Mic')} input[type=range]`, '0.25');
  check(await until(() => fake.state.inputs[0].balance === 0.25), 'balance sent');
  check((await page.textContent(`${row('Mic')} .aa-bal-text`)) === 'L 75% · R 25%', 'balance shown as L/R percentages');
  await page.dblclick(`${row('Mic')} input[type=range]`);
  check(await until(() => fake.state.inputs[0].balance === 0.5), 'double-click centres the balance');

  // sync offset
  await page.fill(`${row('Mic')} input[aria-label^="Sync offset"]`, '250');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].syncOffset === 250), 'sync offset sent in ms');
  await page.fill(`${row('Mic')} input[aria-label^="Sync offset"]`, '99999');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent('.mx-status')).includes('-950 to 20000')), 'out of range sync offset is refused');
  check(fake.state.inputs[0].syncOffset === 250 && (await page.inputValue(`${row('Mic')} input[aria-label^="Sync offset"]`)) === '250', 'and the old value stays');

  // tracks
  check((await page.$$(`${row('Mic')} .aa-chip-in`)).length === 6, 'six audio tracks');
  check(await page.isChecked(`${row('Mic')} input[aria-label^="Track 1"]`), 'track 1 is on');
  await page.check(`${row('Mic')} input[aria-label^="Track 3"]`, { force: true });
  check(await until(() => fake.state.inputs[0].tracks['3'] === true), 'track 3 sent');
  await page.uncheck(`${row('Mic')} input[aria-label^="Track 1"]`, { force: true });
  check(await until(() => fake.state.inputs[0].tracks['1'] === false), 'track 1 off sent');
  fake.emit('InputAudioTracksChanged', { inputName: 'Mic', inputAudioTracks: { 1: true, 2: true } });
  check(await until(() => page.isChecked(`${row('Mic')} input[aria-label^="Track 2"]`, { force: true })), 'tracks changed elsewhere show');

  // monitoring: read-only
  fake.state.inputs[0].monitor = 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT';
  fake.emit('InputAudioMonitorTypeChanged', { inputName: 'Mic', monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' });
  check(await until(async () => (await page.textContent(`${row('Mic')} .aa-mon`)) === 'Monitor and Output'), 'monitoring type shown');
  check((await page.$$(`${row('Mic')} .aa-c-mon :is(input, select, button)`)).length === 0, 'monitoring has no control');
  check((await page.textContent('.aa-note')).includes('no speakers'), 'the "no speakers on a server" note');
  check(asked(fake, 'SetInputAudioMonitorType').length === 0, 'monitoring is never written');

  // a request OBS refuses puts the control back
  fake.state.monoSupported = true;
  await page.evaluate(() => (window.__obs.call = ((orig) => (t, d) => (t === 'SetInputAudioTracks' ? Promise.reject(new Error('refused')) : orig.call(window.__obs, t, d)))(window.__obs.call)));
  await page.check(`${row('Mic')} input[aria-label^="Track 5"]`, { force: true }).catch(() => {});
  check(await until(async () => !(await page.isChecked(`${row('Mic')} input[aria-label^="Track 5"]`, { force: true }))), 'a refused change is undone on screen');
  check(await until(async () => (await page.textContent('.mx-status')).includes('refused')), 'and says why');

  // rename + new input
  fake.emit('InputNameChanged', { oldInputName: 'Mic', inputName: 'Host' });
  fake.state.inputs[0].inputName = 'Host';
  check(await until(async () => (await page.$$(row('Host'))).length === 1), 'a renamed input keeps its row');
  fake.addAudioInputs(1);
  check(await until(async () => (await page.$$('.aa-table tbody tr')).length === 3), 'a new input gets a row');
  check(page.errors.length === 0, `no page errors (${page.errors.join(' / ')})`);
  await page.context().close();

  // without the plugin's mono request the column is gone
  fake.state.monoSupported = false;
  const page2 = await open(browser, fake, server, { which: 'advanced' });
  check(await until(async () => (await page2.$$('.aa-table tbody tr')).length === 3), 'rows load without mono');
  check(await page2.isHidden('.aa-table th.aa-c-mono'), 'no Mono column when the plugin cannot do it');
  await page2.context().close();
  server.close();
  fake.close();
}

async function settingsTests(browser) {
  const fake = createFakeObs({ password: PASS });
  const server = await serve(fake);
  const page = await open(browser, fake, server, { which: 'settings' });
  check(await until(() => page.isVisible('select[aria-label="Sample rate"]')), 'Audio settings shows the sample rate');
  check((await page.inputValue('select[aria-label="Sample rate"]')) === '48000', 'sample rate is 48 kHz');
  check((await page.inputValue('select[aria-label="Channels"]')) === 'Stereo', 'channels is Stereo');
  await page.selectOption('select[aria-label="Channels"]', '5.1');
  check(await until(() => fake.state.profile.Audio.ChannelSetup === '5.1'), 'channels saved to the profile');
  await page.selectOption('select[aria-label="Sample rate"]', '44100');
  check(await until(() => fake.state.profile.Audio.SampleRate === '44100'), 'sample rate saved');
  check((await page.textContent('.as')).includes('next time CTD OBS starts'), 'says when it takes effect');
  const dev = await page.textContent('.as-devices');
  check(dev.includes('Not on a server') && dev.includes('Desktop Audio') && dev.includes('Mic/Auxiliary'), 'global audio devices: "Not on a server"');
  check((await page.$$('.as-devices :is(select, input, button)')).length === 0, 'and no control for them');
  await page.selectOption('select[aria-label="Meter decay rate"]', 'slow');
  check(await page.evaluate(() => localStorage.getItem('ctd.audio.decay') === '"slow"'), 'meter decay stored in this browser');
  check(page.errors.length === 0, `no page errors (${page.errors.join(' / ')})`);
  await page.context().close();
  server.close();
  fake.close();
}

async function loadTests(browser) {
  // 16 inputs under a 50 Hz meter feed: one rAF loop, no layout reads, no long frames
  const fake = createFakeObs({ password: PASS });
  const server = await serve(fake);
  const page = await open(browser, fake, server);
  fake.addAudioInputs(14);
  check(await until(async () => (await page.$$('.mx-strip')).length === 16), '16 audio inputs in the mixer');
  await page.evaluate(() => {
    window.__rects = 0;
    const orig = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (...a) {
      window.__rects++;
      return orig.apply(this, a);
    };
    window.__raf = 0;
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      window.__raf++;
      return raf.call(window, cb);
    };
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    window.__raf = 0;
    const measure = window.requestAnimationFrame;
    measure(tick);
    window.__measureRaf = 1;
  });
  const t0 = Date.now();
  const timer = setInterval(() => fake.metersAll({ magnitude: Math.random() * 0.5, peak: Math.random() * 0.9 }), 20);
  await sleep(2500);
  clearInterval(timer);
  const secs = (Date.now() - t0) / 1000;
  const m = await page.evaluate(() => ({ rects: window.__rects, raf: window.__raf, frames: window.__frames }));
  const frames = m.frames.length;
  // the measuring loop asks for one rAF per frame itself; the mixer may add at most one more
  check(m.rects === 0, `no layout reads while meters run (${m.rects})`);
  check(m.raf <= frames * 2 + 5, `one requestAnimationFrame loop for 16 meters (${m.raf} calls over ${frames} frames)`);
  const worst = Math.max(...m.frames.slice(2));
  check(worst < 250, `no long frames with 16 inputs at 50 Hz (worst ${worst.toFixed(0)} ms, ${(frames / secs).toFixed(0)} fps)`);
  await sleep(4800); // let the meters fall to silence: the loop must stop by itself
  const idle = await page.evaluate(async () => {
    window.__raf = 0;
    await new Promise((r) => setTimeout(r, 700));
    return window.__raf;
  });
  const idleFrames = await page.evaluate(() => window.__frames.length);
  check(idle <= 60 + 5, `the mixer's loop stops when the meters are silent (rAF calls in 0.7 s: ${idle}, all from the test's own loop)`);
  void idleFrames;
  check(page.errors.length === 0, `no page errors (${page.errors.join(' / ')})`);
  await page.context().close();
  server.close();
  fake.close();
}

async function layoutTests(browser) {
  const fake = createFakeObs({ password: PASS });
  fake.addAudioInputs(6);
  const server = await serve(fake);
  for (const [label, viewport, extra] of [
    ['phone', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
    ['desktop', { width: 1400, height: 900 }, {}],
  ]) {
    const page = await open(browser, fake, server, { viewport, ctxOpts: extra });
    await until(async () => (await page.$$('.mx-strip')).length === 8);
    fake.metersAll({ magnitude: 0.15, peak: 0.3 });
    await sleep(300);
    for (const mode of ['horizontal', 'vertical']) {
      await page.click(`.mx-seg[data-layout="${mode}"]`);
      await sleep(250);
      check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label} ${mode}: the page does not scroll sideways`);
      const small = await page.evaluate(() => {
        const bad = [];
        for (const e of document.querySelectorAll('.mx-gear, .mx-mute, .mx-db, .mx-seg, .mx-btn, .mx-fader')) {
          const r = e.getBoundingClientRect();
          if (r.width && (r.height < 43.5 || r.width < 43.5)) bad.push(`${e.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
        return bad;
      });
      check(small.length === 0, `${label} ${mode}: every control is at least 44 px (${small.slice(0, 3).join(', ')})`);
      if (shotsDir) {
        await mkdir(shotsDir, { recursive: true });
        await page.screenshot({ path: join(shotsDir, `mixer-${label}-${mode}.png`) });
      }
    }
    await page.click('.mx-seg[data-layout="horizontal"]');
    await page.click('.mx-btn:text("Advanced Audio Properties")');
    await until(() => page.isVisible('dialog[open] .aa-table'));
    await sleep(250);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: Advanced Audio Properties fits the screen`);
    const dlgFits = await page.evaluate(() => {
      const r = document.querySelector('dialog[open]').getBoundingClientRect();
      return r.left >= 0 && r.right <= window.innerWidth + 1;
    });
    check(dlgFits, `${label}: the dialog fits the width ${JSON.stringify(await page.evaluate(() => { const r = document.querySelector('dialog[open]').getBoundingClientRect(); return [r.left, r.right, innerWidth, document.documentElement.clientWidth]; }))}`);
    const smallAdv = await page.evaluate(() => {
      const bad = [];
      for (const e of document.querySelectorAll('dialog .aa-in, dialog .aa-chip, dialog .aa-box, dialog .aa-range, dialog .mx-btn')) {
        const r = e.getBoundingClientRect();
        if (r.width && (r.height < 43.5 || r.width < 43.5) && !e.classList.contains('aa-in')) bad.push(`${e.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
        if (r.width && r.height < 43.5) bad.push(`${e.className} h${Math.round(r.height)}`);
      }
      return bad;
    });
    check(smallAdv.length === 0, `${label}: advanced table targets are 44 px (${smallAdv.slice(0, 3).join(', ')})`);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, `advanced-${label}.png`) });
    await page.context().close();
  }

  // focus is visible, reduced motion does not break the page
  const page = await open(browser, fake, server, { ctxOpts: { reducedMotion: 'reduce' } });
  await until(async () => (await page.$$('.mx-strip')).length === 8);
  await page.locator(`${strip('Mic')} .mx-fader`).focus();
  const outline = await page.$eval(`${strip('Mic')} .mx-fader`, (e) => getComputedStyle(e).outlineStyle + ' ' + getComputedStyle(e).outlineWidth);
  check(outline.startsWith('solid') && outline.endsWith('2px'), `the fader shows a focus ring (${outline})`);
  fake.metersAll({ magnitude: 0.3, peak: 0.5 });
  await sleep(200);
  check(page.errors.length === 0, 'reduced motion: no page errors');
  await page.context().close();
  server.close();
  fake.close();
}

const browser = await chromium.launch();
try {
  await mixerTests(browser);
  await advancedTests(browser);
  await settingsTests(browser);
  await loadTests(browser);
  await layoutTests(browser);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
