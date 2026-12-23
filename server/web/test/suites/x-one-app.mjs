// Relay Max as one app: the OBS page wears Relay's header to the pixel and the word (TEST MODE, the Video chip, the
// same pill heights, the version and licence lines, Relay's icon and tab title), offers the overlays made in the
// same app, lists CTD Relay Feed sources in Feeds, gives a relay feed with no camera one "Choose camera" click, and
// keeps capture devices out of the way where there are none. Standalone CTD OBS Web must not gain any of Relay's.
//
// This suite serves the page itself with a fake Relay that follows the agreed contract exactly (Relay-Pro
// docs/relay-pro/STUDIO.md "One interface"): GET /api/pro/shell (videoOverlays, the "overlays" menu item, words,
// version), GET /api/pro/status (video), GET /api/auth/me (csrfToken), GET and POST /api/system/video/overlays.
// serveOneApp() and relayFake() are exported so a screenshot script can serve the same thing.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeObs } from '../fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const OVERLAYS = '/api/system/video/overlays';
const CSRF = 'csrf-one-app';

// what Relay answers; a test changes these fields between looks
export function relayFake() {
  return {
    shell: {
      brand: 'Relay Max', user: { username: 'producer', role: 'operator' },
      nav: [{ id: 'live', label: 'Live', href: '/' }, { id: 'obs', label: 'OBS', href: '/obs/' },
        { id: 'overlays', label: 'Overlays', href: '/studio/#/overlays' }, { id: 'settings', label: 'Settings', href: '/settings' }],
      live: { path: '/api/pro/status', everyMs: 2000, home: '/', profiles: '/profiles' },
      version: { version: '0.2.120', commit: 'e5f17e7', buildDate: '2026-12-10T21:00:00Z', apiRevision: '1.23' },
      words: { switcher: 'OBS', video: 'video' },
      videoOverlays: { path: OVERLAYS },
    },
    status: {
      profiles: [{ id: 'default', name: 'Sunday service', status: 'live', startedAt: new Date(Date.now() - 65000).toISOString(), testMode: true }],
      pairings: [],
      video: { label: 'Running', tone: 'success', pulse: false, quiet: false },
    },
    // width, height and updatedAt may be null
    overlays: [{ id: 'scoreboard', name: 'Scoreboard', width: 1920, height: 1080, updatedAt: null },
      { id: 'lower-3rd', name: 'Lower third bar', width: null, height: null, updatedAt: null }],
    refuse: null, // [status, { error, code }]: what the overlay requests answer instead
    posts: [], // { id, body, csrf }
    lists: 0,
  };
}

// POST <path>/<id>/add as Relay does it: it makes the browser source (or reuses it), marks it, puts it in the scene.
// With an engine that has the Overlay kind (GetInputKindList), Relay makes that instead: { overlay_id }, no address.
const OVERLAY_KIND = 'ctd_overlay_source';
function addOverlay(fake, relay, id, body, csrf) {
  const st = fake.state;
  if (csrf !== CSRF) return [403, { error: 'Your session has expired. Reload the page.', code: 'forbidden' }];
  if (!body || typeof body !== 'object' || Object.keys(body).some((k) => k !== 'scene')) return [400, { error: 'That request is not valid.', code: 'invalid' }];
  const o = relay.overlays.find((x) => x.id === id);
  if (!o) return [404, { error: 'That overlay no longer exists.', code: 'overlay_not_found' }];
  const scene = body.scene || st.program;
  if (!st.scenes.includes(scene)) return [404, { error: 'That scene no longer exists.', code: 'scene_not_found' }];
  const list = st.items[scene] || (st.items[scene] = []);
  const own = (st.extraKinds || []).includes(OVERLAY_KIND);
  const kindOf = (name) => (st.inputs.find((i) => i.inputName === name) || {}).inputKind;
  const shows = (name) => (kindOf(name) === OVERLAY_KIND ? (st.inputSettings[name] || {}).overlay_id === id : (st.inputSettings[name] || {}).relay_overlay_id === id);
  const there = list.find((it) => shows(it.sourceName));
  if (there) return [200, { result: 'already', scene, source: there.sourceName }];
  let source = (st.inputs.find((i) => shows(i.inputName)) || {}).inputName;
  if (!source) {
    source = `Overlay: ${o.name}`;
    st.inputs.push({ inputName: source, inputKind: own ? OVERLAY_KIND : 'browser_source', audio: own });
    st.inputSettings[source] = own ? { overlay_id: id, overlay_name: o.name }
      : { url: `http://127.0.0.1:1/overlay/${id}`, width: o.width || 1920, height: o.height || 1080, relay_overlay_id: id };
  }
  const it = { sceneItemId: (st.w1NextItemId = (st.w1NextItemId || 100) + 1), sourceName: source, sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: list.length };
  list.push(it);
  fake.emit('SceneItemCreated', { sceneName: scene, sourceName: source, sceneItemId: it.sceneItemId, sceneItemIndex: it.sceneItemIndex });
  return [200, { result: 'added', scene, source }];
}

// the page (from `root`) and /ws; with `relay`, supervised mode and Relay's side too
export function serveOneApp(fake, relay, root = webRoot) {
  const json = (res, body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const server = createServer(async (req, res) => {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (relay) {
      if (p === '/config.json') return json(res, { supervised: true });
      if (p === '/api/pro/shell') return json(res, relay.shell);
      if (p === '/api/pro/status') return json(res, relay.status);
      if (p === '/api/auth/me') return json(res, { username: 'producer', csrfToken: CSRF });
      if (p === '/favicon.svg') return res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="#e11"/></svg>');
      if (p === '/studio/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Studio · Relay Max</title><h1>Overlays</h1>');
      if (p === OVERLAYS && req.method === 'GET') {
        relay.lists++;
        return relay.refuse ? json(res, relay.refuse[1], relay.refuse[0]) : json(res, { overlays: relay.overlays });
      }
      const add = req.method === 'POST' && new RegExp(`^${OVERLAYS}/([^/]+)/add$`).exec(p);
      if (add) {
        let text = '';
        for await (const chunk of req) text += chunk;
        let body = null;
        try {
          body = JSON.parse(text || '{}');
        } catch {
          // not JSON: refused below
        }
        relay.posts.push({ id: add[1], body, csrf: req.headers['x-csrf-token'] });
        const [status, answer] = relay.refuse || addOverlay(fake, relay, add[1], body, req.headers['x-csrf-token']);
        return json(res, answer, status);
      }
    }
    if (p === '/') p = '/index.html';
    if (p.startsWith('/test/')) return res.writeHead(404).end();
    let body;
    try {
      body = await readFile(join(root, p));
    } catch {
      return res.writeHead(404).end();
    }
    return res.writeHead(200, { 'content-type': TYPES[extname(p)] || 'application/octet-stream' }).end(body);
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

const KINDS = ['ctd_relay_feed_source', 'ctd_live_audio_source', 'browser_source', 'alsa_input_capture', 'jack_output_capture', 'decklink-input'];
const FEED = 'Camera 1 (Relay)';

export default async function ({ browser, check, until, sleep }) {
  // one world: a fake engine, the page's server, and how to open the page in it
  async function world(relay) {
    const fake = createFakeObs({ password: 'test-pass', auth: !relay });
    const one = fake.plugins['x-one-app'];
    fake.state.extraKinds = [...KINDS];
    const server = await serveOneApp(fake, relay);
    const base = `http://127.0.0.1:${server.address().port}/`;
    const errors = [];
    const open = async (opts, hash = '') => {
      const p = await browser.newPage(opts);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.goto(base + hash);
      if (!relay) {
        await p.fill('#password', 'test-pass');
        await p.click('#signin-btn');
      }
      await until(() => p.isVisible('#app'), 10000);
      await until(async () => (await p.$$('#scenes li')).length >= 3, 8000);
      await sleep(400);
      return p;
    };
    const asked = (type) => fake.calls.filter((c) => c.requestType === type || (c.requestData && c.requestData.requestType === type));
    return { fake, one, server, base, open, errors, asked };
  }
  const menu = (page) => page.$$eval('.menu > *', (els) => els.map((e) => (e.classList.contains('menu-sep') ? '-' : `${e.textContent}${e.disabled ? ' (off)' : ''}`)));
  const openAdd = async (page) => {
    await page.click('#dock-sources .dock-toolbar [data-act="add"]');
    await page.waitForSelector('.menu', { timeout: 5000 });
    return menu(page);
  };
  const closeMenu = async (page) => {
    await page.keyboard.press('Escape');
    await page.waitForSelector('.menu', { state: 'detached', timeout: 3000 }).catch(() => {});
  };
  const toasts = (page) => page.$$eval('#toast .toast', (els) => els.map((e) => e.textContent));
  const said = (page, text) => until(async () => (await toasts(page)).some((x) => x.includes(text)), 5000);
  const clearToasts = (page) => page.$$eval('#toast .toast-close', (els) => els.forEach((e) => e.click()));
  const box = (page, sel) => page.$eval(sel, (e) => {
    const r = e.getBoundingClientRect();
    return { h: Math.round(r.height), right: Math.round(r.right), left: Math.round(r.left), shown: r.width > 0 && r.height > 0 && getComputedStyle(e).display !== 'none' };
  }).catch(() => null);
  const src = (name) => `#sources li[data-source="${name}"]`;
  const mi = (label) => `.menu .menu-item:has-text("${label}")`;

  // ------------------------------------------------------------------ Relay Max: header, overlays, feeds, cameras
  {
    const tag = 'One app (Relay Max)';
    const relay = relayFake();
    const w = await world(relay);
    const { fake, one } = w;
    try {
      const page = await w.open({ viewport: { width: 1440, height: 900 } });

      // -------- the header, as Relay's own pages have it
      check(await until(async () => (await page.title()) === 'OBS · Relay Max', 4000), `${tag}: the tab reads "OBS · Relay Max" (${await page.title()})`);
      const icon = await page.$eval('link[rel="icon"]', (e) => new URL(e.href).pathname);
      check(icon === '/favicon.svg', `${tag}: the tab's icon is Relay's /favicon.svg (${icon})`);
      await until(() => page.isVisible('[data-pro-video]'), 6000);
      const pills = await page.$$eval('.pro-topbar-inner > .pro-live-pill, .pro-topbar-inner > .pro-user-menu', (els) => els.map((e) => (
        e.classList.contains('is-test') ? 'test' : e.hasAttribute('data-pro-video') ? 'video' : e.hasAttribute('data-pro-status') ? 'status' : e.classList.contains('pro-user-menu') ? 'user' : '?')));
      check(pills.join(' ') === 'test video status user', `${tag}: TEST MODE, then VIDEO, then the stream status, then the account menu (${pills.join(' ')})`);
      const test = await page.$eval('.pro-live-pill.is-test', (e) => ({ text: e.textContent, title: e.title, label: e.getAttribute('aria-label'), icon: !!e.querySelector('svg') }));
      check(test.text === 'TEST MODE' && test.icon && test.label === 'Test mode is on' && test.title.startsWith('Test mode is on: streams are private'),
        `${tag}: the test pill reads "TEST MODE" with Relay's flask and explanation (${test.text})`);
      const chip = await page.$eval('[data-pro-video]', (e) => ({ tag: e.tagName, role: e.getAttribute('role'), label: e.getAttribute('aria-label'), title: e.title,
        name: e.querySelector('.pro-video-chip-name').textContent, state: e.querySelector('.pro-video-chip-state').textContent,
        upper: getComputedStyle(e.querySelector('.pro-video-chip-name')).textTransform, dot: e.querySelector('.pro-dot').className }));
      check(chip.name.toUpperCase() === 'VIDEO' && (chip.name === 'VIDEO' || chip.upper === 'uppercase') && chip.state === 'Running' && chip.label === 'Video: Running',
        `${tag}: the Video chip reads VIDEO Running, "Video: Running" for a screen reader (${JSON.stringify(chip)})`);
      check(chip.tag === 'SPAN' && chip.role === 'status' && chip.dot.includes('pro-tone-success'), `${tag}: the chip is a status (no link unless Relay gives one), with a green dot`);
      const heights = { test: (await box(page, '.pro-live-pill.is-test')).h, video: (await box(page, '[data-pro-video]')).h, status: (await box(page, '[data-pro-status]')).h,
        profile: (await box(page, '.pro-profile-button')).h, user: (await box(page, '.pro-user-button')).h };
      check(heights.test === 32 && heights.video === 32 && heights.status === 32 && heights.profile === 34 && heights.user === 36,
        `${tag}: Relay's heights: pills 32, profile button 34, account button 36 (${JSON.stringify(heights)})`);

      relay.status.video = { label: 'Problem', tone: 'danger', pulse: false, quiet: false, href: '/settings?tab=health' };
      check(await until(() => page.$eval('[data-pro-video]', (e) => e.tagName === 'A' && e.getAttribute('href') === '/settings?tab=health' && e.classList.contains('is-danger')
        && e.getAttribute('aria-label') === 'Video: Problem' && !e.hasAttribute('role')), 6000), `${tag}: "Problem" in red, a link where Relay gives one (its admins: Health)`);
      relay.status.video = { label: '<img src=x onerror=window.__xss=1>', tone: 'success', href: 'https://evil.example/' };
      check(await until(async () => (await page.$('[data-pro-video]')) === null, 6000) && await page.evaluate(() => !window.__xss), `${tag}: a state that isn't one of Relay's five shows no chip`);
      relay.status.video = { label: 'Restarting', tone: 'warn', pulse: true, quiet: false, href: '//evil.example/x' };
      check(await until(() => page.$eval('[data-pro-video]', (e) => e.tagName === 'SPAN' && e.classList.contains('is-warn') && !!e.querySelector('.pro-dot-pulse')), 6000),
        `${tag}: "Restarting" pulses in amber; a link to another site is not taken`);
      delete relay.status.video;
      check(await until(async () => (await page.$('[data-pro-video]')) === null, 6000) && await page.isVisible('[data-pro-status]') && await page.isVisible('.pro-live-pill.is-test'),
        `${tag}: a Relay that doesn't send video yet: no chip, the rest of the header as before`);
      relay.status.video = { label: 'Running', tone: 'success', pulse: false, quiet: false };

      const foot = await page.$eval('[data-pro-footer]', (e) => ({ version: e.querySelector('[data-pro-version]').textContent, build: e.querySelector('[data-pro-version] a').href,
        licence: e.querySelector('[data-pro-licence]').textContent, source: e.querySelector('[data-pro-licence] a').href, order: [...e.children].map((c) => Object.keys(c.dataset)[0]).join(' ') }));
      check(/^Relay Max v0\.2\.120 · build e5f17e7 \(.+\) · API 1\.23$/.test(foot.version) && foot.build === 'https://github.com/ItsLimitlezz/Relay-Pro/commit/e5f17e7',
        `${tag}: the footer's version line as Relay writes it, the build linked to its commit (${foot.version})`);
      check(foot.order === 'proVersion proLicence' && foot.licence.includes('free software under the GNU GPL') && !foot.licence.includes('CTD OBS') && foot.source.endsWith('/ctd-obs'),
        `${tag}: then the licence line, with the link to licences and source (${foot.licence})`);
      const reach = await page.evaluate(() => {
        const a = document.querySelector('[data-pro-licence] a');
        scrollTo(0, document.documentElement.scrollHeight);
        const r = a.getBoundingClientRect();
        return { inView: r.top >= 0 && r.bottom <= innerHeight + 0.5, bottom: r.bottom, onTop: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a };
      });
      check(reach.inView && reach.onTop, `${tag}: the footer can be scrolled to and nothing covers it (${JSON.stringify(reach)})`);
      await page.evaluate(() => scrollTo(0, 0));
      check((await page.getAttribute('#rail [data-nav="studio"]', 'aria-label')) === 'Studio Mode settings', `${tag}: the rail says "Studio Mode settings" (Relay Max's Studio is another page)`);

      // -------- Add source: the overlays first, capture devices behind "More"
      let items = await openAdd(page);
      check(items[0] === 'Overlay ▸' && items[1] === '-', `${tag}: Add source starts with "Overlay ▸" (${items.slice(0, 3).join(' | ')})`);
      check(['CTD Relay Feed', 'CTD Live Source', 'CTD Live Audio', 'Browser', 'Image'].every((l) => items.includes(l)) && !items.some((l) => /^Ctd /.test(l)),
        `${tag}: the CTD sources by their names (${items.filter((l) => /ctd/i.test(l)).join(', ')})`);
      const DEVICES = ['Audio Input Capture (ALSA)', 'Audio Input Capture (PulseAudio)', 'Video Capture Device (V4L2)', 'JACK Input Client', 'Blackmagic Device'];
      check(DEVICES.every((l) => !items.includes(l)) && !items.some((l) => l.includes('not on a server')) && items[items.length - 1] === 'More ▸',
        `${tag}: no capture device and nothing greyed out on the main list; "More ▸" is last (${items.slice(-4).join(' | ')})`);
      await page.click(mi('More ▸'));
      await until(async () => (await menu(page))[0] === '‹ Add source', 3000);
      items = await menu(page);
      check(items[0] === '‹ Add source' && items.some((l) => l.startsWith('Capture devices: only with a device') && l.endsWith('(off)')) && DEVICES.every((l) => items.includes(l))
        && !items.some((l) => l.includes('not on a server')), `${tag}: More has the capture devices under one line that says when they work (${items.join(' | ')})`);
      await closeMenu(page);
      const byKind = () => w.asked('GetPropertiesSchema').filter((c) => c.requestData.requestData && c.requestData.requestData.kind && !c.requestData.requestData.sourceName);
      check(byKind().length === 0, `${tag}: no device is asked for (Relay Max has none to pass in)`);

      await openAdd(page);
      await page.click(mi('Overlay ▸'));
      await until(async () => (await menu(page)).includes('Scoreboard'), 5000);
      items = await menu(page);
      check(items.join(' | ') === '‹ Add source | - | Lower third bar | Scoreboard | - | Make or edit overlays…', `${tag}: the overlays by name, then the way to the Overlays page (${items.join(' | ')})`);
      await page.click(mi('Scoreboard'));
      check(await until(() => relay.posts.length === 1, 5000) && relay.posts[0].id === 'scoreboard' && relay.posts[0].csrf === CSRF && JSON.stringify(relay.posts[0].body) === '{"scene":"Camera 1"}',
        `${tag}: one click asks Relay to add it to the scene being edited, with Relay's CSRF token (${JSON.stringify(relay.posts[0])})`);
      check(await said(page, '“Scoreboard” added to “Camera 1”') && await until(() => page.isVisible(src('Overlay: Scoreboard')), 5000), `${tag}: it says so and the source Relay made is in the list`);
      check(await until(() => page.$eval(src('Overlay: Scoreboard'), (e) => e.getAttribute('aria-selected') === 'true' || e.classList.contains('selected')), 3000), `${tag}: … and selected`);
      check(!w.asked('CreateInput').length && !w.asked('SetInputSettings').length, `${tag}: the page creates nothing and writes no address itself`);
      await clearToasts(page);

      // again, by keyboard: Relay answers "already"
      await page.focus('#dock-sources .dock-toolbar [data-act="add"]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.menu');
      await page.keyboard.press('Enter'); // the first item: Overlay ▸
      await until(async () => (await menu(page)).includes('Scoreboard'), 5000);
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowUp');
      check((await page.evaluate(() => document.activeElement.textContent)) === 'Scoreboard', `${tag}: the overlay list works with the arrow keys`);
      await page.keyboard.press('Enter');
      check(await said(page, '“Scoreboard” is already in “Camera 1”') && fake.state.items['Camera 1'].filter((x) => x.sourceName === 'Overlay: Scoreboard').length === 1,
        `${tag}: adding it again says it is already there and adds no second one`);
      await clearToasts(page);

      // Relay's refusal, in Relay's words, as text
      relay.refuse = [409, { error: 'This overlay has no page yet. <b>Save</b> it in Overlays first.', code: 'overlay_no_page' }];
      await openAdd(page);
      await page.click(mi('Overlay ▸'));
      check(await said(page, 'Overlays: This overlay has no page yet. <b>Save</b> it in Overlays first.') && (await page.$('#toast b')) === null,
        `${tag}: a refusal is shown in Relay's own words, as text`);
      relay.refuse = null;
      await clearToasts(page);
      await closeMenu(page);

      // Properties of a source that shows an overlay: its name, no address to edit, Defaults leaves the mark alone
      const w6 = fake.plugins['w6-properties'];
      fake.state.inputs.push({ inputName: 'Overlay', inputKind: 'browser_source', audio: false });
      fake.state.inputSettings.Overlay = { relay_overlay_id: 'scoreboard', url: 'http://127.0.0.1:1/overlay/scoreboard' };
      w6.user['input:Overlay'] = { relay_overlay_id: 'scoreboard', url: 'http://127.0.0.1:1/overlay/scoreboard', width: 1920, height: 1080 };
      fake.state.items['Camera 1'].push({ sceneItemId: 801, sourceName: 'Overlay', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: fake.state.items['Camera 1'].length });
      fake.emit('SceneItemCreated', { sceneName: 'Camera 1', sourceName: 'Overlay', sceneItemId: 801 });
      await until(() => page.isVisible(src('Overlay')), 5000);
      await page.click(`${src('Overlay')} .name`);
      await page.click('#dock-sources .dock-toolbar [data-act="properties"]');
      const D = '.scrim .modal';
      await until(() => page.isVisible(`${D} [data-prop="width"]`), 6000);
      check(await until(async () => (await page.textContent(`${D} [data-overlay-note]`)).startsWith('This source shows the overlay “Scoreboard”.'), 4000),
        `${tag}: Properties say which overlay the source shows (${await page.textContent(`${D} [data-overlay-note]`).catch(() => 'no note')})`);
      const rows = await page.$$eval(`${D} [data-prop]`, (els) => els.map((e) => e.dataset.prop));
      check(!rows.includes('url') && !rows.includes('is_local_file') && !rows.includes('local_file') && rows.includes('width') && rows.includes('css'),
        `${tag}: no address to edit there; the rest of the source's properties stay (${rows.join(', ')})`);
      await page.click(`${D} [data-action="defaults"]`);
      await sleep(500);
      await page.click(`${D} [data-action="ok"]`);
      await page.waitForSelector('.scrim', { state: 'detached', timeout: 5000 }).catch(() => {});
      check(w6.user['input:Overlay'].relay_overlay_id === 'scoreboard' && w6.user['input:Overlay'].url === 'http://127.0.0.1:1/overlay/scoreboard',
        `${tag}: Defaults and OK keep relay_overlay_id and the address Relay set (${JSON.stringify(w6.user['input:Overlay']).slice(0, 160)})`);
      await page.click(`${src('Lower third')} .name`);
      await page.click('#dock-sources .dock-toolbar [data-act="properties"]');
      await until(() => page.isVisible(`${D} [data-prop]`), 6000);
      check(await page.isHidden(`${D} [data-overlay-note]`), `${tag}: any other source's Properties are as before`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.scrim', { state: 'detached', timeout: 5000 }).catch(() => {});

      // "#add-overlay=<id>" while the page is open (Relay's Overlays page links here)
      await page.evaluate(() => { location.hash = '#add-overlay=nope-not-there'; });
      check(await said(page, 'Add overlay: That overlay no longer exists.') && (await page.$('[data-add-overlay]')) === null && await page.evaluate(() => location.hash === ''),
        `${tag}: #add-overlay with an id Relay doesn't list says so and asks nothing`);
      await clearToasts(page);
      await page.evaluate(() => { location.hash = '#add-overlay=<script>'; });
      await sleep(400);
      check((await page.$('[data-add-overlay]')) === null && relay.posts.length === 2, `${tag}: #add-overlay with something that isn't an id does nothing`);
      await page.evaluate(() => history.replaceState(null, '', location.pathname));

      // -------- the camera Relay Max leaves waiting: one click to choose it
      one.addRelayFeed('Camera 1', FEED, { enabled: false, id: 802 });
      fake.state.relayCameras = [{ feed: 'guest/side', name: 'Side camera', online: false }, { feed: 'guest/phone', name: 'Phone', online: true }];
      fake.emit('SceneItemCreated', { sceneName: 'Camera 1', sourceName: FEED, sceneItemId: 802 });
      const choose = `${src(FEED)} [data-choose-camera]`;
      check(await until(() => page.isVisible(choose), 6000) && (await page.textContent(choose)).trim() === 'Choose camera'
        && (await page.getAttribute(choose, 'aria-label')) === `Choose camera for ${FEED}`, `${tag}: a relay feed with no camera has a "Choose camera" button on its row`);
      check((await page.textContent(`${src(FEED)} .kind`)) === 'CTD Relay Feed', `${tag}: its row says "CTD Relay Feed"`);
      await page.focus(choose);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.menu');
      items = await menu(page);
      check(items.join(' | ') === 'Phone · sending now | Side camera · not sending', `${tag}: the cameras, the one sending now first (${items.join(' | ')})`);
      await page.keyboard.press('Enter');
      const set = () => w.asked('SetInputSettings').map((c) => c.requestData).find((d) => d.inputName === FEED);
      check(await until(() => !!set(), 4000) && set().overlay === true && JSON.stringify(set().inputSettings) === '{"profile":"default","feed":"guest/phone","feed_label":"Phone"}',
        `${tag}: Enter chooses it: the feed is set on the source, nothing else touched (${JSON.stringify(set() || {})})`);
      check(await until(() => fake.state.items['Camera 1'].find((x) => x.sourceName === FEED).sceneItemEnabled === true, 4000) && await said(page, `“${FEED}” shows Phone`)
        && await until(async () => (await page.$(choose)) === null, 4000), `${tag}: the hidden source is shown, it says so, and the button is gone`);
      await clearToasts(page);

      // a plugin from before the list: the button opens the source's Properties, where the list is
      fake.state.inputSettings[FEED] = { profile: 'default', feed: '', feed_label: '' };
      fake.state.relayCameras = null;
      fake.emit('InputNameChanged', { oldInputName: FEED, inputName: FEED });
      await until(() => page.isVisible(choose), 6000);
      await page.click(choose);
      check(await until(async () => (await page.$$('.scrim')).length > 0 && (await page.textContent('.scrim')).includes(`Properties for '${FEED}'`), 5000),
        `${tag}: with a plugin that has no camera list, the button opens the source's Properties`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.scrim', { state: 'detached', timeout: 5000 }).catch(() => {});

      // -------- Feeds lists relay feeds, each with what can be done to it
      fake.state.relayCameras = [{ feed: 'guest/phone', name: 'Phone', online: true }];
      one.addRelayFeed('Camera 2', 'Side (Relay)', { feed: 'guest/side', label: 'Side camera', id: 803 });
      one.addRelayFeed('Camera 2', 'Phone (Relay)', { feed: 'guest/phone', label: 'Phone', id: 804 });
      // the plugin's own sentences name "CTD OBS" and "CTD Relay": in Relay Max the page says the reason in the app's words
      fake.state.relayFeeds['Side (Relay)'] = { state: 'NO SIGNAL', relayState: 'offline', text: 'Nothing is being sent on this feed right now. It plays as soon as it starts.' };
      fake.state.relayFeeds[FEED] = { text: 'Choose a profile and a feed.' };
      fake.state.relayFeeds['Phone (Relay)'] = { width: 1280, height: 720, fps: 30 };
      await page.click('#rail [data-nav="feeds"]');
      const feed = (name) => `#feeds li[data-feed="${name}"]`;
      check(await until(() => page.isVisible(feed(FEED)), 6000) && await page.isVisible(feed('Side (Relay)')) && await page.isVisible(feed('Phone (Relay)')),
        `${tag}: Feeds lists the CTD Relay Feed sources (no more "No feeds yet" beside a live camera)`);
      const row = (name) => page.$eval(feed(name), (e) => ({ pill: e.querySelector('.row [data-state]').textContent, text: e.textContent,
        reason: (e.querySelector('[data-feed-reason]') || {}).textContent || '', buttons: [...e.querySelectorAll('button')].map((b) => b.textContent.trim()).join(',') }));
      const waiting = await row(FEED);
      check(waiting.pill === 'No camera chosen' && waiting.buttons === 'Choose camera' && waiting.reason === '',
        `${tag}: one with no camera says so and offers Choose camera, not Reconnect (${JSON.stringify(waiting)})`);
      const live = await row('Phone (Relay)');
      check(live.pill === 'Receiving' && live.text.includes('1280×720 · 30.00 fps') && live.text.includes('Phone') && live.buttons === 'Reconnect' && !live.reason,
        `${tag}: a playing one shows its camera's name, size and frame rate (${JSON.stringify(live)})`);
      const off = await row('Side (Relay)');
      check(off.pill === 'Camera not sending' && off.reason === 'Nothing is being sent on this camera right now. It plays as soon as it starts.' && off.buttons === 'Reconnect',
        `${tag}: one whose camera is off says why, in the app's words (${JSON.stringify(off)})`);
      fake.state.relayFeeds['Side (Relay)'] = { state: 'NO SIGNAL', relayState: 'not-connected', text: "CTD OBS isn't connected to CTD Relay. Connect it in the CTD Relay dock." };
      check(await until(async () => (await row('Side (Relay)')).reason === 'Not connected to Relay yet.', 6000) && !(await page.textContent('#feeds')).includes('CTD OBS')
        && !(await page.textContent('#feeds')).includes('CTD Relay dock'), `${tag}: no reason there says "CTD OBS" or points to a dock that isn't in Relay Max`);
      await page.click(`${feed('Side (Relay)')} button`);
      check(await until(() => w.asked('ReconnectFeed').some((c) => c.requestData.requestData.sourceName === 'Side (Relay)'), 4000) && await said(page, 'Reconnecting Side (Relay)'),
        `${tag}: Reconnect works for a relay feed`);
      await clearToasts(page);
      await page.click(`${feed(FEED)} [data-choose-camera]`);
      await page.waitForSelector('.menu');
      await page.click(mi('Phone · sending now'));
      check(await until(async () => (await row(FEED).catch(() => ({}))).pill === 'Receiving', 6000), `${tag}: Choose camera works from Feeds too; the row follows`);
      await page.keyboard.press('Escape');

      // what a row offers, for every state the plugin can say
      const rowsFor = await page.evaluate(async () => {
        const { feedRow } = await import('./js/panels/feeds.js');
        const r = (f, max = false) => { const x = feedRow(f, max); return `${x.word}|${x.kind}|${x.choose ? 'choose' : ''}|${x.reconnect ? 'reconnect' : ''}|${x.reason}`; };
        return [r({ sourceName: 'a', state: 'LIVE' }), r({ sourceName: 'a', state: 'STOPPED' }), r({ kind: 'relay', state: 'STOPPED', feed: '', text: 'Choose a profile and a feed.' }),
          r({ kind: 'relay', state: 'DISCONNECTED', feed: 'guest/x', text: '' }), r({ kind: 'relay', state: 'CONNECTING', relayState: 'connecting', feed: 'guest/x', text: 'Connecting…' }),
          r({ kind: 'relay', state: 'NO SIGNAL', relayState: 'token-refused', feed: 'guest/x', text: 'CTD Relay refused this OBS.' }),
          r({ kind: 'relay', state: 'RECONNECTING', relayState: 'reconnecting', feed: 'guest/x', text: 'The feed stopped. Reconnecting…' }),
          r({ kind: 'relay', state: 'NO SIGNAL', relayState: 'token-refused', feed: 'guest/x', text: 'CTD Relay refused this OBS.' }, true),
          r({ kind: 'relay', state: 'NO SIGNAL', relayState: 'something-new', feed: 'guest/x', text: 'CTD OBS says something new.' }, true)];
      });
      check(rowsFor.join('\n') === ['Receiving|ok||reconnect|', 'Stopped|idle||reconnect|', 'No camera chosen|idle|choose||', 'Not in a live scene|idle|||',
        'Connecting|warn||reconnect|', 'Not playing|error||reconnect|CTD Relay refused this OBS.', 'Reconnecting|warn||reconnect|The feed stopped. Reconnecting…',
        'Not playing|error||reconnect|Relay refused the connection.', 'Not playing|error||reconnect|'].join('\n'),
      `${tag}: feed rows: CTD Live as before; relay feeds get their own words, Reconnect only where something plays; standalone keeps the plugin's sentence (${rowsFor.join(' / ')})`);

      // no overlays yet: say so and lead to where they are made
      relay.overlays = [];
      await openAdd(page);
      await page.click(mi('Overlay ▸'));
      await until(async () => (await menu(page)).some((l) => l.startsWith('No overlays yet')), 5000);
      items = await menu(page);
      check(items.join(' | ') === '‹ Add source | - | No overlays yet (off) | - | Make one in Overlays…', `${tag}: with no overlays the list says so and leads to Overlays (${items.join(' | ')})`);
      await page.click(mi('Make one in Overlays…'));
      check(await until(() => page.url().endsWith('/studio/#/overlays'), 5000), `${tag}: … which opens Relay's Overlays page (${page.url()})`);
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors.join('; ')}` : ''}`);
      await page.close();

      // -------- "#add-overlay=<id>" on arrival: which scene, the current one first
      relay.overlays = relayFake().overlays;
      const arrive = await w.open({ viewport: { width: 1440, height: 900 } }, '#add-overlay=lower-3rd');
      check(await until(() => arrive.isVisible('[data-add-overlay="lower-3rd"]'), 8000) && (await arrive.textContent('.modal')).includes('Add “Lower third bar” to a scene'),
        `${tag}: arriving with #add-overlay=<id> asks which scene the overlay goes to`);
      const options = await arrive.$$eval('[data-add-overlay] select option', (els) => els.map((e) => e.value));
      check((await arrive.inputValue('[data-add-overlay] select')) === 'Camera 1' && options.length === fake.state.scenes.length && !options.includes('Vertical Cam'),
        `${tag}: the scene being edited is preselected; the list is the main canvas's scenes (${options.length})`);
      check(await arrive.evaluate(() => location.hash === '' && document.activeElement.tagName === 'SELECT'), `${tag}: the address is clean again (a reload doesn't ask twice) and the choice has the focus`);
      await arrive.selectOption('[data-add-overlay] select', 'Camera 2');
      const before = relay.posts.length;
      await arrive.click('.modal [data-add]');
      check(await until(() => relay.posts.length === before + 1, 5000) && JSON.stringify(relay.posts[before].body) === '{"scene":"Camera 2"}' && relay.posts[before].id === 'lower-3rd'
        && await said(arrive, '“Lower third bar” added to “Camera 2”'), `${tag}: Add puts it in the chosen scene (${JSON.stringify(relay.posts[before])})`);
      await arrive.evaluate(() => { location.hash = '#add-overlay=scoreboard'; });
      await until(() => arrive.isVisible('[data-add-overlay="scoreboard"]'), 5000);
      await arrive.keyboard.press('Escape');
      await sleep(400);
      check(relay.posts.length === before + 1 && (await arrive.$('[data-add-overlay]')) === null, `${tag}: Escape adds nothing`);
      await arrive.close();

      // -------- phone widths: Relay's header rules, nothing sideways, the footer above the tab bar
      for (const width of [390, 360]) {
        const ptag = `${tag}, ${width} px`;
        fake.state.inputSettings[FEED] = { profile: 'default', feed: '', feed_label: '' };
        relay.status.video = { label: 'Running', tone: 'success', pulse: false, quiet: false };
        const phone = await w.open({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
        await until(() => phone.isVisible('[data-pro-video]'), 6000);
        const sideways = () => phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        const inside = await phone.$$eval('.pro-topbar-inner > *', (els) => els.filter((e) => e.getBoundingClientRect().width > 0).every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5 && e.getBoundingClientRect().left >= -0.5));
        check((await sideways()) <= 0 && inside, `${ptag}: the header fits with TEST, VIDEO and LIVE all showing (${await sideways()}px sideways)`);
        const narrow = { test: await phone.$eval('.pro-live-pill.is-test', (e) => e.innerText.trim()), long: (await box(phone, '.pro-test-pill-long')).shown,
          brand: (await box(phone, '.pro-brand-text')).shown, state: (await box(phone, '.pro-video-chip-state')).shown, name: (await box(phone, '.pro-video-chip-name')).shown,
          elapsed: (await box(phone, '[data-pro-elapsed]')).shown, h: (await box(phone, '[data-pro-video]')).h, status: (await box(phone, '[data-pro-status]')).h };
        check(narrow.test === 'TEST' && !narrow.long && !narrow.brand && !narrow.state && narrow.name && narrow.h === 32 && narrow.status === 32 && narrow.elapsed === (width > 380),
          `${ptag}: as on Relay's pages: "TEST", VIDEO without its state, no brand text, the timer ${width > 380 ? 'kept' : 'dropped'} (${JSON.stringify(narrow)})`);
        relay.status.video = { label: 'Running', tone: 'success', pulse: false, quiet: true };
        check(await until(async () => !(await box(phone, '[data-pro-video]')).shown, 6000), `${ptag}: a quiet chip (all is well) steps back on a narrow screen`);
        const bottom = await phone.evaluate(() => {
          const a = document.querySelector('[data-pro-licence] a');
          scrollTo(0, document.documentElement.scrollHeight);
          const r = a.getBoundingClientRect();
          const bar = document.getElementById('tabbar').getBoundingClientRect();
          return { above: r.bottom <= bar.top + 0.5, onTop: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a, inView: r.top >= 0 };
        });
        check(bottom.above && bottom.onTop && bottom.inView, `${ptag}: the version and licence lines can be reached above the tab bar (${JSON.stringify(bottom)})`);
        await phone.evaluate(() => scrollTo(0, 0));
        await phone.click('#tabbar [data-view="sources"]');
        const pchoose = `${src(FEED)} [data-choose-camera]`;
        await until(() => phone.isVisible(pchoose), 6000);
        const b = await box(phone, pchoose);
        check(b && b.shown && b.right <= width && b.left >= 0 && (await sideways()) <= 0, `${ptag}: "Choose camera" fits its row (${JSON.stringify(b)})`);
        await phone.click(pchoose);
        await phone.waitForSelector('.menu');
        const fits = await phone.$eval('.menu', (e) => e.getBoundingClientRect().right <= innerWidth && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().bottom <= innerHeight);
        check(fits, `${ptag}: its menu fits the screen`);
        await closeMenu(phone);
        await phone.evaluate(() => { location.hash = '#add-overlay=scoreboard'; });
        await until(() => phone.isVisible('[data-add-overlay]'), 5000);
        const modal = await phone.$eval('.modal', (e) => e.getBoundingClientRect().right <= innerWidth + 0.5 && e.getBoundingClientRect().left >= -0.5 && e.scrollWidth <= e.clientWidth + 1);
        check(modal && (await sideways()) <= 0, `${ptag}: the "add to a scene" question fits`);
        await phone.close();
      }
      check(w.errors.length === 0, `${tag}: no page errors on arrival or on the phone${w.errors.length ? `: ${w.errors.join('; ')}` : ''}`);
    } finally {
      w.server.close();
    }
  }

  // ------------------------------------------------------------------ a Relay that announces no overlays (or a bad path)
  for (const [what, overlays] of [['no videoOverlays', undefined], ['a path on another site', { path: '//evil.example/overlays' }]]) {
    const tag = `One app (Relay Max, ${what})`;
    const relay = relayFake();
    if (overlays) relay.shell.videoOverlays = overlays;
    else delete relay.shell.videoOverlays;
    delete relay.status.video;
    const w = await world(relay);
    try {
      const page = await w.open({ viewport: { width: 1440, height: 900 } }, '#add-overlay=scoreboard');
      const items = await openAdd(page);
      check(!items.some((l) => l.startsWith('Overlay')) && items[0] !== '-', `${tag}: no Overlay entry in Add source (${items.slice(0, 2).join(' | ')})`);
      await closeMenu(page);
      check((await page.$('[data-add-overlay]')) === null && relay.lists === 0 && relay.posts.length === 0, `${tag}: #add-overlay asks nothing and Relay is never asked`);
      check((await page.$('[data-pro-video]')) === null && await page.isVisible('[data-pro-status]') && (await page.title()) === 'OBS · Relay Max', `${tag}: the header is whole without a Video chip`);
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors.join('; ')}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
    }
  }

  // ------------------------------------------------------------------ standalone CTD OBS Web: none of Relay's, devices by what exists
  {
    const tag = 'One app (standalone)';
    const w = await world(null);
    const { fake, one } = w;
    fake.state.devices = { alsa_input_capture: [], pulse_input_capture: ['USB microphone'] };
    try {
      const page = await w.open({ viewport: { width: 1440, height: 900 } }, '#add-overlay=scoreboard');
      const icon = await page.$eval('link[rel="icon"]', (e) => e.getAttribute('href'));
      check((await page.title()) === 'CTD OBS Web' && icon === 'assets/favicon.svg' && (await page.$('[data-pro-footer]')) === null && (await page.textContent('#foot-licence')).startsWith('CTD OBS is free software'),
        `${tag}: its own title, icon and footer (${await page.title()}, ${icon})`);
      check((await page.getAttribute('#rail [data-nav="studio"]', 'aria-label')) === 'Studio Mode settings', `${tag}: the rail says "Studio Mode settings" here too`);
      let items = await openAdd(page);
      check(!items.some((l) => l.startsWith('Overlay')) && (await page.$('[data-add-overlay]')) === null, `${tag}: no Overlay entry, and #add-overlay means nothing here`);
      check(items.includes('Audio Input Capture (PulseAudio)') && items.includes('Video Capture Device (V4L2)') && !items.includes('Audio Input Capture (ALSA)') && !items.includes('JACK Input Client'),
        `${tag}: a device kind stays on the main list while the engine has such a device (PulseAudio) or can't be asked (V4L2); ALSA with no device is under More`);
      check(!items.some((l) => l.includes('not on a server')) && items[items.length - 1] === 'More ▸', `${tag}: what a server can't have is no longer on the main list`);
      await page.click(mi('More ▸'));
      await until(async () => (await menu(page))[0] === '‹ Add source', 3000);
      items = await menu(page);
      check(items.includes('Audio Input Capture (ALSA)') && items.includes('JACK Input Client') && items.includes('Blackmagic Device') === false
        && items.some((l) => /Screen Capture.*not on a server\) \(off\)$/.test(l)) && items.some((l) => /Audio Output Capture.*not on a server\) \(off\)$/.test(l)),
      `${tag}: More has ALSA and JACK (both can be added), then the greyed-out "not on a server" ones (${items.join(' | ')})`);
      await page.click(mi('JACK Input Client'));
      check(await until(() => page.isVisible('.w1-add-source'), 4000), `${tag}: a device kind under More can still be added`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.w1-add-source', { state: 'detached', timeout: 3000 }).catch(() => {});
      const byKind = w.asked('GetPropertiesSchema').map((c) => c.requestData.requestData).filter((d) => d && d.kind && !d.sourceName).map((d) => d.kind);
      check(byKind.length > 0 && byKind.every((k) => k === 'alsa_input_capture' || k === 'pulse_input_capture'),
        `${tag}: only ALSA and PulseAudio are asked for their devices; V4L2 never by kind (${[...new Set(byKind)].join(', ')})`);
      // a sound card is plugged in (or passed to the container): the next look at the menu has ALSA back
      fake.state.devices.alsa_input_capture = ['USB Audio CODEC'];
      items = await openAdd(page);
      check(items.includes('Audio Input Capture (ALSA)'), `${tag}: once the engine lists a sound card, ALSA is back on the main list`);
      await closeMenu(page);

      // Choose camera is the plugin's, so it works here too
      one.addRelayFeed('Camera 1', FEED, { id: 802 });
      fake.state.relayCameras = [];
      fake.emit('SceneItemCreated', { sceneName: 'Camera 1', sourceName: FEED, sceneItemId: 802 });
      await until(() => page.isVisible(`${src(FEED)} [data-choose-camera]`), 6000);
      await page.click(`${src(FEED)} [data-choose-camera]`);
      check(await said(page, 'Choose camera: No cameras yet: add one in Relay first') && (await page.$('.menu')) === null, `${tag}: Choose camera with no camera to choose says so (no empty menu)`);
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors.join('; ')}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
    }
  }
}
