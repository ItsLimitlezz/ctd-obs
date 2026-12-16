// CTD OBS Web: Properties form and dialogs (lane W6), every property type, against the fake obs-websocket.
//   node test/properties.mjs                       desktop and phone runs
//   SHOTS=/some/dir node test/properties.mjs       also saves screenshots there
// Exits non-zero if any check fails.

import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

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
async function until(fn, ms = 4000) {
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

const HARNESS = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>W6 harness</title><link rel="stylesheet" href="/app.css"></head>
<body><main id="panel" style="padding:16px"></main>
<script type="module">
import { ObsWs } from '/js/obsws.js';
import * as dlg from '/js/ui/properties-dialog.js';
import * as form from '/js/ui/properties-form.js';
import { panel } from '/js/panels/source-properties.js';
const obs = new ObsWs('ws://' + location.host + '/ws');
await obs.connect('test-pass');
window.ctx = { obs, store: {}, ui: {}, t: (s) => s };
Object.assign(window, { dlg, form, panel });
window.open2 = (fn, ...a) => { window.result = undefined; window.dlg[fn](window.ctx, ...a).then((r) => { window.result = r; }); };
window.ready = true;
</script></body></html>`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
function serve(fake) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__w6.html') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(HARNESS);
      return;
    }
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(webRoot, path === '/' ? 'index.html' : path);
    if (!file.startsWith(webRoot) || file.includes(join(webRoot, 'test'))) {
      res.writeHead(404).end();
      return;
    }
    try {
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws') fake.handleUpgrade(req, socket, head);
    else socket.destroy();
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const D = '.pf-props'; // the open Properties dialog
const row = (name) => `${D} [data-prop="${name}"]`;

async function suite(browser, base, fake, label, contextOpts) {
  const context = await browser.newContext(contextOpts);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/ERR_NAME_NOT_RESOLVED|Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  const phone = label === 'phone';
  const t = (s) => `[${label}] ${s}`;
  const sets = () => fake.calls.filter((c) => c.requestData.requestType === 'SetPropertiesSettings').map((c) => c.requestData.requestData);
  const lastSet = () => sets().at(-1);
  const user = (key) => fake.props.user[key] || {};
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) });
  };
  const open = async (fn, ...args) => {
    await page.evaluate(([f, a]) => window.open2(f, ...a), [fn, args]);
    await page.waitForSelector(`${D} .pf-form`, { timeout: 5000 });
  };
  const closeWith = async (action) => {
    await page.click(`${D} [data-action="${action}"]`);
    return until(async () => (await page.$(D)) === null);
  };

  await page.goto(`${base}__w6.html`);
  await page.waitForFunction(() => window.ready === true);

  // --- Media Source: bool, path, info warning, int sliders with suffix, list, visibility, Cancel reverts ---------------
  await open('openSourceProperties', 'Intro video');
  check((await page.textContent(`${D} .pf-title`)) === "Properties for 'Intro video'", t('dialog titled for the source'));
  check(await until(async () => ((await page.getAttribute(`${D} .pf-preview img`, 'src')) || '').startsWith('data:image/jpeg')), t('live preview thumbnail'));
  check(await page.isChecked(`${row('is_local_file')} input`), t('bool: Local File is on'));
  check(await page.isVisible(row('local_file')), t('path shown for a local file'));
  check(await page.isHidden(row('input')), t('Input hidden for a local file (visible flag)'));
  check((await page.getAttribute(`${row('no_file')} .pf-info`, 'class')).includes('pf-info-warning'), t('text info box: warning'));
  check(await page.isVisible(`${row('speed_percent')} input[type=range]`), t('int slider rendered'));
  check((await page.textContent(`${row('speed_percent')} .pf-suffix`)) === '%', t('int suffix shown'));
  const desc = await page.getAttribute(`${row('close_when_inactive')} input`, 'aria-describedby');
  check(!!desc && (await page.isHidden(`#${desc}`)), t('long description is a hidden help text'));
  check((await page.getAttribute(`${row('close_when_inactive')} .pf-check`, 'title') || '').includes("isn't showing"), t('long description is the tooltip'));
  await page.click(`${row('close_when_inactive')} .pf-help-btn`);
  check(await page.isVisible(`#${desc}`), t('? shows the long description (touch)'));
  if (!phone) await shot('media-source');

  const before = sets().length;
  await page.click(`${row('is_local_file')} label`);
  check(await until(() => lastSet() && lastSet().settings.is_local_file === false), t('a change sends SetPropertiesSettings'));
  check(await until(() => page.isVisible(row('input'))), t('re-rendered from the returned schema: Input shown'));
  check(await page.isHidden(row('local_file')), t('Local File path hidden now'));
  check(await page.isVisible(`${row('reconnect_delay_sec')} input[type=range]`), t('Reconnect Delay slider shown'));
  await page.fill(`${row('reconnect_delay_sec')} input[type=number]`, '30');
  check(await until(() => lastSet().settings.reconnect_delay_sec === 30), t('number box sends the value'));
  check((await page.inputValue(`${row('reconnect_delay_sec')} input[type=range]`)) === '30', t('slider follows the number box'));
  await page.fill(`${row('reconnect_delay_sec')} input[type=number]`, '500');
  await page.press(`${row('reconnect_delay_sec')} input[type=number]`, 'Tab');
  check(await until(() => lastSet().settings.reconnect_delay_sec === 60), t('number clamped to its maximum'));
  await page.selectOption(`${row('color_range')} select`, { label: 'Full' });
  check(await until(() => lastSet().settings.color_range === 2), t('list (int format) sends the number'));
  check(sets().length - before <= 6, t(`changes are batched (${sets().length - before} requests)`));
  check(await closeWith('cancel'), t('Cancel closes'));
  check(await until(() => lastSet().replace === true && Object.keys(lastSet().settings).length === 0), t('Cancel puts the opening settings back (replace)'));
  check(Object.keys(user('source:Intro video')).length === 0, t('fake: settings reverted'));
  check((await page.evaluate(() => window.result)) === 'cancel', t('dialog resolves "cancel"'));

  // --- Browser Source: text debounce + focus kept, multiline, button, path through the file picker, OK keeps --------
  await open('openSourceProperties', 'Overlay');
  const n0 = sets().length;
  await page.click(`${row('url')} input`);
  await page.fill(`${row('url')} input`, '');
  await page.type(`${row('url')} input`, 'https://ctd.example', { delay: 15 });
  check(await until(() => lastSet() && lastSet().settings.url === 'https://ctd.example'), t('text sends after typing stops'));
  check(sets().length - n0 <= 3, t(`typing is debounced (${sets().length - n0} requests for 19 keys)`));
  await page.click(`${row('fps_custom')} label`);
  check(await until(() => page.isVisible(row('fps'))), t('custom FPS shown after re-render'));
  await page.click(`${row('url')} input`);
  await page.press(`${row('url')} input`, 'End');
  await page.type(`${row('url')} input`, '/x', { delay: 10 });
  await page.click(`${row('reroute_audio')} label`);
  await until(() => lastSet().settings.reroute_audio === true);
  await page.click(`${row('url')} input`);
  await page.type(`${row('url')} input`, 'y', { delay: 10 });
  await page.evaluate(() => {
    // force a structure change while the URL field has focus
    document.querySelector('[data-prop="fps_custom"] input').click();
  });
  await page.focus(`${row('url')} input`);
  await page.type(`${row('url')} input`, 'z', { delay: 10 });
  await sleep(600);
  check((await page.evaluate(() => document.activeElement?.closest('[data-prop]')?.dataset.prop)) === 'url', t('focus stays in the field across re-renders'));
  check((await page.inputValue(`${row('url')} input`)).endsWith('/xyz'), t('nothing typed is lost'));
  check(await page.isVisible(`${row('css')} textarea`), t('multiline text is a textarea'));
  await page.click(`${row('refreshnocache')} button`);
  check(await until(() => fake.props.pressed.some((p) => p.property === 'refreshnocache')), t('button calls PressPropertiesButton'));
  await page.click(`${row('is_local_file')} label`);
  check(await until(() => page.isVisible(`${row('no_file')} .pf-info-warning`)), t('warning appears for a local file with none chosen'));
  await page.click(`${row('local_file')} [data-role="browse"]`);
  await page.waitForSelector('.pf-fp[open]');
  check(await until(async () => (await page.$$('.pf-fp-item')).length > 0), t('file picker lists the sandboxed folder'));
  check((await page.$$eval('.pf-fp-item', (els) => els.map((e) => e.textContent))).every((x) => !x.includes('readme.txt')), t('picker filter hides other file types'));
  check((await page.$$('.pf-chip')).length === 2, t('picker shows the server roots'));
  await page.click('.pf-fp-item:has-text("overlays")');
  await page.waitForSelector('.pf-fp-item:has-text("index.html")');
  check((await page.textContent('.pf-fp-path')) === '/media/overlays', t('picker opens a folder'));
  await page.click('.pf-fp-item:has-text("index.html")');
  await page.click('.pf-fp .pf-primary');
  check(await until(() => user('source:Overlay').local_file === '/media/overlays/index.html'), t('picked path is saved'));
  check(await until(async () => (await page.$(row('no_file'))) === null), t('warning goes once a file is chosen'));
  check((await page.inputValue(`${row('local_file')} input`)) === '/media/overlays/index.html', t('path box shows the picked file'));
  if (!phone) await shot('browser-source');
  if (phone) await shot('browser-source');
  check(await closeWith('ok'), t('OK closes'));
  check(user('source:Overlay').url === 'https://ctd.example/xyz' && user('source:Overlay').is_local_file === true, t('OK keeps the changes'));
  check((await page.evaluate(() => window.result)) === 'ok', t('dialog resolves "ok"'));

  // --- Image: path picker filter -----------------------------------------------------------------------------------
  await open('openSourceProperties', 'Lower third');
  await page.click(`${row('file')} [data-role="browse"]`);
  await page.waitForSelector('.pf-fp-item:has-text("logo.png")');
  check((await page.textContent('.pf-fp-path')) === '/media/images', t('picker starts in the current file\'s folder'));
  check((await page.$$('.pf-fp select option')).length === 3, t('picker offers the filter\'s file types'));
  await page.dblclick('.pf-fp-item:has-text("logo.png")');
  check(await until(() => user('source:Lower third').file === '/media/images/logo.png'), t('double-click picks a file'));
  check(await closeWith('ok'), t('Image: OK'));

  // --- Color Source: color_alpha picker + hex + opacity, Defaults ---------------------------------------------------
  await open('openSourceProperties', 'Background');
  check((await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#D1D1D1FF', t('color_alpha shown as hex RGBA'));
  await page.fill(`${row('color')} [data-role="hex"]`, '#ff000080');
  await page.press(`${row('color')} [data-role="hex"]`, 'Tab');
  check(await until(() => user('source:Background').color === 0x800000ff), t('hex sets the OBS ABGR colour'));
  check((await page.inputValue(`${row('color')} [data-role="alpha"]`)) === '128', t('opacity slider follows the hex'));
  check((await page.inputValue(`${row('color')} input[type=color]`)) === '#ff0000', t('colour picker follows the hex'));
  await page.fill(`${row('color')} [data-role="hex"]`, 'nope');
  await page.press(`${row('color')} [data-role="hex"]`, 'Tab');
  check((await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#FF000080', t('a bad hex is refused, not sent'));
  await page.fill(`${row('width')} input`, '1280');
  check(await until(() => user('source:Background').width === 1280), t('int scroller sends'));
  await page.click(`${D} [data-action="defaults"]`);
  check(await until(() => Object.keys(user('source:Background')).length === 0), t('Defaults clears the settings'));
  check(await until(async () => (await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#D1D1D1FF'), t('Defaults re-renders the defaults'));
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$(D)) === null), t('Esc closes (as Cancel)'));
  check(await until(() => user('source:Background').color === undefined && lastSet().replace === true), t('Esc reverts'));

  // --- Text (FreeType 2): font, multiline, enabled flag ---------------------------------------------------------------
  await open('openSourceProperties', 'Title');
  await page.click(`${row('font')} [data-role="flag-bold"]`);
  check(await until(() => (user('source:Title').font || {}).flags === 1), t('font: bold flag'));
  check((await page.getAttribute(`${row('font')} [data-role="flag-bold"]`, 'aria-pressed')) === 'true', t('font flag shows pressed'));
  await page.fill(`${row('font')} [data-role="size"]`, '96');
  await page.press(`${row('font')} [data-role="size"]`, 'Tab');
  check(await until(() => user('source:Title').font.size === 96 && user('source:Title').font.flags === 1), t('font: size kept with flags'));
  await page.fill(`${row('font')} [data-role="value"]`, 'Chakra Petch');
  check(await until(() => user('source:Title').font.face === 'Chakra Petch'), t('font: face'));
  check((await page.evaluate(() => getComputedStyle(document.querySelector('.pf-font-sample')).fontWeight)) === '700', t('font sample shows bold'));
  check(await page.isDisabled(`${row('word_wrap')} input`), t('enabled=false disables the control'));
  await page.fill(`${row('custom_width')} input`, '400');
  check(await until(() => page.isEnabled(`${row('word_wrap')} input`)), t('enabled flag follows the settings'));
  await page.fill(`${row('text')} textarea`, 'Line one\nLine two');
  check(await until(() => user('source:Title').text === 'Line one\nLine two'), t('multiline text keeps new lines'));
  await page.fill(`${row('color1')} [data-role="hex"]`, '#0B8FB0');
  await page.press(`${row('color1')} [data-role="hex"]`, 'Tab');
  check(await until(() => user('source:Title').color1 === (0xff000000 + (0xb0 << 16) + (0x8f << 8) + 0x0b)), t('color (no alpha) keeps alpha 255'));
  check((await page.$(`${row('color1')} [data-role="alpha"]`)) === null, t('plain color has no opacity'));
  if (!phone) await shot('text');
  check(await closeWith('ok'), t('Text: OK'));

  // --- VLC: editable list of files and URLs: add, reorder, remove -------------------------------------------------------
  await open('openSourceProperties', 'Playlist');
  check(await page.isVisible(`${row('empty')} .pf-info-info`), t('text info box: info'));
  await page.fill(`${row('playlist')} [data-role="add-input"]`, 'https://example.invalid/live.m3u8');
  await page.press(`${row('playlist')} [data-role="add-input"]`, 'Enter');
  check(await until(() => (user('source:Playlist').playlist || []).length === 1), t('editable list: add a URL'));
  await page.click(`${row('playlist')} [data-role="add-files"]`);
  await page.waitForSelector('.pf-fp-item:has-text("videos")');
  await page.click('.pf-fp-item:has-text("videos")');
  await page.waitForSelector('.pf-fp-item:has-text("intro.mp4")');
  await page.click('.pf-fp-item:has-text("intro.mp4")');
  await page.click('.pf-fp-item:has-text("loop.mov")');
  await page.click('.pf-fp .pf-primary');
  check(await until(() => user('source:Playlist').playlist.length === 3), t('editable list: add several files'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(1) .pf-icon >> nth=1`);
  check(await until(() => user('source:Playlist').playlist[1].value.includes('live.m3u8')), t('editable list: move down'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(3) .pf-icon >> nth=0`);
  check(await until(() => user('source:Playlist').playlist[1].value === '/media/videos/loop.mov'), t('editable list: move up'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(1) .pf-danger`);
  check(await until(() => user('source:Playlist').playlist.map((x) => x.value).join() === '/media/videos/loop.mov,https://example.invalid/live.m3u8'), t('editable list: remove'));
  await page.click(`${row('subtitle_enable')} label`);
  check(await until(() => page.isVisible(row('subtitle'))), t('VLC: subtitle track appears'));
  check(await closeWith('ok'), t('VLC: OK'));

  // --- Image Slide Show: error info, editable combo, visibility -----------------------------------------------------------
  await open('openSourceProperties', 'Slides');
  check(await page.isVisible(`${row('no_images')} .pf-info-error[role=alert]`), t('text info box: error'));
  await page.fill(`${row('use_custom_size')} input`, '2:1');
  check(await until(() => user('source:Slides').use_custom_size === '2:1'), t('editable combo takes free text'));
  check((await page.$$(`${row('use_custom_size')} datalist option`)).length === 7, t('editable combo offers the items'));
  await page.selectOption(`${row('slide_mode')} select`, { label: 'Manual (Use hotkeys to control slideshow)' });
  check(await until(() => page.isHidden(row('slide_time'))), t('slide time hidden in manual mode'));
  await page.click(`${row('files')} [data-role="add-files"]`);
  await page.waitForSelector('.pf-fp-item:has-text("slide-1.png")');
  await page.click('.pf-fp-item:has-text("slide-1.png")');
  await page.click('.pf-fp .pf-primary');
  check(await until(async () => (await page.$(row('no_images'))) === null), t('error goes once there is an image'));
  if (phone) await shot('slideshow');
  check(await closeWith('ok'), t('Slides: OK'));

  // --- Webcam: frame_rate, checkable group, enabled flags ------------------------------------------------------------------
  await open('openSourceProperties', 'Webcam');
  check(await page.isDisabled(`${row('brightness')} input[type=range]`), t('checkable group off: its controls disabled'));
  await page.click(`${row('camera_controls')} > legend label`);
  check(await until(() => page.isEnabled(`${row('brightness')} input[type=range]`)), t('checkable group on: controls enabled'));
  check(user('source:Webcam').camera_controls === true, t('checkable group saves its own bool'));
  check(await page.isDisabled(`${row('white_balance')} input[type=range]`), t('white balance disabled while automatic'));
  await page.click(`${row('white_balance_automatic')} label`);
  check(await until(() => page.isEnabled(`${row('white_balance')} input[type=range]`)), t('white balance enabled when not automatic'));
  await page.locator(`${row('brightness')} input[type=range]`).fill('20');
  check(await until(() => user('source:Webcam').brightness === 20), t('int slider sends'));
  await page.selectOption(`${row('framerate')} select`, '__custom');
  check(await until(() => page.isVisible(`${row('framerate')} [data-role="num"]`)), t('frame rate: custom shows numerator/denominator'));
  await page.fill(`${row('framerate')} [data-role="num"]`, '30000');
  await page.fill(`${row('framerate')} [data-role="den"]`, '1001');
  check(await until(() => JSON.stringify(user('source:Webcam').framerate) === '{"numerator":30000,"denominator":1001}'), t('frame rate: custom saved'));
  check((await page.textContent(`${row('framerate')} .pf-fps-out`)).startsWith('29.97'), t('frame rate: shows fps'));
  await page.fill(`${row('framerate')} [data-role="den"]`, '100');
  check(await until(async () => (await page.textContent(`${row('framerate')} .pf-fps-out`)).includes('out of range')), t('frame rate: out of range flagged'));
  check(user('source:Webcam').framerate.denominator === 1001, t('frame rate: out of range not sent'));
  await page.selectOption(`${row('framerate')} select`, 'highest');
  check(await until(() => user('source:Webcam').framerate === 'highest'), t('frame rate: option saved'));
  check(await closeWith('ok'), t('Webcam: OK'));

  // --- filters: Color Correction (float sliders, suffix), Chroma Key (visibility) ------------------------------------------
  await open('openFilterProperties', 'CTD cam A', 'Color Correction');
  check((await page.textContent(`${D} .pf-title`)) === 'Filter: Color Correction', t('filter dialog titled'));
  check((await page.textContent(`${row('hue_shift')} .pf-suffix`)) === '°', t('float suffix'));
  await page.locator(`${row('gamma')} input[type=range]`).fill('1.5');
  check(await until(() => user('filter:CTD cam A/Color Correction').gamma === 1.5), t('float slider sends'));
  check((await page.inputValue(`${row('gamma')} input[type=number]`)) === '1.50', t('float shown with the step\'s decimals'));
  check(await closeWith('ok'), t('Color Correction: OK'));
  await open('openFilterProperties', 'CTD cam A', 'Chroma Key');
  check(await page.isHidden(row('key_color')), t('Chroma Key: key colour hidden for green'));
  await page.selectOption(`${row('key_color_type')} select`, { label: 'Custom' });
  check(await until(() => page.isVisible(row('key_color'))), t('Chroma Key: key colour shown for custom'));
  if (!phone) await shot('chroma-key');
  check(await closeWith('cancel'), t('Chroma Key: Cancel'));
  check(await until(() => user('filter:CTD cam A/Chroma Key').key_color_type === undefined), t('Chroma Key: reverted'));

  // --- x264 encoder: nested groups, rate control visibility --------------------------------------------------------------
  await open('openEncoderProperties', { encoderId: 'obs_x264' });
  check(await page.isVisible(`${row('rate_group')} ${'.pf-group-body'} [data-prop="bitrate"]`), t('x264: bitrate inside the Rate Control group'));
  await page.selectOption(`${row('rate_control')} select`, 'CRF');
  check(await until(() => page.isVisible(row('crf'))), t('x264: CRF shows the CRF slider'));
  check(await page.isHidden(row('bitrate')), t('x264: CRF hides bitrate'));
  check(await page.isDisabled(`${row('threads')} input`), t('x264: nested group inside an unchecked group is disabled'));
  await page.click(`${row('advanced')} > legend label`);
  check(await until(() => page.isEnabled(`${row('threads')} input`)), t('x264: nested group enabled with its parent'));
  check((await page.$$(`${row('advanced')} .pf-nested`)).length === 1, t('x264: nested group rendered'));
  if (!phone) await shot('x264');
  check(await closeWith('ok'), t('x264: OK'));

  // --- service: passwords masked, URL button ---------------------------------------------------------------------------------
  fake.props.user['service:rtmp_custom'] = { key: 'live_secret_key_123' };
  await open('openServiceProperties', { serviceType: 'rtmp_custom' });
  check((await page.getAttribute(`${row('key')} input`, 'type')) === 'password', t('stream key masked'));
  check((await page.getAttribute(`${row('password')} input`, 'type')) === 'password', t('password masked'));
  check(!(await page.evaluate(() => document.querySelector('.pf-props').outerHTML)).includes('live_secret_key_123'), t('the key is in no attribute or text'));
  await context.route('https://example.invalid/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'key page' }));
  const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 3000 }).catch(() => null), page.click(`${row('get_key')} button`)]);
  if (popup) await popup.waitForLoadState().catch(() => {});
  check(popup && popup.url().startsWith('https://example.invalid/stream-key'), t('URL button opens the link in a new tab'));
  if (popup) await popup.close();
  check(await closeWith('cancel'), t('service: Cancel'));

  // --- transitions -------------------------------------------------------------------------------------------------------------
  await open('openTransitionProperties', 'Slide');
  await page.click(`${row('direction')} label:has-text("Up")`);
  check(await until(() => user('transition:Slide').direction === 'up'), t('radio list sends'));
  check(await closeWith('ok'), t('Slide: OK'));
  await open('openTransitionProperties', 'Fade');
  check((await page.textContent(`${D} .pf-empty`)) === 'No properties available', t('no properties: says so'));
  check(await closeWith('ok'), t('Fade: OK'));

  // --- errors: a missing object shows a message, not a broken form -------------------------------------------------------------
  await page.evaluate(() => window.open2('openSourceProperties', 'Ghost'));
  check(await until(async () => (await page.textContent(`${D} .pf-body`)).includes('No such source')), t('unknown source: error shown'));
  check(await page.isDisabled(`${D} [data-action="ok"]`), t('unknown source: OK disabled'));
  await page.keyboard.press('Escape');
  await until(async () => (await page.$(D)) === null);

  // --- the renderer alone: unknown types left out, server text never HTML -------------------------------------------------------
  const unsafe = await page.evaluate(async () => {
    const api = {
      get: async () => ({ settings: {}, defaults: { a: '<b>x</b>' }, properties: [
        { name: 'a', type: 'text', description: '<img src=x onerror="window.__xss=1">' },
        { name: 'b', type: 'hologram', description: 'unknown' },
        { name: 'c', type: 'list', description: 'Empty list', items: [] },
      ] }),
      set: async () => ({}),
    };
    const f = window.form.createPropertiesForm(null, {}, { api });
    document.body.append(f.el);
    await f.load();
    await new Promise((r) => setTimeout(r, 50));
    const out = { rows: f.el.querySelectorAll('[data-prop]').length, label: f.el.querySelector('.pf-label').textContent, xss: window.__xss, emptyDisabled: f.el.querySelector('[data-prop="c"] select').disabled };
    f.destroy();
    return out;
  });
  check(unsafe.rows === 2 && unsafe.xss === undefined && unsafe.label.startsWith('<img'), t('unknown types skipped; descriptions shown as text'));
  check(unsafe.emptyDisabled, t('an empty list is disabled, not broken'));

  // --- layout: phone sheet / desktop modal, targets, labels -----------------------------------------------------------------------
  await open('openSourceProperties', 'Intro video');
  await page.waitForFunction(() => document.querySelector('.pf-props').getAnimations().every((a) => a.playState === 'finished'));
  const box = await page.locator(D).boundingBox();
  const vp = page.viewportSize();
  if (phone) check(Math.abs(box.width - vp.width) < 2 && Math.abs(box.height - vp.height) < 2, t(`full-screen sheet (${box.width}×${box.height})`));
  else check(box.width <= 760 && box.width < vp.width - 100, t(`centred modal (${box.width}px wide)`));
  const small = await page.$$eval(`${D} button, ${D} select, ${D} input:not([type=checkbox]):not([type=radio]), ${D} .pf-check`, (els) =>
    els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.className || e.tagName));
  check(small.length === 0, t(`every target at least 44px tall${small.length ? ` (${small.join(', ')})` : ''}`));
  const unnamed = await page.$$eval(`${D} input, ${D} select, ${D} textarea, ${D} button`, (els) =>
    els.filter((e) => e.offsetParent && !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !(e.tagName === 'BUTTON' && e.textContent.trim())).map((e) => e.outerHTML.slice(0, 80)));
  check(unnamed.length === 0, t(`every control has a name${unnamed.length ? ` (${unnamed.join(' | ')})` : ''}`));
  if (phone) {
    const labelAbove = await page.evaluate(() => {
      const r = document.querySelector('.pf-props [data-prop="color_range"]');
      return r.querySelector('.pf-label').getBoundingClientRect().bottom <= r.querySelector('select').getBoundingClientRect().top + 1;
    });
    check(labelAbove, t('phone: labels above their controls'));
    await shot('media-source');
  } else {
    const aligned = await page.evaluate(() => {
      const xs = [...document.querySelectorAll('.pf-props .pf-form > .pf-row:not(.pf-type-bool):not(.pf-wide) .pf-field')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().left));
      return xs.length > 2 && xs.every((x) => x === xs[0]);
    });
    check(aligned, t('desktop: controls line up in one column'));
  }
  await closeWith('cancel');

  // --- the panel ------------------------------------------------------------------------------------------------------------------
  await page.evaluate(() => window.panel.mount(document.getElementById('panel'), window.ctx));
  check(await until(async () => (await page.$$('#panel .pf-source-row')).length === 3), t('panel lists the inputs'));
  await page.click('#panel button[data-source="Mic"]');
  await page.waitForSelector(`${D} .pf-form`);
  check(await page.isVisible(`${row('device_id')} select`), t('panel opens a source\'s Properties'));
  check(await until(async () => page.isHidden(`${D} .pf-preview`)), t('no picture for an audio source: preview hidden'));
  await closeWith('ok');
  await page.evaluate(() => window.panel.unmount());

  check(errors.length === 0, t(`no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`));
  await context.close();
}

const browser = await chromium.launch();
const fake = createFakeObs({ password: 'test-pass' });
const server = await serve(fake);
const base = `http://127.0.0.1:${server.address().port}/`;
try {
  await suite(browser, base, fake, 'desktop', { viewport: { width: 1280, height: 860 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  // a fresh fake state for the phone run
  for (const k of Object.keys(fake.props.user)) delete fake.props.user[k];
  fake.props.pressed.length = 0;
  await suite(browser, base, fake, 'phone', { ...devices['iPhone 13'] });
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack || err}`);
} finally {
  await browser.close();
  fake.close();
  server.close();
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
