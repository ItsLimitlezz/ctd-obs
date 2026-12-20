// Lane W3: the Audio Mixer, Advanced Audio Properties and Audio settings.
// First the mixer inside the real page, then the deep checks (meters, faders, advanced table, settings component, 16-input
// load, phone and desktop layout) in a small harness page against their own fake obs-websocket.
//   node test/run.mjs                      runs this with every other lane's suite
//   WEB_SHOTS=DIR node test/run.mjs        also writes the phone and desktop screenshots into DIR

import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeObs } from '../fake-obs.mjs';

const shotsDir = process.env.WEB_SHOTS || null;
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PASS = 'test-pass';
let check;
let until;
let sleep;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>W3 harness</title>
<link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/components.css"><link rel="stylesheet" href="/css/panels/audio.css">
<style>body{padding:12px}#root{max-width:1100px}</style></head>
<body><main id="root"></main><div id="layers"></div>
<script type="module">
import { createStore } from '/js/core/store.js';
import { createConnection } from '/js/core/connection.js';
import { panelContext } from '/js/shell/context.js';
import * as ui from '/js/ui/index.js';
import { panel as mixer } from '/js/panels/mixer.js';
import { panel as adv, audioSettings } from '/js/panels/advanced-audio.js';
const store = createStore({ connection: 'offline' });
const conn = createConnection(store);
await conn.connect('${PASS}');
const root = document.getElementById('root');
const open = (id) => {
  window.__opened = id;
  if (id === 'advanced-audio') ui.drawer({ title: adv.title, id: 'drawer-' + id, mount: (body) => adv.mount(body, panelContext({ obs: conn.obs, store, open }).ctx) });
};
const { ctx } = panelContext({ obs: conn.obs, store, open });
window.__mount = (which) => {
  mixer.unmount(); adv.unmount(); audioSettings.unmount();
  ({ mixer, advanced: adv, settings: audioSettings }[which]).mount(root, ctx);
};
window.__obs = conn.obs;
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
  page.on('pageerror', (e) => errors.push(e.stack || e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/__harness.html`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 8000 }).catch((e) => { throw new Error(`harness did not start: ${errors.join('; ')}`); });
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
  check((await fader.getAttribute('aria-valuenow')) === '-6' && (await fader.getAttribute('type')) === 'range', 'fader is a native range input at -6 dB');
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
  fake.plugins['w3-audio'].metersAll({ magnitude: 0.1, peak: 0.2 });
  check(await until(async () => (await lit('Mic')) > before), 'meter paints when InputVolumeMeters arrive');
  check(await page.$eval(`${strip('Mic')} .mx-clip`, (e) => e.hidden), 'no clip indicator below 0 dBFS');
  fake.plugins['w3-audio'].metersAll({ magnitude: 0.9, peak: 1 });
  check(await until(() => page.isVisible(`${strip('Mic')} .mx-clip`)), 'clip indicator appears at 0 dBFS');
  check((await page.textContent(`${strip('Mic')} .mx-clip`)) === 'CLIP', 'the clip indicator says CLIP in words');
  fake.plugins['w3-audio'].metersAll({ magnitude: 0.001, peak: 0.001 });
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
  const items = await page.$$eval('.menu-item', (els) => els.map((e) => e.textContent));
  check(items.join('|').replace(/\s+/g, ' ') === 'Properties|Filters|Copy Filters|Paste Filters|Rename|Lock volume|Hide|Advanced Audio Properties', `menu has OBS's items, Properties and the Filters entries from their lanes (${items.join('|')})`);
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$$('.menu')).length === 0), 'Escape closes the menu');

  // ---- rename
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.menu-item:has-text("Rename")');
  check(await page.isVisible('.modal input'), 'Rename asks for a name');
  await page.fill('input.input:visible', 'Host mic <b>x</b>');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].inputName === 'Host mic <b>x</b>'), 'rename reaches OBS');
  check(await until(async () => (await page.$$(strip('Host mic <b>x</b>'))).length === 1), 'strip renamed in place');
  check(await page.$$eval('.mx-name b', (e) => e.length) === 0, 'names are text, never HTML');
  await page.click(`${strip('Host mic <b>x</b>')} .mx-gear`);
  await page.click('.menu-item:has-text("Rename")');
  await page.fill('input.input:visible', 'CTD cam A');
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
  await page.click('.menu-item:has-text("Hide")');
  check(await until(() => page.isHidden(strip('Mic'))), 'Hide takes the strip out of the mixer');
  check((await page.textContent('.mx-bar')).includes('Hidden (1)'), 'a Hidden (1) button appears');
  await page.click('button:text-matches("Hidden \\\\(1\\\\)")');
  check(await page.isVisible(strip('Mic')), 'Hidden shows it again, dimmed');
  check(await page.$eval(strip('Mic'), (e) => e.classList.contains('is-hidden-input')), 'hidden strips are marked');
  await page.click('button:text("Show all")');
  check(await until(async () => (await page.$$('.mx-strip.is-hidden-input')).length === 0), 'Show all unhides everything');
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.menu-item:has-text("Hide")');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('mixer'));
  check(await until(async () => (await page.$$('.mx-strip')).length === 2) && (await page.isHidden(strip('Mic'))), 'hidden inputs stay hidden after a reload');
  await page.click('button:text("Show all")');

  // ---- lock volume
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.menu-item:has-text("Lock volume")');
  check(await page.isDisabled(`${strip('Mic')} .mx-fader`) && await page.isVisible(`${strip('Mic')} .mx-lock`), 'Lock volume: the fader is disabled and a lock shows');
  check(await page.isDisabled(`${strip('Mic')} .mx-db`), 'Lock volume: the typed value is disabled too');
  const locked = asked(fake, 'SetInputVolume').length;
  const wasMuted = fake.state.inputs[0].muted;
  await page.click(`${strip('Mic')} .mx-mute`);
  check(await until(() => fake.state.inputs[0].muted === !wasMuted), 'Lock volume: mute still works');
  await page.click(`${strip('Mic')} .mx-mute`);
  await until(() => fake.state.inputs[0].muted === wasMuted);
  fake.emit('InputVolumeChanged', { inputName: 'Mic', inputVolumeDb: -9 });
  check(await until(async () => (await page.getAttribute(`${strip('Mic')} .mx-fader`, 'aria-valuenow')) === '-9'), 'Lock volume: a change from OBS still shows');
  check(asked(fake, 'SetInputVolume').length === locked, 'Lock volume: nothing is sent while locked');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('mixer'));
  check(await until(() => page.isDisabled(`${strip('Mic')} .mx-fader`)), 'Lock volume is remembered');
  await page.click(`${strip('Mic')} .mx-gear`);
  check((await page.textContent('.menu')).includes('Unlock volume'), 'the menu offers Unlock volume');
  await page.click('.menu-item:has-text("Unlock volume")');
  check(await until(async () => !(await page.isDisabled(`${strip('Mic')} .mx-fader`))), 'Unlock volume frees the fader');

  // ---- hide all, show all
  await page.click('button:text("Hide all")');
  check(await until(async () => (await page.$$('.mx-strip:not([hidden])')).length === 0), 'Hide all hides every strip');
  check((await page.textContent('.mx-empty')).includes('Every audio source is hidden'), 'and says so');
  check(await page.isHidden('button:text("Hide all")'), 'Hide all goes away when all are hidden');
  await page.click('button:text("Show all")');
  check(await until(async () => (await page.$$('.mx-strip:not([hidden])')).length === 2), 'Show all brings them back');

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

  // ---- Advanced Audio Properties from the menu
  await page.click(`${strip('Mic')} .mx-gear`);
  await page.click('.menu-item:has-text("Advanced Audio Properties")');
  check(await until(() => page.isVisible('#drawer-advanced-audio .aa-table')), 'Advanced Audio Properties opens in a drawer');
  check(await until(async () => (await page.$$('#drawer-advanced-audio .aa-table tbody tr')).length === 2), 'one row per audio input');
  await page.click('.drawer-close');
  check(await until(async () => (await page.$$('.drawer')).length === 0), 'and closes');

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
  check(await page.isHidden(`${row('Mic')} input[aria-label^="Volume in percent"]`), 'volume shows in dB first, % is hidden');
  check((await page.getAttribute('.aa-unitbar [data-unit="db"]', 'aria-pressed')) === 'true', 'the dB / % switch says dB');
  await page.click('.aa-unitbar [data-unit="pct"]');
  check(await page.isVisible(`${row('Mic')} input[aria-label^="Volume in percent"]`) && await page.isHidden(`${row('Mic')} input[aria-label^="Volume in dB"]`), 'the % switch swaps the field');
  check((await page.inputValue(`${row('Mic')} input[aria-label^="Volume in percent"]`)) === '50.1', 'volume in %');
  await page.reload();
  await page.waitForFunction(() => window.__ready === true);
  await page.evaluate(() => window.__mount('advanced'));
  check(await until(() => page.isVisible(`${row('Mic')} input[aria-label^="Volume in percent"]`)), 'the unit choice is remembered');
  await page.click('.aa-unitbar [data-unit="db"]');

  await page.fill(`${row('Mic')} input[aria-label^="Volume in dB"]`, '-20');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -20), 'typing dB reaches OBS');
  await page.click('.aa-unitbar [data-unit="pct"]');
  check(await until(async () => (await page.inputValue(`${row('Mic')} input[aria-label^="Volume in percent"]`)) === '10'), '% follows dB');
  await page.fill(`${row('Mic')} input[aria-label^="Volume in percent"]`, '100');
  await page.keyboard.press('Enter');
  check(await until(() => Math.abs(fake.state.inputs[0].volumeDb) < 0.001), 'typing 100% sets 0 dB');
  await page.fill(`${row('Mic')} input[aria-label^="Volume in percent"]`, '0');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].volumeDb === -100), '0% sets -inf');
  await page.click('.aa-unitbar [data-unit="db"]');
  check(await until(async () => (await page.inputValue(`${row('Mic')} input[aria-label^="Volume in dB"]`)) === '-inf'), '-inf shown');
  fake.emit('InputVolumeChanged', { inputName: 'Mic', inputVolumeDb: -3 });
  check(await until(async () => (await page.inputValue(`${row('Mic')} input[aria-label^="Volume in dB"]`)) === '-3.0'), 'volume changes made elsewhere show');

  // mono (the CTD plugin's request)
  check(await page.isVisible(`${row('Mic')} .aa-check`), 'Mono column shown when the plugin supports it');
  await page.check(`${row('Mic')} .aa-check`);
  check(await until(() => fake.state.inputs[0].mono === true), 'Mono sent');

  const tiny = await page.evaluate(() => [...document.querySelectorAll('.aa input')].map((e) => [e, e.getBoundingClientRect()])
    .filter(([e, r]) => r.width && getComputedStyle(e).display !== 'none' && (r.width < 24 || r.height < 24)).map(([e]) => e.getAttribute('aria-label')));
  check(tiny.length === 0, `no control in Advanced Audio is under 24 px (${tiny.slice(0, 3).join(', ')})`);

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
  // click, then wait for OBS and the box: OBS answers each change with InputAudioTracksChanged (every track), and that
  // echo can redraw the boxes in the instant after a click, which made page.check/uncheck's own "did the state change"
  // test fail now and then (CI, #122). What counts is what OBS got and what the box ends up showing.
  const track = (n) => `${row('Mic')} input[aria-label^="Track ${n}"]`;
  await page.click(track(3), { force: true });
  check(await until(async () => fake.state.inputs[0].tracks['3'] === true && await page.isChecked(track(3))), 'track 3 sent');
  await page.click(track(1), { force: true });
  check(await until(async () => fake.state.inputs[0].tracks['1'] === false && !(await page.isChecked(track(1)))), 'track 1 off sent');
  fake.emit('InputAudioTracksChanged', { inputName: 'Mic', inputAudioTracks: { 1: true, 2: true } });
  check(await until(() => page.isChecked(`${row('Mic')} input[aria-label^="Track 2"]`, { force: true })), 'tracks changed elsewhere show');

  // monitoring: read-only
  fake.state.inputs[0].monitor = 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT';
  fake.emit('InputAudioMonitorTypeChanged', { inputName: 'Mic', monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' });
  check(await until(async () => (await page.textContent(`${row('Mic')} .aa-mon`)) === 'Monitor and Output'), 'monitoring type shown');
  check((await page.$$(`${row('Mic')} .aa-c-mon :is(input, select, button)`)).length === 0, 'monitoring has no control');
  check((await page.textContent('.aa-note')).includes('No speakers on a server'), 'the "no speakers on a server" note');
  check(asked(fake, 'SetInputAudioMonitorType').length === 0, 'monitoring is never written');

  // a request OBS refuses puts the control back
  fake.plugins['w3-audio'].failNext('SetInputAudioTracks');
  await page.check(`${row('Mic')} input[aria-label^="Track 5"]`, { force: true }).catch(() => {});
  check(await until(async () => !(await page.isChecked(`${row('Mic')} input[aria-label^="Track 5"]`, { force: true }))), 'a refused change is undone on screen');
  check(await until(async () => (await page.textContent('.mx-status')).includes('refused')), 'and says why');

  // rename + new input
  fake.emit('InputNameChanged', { oldInputName: 'Mic', inputName: 'Host' });
  fake.state.inputs[0].inputName = 'Host';
  check(await until(async () => (await page.$$(row('Host'))).length === 1), 'a renamed input keeps its row');
  fake.plugins['w3-audio'].addAudioInputs(1);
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
  check(await until(() => fake.state.profiles.Untitled['Audio/ChannelSetup'] === '5.1'), 'channels saved to the profile');
  await page.selectOption('select[aria-label="Sample rate"]', '44100');
  check(await until(() => fake.state.profiles.Untitled['Audio/SampleRate'] === '44100'), 'sample rate saved');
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
  fake.plugins['w3-audio'].addAudioInputs(14);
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
  const timer = setInterval(() => fake.plugins['w3-audio'].metersAll({ magnitude: Math.random() * 0.5, peak: Math.random() * 0.9 }), 20);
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
  fake.plugins['w3-audio'].addAudioInputs(6);
  const server = await serve(fake);
  for (const [label, viewport, extra] of [
    ['phone', { width: 390, height: 844 }, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
    ['desktop', { width: 1400, height: 900 }, {}],
  ]) {
    const page = await open(browser, fake, server, { viewport, ctxOpts: extra });
    await until(async () => (await page.$$('.mx-strip')).length === 8);
    fake.plugins['w3-audio'].metersAll({ magnitude: 0.15, peak: 0.3 });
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
    await until(() => page.isVisible('#drawer-advanced-audio .aa-table'));
    await sleep(250);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${label}: Advanced Audio Properties fits the screen`);
    const dlgFits = await page.evaluate(() => {
      const r = document.querySelector('.drawer').getBoundingClientRect();
      return r.left >= 0 && r.right <= window.innerWidth + 1;
    });
    check(dlgFits, `${label}: the dialog fits the width ${JSON.stringify(await page.evaluate(() => { const r = document.querySelector('.drawer').getBoundingClientRect(); return [r.left, r.right, innerWidth, document.documentElement.clientWidth]; }))}`);
    const smallAdv = await page.evaluate(() => {
      const bad = [];
      for (const e of document.querySelectorAll('#drawer-advanced-audio .aa-chip, #drawer-advanced-audio .aa-box, #drawer-advanced-audio .aa-range')) {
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
  const ring = await page.$eval(`${strip('Mic')} .mx-fader`, (e) => getComputedStyle(e, '::-webkit-slider-thumb').boxShadow);
  check(ring !== 'none' && ring.includes('rgb'), `the focused fader shows a focus ring (${ring.slice(0, 40)})`);
  fake.plugins['w3-audio'].metersAll({ magnitude: 0.3, peak: 0.5 });
  await sleep(200);
  check(page.errors.length === 0, 'reduced motion: no page errors');
  await page.context().close();
  server.close();
  fake.close();
}


async function realApp({ page, phone, fake }) {
  const strip = (n) => `#mixer .strip[data-input="${n}"]`;
  check(await until(async () => (await page.$$('#mixer .strip')).length === 2), 'W3: the mixer lists the inputs with audio');
  check(await page.isVisible(`${strip('Mic')} input.mx-fader[type=range]`), 'W3: each strip has a fader');

  // the gear menu opens Advanced Audio Properties (a nav panel in a drawer)
  await page.click(`${strip('Mic')} .mx-gear`);
  const items = await page.$$eval('.menu-item', (els) => els.map((e) => e.textContent.trim()));
  check(items.includes('Rename') && items.includes('Hide') && items.includes('Advanced Audio Properties'), `W3: gear menu (${items.join(' | ')})`);
  await page.click('.menu-item:has-text("Advanced Audio Properties")');
  check(await until(() => page.isVisible('#drawer-advanced-audio .aa-table')), 'W3: Advanced Audio Properties opens from the gear menu');
  check(await until(async () => (await page.$$('#drawer-advanced-audio tbody tr')).length === 2), 'W3: a row per audio input');
  await page.fill('#drawer-advanced-audio tr[data-input="Mic"] input[aria-label^="Sync offset"]', '120');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].syncOffset === 120), 'W3: sync offset reaches OBS');
  check((await page.textContent('#drawer-advanced-audio .aa-note')).includes('No speakers on a server'), 'W3: monitoring note');
  await page.keyboard.press('Escape');

  // the same drawer from the side rail
  await page.click('#rail [data-nav="advanced-audio"]');
  check(await until(() => page.isVisible('#drawer-advanced-audio .aa-table')), 'W3: Advanced Audio Properties is in the side rail');
  await page.keyboard.press('Escape');

  // phone: the mixer tab, one strip per source at full width
  const p = await phone();
  await p.click('#tabbar [data-view="mixer"]');
  check(await until(() => p.isVisible('#mixer .strip')), 'W3: phone mixer');
  const w = await p.$eval('#mixer .strip', (e) => Math.round(e.getBoundingClientRect().width));
  check(w > 300, `W3: phone strips are nearly full width (${w}px)`);
  check(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'W3: phone mixer does not scroll sideways');
}

export default async function (ctx) {
  ({ check, until, sleep } = ctx);
  await realApp(ctx);
  const { browser } = ctx;
  await mixerTests(browser);
  await advancedTests(browser);
  await settingsTests(browser);
  await loadTests(browser);
  await layoutTests(browser);
}
