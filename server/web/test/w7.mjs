// Lane W7 tests: Controls, Scene Transitions, Studio Mode, Stats, Logs, Outputs (Playwright, Chromium, fake obs-websocket).
//   node test/w7.mjs [--shots dir]   screenshots (phone and desktop) go to dir
// The panels are mounted in a tiny harness page so they test on their own, before and after the shell lands.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const args = process.argv.slice(2);
const shotsDir = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
let passes = 0;
function check(cond, what) {
  if (cond) passes++;
  else failures++;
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
    await sleep(80);
  }
  return false;
}

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>W7 harness</title><style>body{margin:0;padding:16px;background:#07090f;color:#e8eef5;font-family:system-ui}
section{border:1px solid #2a3850;border-radius:12px;padding:12px;margin:0 0 16px;background:#0e131c}h2{margin:0 0 8px;font-size:16px}</style></head>
<body><div id="root"></div><script type="module">
import { ObsWs } from '/js/obsws.js';
const ids = ['controls','transitions','studio','stats','logs','outputs'];
const obs = new ObsWs((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
await obs.connect('test-pass');
const toasts = []; window.__toasts = toasts;
const ctx = { obs, store: {}, t: (s) => s, ui: { toast: (t) => toasts.push(t) } };
if (new URLSearchParams(location.search).has('props')) { ctx.ui.propertiesForm = { open: (a) => (window.__props = a) }; }
const only = new URLSearchParams(location.search).get('only');
for (const id of ids) {
  if (only && !only.split(',').includes(id)) continue;
  const mod = await import('/js/panels/' + id + '.js');
  const sec = document.createElement('section'); sec.id = 'p-' + id;
  const h = document.createElement('h2'); h.textContent = mod.panel.title;
  const body = document.createElement('div'); sec.append(h, body); root.append(sec);
  mod.panel.mount(body, ctx);
}
window.__ready = true;
</script></body></html>`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
function serve(fake) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/harness') return res.writeHead(200, { 'content-type': 'text/html' }).end(HARNESS);
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(webRoot, path);
    if (!file.startsWith(webRoot) || file.includes(join(webRoot, 'test'))) return res.writeHead(404).end();
    try {
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const browser = await chromium.launch();
const fake = createFakeObs({ password: 'test-pass' });
const server = await serve(fake);
const base = `http://127.0.0.1:${server.address().port}`;
const asked = (type) => fake.calls.filter((c) => c.requestType === type);

async function open(viewport, query = '') {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 600, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/harness${query}`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 8000 });
  page.errors = errors;
  return page;
}

try {
  // ============================================================ Controls
  const page = await open({ width: 1200, height: 1000 });
  const C = '#p-controls';
  check(await until(async () => (await page.textContent(`${C} [data-chip=live]`)).includes('OFF AIR')), 'controls: indicators start off (OFF AIR)');
  check((await page.textContent(`${C} [data-chip=rec]`)).includes('NOT RECORDING'), 'controls: REC indicator says so in words');
  check(!(await page.textContent(C)).includes('null') && !(await page.textContent(C)).includes('undefined'), 'controls: no stray null/undefined text');

  // start streaming needs a confirm; cancelling does nothing
  await page.click(`${C} [data-act=stream]`);
  check(await page.isVisible('dialog.w7-dialog'), 'start streaming: asks first');
  check((await page.textContent('dialog h2')).includes('Start streaming'), 'start streaming: dialog title');
  {
    const d = await page.textContent('dialog');
    check(d.includes('your custom server') && !d.includes('example.invalid') && !d.includes('secret-key'), 'start streaming: names the service, never the address or key');
  }
  const wBefore = await page.$eval(`${C} [data-act=stream]`, (b) => b.getBoundingClientRect().width);
  const rb = await page.$eval(`${C} [data-act=record]`, (b) => b.getBoundingClientRect().width);
  await page.click('dialog [data-act=cancel]');
  await sleep(300);
  check(!fake.state.streaming && asked('StartStream').length === 0, 'start streaming: Cancel starts nothing');
  await page.click(`${C} [data-act=stream]`);
  await page.click('dialog [data-act=confirm]');
  check(await until(() => fake.state.streaming), 'start streaming: confirmed, OBS starts');
  check(await until(async () => (await page.textContent(`${C} [data-chip=live]`)).includes('LIVE')), 'LIVE indicator shows word + shape');
  check((await page.textContent(`${C} [data-chip=live] .w7-ico`)) === '●', 'LIVE indicator has its shape');
  check(await until(async () => (await page.textContent(`${C} [data-chip=live] .w7-tc`)) === '00:00:05'), 'LIVE indicator carries the timecode');
  check(await page.$eval(`${C} [data-chip=live]`, (e) => { const c = getComputedStyle(e); return c.backgroundColor === 'rgb(255, 0, 184)' && c.color === 'rgb(4, 7, 12)'; }), 'LIVE: magenta fill with void text');
  check(Math.abs((await page.$eval(`${C} [data-act=stream]`, (b) => b.getBoundingClientRect().width)) - wBefore) < 1, 'Stream button keeps its width from Start to Stop');
  check(Math.abs(rb - wBefore) < 1, 'Stream and Record buttons are the same fixed width');
  check(await page.$eval(`${C} [data-stat=bitrate]`, (e) => getComputedStyle(e).fontFamily.includes('Space Mono')), 'numbers are in Space Mono');
  check(await until(async () => (await page.textContent(`${C} [data-stat=stream-time]`)) === '00:00:05'), 'stream time shown');
  check(await until(async () => /kb\/s/.test(await page.textContent(`${C} [data-stat=bitrate]`)) && !(await page.textContent(`${C} [data-stat=bitrate]`)).startsWith('0 '), 6000), 'bitrate shown from bytes sent');
  fake.state.dropped = 3;
  fake.state.congestion = 0.5;
  check(await until(async () => (await page.textContent(`${C} [data-stat=dropped]`)).startsWith('2.0%')), 'dropped frames % shown');
  check(await until(async () => (await page.textContent(`${C} [data-stat=congestion]`)).startsWith('Medium')), 'congestion in words');
  check((await page.textContent(`${C} [data-act=stream]`)) === 'Stop Streaming', 'button now says Stop Streaming');

  // stopping: a tap does nothing, a hold does it
  await page.click(`${C} [data-act=stream]`);
  check((await page.textContent('dialog h2')).includes('Stop streaming'), 'stop streaming: asks');
  await page.click('dialog [data-act=hold]', { trial: false, delay: 150 }); // a stray tap
  await sleep(300);
  check(fake.state.streaming && asked('StopStream').length === 0, 'stop streaming: a tap does not stop it');
  const box = await page.locator('dialog [data-act=hold]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(700);
  await page.mouse.up();
  await sleep(1200);
  check(fake.state.streaming, 'stop streaming: a short hold does not stop it');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  check(await until(() => !fake.state.streaming, 3500), 'stop streaming: a full hold stops it');
  await page.mouse.up();
  check(await until(async () => !(await page.isVisible('dialog'))), 'stop dialog closes');

  // stopping by typing the word
  await page.click(`${C} [data-act=stream]`);
  await page.click('dialog [data-act=confirm]');
  check(await until(() => fake.state.streaming), 'live again');
  await page.click(`${C} [data-act=stream]`);
  check(await page.$eval('dialog [data-act=typed]', (b) => b.disabled), 'typed stop: disabled until the word is typed');
  await page.fill('dialog input', 'stop it');
  check(await page.$eval('dialog [data-act=typed]', (b) => b.disabled), 'typed stop: a wrong word keeps it disabled');
  await page.fill('dialog input', 'stop');
  await page.click('dialog [data-act=typed]');
  check(await until(() => !fake.state.streaming), 'typed stop: STOP stops it');
  // Escape cancels
  await page.click(`${C} [data-act=stream]`);
  await page.click('dialog [data-act=confirm]');
  await until(() => fake.state.streaming);
  await page.click(`${C} [data-act=stream]`);
  await page.keyboard.press('Escape');
  await sleep(300);
  check(fake.state.streaming && !(await page.isVisible('dialog')), 'stop streaming: Escape cancels');
  fake.state.streaming = false;
  fake.emit('StreamStateChanged', { outputActive: false });

  // recording
  await page.click(`${C} [data-act=record]`);
  check(await until(() => fake.state.recording), 'recording starts');
  check(await until(async () => (await page.textContent(`${C} [data-chip=rec]`)).includes('REC')), 'REC indicator');
  check(await until(async () => (await page.textContent(`${C} [data-stat=record-time]`)) === '00:00:02'), 'record time');
  await page.click(`${C} [data-act=pause]`);
  check(await until(() => fake.state.paused), 'recording paused');
  check(await until(async () => (await page.textContent(`${C} [data-chip=rec]`)).includes('PAUSED')), 'PAUSED indicator');
  check((await page.textContent(`${C} [data-act=pause]`)) === 'Resume Recording', 'pause button becomes Resume');
  await page.click(`${C} [data-act=pause]`);
  check(await until(() => !fake.state.paused), 'recording resumed');
  await page.click(`${C} [data-act=record]`);
  check(await page.isVisible('dialog'), 'stop recording asks first');
  await page.click('dialog [data-act=confirm]');
  check(await until(() => !fake.state.recording), 'recording stopped after confirming');

  // replay buffer
  check(await page.isHidden(`${C} [data-act=save-replay]`), 'Save Replay hidden until the buffer runs');
  await page.click(`${C} [data-act=replay]`);
  check(await until(() => fake.state.replay), 'replay buffer starts');
  await page.click(`${C} [data-act=save-replay]`);
  check(await until(() => asked('SaveReplayBuffer').length === 1), 'replay saved');
  check(await until(async () => (await page.evaluate(() => window.__toasts)).includes('Replay saved')), 'replay saved is announced');
  await page.click(`${C} [data-act=replay]`);
  check(await until(() => !fake.state.replay), 'replay buffer stops');

  // studio toggle and settings shortcut
  await page.click(`${C} [data-act=studio]`);
  check(await until(() => fake.state.studio), 'Studio Mode toggled on');
  check(await until(async () => (await page.getAttribute(`${C} [data-act=studio]`, 'aria-pressed')) === 'true'), 'Studio Mode button shows pressed');
  const opened = page.evaluate(() => new Promise((r) => document.addEventListener('ctd:open-panel', (e) => r(e.detail.id), { once: true })));
  await page.click(`${C} [data-act=settings]`);
  check((await opened) === 'settings', 'Settings shortcut asks the shell for Settings');

  // 44 px targets
  const small = await page.$$eval(`${C} button`, (bs) => bs.filter((b) => b.offsetParent && (b.offsetHeight < 44 || b.offsetWidth < 44)).map((b) => b.textContent));
  check(small.length === 0, `controls: every button is at least 44px (${small.join(',')})`);

  // ============================================================ Transitions + T-bar + quick
  const T = '#p-transitions';
  check(await until(async () => (await page.$$(`${T} [data-role=transition-select] option`)).length === 2), 'transitions listed');
  check((await page.$eval(`${T} [data-role=transition-select]`, (e) => e.value)) === 'Fade', 'current transition selected');
  check(await page.isVisible(`${T} [data-role=duration]`), 'duration shown for Fade');
  await page.fill(`${T} [data-role=duration]`, '750');
  await page.press(`${T} [data-role=duration]`, 'Enter');
  await page.dispatchEvent(`${T} [data-role=duration]`, 'change');
  check(await until(() => fake.state.duration === 750), 'duration set');
  await page.selectOption(`${T} [data-role=transition-select]`, 'Cut');
  check(await until(() => fake.state.transition === 'Cut'), 'transition chosen');
  check(await until(async () => !(await page.isVisible(`${T} [data-role=duration]`))), 'duration hidden for Cut (no duration of its own)');
  await page.selectOption(`${T} [data-role=transition-select]`, 'Fade');
  check(await page.isHidden(`${T} [data-act=props]`), 'Properties hidden until the properties form exists');
  // add / rename / remove
  await page.click(`${T} [data-act=add]`);
  await page.fill(`${T} form input[name=name]`, 'Swipe 1');
  await page.selectOption(`${T} form select[name=kind]`, 'swipe_transition');
  await page.click(`${T} form button[type=submit]`);
  check(await until(() => fake.state.transitions.some((t) => t.transitionName === 'Swipe 1' && t.transitionKind === 'swipe_transition')), 'transition added');
  await page.selectOption(`${T} [data-role=transition-select]`, 'Swipe 1');
  await page.click(`${T} [data-act=rename]`);
  await page.fill(`${T} form input[name=name]`, 'Swipe left');
  await page.click(`${T} form button[type=submit]`);
  check(await until(() => fake.state.transitions.some((t) => t.transitionName === 'Swipe left')), 'transition renamed');
  await page.click(`${T} [data-act=remove]`);
  check((await page.textContent('dialog h2')).includes('Swipe left'), 'remove asks first');
  await page.click('dialog [data-act=confirm]');
  check(await until(() => !fake.state.transitions.some((t) => t.transitionName === 'Swipe left')), 'transition removed');

  // Studio Mode is on here: quick transitions and the T-bar
  fake.state.preview = 'Camera 2';
  fake.emit('CurrentPreviewSceneChanged', { sceneName: 'Camera 2' });
  check(await until(() => page.isVisible(`${T} [data-quick=Cut]`)), 'quick transitions shown in Studio Mode');
  fake.state.program = 'Camera 1';
  await page.click(`${T} [data-quick=Cut]`);
  check(await until(() => fake.state.program === 'Camera 2'), 'Quick Transition: Cut sends Preview to Program');
  check(asked('SetCurrentSceneTransitionDuration').length >= 1 || fake.state.transition === 'Cut', 'quick transition set the transition');
  await page.selectOption(`${T} [data-role=transition-select]`, 'Fade');
  await page.click(`${T} [data-act=quick-add]`);
  check((await page.$$(`${T} [data-quick]`)).length >= 3, 'a Quick Transition added from the current one');

  // T-bar by mouse
  const bar = await page.locator(`${T} [data-role=tbar]`).boundingBox();
  const y = bar.y + bar.height / 2;
  fake.state.preview = 'Camera 1';
  fake.emit('CurrentPreviewSceneChanged', { sceneName: 'Camera 1' });
  await page.mouse.move(bar.x + 30, y);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2, y, { steps: 5 });
  check(await until(() => Math.abs(fake.state.tbar - 0.5) < 0.1), 'T-bar: dragging sets the position');
  check(asked('SetTBarPosition').every((c) => c.requestData.release === false), 'T-bar: no automatic release while dragging');
  await page.mouse.move(bar.x + bar.width - 10, y, { steps: 5 });
  const before = fake.state.program;
  await page.mouse.up();
  check(await until(() => asked('ReleaseTBar').length >= 1), 'T-bar: released');
  check(await until(() => fake.state.program !== before), 'T-bar: dragging to the end makes the transition');
  check(await until(async () => (await page.getAttribute(`${T} [data-role=tbar]`, 'aria-valuenow')) === '0'), 'T-bar returns to the start');

  // T-bar by keyboard
  await page.focus(`${T} [data-role=tbar]`);
  await page.keyboard.press('ArrowRight');
  check(await until(() => Math.abs(fake.state.tbar - 0.05) < 0.01), 'T-bar: arrow key moves it');
  const p0 = fake.state.program;
  await page.keyboard.press('End');
  check(await until(() => fake.state.program !== p0), 'T-bar: End completes the transition');
  await page.keyboard.press('Home');
  await sleep(200);

  // ============================================================ Studio
  const S = '#p-studio';
  check(await page.isVisible(`${S} .w7-studio-on`) && await page.isHidden(`${S} [data-role=studio-off]`), 'studio: shown in Studio Mode');
  check((await page.$$(`${S} .w7-scene`)).length === 3, 'studio: scenes listed');
  check((await page.$$eval(`${S} .w7-scene-label`, (e) => e.map((x) => x.textContent)))[0].startsWith('Wide'), 'studio: top scene first');
  check(await page.evaluate(() => window.__xss === undefined), 'studio: scene names are text');
  check(await until(async () => ((await page.getAttribute(`${S} [data-role=program-img]`, 'src')) || '').startsWith('data:image/jpeg')), 'studio: program picture');
  check(await until(async () => ((await page.getAttribute(`${S} [data-role=preview-img]`, 'src')) || '').startsWith('data:image/jpeg')), 'studio: preview picture');
  const progBefore = fake.state.program;
  const target = progBefore === 'Camera 2' ? 'Camera 1' : 'Camera 2';
  await page.click(`${S} [data-scene="${target}"]`);
  check(await until(() => fake.state.preview === target), 'studio: a click sends the scene to Preview');
  check(fake.state.program === progBefore, 'studio: a click does not touch Program');
  check(await until(async () => (await page.textContent(`${S} [data-scene="${target}"]`)).includes('Preview')), 'studio: Preview marked with a word');
  await page.dblclick(`${S} [data-scene="Camera 1"]`);
  check(await until(() => fake.state.program === 'Camera 1'), 'studio: a double-click sends it to Program');
  await page.uncheck(`${S} [data-role=dbl]`);
  await page.dblclick(`${S} [data-scene="Camera 2"]`);
  await sleep(300);
  check(fake.state.program === 'Camera 1', 'studio: the double-click setting can be turned off');
  await page.check(`${S} [data-role=dbl]`);
  // transition button; swap off keeps the scene in Preview
  await page.click(`${S} [data-scene="Camera 2"]`);
  await page.click(`${S} [data-act=transition]`);
  check(await until(() => fake.state.program === 'Camera 2'), 'studio: Transition puts Preview on Program');
  check(await until(() => fake.state.preview === 'Camera 1'), 'studio: scenes swap after the transition');
  await page.uncheck(`${S} [data-role=swap]`);
  await page.click(`${S} [data-scene="Camera 1"]`);
  await page.click(`${S} [data-act=transition]`);
  check(await until(() => fake.state.program === 'Camera 1' && fake.state.preview === 'Camera 1'), 'studio: swap off leaves the new scene in Preview');
  check(await page.$eval(`${S} [data-act=transition]`, (b) => b.disabled), 'studio: Transition disabled when Preview equals Program');
  await page.check(`${S} [data-role=swap]`);
  // duplicate
  check(await page.isHidden(`${S} [data-role=onair]`) && !(await page.$eval(`${S} .w7-monitor.program`, (e) => e.classList.contains('onair'))), 'studio: no on-air frame while not streaming');
  fake.state.streaming = true;
  fake.emit('StreamStateChanged', { outputActive: true });
  check(await until(() => page.isVisible(`${S} [data-role=onair]`)), 'studio: LIVE tag on Program while streaming');
  check(await page.$eval(`${S} .w7-monitor.program`, (e) => getComputedStyle(e).borderTopColor === 'rgb(255, 0, 184)'), 'studio: Program gets the magenta frame only while streaming');
  check(await page.$eval(`${S} .w7-monitor.preview`, (e) => getComputedStyle(e).borderTopColor !== 'rgb(255, 0, 184)'), 'studio: Preview never gets the live frame');
  fake.state.streaming = false;
  fake.emit('StreamStateChanged', { outputActive: false });
  await page.click(`${S} [data-act=duplicate]`);
  check(await until(() => fake.state.scenes.includes('Camera 1 copy') && fake.state.items['Camera 1 copy'].length === 2), 'studio: scene duplicated');
  check(fake.state.items['Camera 1 copy'].length === 2 && fake.state.items['Camera 1 copy'][0].sourceName === 'CTD cam A', 'studio: duplicate has the same sources in order');
  await page.click(`${S} [data-act=duplicate]`);
  check(await until(() => fake.state.scenes.length === 5) || fake.state.scenes.length === 5, 'studio: duplicating again makes a second copy');
  // Studio off: empty state with a way in
  await page.click(`${C} [data-act=studio]`);
  check(await until(() => !fake.state.studio), 'studio off from Controls');
  check(await until(() => page.isVisible(`${S} [data-act=enter-studio]`)), 'studio: off state offers to turn it on');
  check(await page.isHidden(`${T} [data-role=tbar]`) && await page.isHidden(`${T} [data-quick=Cut]`), 'transitions: no T-bar or quick transitions outside Studio Mode');
  await page.click(`${S} [data-act=enter-studio]`);
  check(await until(() => fake.state.studio), 'studio: turned on from the panel');

  // ============================================================ Stats
  const ST = '#p-stats';
  check(await until(async () => (await page.textContent(`${ST} [data-stat=cpu]`)) === '12.5%'), 'stats: CPU');
  check((await page.textContent(`${ST} [data-stat=memory]`)) === '812 MB', 'stats: memory');
  check((await page.textContent(`${ST} [data-stat=disk]`)).includes('GB'), 'stats: disk space');
  check((await page.textContent(`${ST} [data-stat=fps]`)) === '29.97 fps', 'stats: FPS');
  check((await page.textContent(`${ST} [data-stat=render]`)) === '2.4 ms', 'stats: average render time');
  check((await page.textContent(`${ST} [data-stat=encoder]`)).startsWith('1 / 1000'), 'stats: skipped frames (encoder)');
  check((await page.textContent(`${ST} [data-stat=missed]`)).startsWith('3 / 1000'), 'stats: missed frames (render lag)');
  check((await page.textContent(`${ST} [data-row=cpu] .w7-flag`)).includes('OK'), 'stats: a status word beside the number');
  check(await until(async () => (await page.textContent(`${ST} [data-stat=network]`)) === 'Not streaming'), 'stats: network drops when not streaming');
  check((await page.$$(`${ST} [data-output]`)).length === 4, 'stats: every output listed');
  fake.state.streaming = true;
  check(await until(async () => (await page.textContent(`${ST} [data-stat=network]`)).includes('/ 150'), 6000), 'stats: network drops while streaming');
  check(await until(async () => /kb\/s|Mb\/s/.test(await page.textContent(`${ST} [data-output=adv_stream]`)), 7000), 'stats: per-output bitrate');
  fake.state.streaming = false;

  // ============================================================ Outputs
  const O = '#p-outputs';
  check(await until(async () => (await page.$$(`${O} [data-role=ctd-outputs] li`)).length === 2), 'outputs: the CTD outputs (landscape, vertical)');
  check((await page.textContent(`${O} [data-output="CTD vertical"]`)).includes('1080×1920'), 'outputs: vertical size');
  check((await page.textContent(`${O} [data-output="CTD vertical"]`)).includes('IDLE'), 'outputs: state in words');
  fake.state.outputs[3].active = true;
  check(await until(async () => (await page.textContent(`${O} [data-output="CTD vertical"]`)).includes('ACTIVE'), 5000), 'outputs: state follows OBS');
  fake.state.outputs[3].active = false;
  check((await page.$$(`${O} [data-role=other-outputs] li`)).length === 2, 'outputs: the other outputs are listed apart');

  // ============================================================ Logs
  const L = '#p-logs';
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 6), 'logs: lines shown');
  const logText = await page.textContent(`${L} [data-role=log]`);
  check(!logText.includes('203.0.113.9'), 'logs: IP addresses redacted');
  check(!logText.includes('live_123456789') && !logText.includes('live.example.invalid'), 'logs: stream URL and key redacted');
  check(!logText.includes('ZXhhbXBsZXRva2Vu'), 'logs: token redacted');
  check(logText.includes('redacted'), 'logs: redactions are marked');
  check((await page.$$eval(`${L} .w7-logline.error`, (e) => e.length)) === 1 && (await page.$$eval(`${L} .w7-logline.warn`, (e) => e.length)) === 1, 'logs: errors and warnings flagged');
  check((await page.textContent(`${L} .w7-logline.error .w7-logmark`)).includes('✕'), 'logs: error has a mark, not only a colour');
  await page.fill(`${L} [data-role=search]`, 'capture');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 1), 'logs: search filters');
  check((await page.textContent(`${L} [data-role=count]`)).includes('1 of 6'), 'logs: match count');
  check((await page.$$(`${L} mark`)).length === 1, 'logs: match highlighted');
  await page.fill(`${L} [data-role=search]`, '');
  fake.state.log.push('12:00:09.000: new line 1');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 7, 6000), 'logs: follow adds new lines');
  await page.click(`${L} [data-act=follow]`);
  fake.state.log.push('12:00:10.000: new line 2');
  await sleep(2600);
  check((await page.$$(`${L} .w7-logline`)).length === 7, 'logs: follow off stops adding');
  await page.click(`${L} [data-act=copy]`);
  check(await until(async () => (await page.evaluate(() => navigator.clipboard.readText())).includes('Failed to open the capture device')), 'logs: copy');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(!copied.includes('203.0.113.9') && !copied.includes('live_123456789'), 'logs: the copy is redacted too');
  check(!/upload/i.test(await page.textContent(`${L} button`)) && (await page.$$(`${L} button`)).length === 2, 'logs: no upload button');
  check(await page.isVisible(`${L} .w7-dim:has-text("Uploading the log is turned off")`), 'logs: says upload is off');
  check(page.errors.length === 0, `no page errors${page.errors.length ? `: ${page.errors.join('; ')}` : ''}`);

  if (shotsDir) await page.screenshot({ path: join(shotsDir, 'w7-desktop.png'), fullPage: true });
  await page.context().close();

  // ============================================================ older server: nothing broken is shown
  fake.state.vendorLog = false;
  fake.state.vendorTransitions = false;
  fake.state.studio = false;
  const old = await open({ width: 390, height: 800 }, '?only=transitions,logs,controls');
  check(await until(() => old.isVisible('#p-logs [data-role=unavailable]')), 'old server: logs say they are unavailable, no dead controls');
  check(await old.isHidden('#p-logs [data-act=copy]'), 'old server: no Copy button without a log');
  check(await old.isHidden('#p-transitions [data-act=add]') && await old.isHidden('#p-transitions [data-act=rename]') && await old.isHidden('#p-transitions [data-act=remove]'), 'old server: no add/rename/remove without the vendor requests');
  // an older server without the replay buffer
  check(await old.isVisible('#p-controls [data-act=stream]'), 'old server: controls still work');
  if (shotsDir) await old.screenshot({ path: join(shotsDir, 'w7-phone.png'), fullPage: true });
  await old.context().close();

  // ============================================================ phone: no sideways scroll, panels fit, T-bar by touch
  fake.state.vendorLog = true;
  fake.state.vendorTransitions = true;
  fake.state.studio = true;
  fake.state.program = 'Camera 1';
  fake.state.preview = 'Camera 2';
  const phone = await open({ width: 390, height: 844 });
  check(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'phone: no sideways scroll');
  await phone.locator('#p-transitions [data-role=tbar]').scrollIntoViewIfNeeded();
  const pb = await phone.locator('#p-transitions [data-role=tbar]').boundingBox();
  const cdp = await phone.context().newCDPSession(phone);
  const pt = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: pb.y + pb.height / 2 }] });
  const before2 = fake.state.program;
  await pt('touchStart', pb.x + 30);
  await pt('touchMove', pb.x + pb.width / 2);
  check(await until(() => Math.abs(fake.state.tbar - 0.5) < 0.15), 'phone: T-bar follows a finger');
  await pt('touchMove', pb.x + pb.width - 8);
  await pt('touchEnd');
  check(await until(() => fake.state.program !== before2), 'phone: T-bar by touch makes the transition');
  const small2 = await phone.$$eval('button', (bs) => bs.filter((b) => b.offsetParent && (b.offsetHeight < 44 || b.offsetWidth < 44)).map((b) => b.textContent));
  check(small2.length === 0, `phone: every button is at least 44px (${small2.join(',')})`);
  if (shotsDir) await phone.screenshot({ path: join(shotsDir, 'w7-phone-studio.png'), fullPage: true });
  check(phone.errors.length === 0, 'phone: no page errors');
  await phone.context().close();
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack || err}`);
} finally {
  await browser.close();
  fake.close();
  server.close();
}
console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
