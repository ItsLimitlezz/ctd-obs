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
import { createRequire } from 'node:module';
import { createFakeObs } from './fake-obs.mjs';

const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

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

// the shell's CSS and CSP, so a style attribute or an inline script would fail the run
const HARNESS = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:">
<title>W6 harness</title>
<link rel="stylesheet" href="css/tokens.css"><link rel="stylesheet" href="css/base.css">
<link rel="stylesheet" href="css/components.css"><link rel="stylesheet" href="css/properties-form.css"></head>
<body><main id="panel"></main><div id="layers"></div><script type="module" src="__w6.js"></script></body></html>`;
const HARNESS_JS = `
import { ObsWs } from './js/core/obsws.js';
import * as ui from './js/ui/index.js';
import * as form from './js/ui/properties-form.js';
import { panel } from './js/panels/source-properties.js';
const obs = new ObsWs(new URL('ws', location.href).href);
await obs.connect('test-pass');
window.ctx = { obs, store: {}, ui, t: (s) => s };
Object.assign(window, { ui, form, panel });
window.open2 = (fn, ...a) => { window.result = undefined; ui[fn](window.ctx, ...a).then((r) => { window.result = r; }); };
window.ready = true;
`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
function serve(fake) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__w6.html') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(HARNESS);
      return;
    }
    if (url.pathname === '/__w6.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(HARNESS_JS);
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
    if (/Content Security Policy/i.test(m.text())) errors.push(`CSP: ${m.text()}`);
  });
  const phone = label === 'phone';
  const t = (s) => `[${label}] ${s}`;
  const sets = () => fake.calls.filter((c) => c.requestData.requestType === 'SetPropertiesSettings').map((c) => c.requestData.requestData);
  const lastSet = () => sets().at(-1);
  const user = (key) => fake.props.user[key] || {};
  const shot = async (name) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-${name}.png`) });
  };
  // axe (WCAG 2.2 AA, as W8's ux-audit.mjs) on the open dialog: no serious or critical violations
  const axe = async (what) => {
    await sleep(250);
    if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(axeSource); // evaluate, not a script tag: the CSP holds
    const res = await page.evaluate(async () => {
      const r = await window.axe.run(document.querySelector('.modal') || document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      });
      return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`);
    });
    check(res.length === 0, t(`axe: ${what} has no serious violations${res.length ? ` (${res.join(' | ')})` : ''}`));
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
  check((await page.textContent(`${D} .modal-title`)) === "Properties for 'Intro video'", t('dialog titled for the source'));
  check(await page.isVisible(`${D} .pf-stripe`), t('brand stripe on the dialog'));
  check(await until(async () => ((await page.getAttribute(`${D} .pf-preview img`, 'src')) || '').startsWith('data:image/jpeg')), t('live preview thumbnail'));
  check(await page.isChecked(`${row('is_local_file')} input`), t('bool: Local File is on'));
  check((await page.getAttribute(`${row('is_local_file')} input`, 'role')) === 'switch', t('bool is the shell switch'));
  check(await page.isVisible(row('local_file')), t('path shown for a local file'));
  check(await page.isHidden(row('input')), t('Input hidden for a local file (visible flag)'));
  check(await page.isVisible(`${row('no_file')} .pf-info-warning`), t('text info box: warning'));
  check((await page.textContent(`${row('no_file')} .pf-info`)).includes('Choose a file to play.'), t('info text is the description'));
  check(await page.isVisible(`${row('speed_percent')} input[type=range]`), t('int slider rendered'));
  check((await page.textContent(`${row('speed_percent')} .unit`)) === '%', t('int suffix shown'));
  const desc = await page.getAttribute(`${row('close_when_inactive')} input`, 'aria-describedby');
  check(!!desc && (await page.isVisible(`#${desc}`)) && (await page.textContent(`#${desc}`)).includes("isn't showing"), t('long description shown as help text under the control'));
  const labelAbove = await page.evaluate(() => {
    const r = document.querySelector('.pf-props [data-prop="color_range"]');
    return r.querySelector('.field-label').getBoundingClientRect().bottom <= r.querySelector('select').getBoundingClientRect().top + 1;
  });
  check(labelAbove, t('label above its control'));
  if (!phone) await shot('media-source');
  await axe('Media Source');

  const before = sets().length;
  await page.click(`${row('is_local_file')} label`);
  check(await until(() => lastSet() && lastSet().settings.is_local_file === false), t('a change sends SetPropertiesSettings'));
  check(await until(() => page.isVisible(row('input'))), t('re-rendered from the returned schema: Input shown'));
  check(await page.isHidden(row('local_file')), t('Local File path hidden now'));
  await page.fill(`${row('reconnect_delay_sec')} input[type=number]`, '30');
  check(await until(() => lastSet().settings.reconnect_delay_sec === 30), t('number box sends the value'));
  check((await page.inputValue(`${row('reconnect_delay_sec')} input[type=range]`)) === '30', t('slider follows the number box'));
  await page.fill(`${row('reconnect_delay_sec')} input[type=number]`, '500');
  await page.press(`${row('reconnect_delay_sec')} input[type=number]`, 'Tab');
  check(await until(() => lastSet().settings.reconnect_delay_sec === 60), t('number clamped to its maximum'));
  await page.selectOption(`${row('color_range')} select`, { label: 'Full' });
  check(await until(() => lastSet().settings.color_range === 2), t('list (int format) sends the number'));
  const n0 = sets().length;
  await page.click(`${row('input')} input`);
  await page.type(`${row('input')} input`, 'srt://cam.example:9000', { delay: 15 });
  check(await until(() => lastSet().settings.input === 'srt://cam.example:9000'), t('text sends after typing stops'));
  check(sets().length - n0 <= 3, t(`typing is debounced (${sets().length - n0} requests for 22 keys)`));
  check(sets().length - before <= 9, t(`changes are batched (${sets().length - before} requests)`));
  check(await closeWith('cancel'), t('Cancel closes'));
  check(await until(() => lastSet().revertEdit && Object.keys(user('input:Intro video')).length === 0), t('Cancel reverts through the edit snapshot (revertEdit)'));
  check((await page.evaluate(() => window.result)) === 'cancel', t('dialog resolves "cancel"'));

  // --- Browser Source: defers updates (sent on OK), live visibility by preview, multiline, button, picker ----------
  await open('openSourceProperties', 'Overlay');
  const b0 = sets().length;
  await page.fill(`${row('url')} input`, 'https://ctd.example/overlay');
  await page.click(`${row('fps_custom')} label`);
  check(await until(() => page.isVisible(row('fps'))), t('deferred: visibility still follows the form'));
  check(sets().length === b0, t('deferred: nothing sent before OK'));
  check(await page.isVisible(`${row('css')} textarea`), t('multiline text is a textarea'));
  await page.click(`${row('refreshnocache')} button`);
  check(await until(() => fake.props.pressed.some((p) => p.property === 'refreshnocache')), t('button calls PressPropertiesButton'));
  await page.click(`${row('is_local_file')} label`);
  check(await until(() => page.isVisible(`${row('no_file')} .pf-info-warning`)), t('warning appears for a local file with none chosen'));
  await page.click(`${row('local_file')} [data-role="browse"]`);
  await page.waitForSelector('.pf-fp');
  check(await until(async () => (await page.$$('.pf-fp-item')).length > 0), t('file picker lists the sandboxed folder'));
  check((await page.$$eval('.pf-fp-item', (els) => els.map((e) => e.textContent))).every((x) => !x.includes('readme.txt')), t('picker filter hides other file types'));
  check((await page.$$('.pf-chip')).length === 2, t('picker shows the server roots'));
  await axe('file picker');
  await page.click('.pf-fp-item:has-text("overlays")');
  await page.waitForSelector('.pf-fp-item:has-text("index.html")');
  check((await page.textContent('.pf-fp-path')) === '/media/overlays', t('picker opens a folder'));
  await page.click('.pf-fp-item:has-text("index.html")');
  await page.click('.pf-fp [data-action="choose"]');
  check(await until(async () => (await page.inputValue(`${row('local_file')} input`)) === '/media/overlays/index.html'), t('path box shows the picked file'));
  check(await until(async () => (await page.$(row('no_file'))) === null), t('warning goes once a file is chosen'));
  await shot('browser-source');
  await axe('Browser Source');
  check(await closeWith('ok'), t('OK closes'));
  const ov = user('input:Overlay');
  check(ov.url === 'https://ctd.example/overlay' && ov.is_local_file === true && ov.local_file === '/media/overlays/index.html' && ov.fps_custom === true, t('deferred: OK sends every change'));
  check((await page.evaluate(() => window.result)) === 'ok', t('dialog resolves "ok"'));

  // --- Image: picker filter, a path outside the server's folders is refused on the field ---------------------------
  await open('openSourceProperties', 'Lower third');
  await page.fill(`${row('file')} input`, '/etc/passwd');
  check(await until(async () => (await page.textContent(`${row('file')} .pf-field-error`).catch(() => '')).includes("outside the server's folders")), t('path outside the roots: error under the field'));
  check((await page.getAttribute(`${row('file')} input`, 'aria-invalid')) === 'true', t('the field is marked invalid'));
  await page.click(`${D} [data-action="ok"]`);
  await sleep(300);
  check((await page.$(D)) !== null && (await page.isVisible(`${D} .pf-error`)), t('OK refused while OBS refuses the path: dialog stays open'));
  await page.click(`${row('file')} [data-role="browse"]`);
  await page.waitForSelector('.pf-fp-item:has-text("Media")');
  check((await page.textContent('.pf-fp-status')).includes("Can't open this folder"), t('picker: a folder outside the roots falls back to the roots'));
  await page.click('.pf-fp-item:has-text("Media")');
  await page.waitForSelector('.pf-fp-item:has-text("images")');
  await page.click('.pf-fp-item:has-text("images")');
  await page.waitForSelector('.pf-fp-item:has-text("logo.png")');
  check((await page.$$('.pf-fp select option')).length === 3, t('picker offers the filter\'s file types'));
  await page.dblclick('.pf-fp-item:has-text("logo.png")');
  check(await until(() => user('input:Lower third').file === '/media/images/logo.png'), t('double-click picks a file'));
  check(await until(async () => (await page.$(`${row('file')} .pf-field-error`)) === null), t('field error clears'));
  check(await closeWith('ok'), t('Image: OK'));

  // --- Color Source: color_alpha picker + hex + opacity, Defaults, Esc -----------------------------------------------
  await open('openSourceProperties', 'Background');
  check((await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#D1D1D1FF', t('color_alpha shown as hex RGBA'));
  await page.fill(`${row('color')} [data-role="hex"]`, '#ff000080');
  await page.press(`${row('color')} [data-role="hex"]`, 'Tab');
  check(await until(() => user('input:Background').color === 0x800000ff), t('hex sets the OBS ABGR colour'));
  check((await page.inputValue(`${row('color')} [data-role="alpha"]`)) === '128', t('opacity slider follows the hex'));
  check((await page.inputValue(`${row('color')} input[type=color]`)) === '#ff0000', t('colour picker follows the hex'));
  await page.fill(`${row('color')} [data-role="hex"]`, 'nope');
  await page.press(`${row('color')} [data-role="hex"]`, 'Tab');
  check((await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#FF000080', t('a bad hex is refused, not sent'));
  await page.fill(`${row('width')} input`, '1280');
  check(await until(() => user('input:Background').width === 1280), t('int scroller sends'));
  await page.click(`${D} [data-action="defaults"]`);
  check(await until(() => user('input:Background').color === 0xffd1d1d1 && user('input:Background').width === 1920 && lastSet().replace === true), t('Defaults sends the defaults with replace'));
  check(await until(async () => (await page.inputValue(`${row('color')} [data-role="hex"]`)) === '#D1D1D1FF'), t('Defaults re-renders the defaults'));
  await page.fill(`${row('height')} input`, '720');
  await until(() => user('input:Background').height === 720);
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$(D)) === null), t('Esc closes (as Cancel)'));
  check(await until(() => user('input:Background').height === undefined && user('input:Background').color === undefined), t('Esc reverts (even past Defaults)'));

  // --- Text (FreeType 2): font, multiline, enabled flag, focus kept across a re-render -----------------------------
  await open('openSourceProperties', 'Title');
  await page.click(`${row('font')} [data-role="flag-bold"]`);
  check(await until(() => (user('input:Title').font || {}).flags === 1), t('font: bold flag'));
  check((await page.getAttribute(`${row('font')} [data-role="flag-bold"]`, 'aria-pressed')) === 'true', t('font flag shows pressed'));
  await page.fill(`${row('font')} [data-role="size"]`, '96');
  await page.press(`${row('font')} [data-role="size"]`, 'Tab');
  check(await until(() => user('input:Title').font.size === 96 && user('input:Title').font.flags === 1), t('font: size kept with flags'));
  await page.fill(`${row('font')} [data-role="value"]`, 'Chakra Petch');
  check(await until(() => user('input:Title').font.face === 'Chakra Petch'), t('font: face'));
  check((await page.evaluate(() => getComputedStyle(document.querySelector('.pf-font-sample')).fontWeight)) === '700', t('font sample shows bold'));
  check(await page.isDisabled(`${row('word_wrap')} input`), t('enabled=false disables the control'));
  await page.fill(`${row('text')} textarea`, 'Line one');
  await page.focus(`${row('text')} textarea`);
  await page.press(`${row('text')} textarea`, 'End');
  await page.evaluate(() => {
    // another control changes the schema (word wrap becomes enabled) while the user is in the text box
    const w = document.querySelector('.pf-props [data-prop="custom_width"] input');
    w.value = '400';
    w.dispatchEvent(new Event('change'));
    document.querySelector('.pf-props [data-prop="text"] textarea').focus();
  });
  await page.keyboard.type('\nLine two', { delay: 20 });
  check(await until(() => page.isEnabled(`${row('word_wrap')} input`)), t('enabled flag follows the settings'));
  await sleep(600);
  check((await page.evaluate(() => document.activeElement?.closest('[data-prop]')?.dataset.prop)) === 'text', t('focus stays in the field across re-renders'));
  check(await until(() => user('input:Title').text === 'Line one\nLine two'), t('nothing typed is lost; new lines kept'));
  await page.fill(`${row('color1')} [data-role="hex"]`, '#0B8FB0');
  await page.press(`${row('color1')} [data-role="hex"]`, 'Tab');
  check(await until(() => user('input:Title').color1 === (0xff000000 + (0xb0 << 16) + (0x8f << 8) + 0x0b)), t('color (no alpha) keeps alpha 255'));
  check((await page.$(`${row('color1')} [data-role="alpha"]`)) === null, t('plain color has no opacity'));
  if (!phone) await shot('text');
  await axe('Text');
  check(await closeWith('ok'), t('Text: OK'));

  // --- VLC: editable list of files and URLs: add, reorder, remove -------------------------------------------------------
  await open('openSourceProperties', 'Playlist');
  check(await page.isVisible(`${row('empty')} .pf-info-info`), t('text info box: normal'));
  await page.fill(`${row('playlist')} [data-role="add-input"]`, 'https://example.invalid/live.m3u8');
  await page.press(`${row('playlist')} [data-role="add-input"]`, 'Enter');
  check(await until(() => (user('input:Playlist').playlist || []).length === 1), t('editable list: add a URL'));
  check((await page.$$('.pf-fp-list [role]')).length === 0, t('picker list: plain buttons, no listbox roles'));
  await page.click(`${row('playlist')} [data-role="add-files"]`);
  await page.waitForSelector('.pf-fp-item:has-text("videos")');
  await page.click('.pf-fp-item:has-text("videos")');
  await page.waitForSelector('.pf-fp-item:has-text("intro.mp4")');
  await page.click('.pf-fp-item:has-text("intro.mp4")');
  await page.click('.pf-fp-item:has-text("loop.mov")');
  await page.click('.pf-fp [data-action="choose"]');
  check(await until(() => user('input:Playlist').playlist.length === 3), t('editable list: add several files'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(1) .btn-icon >> nth=1`);
  check(await until(() => user('input:Playlist').playlist[1].value.includes('live.m3u8')), t('editable list: move down'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(3) .btn-icon >> nth=0`);
  check(await until(() => user('input:Playlist').playlist[1].value === '/media/videos/loop.mov'), t('editable list: move up'));
  await page.click(`${row('playlist')} .pf-elist-item:nth-child(1) .pf-danger`);
  check(await until(() => user('input:Playlist').playlist.map((x) => x.value).join() === '/media/videos/loop.mov,https://example.invalid/live.m3u8'), t('editable list: remove'));
  await page.click(`${row('subtitle_enable')} label`);
  check(await until(() => page.isVisible(row('subtitle'))), t('VLC: subtitle track appears'));
  check(await closeWith('ok'), t('VLC: OK'));

  // --- Image Slide Show: error info, editable combo, visibility -----------------------------------------------------------
  await open('openSourceProperties', 'Slides');
  check(await page.isVisible(`${row('no_images')} .pf-info-error[role=alert]`), t('text info box: error'));
  await page.fill(`${row('use_custom_size')} input`, '2:1');
  check(await until(() => user('input:Slides').use_custom_size === '2:1'), t('editable combo takes free text'));
  check((await page.$$(`${row('use_custom_size')} datalist option`)).length === 7, t('editable combo offers the items'));
  await page.selectOption(`${row('slide_mode')} select`, { label: 'Manual (Use hotkeys to control slideshow)' });
  check(await until(() => page.isHidden(row('slide_time'))), t('slide time hidden in manual mode'));
  await page.click(`${row('files')} [data-role="add-files"]`);
  await page.waitForSelector('.pf-fp-item:has-text("slide-1.png")');
  await page.click('.pf-fp-item:has-text("slide-1.png")');
  await page.click('.pf-fp [data-action="choose"]');
  check(await until(async () => (await page.$(row('no_images'))) === null), t('error goes once there is an image'));
  const overflow = await page.evaluate(() => {
    const b = document.querySelector('.pf-props .modal-body');
    return b.scrollWidth - b.clientWidth;
  });
  check(overflow <= 0, t(`no sideways overflow (${overflow}px)`));
  if (phone) await shot('slideshow');
  await axe('Image Slide Show');
  check(await closeWith('ok'), t('Slides: OK'));

  // --- Webcam: frame_rate, checkable group, enabled flags ------------------------------------------------------------------
  await open('openSourceProperties', 'Webcam');
  check(await page.isDisabled(`${row('brightness')} input[type=range]`), t('checkable group off: its controls disabled'));
  await page.click(`${row('camera_controls')} > legend label`);
  check(await until(() => page.isEnabled(`${row('brightness')} input[type=range]`)), t('checkable group on: controls enabled'));
  check(user('input:Webcam').camera_controls === true, t('checkable group saves its own bool'));
  check(await page.isDisabled(`${row('white_balance')} input[type=range]`), t('white balance disabled while automatic'));
  await page.click(`${row('white_balance_automatic')} label`);
  check(await until(() => page.isEnabled(`${row('white_balance')} input[type=range]`)), t('white balance enabled when not automatic'));
  await page.locator(`${row('brightness')} input[type=range]`).fill('20');
  check(await until(() => user('input:Webcam').brightness === 20), t('int slider sends'));
  await page.selectOption(`${row('framerate')} select`, '__custom');
  check(await until(() => page.isVisible(`${row('framerate')} [data-role="num"]`)), t('frame rate: custom shows numerator/denominator'));
  await page.fill(`${row('framerate')} [data-role="num"]`, '30000');
  await page.fill(`${row('framerate')} [data-role="den"]`, '1001');
  check(await until(() => JSON.stringify(user('input:Webcam').framerate) === '{"numerator":30000,"denominator":1001}'), t('frame rate: custom saved'));
  await axe('Webcam');
  check((await page.textContent(`${row('framerate')} .pf-fps-out`)).startsWith('29.97'), t('frame rate: shows fps'));
  await page.fill(`${row('framerate')} [data-role="den"]`, '100');
  check(await until(async () => (await page.textContent(`${row('framerate')} .pf-fps-out`)).includes('out of range')), t('frame rate: out of range flagged'));
  check(user('input:Webcam').framerate.denominator === 1001, t('frame rate: out of range not sent'));
  await page.selectOption(`${row('framerate')} select`, 'highest');
  check(await until(() => user('input:Webcam').framerate.option === 'highest'), t('frame rate: option saved'));
  check(await closeWith('ok'), t('Webcam: OK'));

  // --- filters: Color Correction (float sliders, suffix), Chroma Key (visibility) ------------------------------------------
  await open('openFilterProperties', 'CTD cam A', 'Color Correction');
  check((await page.textContent(`${D} .modal-title`)) === 'Filter: Color Correction', t('filter dialog titled'));
  check((await page.textContent(`${row('hue_shift')} .unit`)) === '°', t('float suffix'));
  await page.locator(`${row('gamma')} input[type=range]`).fill('1.5');
  check(await until(() => user('filter:CTD cam A/Color Correction').gamma === 1.5), t('float slider sends'));
  check((await page.inputValue(`${row('gamma')} input[type=number]`)) === '1.50', t('float shown with the step\'s decimals'));
  check((await page.evaluate(() => getComputedStyle(document.querySelector('.pf-props [data-prop="gamma"] input[type=number]')).fontFamily)).includes('monospace'), t('numeric values in the mono face'));
  check(await closeWith('ok'), t('Color Correction: OK'));
  await open('openFilterProperties', 'CTD cam A', 'Chroma Key');
  check(await page.isHidden(row('key_color')), t('Chroma Key: key colour hidden for green'));
  await axe('Chroma Key');
  await page.selectOption(`${row('key_color_type')} select`, { label: 'Custom' });
  check(await until(() => page.isVisible(row('key_color'))), t('Chroma Key: key colour shown for custom'));
  if (!phone) await shot('chroma-key');
  check(await closeWith('cancel'), t('Chroma Key: Cancel'));
  check(await until(() => user('filter:CTD cam A/Chroma Key').key_color_type === undefined), t('Chroma Key: reverted'));

  // --- x264 encoder: nested groups, rate control visibility --------------------------------------------------------------
  await open('openEncoderProperties', { outputName: 'adv_stream' });
  check(await page.isVisible(`${row('rate_group')} .pf-group-body [data-prop="bitrate"]`), t('x264: bitrate inside the Rate Control group'));
  await page.selectOption(`${row('rate_control')} select`, 'CRF');
  check(await until(() => page.isVisible(row('crf'))), t('x264: CRF shows the CRF slider'));
  check(await page.isHidden(row('bitrate')), t('x264: CRF hides bitrate'));
  check(await page.isDisabled(`${row('threads')} input`), t('x264: nested group inside an unchecked group is disabled'));
  await page.click(`${row('advanced')} > legend label`);
  check(await until(() => page.isEnabled(`${row('threads')} input`)), t('x264: nested group enabled with its parent'));
  check((await page.$$(`${row('advanced')} .pf-nested`)).length === 1, t('x264: nested group rendered'));
  if (!phone) await shot('x264');
  await axe('x264');
  check(await closeWith('ok'), t('x264: OK'));

  // --- service: secrets masked, reveal through RevealStreamKey, URL button --------------------------------------------------
  fake.props.user['service:'] = { key: 'live_secret_key_123', password: 'hunter2-secret' };
  await open('openServiceProperties', {});
  check((await page.getAttribute(`${row('key')} input`, 'type')) === 'password', t('stream key masked'));
  check((await page.getAttribute(`${row('password')} input`, 'type')) === 'password', t('password masked'));
  check((await page.inputValue(`${row('key')} input`)) === '' && (await page.getAttribute(`${row('key')} input`, 'placeholder')).includes('Saved'), t('a saved key is never put in the page'));
  check(!/live_secret_key_123|hunter2-secret|•{8}/.test(await page.evaluate(() => document.querySelector('.pf-props').outerHTML)), t('no secret (or mask) in any attribute or text'));
  await axe('Stream service');
  await page.click(`${row('key')} [data-role="reveal"]`);
  check(await until(async () => (await page.inputValue(`${row('key')} input`)) === 'live_secret_key_123'), t('Show asks RevealStreamKey'));
  check((await page.getAttribute(`${row('key')} input`, 'type')) === 'text' && (await page.getAttribute(`${row('key')} [data-role="reveal"]`, 'aria-pressed')) === 'true', t('Show reveals; button pressed'));
  await page.click(`${row('key')} [data-role="reveal"]`);
  check((await page.getAttribute(`${row('key')} input`, 'type')) === 'password', t('Hide masks again'));
  await page.click(`${row('use_auth')} > legend label`);
  await until(() => page.isEnabled(`${row('password')} input`));
  await page.click(`${row('password')} [data-role="reveal"]`);
  check((await page.getAttribute(`${row('password')} input`, 'type')) === 'password' && !(await page.inputValue(`${row('password')} input`)), t('other saved passwords can only be replaced'));
  await context.route('https://example.invalid/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'key page' }));
  const [popup] = await Promise.all([context.waitForEvent('page', { timeout: 3000 }).catch(() => null), page.click(`${row('get_key')} button`)]);
  if (popup) await popup.waitForLoadState().catch(() => {});
  check(popup && popup.url().startsWith('https://example.invalid/stream-key'), t('URL button opens the link it is given'));
  if (popup) await popup.close();
  const s0 = sets().length;
  await page.fill(`${row('key')} input`, 'typed-new-key-456');
  await sleep(700);
  check(!sets().slice(s0).some((x) => 'key' in x.settings), t('a typed secret is not sent before OK'));
  check(await closeWith('cancel'), t('service: Cancel'));
  check(fake.props.user['service:'].key === 'live_secret_key_123', t('the key survives a Cancel'));
  await open('openServiceProperties', {});
  await page.fill(`${row('key')} input`, 'typed-new-key-456');
  check(await closeWith('ok'), t('service: OK'));
  check(fake.props.user['service:'].key === 'typed-new-key-456' && lastSet().endEdit, t('OK sends the typed secret and ends the edit'));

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
  check(await until(async () => (await page.textContent(`${D} .modal-body`)).includes('No such source')), t('unknown source: error shown'));
  check(await page.isDisabled(`${D} [data-action="ok"]`), t('unknown source: OK disabled'));
  await page.keyboard.press('Escape');
  await until(async () => (await page.$(D)) === null);

  // --- the renderer alone: unknown types left out, server text never HTML -------------------------------------------------------
  const unsafe = await page.evaluate(async () => {
    const api = {
      get: async () => ({ settings: { a: '<b>x</b>' }, defaults: {}, properties: [
        { name: 'a', type: 'text', description: '<img src=x onerror="window.__xss=1">' },
        { name: 'b', type: 'invalid', description: 'skip me' },
        { name: 'c', type: 'list', description: 'Empty list', items: [] },
      ] }),
      set: async () => ({}),
    };
    const f = window.form.createPropertiesForm(null, {}, { api });
    document.body.append(f.el);
    await f.load();
    await new Promise((r) => setTimeout(r, 50));
    const out = { rows: f.el.querySelectorAll('[data-prop]').length, label: f.el.querySelector('.field-label').textContent, xss: window.__xss, emptyDisabled: f.el.querySelector('[data-prop="c"] select').disabled };
    f.destroy();
    return out;
  });
  check(unsafe.rows === 2 && unsafe.xss === undefined && unsafe.label.startsWith('<img'), t('"invalid" types skipped; descriptions shown as text'));
  check(unsafe.emptyDisabled, t('an empty list is disabled, not broken'));

  // --- layout: phone sheet / desktop modal, targets, labels -----------------------------------------------------------------------
  await open('openSourceProperties', 'Intro video');
  await sleep(350);
  const box = await page.locator(D).boundingBox();
  const vp = page.viewportSize();
  if (phone) check(Math.abs(box.width - vp.width) < 2 && Math.abs(box.height - vp.height) < 2, t(`full-screen sheet (${box.width}×${box.height})`));
  else check(box.width <= 860 && box.width < vp.width - 100, t(`centred modal (${box.width}px wide)`));
  const small = await page.$$eval(`${D} button, ${D} select, ${D} input:not([type=checkbox]):not([type=radio]), ${D} .toggle`, (els) =>
    els.filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.className || e.tagName));
  check(small.length === 0, t(`every target at least 44px tall${small.length ? ` (${small.join(', ')})` : ''}`));
  const unnamed = await page.$$eval(`${D} input, ${D} select, ${D} textarea, ${D} button`, (els) =>
    els.filter((e) => e.offsetParent && !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !(e.tagName === 'BUTTON' && e.textContent.trim())).map((e) => e.outerHTML.slice(0, 80)));
  check(unnamed.length === 0, t(`every control has a name${unnamed.length ? ` (${unnamed.join(' | ')})` : ''}`));
  const tabOrder = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.pf-props .pf-form input, .pf-props .pf-form select, .pf-props .pf-form button')].filter((e) => e.offsetParent && !e.disabled);
    const ys = els.map((e) => Math.round(e.getBoundingClientRect().top));
    return ys.every((y, i) => i === 0 || y >= ys[i - 1] - 50);
  });
  check(tabOrder, t('tab order follows the visual order'));
  if (phone) await shot('media-source');
  await closeWith('cancel');

  // --- the panel ------------------------------------------------------------------------------------------------------------------
  await page.evaluate(() => window.panel.mount(document.getElementById('panel'), window.ctx));
  check(await until(async () => (await page.$$('#panel .pf-source-row')).length === 3), t('panel lists the inputs'));
  await page.click('#panel button[data-source="Mic"]');
  await page.waitForSelector(`${D} .pf-form`);
  check(await page.isVisible(`${row('device_id')} select`), t('panel opens a source\'s Properties'));
  check(await until(async () => page.isHidden(`${D} .pf-preview`)), t('no picture for an audio source: preview hidden'));
  await closeWith('ok');

  check(errors.length === 0, t(`no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`));
  await context.close();
}

const browser = await chromium.launch();
const fake = createFakeObs({ password: 'test-pass' });
const server = await serve(fake);
const base = `http://127.0.0.1:${server.address().port}/`;
try {
  await suite(browser, base, fake, 'desktop', { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, reducedMotion: 'reduce' });
  // a fresh fake state for the phone run
  for (const k of Object.keys(fake.props.user)) delete fake.props.user[k];
  fake.props.pressed.length = 0;
  await suite(browser, base, fake, 'phone', { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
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
