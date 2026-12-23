// Phone widths (360, 390, 414 px), live, as Relay Max shows CTD OBS Web: supervised, inside Relay's header.
// From the CTO's first real run (2026-12-16): the SENDING timer covered the scene name, and the Stats panel's
// Dropped column was cut off. Also standalone (password, no Relay header). This suite serves the page itself: the
// shared fake asks for a password, and the supervised page has none.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeObs } from '../fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const json = (res, body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

// the page's files, plus what Relay Pro answers in supervised mode (config.json, its shell and live status)
function serve(fake, supervised) {
  const server = createServer(async (req, res) => {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (supervised && p === '/config.json') return json(res, { supervised: true });
    if (supervised && p === '/api/pro/shell') {
      return json(res, {
        brand: 'Relay Max', user: { username: 'producer', role: 'operator' },
        nav: [{ id: 'live', label: 'Live', href: '/live' }, { id: 'obs', label: 'OBS', href: '/obs/' }],
        live: { path: '/api/pro/status', everyMs: 5000 },
      });
    }
    if (supervised && p === '/api/pro/status') {
      return json(res, { profiles: [{ id: 'p1', name: 'Sunday service', color: '#ff00b8', status: 'live',
        startedAt: new Date(Date.now() - 3725000).toISOString() }], pairings: [] });
    }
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

const box = (p, sel) => p.evaluate((s) => {
  const e = document.querySelector(s);
  if (!e || !e.offsetParent) return null;
  const r = e.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
}, sel);
const overlap = (a, b) => !!a && !!b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

export default async function ({ browser, check, until, sleep }) {
  for (const mode of ['supervised', 'standalone']) {
    const supervised = mode === 'supervised';
    const fake = createFakeObs({ password: 'test-pass', auth: !supervised });
    // live and recording, with the vertical stream (an output named vertical_canvas_stream), and a long scene name
    Object.assign(fake.state, { streaming: true, recording: true, verticalStream: 'live' });
    const scene = 'Camera 2 – Main stage wide';
    fake.state.scenes.push(scene);
    fake.state.program = scene;
    const server = await serve(fake, supervised);
    const base = `http://127.0.0.1:${server.address().port}/`;
    try {
      for (const width of [360, 390, 414]) {
        const tag = `phone ${width} px, ${mode}`;
        const p = await browser.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
        try {
          await p.goto(base);
          if (!supervised) {
            await p.fill('#password', 'test-pass');
            await p.click('#signin-btn');
          }
          // supervised (Relay Max): our bar and its LIVE/REC pills are gone; Relay's header shows the live side
          if (supervised) await until(() => p.isVisible('.pro-live-pill'), 10000);
          else await until(() => p.isVisible('#live-pill'), 10000);
          await until(async () => (await p.textContent('#program-name')) === scene);
          await sleep(300);

          // (a) the LIVE timer and the scene name (standalone: our bar's pills; supervised: our bar is gone)
          const name = await box(p, '#program-name');
          const caption = await box(p, '.monitor-program figcaption');
          if (!supervised) {
            const live = await box(p, '#live-pill');
            const rec = await box(p, '#rec-pill');
            check(live && name && !overlap(live, name) && !overlap(live, caption) && !overlap(rec, caption),
              `W2 ${tag}: the LIVE and REC timers don't cover the scene name`);
          } else {
            check(await p.isHidden('#topbar') && !(await box(p, '#live-pill')) && !(await box(p, '#rec-pill')),
              `W2 ${tag}: our own bar is gone (no SENDING/REC pills of ours)`);
            const header = await box(p, '#pro-topbar');
            const app = await box(p, '#app');
            check(header && app && Math.abs(app.top - header.bottom) <= 1, `W2 ${tag}: the page starts right under Relay's header (${app && header ? Math.round(app.top - header.bottom) : '?'}px)`);
            check(name && caption && header && !overlap(header, caption), `W2 ${tag}: Relay's header doesn't cover the scene name`);
            const profile = await box(p, '.pro-profile-button');
            const relayLive = await box(p, '.pro-live-pill');
            check(profile && relayLive && !overlap(profile, relayLive), `W2 ${tag}: Relay's profile switcher doesn't cover its LIVE timer`);
          }
          // the keyboard help in More: supervised only (standalone has it on its own bar)
          check((await p.$eval('#more-help', (e) => !e.hidden)) === supervised, `W2 ${tag}: "Keyboard shortcuts" in More ${supervised ? 'is there' : 'only when supervised'}`);
          if (supervised) {
            // reachable: at the bottom of More, above the tab bar
            await p.click('#tabbar [data-view="more"]');
            const reach = await p.evaluate(() => {
              for (const el of [document.scrollingElement, document.querySelector('#workspace'), document.querySelector('#app')]) if (el) el.scrollTop = el.scrollHeight;
              const r = document.querySelector('#more-help').getBoundingClientRect();
              return { bottom: Math.round(r.bottom), tabbar: Math.round(document.querySelector('#tabbar').getBoundingClientRect().top) };
            });
            check(reach.bottom <= reach.tabbar, `W2 ${tag}: "Keyboard shortcuts" clears the tab bar at the end of More (${reach.bottom} ≤ ${reach.tabbar})`);
            await p.click('#more-help');
            check(await until(() => p.isVisible('#shortcuts-dialog')), `W2 ${tag}: it opens the keyboard shortcuts`);
            await p.keyboard.press('Escape');
            await p.click('#tabbar [data-view="scenes"]');
          }
          const sideways = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          check(sideways <= 0, `W2 ${tag}: no sideways scrolling (${sideways}px)`);

          // (b) the Stats panel's Outputs table: every column, Dropped included, fully on screen. Relay Max hides Stats
          // when supervised (Relay's Settings › Health and logs has it): there, More lists what stays
          await p.click('#tabbar [data-view="more"]');
          if (supervised) {
            const more = await p.$$eval('#more-nav [data-nav]', (els) => els.filter((e) => !e.hidden).map((e) => e.dataset.nav));
            check(['stats', 'logs', 'outputs', 'relay', 'outputs-relay', 'settings', 'profiles', 'collections'].every((id) => !more.includes(id))
              && more.includes('hotkeys'), `W2 ${tag}: More hides Relay's panels, and has Hotkeys (${more.join(', ')})`);
            continue;
          }
          await p.click('#more-nav [data-nav="stats"]');
          await until(async () => (await p.$$('.w7-statspanel [data-output]')).length === 2, 8000);
          // the drawer slides in from the right: measured on the way, everything sits a few px past the edge
          await until(() => p.evaluate(() => !document.getAnimations()
            .some((a) => a.animationName === 'slide-in' && a.playState !== 'finished')));
          // on a phone each output stacks: its name, then Bitrate and Dropped, each with its label
          const table = await p.evaluate(() => {
            const t = document.querySelector('.w7-outtable');
            const holder = t.closest('.drawer-body') || document.documentElement;
            const dropped = [...t.querySelectorAll('td[data-label="Dropped"]')];
            return {
              right: Math.max(...[...t.querySelectorAll('th, td')].filter((c) => c.offsetParent).map((c) => c.getBoundingClientRect().right)),
              view: Math.min(innerWidth, holder.getBoundingClientRect().right),
              scroll: holder.scrollWidth - holder.clientWidth,
              dropped: dropped.length,
              labelled: dropped.every((td) => getComputedStyle(td, '::before').content.includes('Dropped')
                || [...t.querySelectorAll('thead th')].some((th) => th.offsetWidth > 1 && th.textContent.trim() === 'Dropped')),
              inView: dropped.every((td) => { const r = td.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth; }),
            };
          });
          check(table.dropped === 2 && table.labelled && table.inView && table.right <= table.view && table.scroll <= 0,
            `W2 ${tag}: Stats shows Dropped in full, labelled, for every output (ends ${Math.round(table.right)} of ${Math.round(table.view)}px)`);
          const values = await p.$$eval('.w7-statspanel [data-output] td', (tds) => tds.every((td) => {
            const range = document.createRange();
            range.selectNodeContents(td);
            return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size <= 1;
          }));
          check(values, `W2 ${tag}: Stats values stay on one line`);
        } finally {
          await p.close();
        }
      }
    } finally {
      fake.close();
      server.close();
    }
  }
}
