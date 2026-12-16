// Lane W9's suite (run by run.mjs): the Edit Transform dialog and the preview editor, against the fake obs-websocket
// (test/fake/w9-transforms.mjs). A test-only page, written into a same-origin tab (never shipped), mounts the editor
// on a program picture the way the shell does. Also runs the geometry unit tests (../geometry.test.mjs).

import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, '..', '..');

const HARNESS = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark"><title>W9 harness</title>
<link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/base.css">
<link rel="stylesheet" href="/css/components.css"><link rel="stylesheet" href="/css/panels/monitors.css">
<style>body{padding:12px} .monitors{height:min(640px, 80vh)} .monitor{max-width:960px}</style></head>
<body><main><section class="monitors" aria-label="Monitors">
<figure class="monitor monitor-program" id="mon"><figcaption>Program <span id="scene-name" class="monitor-scene"></span></figcaption>
<div class="screen"><img id="program-img" alt="Program"></div></figure></section></main>
<div id="toast" aria-live="polite"></div><div id="layers"></div>
<script type="module">
import { ObsWs } from '/js/core/obsws.js';
import * as realUi from '/js/ui/index.js';
import { createPreviewEditor } from '/js/ui/preview-editor.js';
import * as transform from '/js/panels/transform.js';
const url = new URL('/ws', location.href); url.protocol = 'ws:';
const obs = new ObsWs(url.href);
await obs.connect('test-pass');
// a store like the shell's: get / set / subscribe
const values = new Map(); const subs = new Map();
const store = { get: (k) => values.get(k), set: (k, v) => { values.set(k, v); (subs.get(k) || []).forEach((f) => f(v)); },
  subscribe: (k, f) => { if (!subs.has(k)) subs.set(k, new Set()); subs.get(k).add(f); return () => subs.get(k).delete(f); } };
const toasts = [];
// W0's components; confirm goes through the browser's dialog so the test can answer it
const ui = { ...realUi, toast: (t, tone) => { toasts.push(t); realUi.toast(t, tone); }, confirm: async ({ text }) => window.confirm(text) };
const ctx = { obs, store, ui, t: (s) => s };
const img = document.getElementById('program-img');
const scene = new URLSearchParams(location.search).get('scene') || 'Camera 1';
document.getElementById('scene-name').textContent = scene;
// the "picture": the sources drawn where OBS has them
const colours = ['#0b8fb0', '#c2008c', '#22d3ee'];
async function picture() {
  const r = await obs.call('GetSceneItemList', { sceneName: scene });
  const rects = r.sceneItems.filter((i) => i.sceneItemEnabled).sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).map((i, n) => {
    const t = i.sceneItemTransform;
    const ax = t.alignment & 1 ? 0 : t.alignment & 2 ? 1 : 0.5, ay = t.alignment & 4 ? 0 : t.alignment & 8 ? 1 : 0.5;
    const w = t.boundsType !== 'OBS_BOUNDS_NONE' ? t.boundsWidth : (t.sourceWidth - t.cropLeft - t.cropRight) * t.scaleX;
    const h = t.boundsType !== 'OBS_BOUNDS_NONE' ? t.boundsHeight : (t.sourceHeight - t.cropTop - t.cropBottom) * t.scaleY;
    return '<g transform="translate(' + t.positionX + ' ' + t.positionY + ') rotate(' + t.rotation + ')"><rect x="' + (-ax * w) +
      '" y="' + (-ay * h) + '" width="' + w + '" height="' + h + '" fill="' + colours[n % 3] + '" opacity="0.85"/></g>';
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080"><rect width="1920" height="1080" fill="#07080c"/>' + rects.join('') + '</svg>';
  img.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
}
await picture();
setInterval(picture, 250);
window.__ctx = ctx; window.__store = store; window.__toasts = toasts; window.__transform = transform;
window.__ed = createPreviewEditor(ctx, img, { sceneName: scene });
window.__ready = true;
</script></body></html>`;

export default async function ({ browser, base, fake, check, until, sleep }) {
  // geometry unit tests
  const unit = spawnSync(process.execPath, ['--test', join(here, '..', 'geometry.test.mjs')], { encoding: 'utf8' });
  const passed = /# pass (\d+)/.exec(unit.stdout)?.[1];
  check(unit.status === 0, `geometry unit tests (${passed ?? '?'} passed)${unit.status ? `\n${unit.stdout}${unit.stderr}` : ''}`);

  const sets = () => fake.calls.filter((c) => c.requestType === 'SetSceneItemTransform');
  const item = (scene, id) => fake.state.items[scene].find((i) => i.sceneItemId === id);
  const tf = (id, scene = 'Camera 1') => item(scene, id).sceneItemTransform;
  const near = (a, b, eps) => Math.abs(a - b) <= eps;

  async function open(page, scene = 'Camera 1') {
    // a same-origin URL (a 404 is fine), then the harness written into it, so /ws and the modules are same-origin
    await page.goto(`${base}__w9-harness?scene=${encodeURIComponent(scene)}`);
    await page.setContent(HARNESS);
    await until(() => page.evaluate(() => window.__ready === true), 8000);
    await until(() => page.evaluate(() => window.__ed.state.items.length > 0));
  }

  fake.state.program = 'Camera 1';
  fake.state.studio = false;
  // the page tests hid, locked, reordered and moved things: put the scene back as the fake starts it
  fake.plugins['w9-transforms'].resetScene('Camera 1');
  fake.plugins['w9-transforms'].resetScene('Camera 2');
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && console.log(`console: ${m.text()}`));
  await open(page);
  if (!(await page.evaluate(() => window.__ready === true))) throw new Error(`harness did not start: ${errors.join('; ')}`);

  // canvas px → page px over the overlay
  const box = await page.locator('.pe-overlay').boundingBox();
  const k = 1920 / box.width;
  const at = (x, y) => [box.x + x / k, box.y + y / k];
  const drag = async (from, to, { steps = 10, mods = [] } = {}) => {
    for (const m of mods) await page.keyboard.down(m);
    await page.mouse.move(...at(...from));
    await page.mouse.down();
    await page.mouse.move(...at(...to), { steps });
    await page.mouse.up();
    for (const m of mods) await page.keyboard.up(m);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
  };
  const attr = (name) => page.getAttribute('.pe-overlay', name);
  const status = () => page.textContent('.pe-status');

  // read-only while on Program (non-Studio Mode)
  check((await attr('data-editable')) === 'false', 'editor: a scene on Program is read-only');
  check((await status()).includes('read-only'), 'editor: says why it is read-only');
  check(await page.isVisible('.pe-live'), 'editor: "Edit live" offered on Program');
  const before = sets().length;
  await drag([300, 880], [600, 600]);
  check(sets().length === before && tf(2).positionX === 100, 'editor: dragging the live picture changes nothing');
  check((await attr('data-selected')) === '2', 'editor: read-only still selects (for the Sources list)');

  // "Edit live" asks; cancelling keeps it read-only
  page.once('dialog', (d) => d.dismiss());
  await page.click('.pe-live input');
  check((await attr('data-editable')) === 'false' && !(await page.isChecked('.pe-live input')), 'editor: cancelling "Edit live" keeps it read-only');
  page.once('dialog', (d) => d.accept());
  await page.click('.pe-live input');
  check(await until(async () => (await attr('data-editable')) === 'true'), 'editor: "Edit live" after confirming');
  check(await until(() => page.isVisible('.pe-live-chip')), 'editor: "Editing Program (live)" chip while editing live');
  check(await page.$eval('.pe-overlay', (e) => e.classList.contains('pe-editing-live')), 'editor: on-air frame while editing live');
  await page.click('.pe-overlay', { position: { x: 200 / k, y: 850 / k } });
  check(await page.isVisible('.pe-live-chip') && (await attr('data-selected')) === '2', 'editor: the chip stays with a source selected');
  await page.screenshot({ path: join(webRoot, 'test', 'out-transform-live.png') }).catch(() => {});
  await page.uncheck('.pe-live input');
  check(await until(() => page.isHidden('.pe-live-chip')), 'editor: chip gone once "Edit live" is off');

  // off Program: editable
  fake.state.program = 'Camera 2';
  fake.emit('CurrentProgramSceneChanged', { sceneName: 'Camera 2' });
  check(await until(async () => (await attr('data-editable')) === 'true'), 'editor: editable once the scene leaves Program');
  check(await page.isHidden('.pe-live'), 'editor: no "Edit live" off Program');
  check(await page.isHidden('.pe-live-chip'), 'editor: no live chip off Program');

  // hit testing
  await page.click('.pe-overlay', { position: { x: 1000 / k, y: 300 / k } });
  check((await attr('data-selected')) === '1', 'hit test: the camera under the pointer');
  await page.click('.pe-overlay', { position: { x: 200 / k, y: 850 / k } });
  check((await attr('data-selected')) === '2', 'hit test: the top-most source wins (lower third over the camera)');
  const sel = await page.evaluate(() => window.__store.get('selectedSceneItem'));
  check(sel && sel.sceneName === 'Camera 1' && sel.sceneItemIds.join() === '2', 'selection: written to ctx.store selectedSceneItem');
  await page.click('.pe-overlay', { position: { x: 1000 / k, y: 300 / k }, modifiers: ['Shift'] });
  check((await attr('data-selected')) === '2,1', 'hit test: shift-click adds to the selection');
  await page.evaluate(() => window.__store.set('selectedSceneItem', { sceneName: 'Camera 1', sceneItemIds: [2] }));
  check(await until(async () => (await attr('data-selected')) === '2'), 'selection: follows the Sources list (ctx.store)');
  check((await status()).startsWith('Lower third'), 'editor: status names the selection');

  // drag to move (snapping off), throttled
  await page.uncheck('.pe-snap input');
  let n0 = sets().length;
  let t0 = Date.now();
  await drag([300, 880], [400, 830], { steps: 30 });
  let ms = Date.now() - t0;
  check(await until(() => near(tf(2).positionX, 200, k) && near(tf(2).positionY, 750, k)),
    `drag: moved by the pointer's distance (${tf(2).positionX.toFixed(1)}, ${tf(2).positionY.toFixed(1)})`);
  const nSets = sets().length - n0;
  check(nSets <= Math.ceil((ms / 1000) * 15) + 3 && nSets >= 1, `drag: writes throttled to ~15/s (${nSets} writes in ${ms} ms, 30 moves)`);

  // snapping to the canvas edge
  await page.check('.pe-snap input');
  await drag([300, 830], [300 - 200 + 4, 830], { steps: 8 }); // left edge to ~4 px from 0
  check(await until(() => tf(2).positionX === 0), `snap: to the canvas's left edge (${tf(2).positionX})`);
  // snapping to the centre
  const w2 = tf(2).width;
  await drag([100, 830], [100 + 960 - w2 / 2 - 3, 830], { steps: 8 });
  check(await until(() => near(tf(2).positionX + w2 / 2, 960, 0.01)), `snap: to the canvas centre (${(tf(2).positionX + w2 / 2).toFixed(2)})`);
  // ctrl skips it
  await drag([960, 830], [962, 830], { steps: 4, mods: ['Control'] });
  check(await until(() => !near(tf(2).positionX + w2 / 2, 960, 0.01)), 'snap: Ctrl skips snapping');

  // reset the lower third to a known place for the handle tests
  await page.evaluate(() => window.__ctx.obs.call('SetSceneItemTransform', { sceneName: 'Camera 1', sceneItemId: 2,
    sceneItemTransform: { positionX: 100, positionY: 700, scaleX: 1, scaleY: 1, rotation: 0, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 } }));
  check(await until(() => page.evaluate(() => window.__ed.state.items.find((i) => i.sceneItemId === 2).transform.positionY === 700)),
    'reconcile: SceneItemTransformChanged from elsewhere redraws the box');
  await page.uncheck('.pe-snap input');

  // scale from the bottom-right handle, aspect kept
  await drag([900, 860], [1300, 900], { steps: 12 });
  check(await until(() => tf(2).scaleX > 1.3 && near(tf(2).scaleX, tf(2).scaleY, 1e-6)),
    `scale: corner handle keeps the aspect (${tf(2).scaleX.toFixed(3)} × ${tf(2).scaleY.toFixed(3)})`);
  check(tf(2).positionX === 100 && tf(2).positionY === 700, 'scale: the opposite corner stays put');
  const wNow = tf(2).width;
  const hNow = tf(2).height;
  // shift: free
  await drag([100 + wNow, 700 + hNow], [100 + wNow + 100, 700 + hNow - 100], { steps: 10, mods: ['Shift'] });
  check(await until(() => !near(tf(2).scaleX, tf(2).scaleY, 0.01)), `scale: shift scales freely (${tf(2).scaleX.toFixed(3)} × ${tf(2).scaleY.toFixed(3)})`);

  // alt-drag crops (right edge, 200 canvas px in)
  const t1 = { ...tf(2) };
  await drag([100 + t1.width, 700 + t1.height / 2], [100 + t1.width - 200, 700 + t1.height / 2], { steps: 10, mods: ['Alt'] });
  const expectCrop = Math.round(200 / t1.scaleX);
  check(await until(() => near(tf(2).cropRight, expectCrop, Math.ceil(k / t1.scaleX) + 1)), `crop: alt-drag crops (${tf(2).cropRight} ≈ ${expectCrop} px)`);
  check(tf(2).positionX === 100 && tf(2).scaleX === t1.scaleX, 'crop: the picture stays where it was');

  // arrow keys nudge
  await page.focus('.pe-overlay');
  const x0 = tf(2).positionX;
  await page.keyboard.press('ArrowRight');
  check(await until(() => tf(2).positionX === x0 + 1), 'nudge: arrow moves 1 px');
  await page.keyboard.press('Shift+ArrowDown');
  check(await until(() => tf(2).positionY === 710), 'nudge: shift+arrow moves 10 px');

  // lock respected
  await page.evaluate(() => window.__ctx.obs.call('SetSceneItemLocked', { sceneName: 'Camera 1', sceneItemId: 2, sceneItemLocked: true }));
  check(await until(async () => (await status()).includes('locked')), 'lock: the editor knows');
  n0 = sets().length;
  await page.keyboard.press('ArrowRight');
  await drag([300, 760], [500, 500]);
  check(sets().length === n0, 'lock: locked sources neither move nor nudge');
  await page.evaluate(() => window.__ctx.obs.call('SetSceneItemLocked', { sceneName: 'Camera 1', sceneItemId: 2, sceneItemLocked: false }));
  await until(async () => !(await status()).includes('locked'));

  // ---- groups: a click picks the group; double-click goes in; then its sources are edited in the group's space
  const w9 = fake.plugins['w9-transforms'];
  w9.addGroup('Camera 1');
  check(await until(() => page.evaluate(() => window.__ed.state.all.some((i) => i.sourceName === 'Bug'))), 'groups: the editor loads what is inside a group');
  const selScene = () => attr('data-selected-scene');
  const bug = () => fake.state.items['Corner group'].find((i) => i.sourceName === 'Bug').sceneItemTransform;
  await page.click('.pe-overlay', { position: { x: 1100 / k, y: 170 / k } });
  check((await attr('data-selected')) === '10' && (await selScene()) === 'Camera 1', 'groups: a click on a group picks the group, like OBS');
  await page.dblclick('.pe-overlay', { position: { x: 1100 / k, y: 170 / k } });
  check(await until(async () => (await attr('data-selected')) === '1' && (await selScene()) === 'Corner group'),
    'groups: double-click goes into the group and picks the source under the pointer');
  const gsel = await page.evaluate(() => window.__store.get('selectedSceneItem'));
  check(gsel.sceneName === 'Corner group' && gsel.sceneItemIds.join() === '1', 'groups: shared selection names the group as the scene (obs-websocket)');
  check((await status()).startsWith('Corner group › Logo'), 'groups: status shows group › source');
  await page.click('.pe-overlay', { position: { x: 1300 / k, y: 330 / k } });
  check((await attr('data-selected')) === '2' && (await selScene()) === 'Corner group', 'groups: inside a group, a click picks another of its sources');
  // a visible way out for touch (W8), and Escape steps out one level
  check(await page.isVisible('.pe-out') && (await page.textContent('.pe-out')) === '↑ Corner group', 'groups: a "↑ Corner group" button while inside');
  const outBox = await page.locator('.pe-out').boundingBox();
  check(outBox.height >= 44, `groups: the way-out button is a 44 px target (${Math.round(outBox.height)})`);
  await page.click('.pe-out');
  check(await until(async () => (await attr('data-selected')) === '10' && (await selScene()) === 'Camera 1'), 'groups: the button steps out to the group');
  check(await page.isHidden('.pe-out'), 'groups: no way-out button outside a group');
  await page.dblclick('.pe-overlay', { position: { x: 1300 / k, y: 330 / k } });
  check(await until(async () => (await attr('data-selected')) === '2' && (await selScene()) === 'Corner group'), 'groups: double-click goes back in');
  await page.focus('.pe-overlay');
  await page.keyboard.press('Escape');
  check(await until(async () => (await attr('data-selected')) === '10'), 'groups: Escape steps out to the group');
  await page.dblclick('.pe-overlay', { position: { x: 1300 / k, y: 330 / k } });
  await until(async () => (await attr('data-selected')) === '2');
  await page.uncheck('.pe-snap input');
  await drag([1300, 330], [1350, 350], { steps: 8 });
  check(await until(() => near(bug().positionX, 500, 2 * k + 1) && near(bug().positionY, 340, 2 * k + 1)),
    `groups: dragging moves it in the group's space (×2 for a ×0.5 group: ${bug().positionX.toFixed(1)}, ${bug().positionY.toFixed(1)})`);
  check(sets().slice(-1)[0].requestData.sceneName === 'Corner group', 'groups: SetSceneItemTransform names the group as the scene');
  const bx = bug().positionX;
  await page.focus('.pe-overlay');
  await page.keyboard.press('ArrowRight');
  check(await until(() => near(bug().positionX, bx + 2, 1e-6)), 'groups: nudge moves one canvas pixel (2 px in a ×0.5 group)');
  const b0 = { ...bug() };
  const brC = [1000 + (b0.positionX + 400) * 0.5, 100 + (b0.positionY + 300) * 0.5]; // its bottom-right on the canvas
  await drag(brC, [brC[0] + 100, brC[1] + 50], { steps: 10 });
  check(await until(() => bug().scaleX > 1.3 && near(bug().scaleX, bug().scaleY, 1e-6)),
    `groups: a handle scales it, aspect kept (${bug().scaleX.toFixed(3)})`);
  check(near(bug().positionX, b0.positionX, 1e-6) && near(bug().positionY, b0.positionY, 1e-6), 'groups: the opposite corner stays put');
  await sleep(300);
  await page.screenshot({ path: join(webRoot, 'test', 'out-transform-group.png') }).catch(() => {});
  await page.evaluate(() => window.__store.set('selectedSceneItem', { sceneName: 'Corner group', sceneItemIds: [1], sceneItemId: 1 }));
  check(await until(async () => (await attr('data-selected')) === '1' && (await selScene()) === 'Corner group'),
    'groups: a source inside a group picked in the Sources list shows on the preview');
  await page.keyboard.press('Escape');
  await page.click('.pe-overlay', { position: { x: 1100 / k, y: 170 / k } });
  check((await attr('data-selected')) === '10', 'groups: after Escape, a click picks the group again');
  w9.removeGroup('Camera 1');
  check(await until(() => page.evaluate(() => !window.__ed.state.all.some((i) => i.sourceName === 'Bug'))), 'groups: removing the group clears it');

  // screenshot: selection with a guide showing
  await page.check('.pe-snap input');
  await page.mouse.move(...at(300, 760));
  await page.mouse.down();
  await page.mouse.move(...at(300 - 100 + 3, 760), { steps: 6 });
  await sleep(350);
  await page.screenshot({ path: join(webRoot, 'test', 'out-transform-editor.png') }).catch(() => {});
  await page.mouse.up();

  // ---- the Edit Transform dialog
  const opened = { ...tf(2) };
  await page.keyboard.press('Enter');
  check(await until(() => page.isVisible('.tf-dialog')), 'dialog: Enter on a selection opens Edit transform');
  check((await page.textContent('.tf-sub')).startsWith('Lower third'), 'dialog: names the source');
  await page.fill('#tf-positionX', '300');
  check(await until(() => tf(2).positionX === 300), 'dialog: position X');
  await page.fill('#tf-rotation', '15');
  check(await until(() => tf(2).rotation === 15), 'dialog: rotation');
  await page.fill('#tf-width', '400');
  check(await until(() => near(tf(2).width, 400, 0.01)), 'dialog: size sets the scale');
  await page.fill('#tf-cropLeft', '40');
  check(await until(() => tf(2).cropLeft === 40), 'dialog: crop');
  await page.selectOption('#tf-alignment', String(0));
  check(await until(() => tf(2).alignment === 0), 'dialog: positional alignment');
  await page.selectOption('#tf-boundsType', 'OBS_BOUNDS_SCALE_INNER');
  check(await until(() => tf(2).boundsType === 'OBS_BOUNDS_SCALE_INNER' && tf(2).boundsWidth > 1), 'dialog: bounding box type (starts from the size on screen)');
  await page.fill('#tf-boundsWidth', '640');
  check(await until(() => tf(2).boundsWidth === 640), 'dialog: bounds size');
  await page.screenshot({ path: join(webRoot, 'test', 'out-transform-dialog.png') }).catch(() => {});
  const act = (id) => page.click(`.tf-dialog [data-action="${id}"]`);
  await act('reset');
  check(await until(() => tf(2).positionX === 0 && tf(2).scaleX === 1 && tf(2).boundsType === 'OBS_BOUNDS_NONE' && tf(2).cropLeft === 0), 'dialog: Reset');
  await act('flip-h');
  check(await until(() => tf(2).scaleX === -1 && near(tf(2).positionX, 800, 1e-6)), 'dialog: Flip horizontal keeps the box in place');
  await act('flip-v');
  check(await until(() => tf(2).scaleY === -1), 'dialog: Flip vertical');
  await act('rot-cw');
  check(await until(() => tf(2).rotation === 90), 'dialog: Rotate 90°');
  await act('rot-180');
  check(await until(() => tf(2).rotation === 270), 'dialog: Rotate 180°');
  await act('fit');
  check(await until(() => tf(2).boundsType === 'OBS_BOUNDS_SCALE_INNER' && tf(2).boundsWidth === 1920 && tf(2).rotation === 0), 'dialog: Fit to screen');
  await act('stretch');
  check(await until(() => tf(2).boundsType === 'OBS_BOUNDS_STRETCH'), 'dialog: Stretch to screen');
  await act('reset');
  await act('centre');
  check(await until(() => tf(2).positionX === 560 && tf(2).positionY === 460), 'dialog: Centre to screen');
  await act('copy');
  await page.click('#tf-revert');
  check(await until(() => tf(2).positionX === opened.positionX && tf(2).positionY === opened.positionY && tf(2).boundsType === opened.boundsType), 'dialog: Revert to how it was opened');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('.tf-dialog')), 'dialog: Escape closes');
  // paste onto the camera through the menu items W1's Sources menu uses
  await page.evaluate(() => window.__transform.applyTransformAction(window.__ctx, 'Camera 1', [1], 'paste'));
  check(await until(() => tf(1).positionX === 560 && tf(1).positionY === 460), 'Paste transform (copied in the dialog) onto another source');
  const uiFns = await page.evaluate(() => ['openTransform', 'transformMenuItems', 'applyTransformAction', 'editMonitors', 'createPreviewEditor']
    .filter((n) => typeof window.__ctx.ui[n] !== 'function'));
  check(uiFns.length === 0, `ctx.ui exposes W9's helpers (js/ui/lanes/w9.js)${uiFns.length ? `: missing ${uiFns.join(', ')}` : ''}`);
  const labels = await page.evaluate(() => window.__transform.transformMenuItems(window.__ctx, 'Camera 1', [1]).map((m) => m.id).join());
  check(labels.includes('edit') && labels.includes('fit') && labels.includes('paste'), 'transformMenuItems for the Sources menu');

  // dialog on a live scene: read-only until "Edit live"
  fake.state.program = 'Camera 1';
  fake.emit('CurrentProgramSceneChanged', { sceneName: 'Camera 1' });
  await page.evaluate(() => window.__transform.openTransform(window.__ctx, 'Camera 1', 2));
  check(await until(() => page.isVisible('.tf-live')), 'dialog: warns when the scene is on Program');
  check(await page.isDisabled('#tf-positionX'), 'dialog: fields locked on Program');
  {
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await sleep(400);
    await page.addScriptTag({ content: axe });
    const bad = await page.evaluate(async () => (await window.axe.run(document.querySelector('.tf-dialog'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    })).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${(n.failureSummary || '').split('\n')[1] || ''}`).join(' | ')}`));
    check(bad.length === 0, `dialog: axe finds nothing serious while locked on Program${bad.length ? ` (${bad.join('; ')})` : ''}`);
  }
  page.once('dialog', (d) => d.accept());
  await page.click('#tf-edit-live');
  check(await until(() => page.isEnabled('#tf-positionX')), 'dialog: "Edit live" unlocks after confirming');
  await page.keyboard.press('Escape');

  check(errors.length === 0, `transform: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();

  // ---- phone: touch drag and pinch
  fake.state.program = 'Camera 2';
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const perr = [];
  phone.on('pageerror', (e) => perr.push(e.message));
  await open(phone);
  await phone.evaluate(() => window.__ctx.obs.call('SetSceneItemTransform', { sceneName: 'Camera 1', sceneItemId: 2,
    sceneItemTransform: { positionX: 400, positionY: 400, scaleX: 1, scaleY: 1, rotation: 0, alignment: 5, boundsType: 'OBS_BOUNDS_NONE' } }));
  await until(() => phone.evaluate(() => window.__ed.state.items.find((i) => i.sceneItemId === 2).transform.positionX === 400));
  await phone.uncheck('.pe-snap input');
  const pb = await phone.locator('.pe-overlay').boundingBox();
  const pk = 1920 / pb.width;
  const pt = (x, y, id = 0) => ({ x: pb.x + x / pk, y: pb.y + y / pk, id });
  const cdp = await phone.context().newCDPSession(phone);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  // one finger: select and drag
  await touch('touchStart', [pt(800, 480)]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [pt(800 + i * 25, 480)]);
  await touch('touchEnd', []);
  check(await until(() => near(tf(2).positionX, 600, pk * 2)), `touch: drag moves (${tf(2).positionX.toFixed(1)})`);
  // two fingers: pinch out to ~2×
  const cx = tf(2).positionX + 400;
  await touch('touchStart', [pt(cx - 100, 480, 1), pt(cx + 100, 480, 2)]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [pt(cx - 100 - i * 12.5, 480, 1), pt(cx + 100 + i * 12.5, 480, 2)]);
  await touch('touchEnd', []);
  check(await until(() => near(tf(2).scaleX, 2, 0.1) && near(tf(2).scaleX, tf(2).scaleY, 1e-6)), `touch: pinch scales (${tf(2).scaleX.toFixed(2)})`);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `transform phone: no sideways scrolling (${overflow}px)`);
  const tgt = await phone.$$eval('.pe-toolbar label:not([hidden]), .pe-toolbar button:not([hidden])', (els) => els.map((e) => e.getBoundingClientRect().height));
  check(tgt.every((h) => h >= 44), `transform phone: toolbar targets ≥ 44 px (${tgt.join(', ')})`);
  await sleep(500); // let the picture catch up
  await phone.screenshot({ path: join(webRoot, 'test', 'out-transform-phone.png') }).catch(() => {});
  await phone.evaluate(() => window.__transform.openTransform(window.__ctx, 'Camera 1', 2));
  await until(() => phone.isVisible('.tf-dialog'));
  const dOverflow = await phone.evaluate(() => document.querySelector('.tf-dialog').scrollWidth - document.querySelector('.tf-dialog').clientWidth);
  check(dOverflow <= 0, `transform phone: dialog fits (${dOverflow}px)`);
  await phone.screenshot({ path: join(webRoot, 'test', 'out-transform-dialog-phone.png') }).catch(() => {});
  const unitLabel = await phone.$eval('.tf-dialog .tf-unit', (e) => {
    const cs = getComputedStyle(e);
    const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim();
    return { color: cs.color, opacity: cs.opacity, muted };
  });
  console.log(`     unit label colour on phone: ${unitLabel.color} (opacity ${unitLabel.opacity}; --text-muted ${unitLabel.muted})`);
  check(unitLabel.opacity === '1' && !/83,\s*99,\s*108/.test(unitLabel.color), 'transform phone: unit labels at full --text-muted, not #53636c');
  // axe (WCAG 2.2 AA) on the open dialog, as W8's audit does
  try {
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await phone.addScriptTag({ content: axe });
    const bad = await phone.evaluate(async () => (await window.axe.run(document.querySelector('.tf-dialog'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    })).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => `${n.target.join(' ')} ${(n.failureSummary || '').split('\n')[1] || ''}`).join(' | ')}`));
    check(bad.length === 0, `transform phone: axe finds nothing serious in the dialog${bad.length ? ` (${bad.join('; ')})` : ''}`);
  } catch (err) {
    check(false, `transform phone: axe ran (${err.message})`);
  }
  check(perr.length === 0, `transform phone: no page errors${perr.length ? `: ${perr.join('; ')}` : ''}`);
  await phone.close();
  // leave the fake as the other suites expect it
  fake.state.program = 'Camera 1';
  fake.plugins['w9-transforms'].resetScene('Camera 1');
  fake.plugins['w9-transforms'].resetScene('Camera 2');
}
