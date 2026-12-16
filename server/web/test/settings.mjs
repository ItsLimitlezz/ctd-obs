// Settings window, Profiles and Scene Collections (lane W4), against fake-obs.mjs.
// Each panel is mounted on its own small page (/__w4.html) with the same ctx the shell gives it
// ({ obs, store, ui, t }), so these tests don't depend on the shell.
//   node test/settings.mjs [--shots <dir>]    (run.mjs runs it too)

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createFakeObs } from './fake-obs.mjs';

let axeSource = null;
try {
  axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
} catch {
  // axe-core not installed: the accessibility checks are skipped (npm ci installs it)
}

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><link rel="stylesheet" href="/app.css"><title>W4</title></head>
<body><main id="root" style="padding:12px;height:calc(100vh - 24px)"></main>
<script type="module">
import { ObsWs } from '/js/obsws.js';
const q = new URLSearchParams(location.search);
const obs = new ObsWs('ws://' + location.host + '/ws');
await obs.connect('test-pass');
const mod = await import('/js/panels/' + q.get('panel') + '.js');
const store = { get: (k) => (k === 'supervised' ? q.get('supervised') === '1' : undefined) };
window.__panel = mod.panel;
mod.panel.mount(document.getElementById('root'), { obs, store, ui: {}, t: (s) => s });
window.__ready = true;
</script></body></html>`;

function serve(fake) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__w4.html') return res.writeHead(200, { 'content-type': 'text/html' }).end(HARNESS);
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(webRoot, path);
    if (!file.startsWith(webRoot) || file.includes(join(webRoot, 'test'))) return res.writeHead(404).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
    return undefined;
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

export async function settingsTests(browser, { check, until, shots }) {
  const fake = createFakeObs({ password: 'test-pass' });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/__w4.html`;
  const errors = [];
  const logs = [];
  const asked = (type) => fake.calls.filter((c) => c.requestType === type || c.requestData.requestType === type);
  const goLive = (what, on) => {
    const st = fake.state;
    if (what === 'stream') {
      st.streaming = on;
      fake.emit('StreamStateChanged', { outputActive: on });
    } else if (what === 'record') {
      st.recording = on;
      fake.emit('RecordStateChanged', { outputActive: on });
    }
  };
  async function open(page, panel, extra = '') {
    await page.goto(`${base}?panel=${panel}${extra}`);
    await until(() => page.evaluate(() => window.__ready === true));
  }
  const newPage = async (viewport) => {
    const page = await browser.newPage({ viewport });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => logs.push(m.text()));
    return page;
  };
  const field = (key) => `[data-key="${key}"]`;
  // axe-core, WCAG 2.2 AA: no serious or critical violations (W8 A-1)
  async function axe(page, what) {
    if (!axeSource) return;
    if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: axeSource });
    const r = await page.evaluate(() => window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    }));
    const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    check(bad.length === 0, `axe: ${what}${bad.length ? ` (${bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`).join('; ')})` : ''}`);
  }

  try {
    // ------------------------------------------------------------ desktop: sections and Apply/OK/Cancel
    const page = await newPage({ width: 1280, height: 860 });
    await open(page, 'settings');
    check(await until(async () => (await page.$$('.w4-nav-item')).length === 7), 'settings: seven sections (General … Advanced)');
    check(await until(() => page.isVisible('[data-key=theme]')), 'settings: opens on General');
    check((await page.textContent('[data-key=theme]')) === 'CTD Night', 'general: the theme is CTD Night');
    check(await page.isDisabled(field('pref-stop')), 'general: "ask before stopping a stream" is always on');
    check(await page.isDisabled('[data-action=apply]'), 'settings: Apply waits for a change');
    for (const id of ['general', 'stream', 'output', 'audio', 'video', 'hotkeys', 'advanced']) {
      await page.click(`#w4-tab-${id}`);
      await until(async () => !(await page.textContent('.w4-pane')).includes('Loading'));
      await axe(page, `settings › ${id} (desktop)`);
    }

    // Stream: masked key, hold to show
    await page.click('#w4-tab-stream');
    await page.waitForSelector(field('stream-key'));
    check((await page.getAttribute(field('stream-key'), 'type')) === 'password', 'stream: the key is masked');
    const eye = await page.$('.w4-eye');
    const box = await eye.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    check((await page.getAttribute(field('stream-key'), 'type')) === 'text', 'stream: the key shows while "Hold to show" is held');
    await page.mouse.up();
    check((await page.getAttribute(field('stream-key'), 'type')) === 'password', 'stream: masked again on release');
    await eye.focus();
    await page.keyboard.down('Space');
    check((await page.getAttribute(field('stream-key'), 'type')) === 'text', 'stream: hold Space to show the key');
    await page.keyboard.up('Space');
    check((await page.getAttribute(field('stream-key'), 'type')) === 'password', 'stream: masked again on key up');

    // validation keeps a bad server from being saved
    await page.fill(field('stream-server'), 'ftp://nope');
    check(await until(async () => !(await page.isDisabled('[data-action=apply]'))), 'settings: a change turns Apply on');
    check(await page.isVisible('.w4-nav-item.dirty[data-section=stream]'), 'settings: the section shows it has changes');
    check((await page.textContent('.w4-status')).includes('Unsaved'), 'settings: "Unsaved changes" shown');
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('rtmp://')), 'stream: a bad server address is refused with a reason');
    check(asked('SetStreamServiceSettings').length === 0, 'stream: nothing saved while invalid');
    check((await page.getAttribute(field('stream-server'), 'aria-invalid')) === 'true', 'stream: the field is marked invalid');

    // Cancel drops changes
    await page.click('[data-action=cancel]');
    check((await page.inputValue(field('stream-server'))) === 'rtmp://example.invalid/live', 'settings: Cancel puts the old value back');

    await page.fill(field('stream-server'), 'rtmps://live.example.invalid/app');
    await page.fill(field('stream-key'), 'new-secret-key');
    await page.click('[data-action=apply]');
    check(await until(() => fake.state.service.settings.server === 'rtmps://live.example.invalid/app'), 'stream: Apply saves the server');
    check(fake.state.service.settings.key === 'new-secret-key' && fake.state.service.type === 'rtmp_custom', 'stream: and the key');
    check(await until(async () => (await page.isDisabled('[data-action=apply]'))), 'settings: clean again after Apply');

    // Output: Simple
    await page.click('#w4-tab-output');
    await page.waitForSelector(field('simple-vbitrate'));
    await page.fill(field('simple-vbitrate'), '50');
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('at least 200')), 'output: a bitrate under 200 kbps is refused');
    await page.fill(field('simple-vbitrate'), '6000');
    await page.selectOption(field('simple-preset'), 'faster');
    await page.fill(field('rec-path'), 'recordings');
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('full path')), 'output: a relative recording path is refused');
    await page.fill(field('rec-path'), '/recordings/shows');
    await page.selectOption(field('rec-format'), 'hybrid_mp4');
    await page.check(field('rb-enable'));
    await page.fill(field('rb-time'), '30');
    await page.click('[data-action=apply]');
    const prof = () => fake.state.profiles[fake.state.profile];
    check(await until(() => prof()['SimpleOutput/VBitrate'] === '6000'), 'output: video bitrate saved to the profile');
    check(await until(() => fake.state.recordDirectory === '/recordings/shows'), 'output: recording folder saved (SetRecordDirectory)');
    check(prof()['SimpleOutput/Preset'] === 'faster' && prof()['SimpleOutput/RecFormat2'] === 'hybrid_mp4', 'output: preset and recording format saved');
    check(prof()['SimpleOutput/RecRB'] === 'true' && prof()['SimpleOutput/RecRBTime'] === '30', 'output: replay buffer saved');

    // Output: Advanced with the encoder's own settings
    await page.waitForSelector(field('output-mode'));
    await page.selectOption(field('output-mode'), 'Advanced');
    check(await until(() => page.isVisible(field('adv_stream-rate_control'))), 'output: Advanced shows the encoder\'s rate control (GetPropertiesSchema)');
    check(await page.isHidden(field('simple-vbitrate')), 'output: and hides Simple\'s fields');
    await page.fill(field('adv_stream-keyint_sec'), '4');
    await page.fill(field('adv_stream-bitrate'), '8000');
    await page.uncheck(field('adv-rectrack-1'));
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('at least one audio track')), 'output: recording needs an audio track');
    await page.check(field('adv-rectrack-2'));
    await page.click('[data-action=apply]');
    check(await until(() => fake.state.encoders.stream.settings.keyint_sec === 4 && prof()['AdvOut/RecTracks'] === '2'), 'output: keyframe interval saved (SetPropertiesSettings)');
    check(fake.state.encoders.stream.settings.bitrate === 8000 && prof()['Output/Mode'] === 'Advanced', 'output: bitrate and mode saved');
    check(prof()['AdvOut/RecTracks'] === '2', 'output: recording tracks saved as OBS\'s bitmask');

    // Video
    await page.click('#w4-tab-video');
    await page.waitForSelector(field('video-base'));
    await page.fill(field('video-base'), '1921x1080');
    check(await until(async () => (await page.getAttribute(field('video-base'), 'aria-invalid')) === 'true'), 'video: odd sizes are refused as you type');
    await page.fill(field('video-base'), '2560x1440');
    await page.selectOption(field('video-fps'), '60000/1001');
    await page.selectOption(field('video-scale'), 'lanczos');
    await page.click('[data-action=apply]');
    check(await until(() => fake.state.video.baseWidth === 2560), 'video: canvas size saved (SetVideoSettings)');
    await until(() => fake.state.video.fpsNumerator === 60000);
    check(fake.state.video.fpsNumerator === 60000 && fake.state.video.fpsDenominator === 1001, 'video: 59.94 fps saved as 60000/1001');
    check(prof()['Video/ScaleType'] === 'lanczos', 'video: downscale filter saved');

    // locked while live
    goLive('stream', true);
    check(await until(() => page.isVisible('.w4-banner')), 'video: a banner says why it is locked while live');
    check((await page.textContent('.w4-banner')).includes('streaming'), 'video: names what is live');
    check(await page.isDisabled(field('video-base')), 'video: fields are read-only while streaming');
    await page.click('#w4-tab-stream');
    check(await until(() => page.isDisabled(field('stream-server'))), 'stream: the target is locked while streaming');
    goLive('stream', false);
    check(await until(async () => !(await page.isDisabled(field('stream-server')))), 'stream: unlocked when the stream stops');

    // Advanced
    await page.click('#w4-tab-advanced');
    await page.waitForSelector(field('adv-delay'));
    check(await page.isHidden(field('adv-delaysec')), 'advanced: delay seconds hidden until delay is on');
    await page.check(field('adv-delay'));
    await page.fill(field('adv-delaysec'), '30');
    await page.selectOption(field('adv-colorspace'), '2100PQ');
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('10-bit')), 'advanced: HDR space needs a 10-bit format');
    await page.selectOption(field('adv-colorformat'), 'P010');
    await page.fill(field('adv-filename'), 'show %CCYY/%MM');
    await page.click('[data-action=apply]');
    check(await until(async () => (await page.textContent('.w4-status')).includes('can\'t contain')), 'advanced: a / in the file name is refused');
    await page.fill(field('adv-filename'), 'show %CCYY-%MM-%DD');
    const videoCalls = asked('SetVideoSettings').length;
    await page.click('[data-action=apply]');
    check(await until(() => prof()['Output/DelaySec'] === '30' && asked('SetVideoSettings').length > videoCalls), 'advanced: stream delay saved');
    check(prof()['Video/ColorFormat'] === 'P010' && prof()['Video/ColorSpace'] === '2100PQ', 'advanced: colour saved');
    check(await until(() => asked('SetVideoSettings').length === videoCalls + 1), 'advanced: colour applied with a video reset');

    // General: page preferences and OBS's global Studio Mode options
    await page.click('#w4-tab-general');
    await page.waitForSelector(field('pref-start'));
    await page.uncheck(field('pref-start'));
    await page.uncheck(field('global-SwapScenesMode'));
    await page.click('[data-action=ok]');
    check(await until(() => fake.state.globals['BasicWindow/SwapScenesMode'] === false), 'general: Studio Mode swap saved (SetGlobalConfig)');
    const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('ctd-obs-web.prefs')));
    check(prefs.confirmStartStream === false && prefs.confirmStopStream === true, 'general: page preferences kept; stop always confirms');

    // Hotkeys, Audio
    await page.click('#w4-tab-hotkeys');
    check(await until(async () => (await page.textContent('.w4-pane')).includes('Not on a server')), 'hotkeys: "not on a server", pointing at ?');
    await page.click('#w4-tab-audio');
    check(await until(() => page.isVisible(field('audio-rate')).catch(() => false) || page.isVisible('.w4-pane .w4-section-body')), 'audio: section loads');

    // leaving with unsaved changes asks first
    await page.click('#w4-tab-video');
    await page.waitForSelector(field('video-output'));
    await page.fill(field('video-output'), '1280x720');
    await page.fill(field('video-output'), '1600x900');
    const leaving = page.evaluate(() => window.__panel.beforeLeave());
    check(await until(() => page.isVisible('dialog.w4-dialog')), 'leaving with changes: asks Apply / Discard / Keep editing');
    await axe(page, 'unsaved-changes dialog');
    await page.click('dialog.w4-dialog [data-value=stay]');
    check((await leaving) === false && (await page.inputValue(field('video-output'))) === '1600x900', 'leaving: Keep editing stays with the changes');
    const leaving2 = page.evaluate(() => window.__panel.beforeLeave());
    await until(() => page.isVisible('dialog.w4-dialog'));
    await page.click('dialog.w4-dialog [data-value=discard]');
    check((await leaving2) === true && (await page.inputValue(field('video-output'))) !== '1600x900', 'leaving: Discard drops them');
    if (shots) {
      await page.click('#w4-tab-output');
      await page.waitForSelector(field('output-mode'));
      await page.screenshot({ path: join(shots, 'w4-settings-desktop.png') });
      await page.click('#w4-tab-stream');
      await page.waitForSelector(field('stream-key'));
      await page.screenshot({ path: join(shots, 'w4-stream-desktop.png') });
    }
    await page.close();

    // ------------------------------------------------------------ Relay Pro Max: the stream target is Relay's
    const sup = await newPage({ width: 1100, height: 800 });
    await open(sup, 'settings', '&supervised=1');
    await sup.click('#w4-tab-stream');
    check(await until(async () => (await sup.textContent('.w4-pane')).includes('Relay Pro Max')), 'Relay Pro Max: explains where the stream goes');
    check((await sup.$$(field('stream-server'))).length === 0 && (await sup.$$(field('stream-key'))).length === 0, 'Relay Pro Max: no server or key to edit');
    await sup.close();

    // ------------------------------------------------------------ phone: list → detail
    const phone = await newPage({ width: 390, height: 844 });
    await open(phone, 'settings');
    check(await until(() => phone.isVisible('.w4-nav')), 'phone: starts on the list of sections');
    check(await phone.isHidden('.w4-detail'), 'phone: no section open yet');
    await phone.click('#w4-tab-stream');
    check(await until(() => phone.isVisible(field('stream-key'))), 'phone: tap a section to open it');
    check(await phone.isHidden('.w4-nav') && await phone.isVisible('.w4-back'), 'phone: the list hides, with a back button');
    const small = await phone.$$eval('.w4-settings button:not([hidden]), .w4-settings input, .w4-settings select', (els) => els
      .filter((e) => e.offsetParent && e.type !== 'checkbox')
      .map((e) => e.getBoundingClientRect())
      .filter((r) => r.height < 44).length);
    check(small === 0, `phone: every control is at least 44 px tall (${small} smaller)`);
    const sideways = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(sideways <= 0, `phone: no sideways scrolling (${sideways}px)`);
    await axe(phone, 'settings › stream (phone)');
    if (shots) await phone.screenshot({ path: join(shots, 'w4-stream-phone.png') });
    await phone.click('.w4-back');
    check(await until(() => phone.isVisible('.w4-nav')), 'phone: back returns to the list');
    await axe(phone, 'settings list (phone)');
    if (shots) await phone.screenshot({ path: join(shots, 'w4-settings-phone.png') });
    await phone.close();

    // ------------------------------------------------------------ Profiles
    const pp = await newPage({ width: 1100, height: 800 });
    await open(pp, 'profiles');
    check(await until(async () => (await pp.$$('.w4-nameitem')).length === 2), 'profiles: listed');
    check((await pp.textContent('.w4-nameitem.current .w4-name')) === 'Untitled', 'profiles: the current one is marked');
    await until(async () => (await pp.$$('[data-action=rename]')).length > 0);
    await axe(pp, 'profiles (desktop)');
    goLive('record', true);
    check(await until(() => pp.isVisible('.w4-named .w4-note.warn')), 'profiles: switching blocked while recording, with the reason');
    check(await pp.isDisabled('[data-name=Rehearsal] [data-action=switch]'), 'profiles: Switch is off while live');
    goLive('record', false);
    await until(async () => !(await pp.isDisabled('[data-name=Rehearsal] [data-action=switch]')));
    await pp.click('[data-name=Rehearsal] [data-action=switch]');
    check(await until(() => fake.state.profile === 'Rehearsal'), 'profiles: Switch changes the profile');
    check(await until(async () => (await pp.textContent('.w4-nameitem.current .w4-name')) === 'Rehearsal'), 'profiles: the list follows');
    await pp.click('[data-action=new]');
    await pp.fill('dialog.w4-dialog input', 'Sunday/Live');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(async () => (await pp.textContent('dialog.w4-dialog .w4-error')).includes('can\'t contain')), 'profiles: names with / refused');
    await pp.fill('dialog.w4-dialog input', 'rehearsal');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(async () => (await pp.textContent('dialog.w4-dialog .w4-error')).includes('already')), 'profiles: duplicate names refused');
    await pp.fill('dialog.w4-dialog input', 'Sunday Live');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(() => fake.state.profile === 'Sunday Live'), 'profiles: New creates and switches');
    await pp.click('[data-name="Untitled"] [data-action=rename]');
    await pp.fill('dialog.w4-dialog input', 'Main');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(() => !!fake.state.profiles.Main && !fake.state.profiles.Untitled), 'profiles: Rename (vendor request)');
    await pp.click('[data-name="Main"] [data-action=duplicate]');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(() => !!fake.state.profiles['Main (copy)']), 'profiles: Duplicate (vendor request)');
    await pp.click('[data-name="Main (copy)"] [data-action=remove]');
    check(await until(() => pp.isVisible('dialog.w4-dialog')), 'profiles: Remove asks first');
    await axe(pp, 'remove-profile dialog');
    await pp.click('dialog.w4-dialog [data-value=false]');
    check(!!fake.state.profiles['Main (copy)'], 'profiles: Cancel keeps it');
    await pp.click('[data-name="Main (copy)"] [data-action=remove]');
    await pp.click('dialog.w4-dialog [data-value=true]');
    check(await until(() => !fake.state.profiles['Main (copy)']), 'profiles: Remove deletes after the yes');
    const [download] = await Promise.all([pp.waitForEvent('download'), pp.click('[data-name="Main"] [data-action=export]')]);
    check(download.suggestedFilename() === 'Main.ctd-profile.json', 'profiles: Export downloads the profile');
    const exported = JSON.parse(await (await import('node:fs/promises')).readFile(await download.path(), 'utf8'));
    check(exported.files['basic.ini'] && !JSON.stringify(exported).includes('secret-key'), 'profiles: the exported file has no stream key');
    const importFile = join(await (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'w4-')), 'Imported.ctd-profile.json');
    await (await import('node:fs/promises')).writeFile(importFile, JSON.stringify(exported));
    const [chooser] = await Promise.all([pp.waitForEvent('filechooser'), pp.click('[data-action=import]')]);
    await chooser.setFiles(importFile);
    await until(() => pp.isVisible('dialog.w4-dialog'));
    check((await pp.inputValue('dialog.w4-dialog input')) === 'Imported', 'profiles: Import suggests the file\'s name');
    await pp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(() => !!fake.state.profiles.Imported), 'profiles: Import creates the profile (ImportProfile)');
    if (shots) await pp.screenshot({ path: join(shots, 'w4-profiles-desktop.png') });
    await pp.close();

    // ------------------------------------------------------------ Scene Collections
    const cp = await newPage({ width: 390, height: 844 });
    await open(cp, 'collections');
    check(await until(async () => (await cp.$$('.w4-nameitem')).length === 2), 'collections: listed');
    await axe(cp, 'scene collections (phone)');
    goLive('stream', true);
    check(await until(() => cp.isDisabled('[data-name=Rehearsal] [data-action=switch]')), 'collections: no switching while streaming');
    goLive('stream', false);
    await until(async () => !(await cp.isDisabled('[data-name=Rehearsal] [data-action=switch]')));
    await cp.click('[data-name=Rehearsal] [data-action=switch]');
    check(await until(() => fake.state.collection === 'Rehearsal'), 'collections: Switch');
    check((await cp.$$('[data-action=remove], [data-action=rename]')).length === 0, 'collections: no rename/remove until CTD OBS has the hooks');
    check(/renaming and removing/i.test(await cp.textContent('.w4-gaps')), 'collections: says rename/remove need an update');
    await cp.click('[data-name=Sunday] [data-action=duplicate]');
    await cp.click('dialog.w4-dialog .w4-btn.primary');
    check(await until(() => fake.state.collections.includes('Sunday (copy)')), 'collections: Duplicate (DuplicateSceneCollection)');
    goLive('record', true);
    check(await until(() => cp.isDisabled('[data-name=Sunday] [data-action=duplicate]')), 'collections: changing actions off while live');
    goLive('record', false);
    await until(async () => !(await cp.isDisabled('[data-name=Sunday] [data-action=duplicate]')));
    const cw = await cp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(cw <= 0, `collections: no sideways scrolling on a phone (${cw}px)`);
    if (shots) await cp.screenshot({ path: join(shots, 'w4-collections-phone.png') });
    await cp.close();

    // ------------------------------------------------------------ an older plugin without the new vendor requests
    fake.state.w4vendor = false;
    const old = await newPage({ width: 1100, height: 800 });
    await open(old, 'settings');
    await old.click('#w4-tab-output');
    await old.waitForSelector(field('output-mode'));
    check((await old.$$(field('adv_stream-rate_control'))).length === 0, 'older plugin: no encoder controls it can\'t save');
    check((await old.textContent('.w4-pane')).includes('need a CTD OBS update'), 'older plugin: says what needs an update');
    await old.click('#w4-tab-general');
    check(await until(async () => (await old.$$(field('global-SwapScenesMode'))).length === 0), 'older plugin: no global Studio Mode options');
    await open(old, 'profiles');
    await until(async () => (await old.$$('.w4-nameitem')).length > 0);
    check((await old.$$('[data-action=rename], [data-action=duplicate], [data-action=export]')).length === 0, 'older plugin: no rename/duplicate/export buttons');
    check((await old.textContent('.w4-gaps')).includes('need a CTD OBS update'), 'older plugin: the gap is explained');
    check((await old.$$('[data-action=remove]')).length > 0, 'older plugin: Remove profile still works (obs-websocket)');
    await old.close();
    fake.state.w4vendor = true;

    check(!logs.some((l) => /secret-key/.test(l)), 'no stream key in the console');
    check(errors.length === 0, `settings pages: no page errors${errors.length ? ` (${errors.join('; ')})` : ''}`);
  } finally {
    fake.close();
    server.close();
  }
}

// on its own
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { chromium } = await import('playwright');
  let passes = 0;
  let failures = 0;
  const check = (cond, what) => {
    if (cond) passes++;
    else failures++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  };
  const until = async (fn, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try {
        if (await fn()) return true;
      } catch {
        // not yet
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const i = process.argv.indexOf('--shots');
  const browser = await chromium.launch();
  try {
    await settingsTests(browser, { check, until, shots: i > 0 ? process.argv[i + 1] : undefined });
  } catch (err) {
    failures++;
    console.log(`FAIL ${err.stack || err}`);
  } finally {
    await browser.close();
  }
  console.log(`${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}
