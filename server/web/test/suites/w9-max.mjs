// Relay Max (item O, ONE-APP.md "CTD OBS Web's side"): in supervised mode the page hides what Relay owns, keeps the
// OBS page, and gives Hotkeys a panel of their own. Standalone CTD OBS Web must not change at all. This suite serves the
// page itself (supervised: config.json and Relay's shell; standalone: the password), like w2-phone-width.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFakeObs } from '../fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const json = (res, body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

// hidden when supervised (Relay owns them) / kept (the OBS page)
const HIDDEN = ['relay', 'outputs-relay', 'settings', 'profiles', 'collections', 'stats', 'logs', 'outputs', 'ndi'];
const KEPT = ['transform', 'filters', 'studio', 'advanced-audio', 'feeds', 'failover', 'vertical'];
const DOCKS = ['scenes', 'sources', 'mixer', 'transitions', 'controls'];

function serve(fake, supervised) {
  const server = createServer(async (req, res) => {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (supervised && p === '/config.json') return json(res, { supervised: true });
    if (supervised && p === '/api/pro/shell') {
      return json(res, { brand: 'Relay Max', user: { username: 'producer', role: 'operator' },
        nav: [{ id: 'live', label: 'Live', href: '/live' }, { id: 'obs', label: 'OBS', href: '/obs/' }],
        live: { path: '/api/pro/status', everyMs: 5000 } });
    }
    if (supervised && p === '/api/pro/status') return json(res, { profiles: [{ id: 'p1', name: 'Sunday service', status: 'live' }], pairings: [] });
    if (p === '/') p = '/index.html';
    if (p.startsWith('/test/')) return res.writeHead(404).end();
    let body;
    try {
      body = await readFile(join(webRoot, p));
    } catch {
      return res.writeHead(404).end();
    }
    return res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }).end(body);
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

export default async function ({ browser, check, until, sleep }) {
  // the words of GetSupervisedState's per-output states (Outputs to Relay is hidden in Max; its words stay right)
  const { readSupervisedState, supervisedView } = await import(pathToFileURL(join(webRoot, 'js', 'core', 'supervised-state.js')).href);
  const T = (s) => s;
  const view = (raw) => supervisedView(readSupervisedState({ outputs: { landscape: raw } }).landscape, T);
  check(view({ state: 'live' }).word === 'Sending' && view({ state: 'reconnecting' }).word === 'Reconnecting'
    && view({ state: 'starting' }).word === 'Starting' && view({ state: 'stopped' }).word === 'Stopped'
    && view({ state: 'unset' }).word === 'Not set up' && view({ state: 'error', reason: 'Relay refused the stream key.' }).detail === 'Relay refused the stream key.',
  'W9 Max: supervised output states keep Relay\'s words (Sending, Reconnecting, Starting, Stopped, Not set up, Error + reason)');
  check(view({ state: 'stopped', paused_by_user: true }).detail.includes('Stopped by a person') && readSupervisedState({}) === null,
    'W9 Max: "stopped by a person" says it stays off; no answer reads as none');

  for (const mode of ['supervised', 'standalone']) {
    const supervised = mode === 'supervised';
    const fake = createFakeObs({ password: 'test-pass', auth: !supervised });
    Object.assign(fake.state, { recording: true });
    const server = await serve(fake, supervised);
    const base = `http://127.0.0.1:${server.address().port}/`;
    const open = async (opts) => {
      const p = await browser.newPage(opts);
      await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.goto(base);
      if (!supervised) {
        await p.fill('#password', 'test-pass');
        await p.click('#signin-btn');
      }
      await until(() => p.isVisible('#app'), 10000);
      await until(async () => (await p.$$('#scenes li')).length >= 3, 8000);
      await sleep(400);
      return p;
    };
    const tag = `W9 Max (${mode})`;
    try {
      const page = await open({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const rail = await page.$$eval('#rail [data-nav]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.nav));
      if (supervised) {
        check(HIDDEN.every((id) => !rail.includes(id)), `${tag}: hides ${HIDDEN.join(', ')} (${HIDDEN.filter((id) => rail.includes(id)).join(', ') || 'all hidden'})`);
        check(rail.includes('hotkeys'), `${tag}: Hotkeys is a panel of its own on the OBS page`);
      } else {
        check(HIDDEN.filter((id) => id !== 'outputs-relay').every((id) => rail.includes(id)), `${tag}: every panel as before (${rail.join(', ')})`);
        check(!rail.includes('hotkeys') && !rail.includes('outputs-relay'), `${tag}: no Hotkeys panel (it's in Settings), no Outputs to Relay entry, as before`);
      }
      check(KEPT.every((id) => rail.includes(id)), `${tag}: keeps ${KEPT.join(', ')}`);
      const docks = await Promise.all(DOCKS.map((id) => page.isVisible(`#dock-${id}`)));
      check(docks.every(Boolean) && await page.isVisible('#program-img, .monitor-program'), `${tag}: Program and the docks (Scenes, Sources, mixer, Transitions, Controls)`);

      // Controls: Studio Mode, the replay buffer and record time stay; stream time, bitrate, dropped, congestion,
      // Pause Recording and Settings go when supervised
      const statShown = (k) => page.$eval(`#dock-controls [data-stat="${k}"]`, (e) => !!e.closest('.w7-stat') && !e.closest('.w7-stat').hidden && e.offsetParent !== null).catch(() => false);
      await until(async () => (await page.textContent('#dock-controls [data-stat="record-time"]')) !== '00:00:00', 6000);
      const gone = [];
      for (const k of ['stream-time', 'bitrate', 'dropped', 'congestion']) if (await statShown(k)) gone.push(k);
      check(await page.isVisible('#studio-mode') && await page.isVisible('#replay-toggle') && await statShown('record-time'),
        `${tag}: Controls keep Studio Mode, the replay buffer and record time`);
      if (supervised) {
        check(gone.length === 0, `${tag}: Controls hide stream time, bitrate, dropped frames, congestion (${gone.join(', ') || 'none shown'})`);
        check(await page.isHidden('#pause-btn') && await page.isHidden('#settings-btn'), `${tag}: no Pause Recording (while recording) and no Settings button`);
      } else {
        check(gone.length === 4, `${tag}: Controls keep stream time, bitrate, dropped frames, congestion`);
        check(await page.isVisible('#pause-btn') && await page.isVisible('#settings-btn'), `${tag}: Pause Recording (while recording) and the Settings button`);
      }
      await page.click('#studio-mode + .toggle-track, #studio-mode', { force: true }).catch(() => {});
      check(await until(() => fake.state.studio === true, 4000), `${tag}: Studio Mode still switches`);
      await page.click('#studio-mode', { force: true }).catch(() => {});
      await until(() => fake.state.studio === false, 4000);

      // Hotkeys: supervised, the Settings window with one section, in its own drawer
      if (supervised) {
        await page.click('#rail [data-nav="hotkeys"]');
        check(await until(() => page.isVisible('#drawer-hotkeys .w4-settings.w4-single')), `${tag}: Hotkeys opens the Settings window's Hotkeys section in its own drawer`);
        check(await until(async () => (await page.textContent('#drawer-hotkeys .w4-title')) === 'Hotkeys'), `${tag}: titled Hotkeys`);
        check(await page.isHidden('#drawer-hotkeys .w4-nav') && await page.isHidden('#drawer-hotkeys .w4-back'), `${tag}: no section list (just Hotkeys)`);
        check(await until(async () => !(await page.textContent('#drawer-hotkeys .w4-pane')).includes("Couldn't load") && !(await page.textContent('#drawer-hotkeys .w4-pane')).includes('Loading…'), 6000),
          `${tag}: the Hotkeys section loads`);
        check(await page.isVisible('#drawer-hotkeys [data-action="apply"]') && await page.isVisible('#drawer-hotkeys [data-action="ok"]'),
          `${tag}: with Settings' Apply and OK`);
        // the page's own shortcuts, the same list as the "?" dialog, under the one-line note about OBS's hotkeys
        const keys = (root) => page.$$eval(`${root} dl.shortcuts > *`, (els) => els.map((e) => e.textContent.trim()).join('|'));
        const panelKeys = await keys('#drawer-hotkeys .w4-shortcuts');
        check((await page.textContent('#drawer-hotkeys .w4-pane')).includes('OBS hotkeys are keys pressed on the OBS computer'),
          `${tag}: Hotkeys keeps the note that OBS's own hotkeys don't apply on a server`);
        check(panelKeys.includes('?|Show keyboard shortcuts') && panelKeys.includes('Esc|'), `${tag}: Hotkeys lists the page's keyboard shortcuts (${panelKeys.slice(0, 80)}…)`);
        check(!(await page.textContent('#drawer-hotkeys .w4-pane')).includes('anywhere to see them'), `${tag}: the list itself, not a pointer to "?"`);
        await page.keyboard.press('Escape');
        await until(async () => (await page.$('#drawer-hotkeys')) === null, 3000);
        await page.keyboard.press('?');
        check(await until(() => page.isVisible('#shortcuts-dialog')), `${tag}: "?" still opens the shortcuts dialog`);
        const dialogKeys = await keys('#shortcuts-dialog');
        check(dialogKeys === panelKeys && panelKeys.length > 0, `${tag}: the Hotkeys panel and the "?" dialog list the same shortcuts`);
        await page.keyboard.press('Escape');
        await until(() => page.isHidden('#shortcuts-dialog'), 3000);
      } else {
        // standalone: Settings › Hotkeys as before, the note and a pointer to "?"
        await page.click('#rail [data-nav="settings"]');
        await until(() => page.isVisible('#drawer-settings [data-section="hotkeys"]'), 6000);
        await page.click('#drawer-settings [data-section="hotkeys"]');
        check(await until(async () => (await page.textContent('#drawer-settings .w4-pane')).includes('anywhere to see them'), 6000)
          && (await page.$('#drawer-settings .w4-shortcuts')) === null, `${tag}: Settings › Hotkeys as before (the note and a pointer to "?")`);
        await page.keyboard.press('Escape');
        await until(async () => (await page.$('#drawer-settings')) === null, 3000);
      }

      // Vertical: the canvas stays; its on/off switch and warning move to Relay when supervised
      await page.click('#rail [data-nav="vertical"]');
      await until(() => page.isVisible('#drawer-vertical'), 3000);
      check(await until(() => page.isVisible('#vertical-monitor'), 6000), `${tag}: the vertical canvas stays`);
      await sleep(600);
      if (supervised) check(await page.isHidden('#vertical-switch'), `${tag}: no vertical on/off switch (Relay's Settings › Video has it)`);
      else check(await until(() => page.isVisible('#vertical-switch'), 6000), `${tag}: the vertical on/off switch as before`);
      await page.keyboard.press('Escape');
      check(errors.length === 0, `${tag}: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
      await page.close();

      // phone: More lists the same
      const phone = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await phone.click('#tabbar [data-view="more"]');
      const more = await phone.$$eval('#more-nav [data-nav]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.nav));
      if (supervised) {
        check(HIDDEN.every((id) => !more.includes(id)) && more.includes('hotkeys'), `${tag}, phone: More hides Relay's panels and has Hotkeys`);
        await phone.click('#more-nav [data-nav="hotkeys"]');
        check(await until(() => phone.isVisible('#drawer-hotkeys .w4-single .w4-pane')), `${tag}, phone: Hotkeys opens straight to its section`);
        check(await until(() => phone.isVisible('#drawer-hotkeys .w4-shortcuts dl.shortcuts')), `${tag}, phone: with the shortcuts list`);
        const wide = await phone.$eval('#drawer-hotkeys .w4-pane', (e) => e.scrollWidth - e.clientWidth);
        check(wide <= 1, `${tag}, phone: the list fits the width (${wide}px over)`);
      } else {
        check(HIDDEN.filter((id) => id !== 'outputs-relay').every((id) => more.includes(id)) && !more.includes('hotkeys'), `${tag}, phone: More as before`);
      }
      const sideways = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(sideways <= 0, `${tag}, phone: no sideways scrolling (${sideways}px)`);
      await phone.close();
    } finally {
      fake.close();
      server.close();
    }
  }
}
