// Lane W1, Relay Max "one app" rule 2 (Relay-Pro docs/relay-pro/ONE-APP.md → Words): in supervised mode no text a
// person reads says "CTD OBS" (text, aria-label, title, alt, placeholder, tooltip, screen-reader text, the document
// title); the engine is "video" and the page is "Switcher" (js/core/words.js). Standalone keeps "CTD OBS".
// Walks the page at 1440×900 and 390×844: the main view, every nav drawer, the keyboard help, a dropped connection.
// Panels that W9 hides in supervised mode (ONE-APP.md: Settings, Profiles, Scene collections, Stats, Logs, Outputs,
// CTD Relay, Outputs to Relay) aren't walked: their words don't change.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeObs } from '../fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
const json = (res, body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));

// the page's files, plus what Relay Pro answers in supervised mode (config.json, its shell and live status)
function serve(fake, supervised, ws = { refuse: false }) {
  const server = createServer(async (req, res) => {
    let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (supervised && p === '/config.json') return json(res, { supervised: true });
    if (supervised && p === '/api/pro/shell') {
      return json(res, {
        brand: 'Relay Pro Max', user: { username: 'producer', role: 'operator' },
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
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' && !ws.refuse ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}


// every place a person reads "CTD OBS" on the page
const collect = // runs in the page: every place a person reads "CTD OBS" (visible text, aria-label, title, alt, placeholder, tooltip, document.title)
() => {
  const hits = [];
  const RX = /CTD\s*OBS/i;
  if (RX.test(document.title)) hits.push(`document.title: ${document.title}`);
  const visible = (e) => (e.checkVisibility ? e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : !!e.offsetParent);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (RX.test(n.nodeValue) && n.parentElement && visible(n.parentElement) && !n.parentElement.closest('script,style,template')) hits.push(`text <${n.parentElement.tagName.toLowerCase()}${n.parentElement.id ? '#' + n.parentElement.id : ''}${n.parentElement.className && typeof n.parentElement.className === 'string' ? '.' + n.parentElement.className.split(' ')[0] : ''}>: ${n.nodeValue.trim().slice(0, 120)}`);
  }
  for (const e of document.querySelectorAll('[aria-label],[title],[alt],[placeholder],[data-tip],[aria-description]')) {
    if (!visible(e) && !e.closest('[role=dialog]')) continue;
    for (const a of ['aria-label', 'title', 'alt', 'placeholder', 'data-tip', 'aria-description']) {
      const v = e.getAttribute(a);
      if (v && RX.test(v)) hits.push(`${a} on <${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}>: ${v.slice(0, 120)}`);
    }
  }
  // the sr-only text counts too: a screen reader reads it
  for (const e of document.querySelectorAll('.sr-only, .visually-hidden')) if (RX.test(e.textContent) && !e.closest('[hidden]')) hits.push(`sr-only <${e.tagName.toLowerCase()}>: ${e.textContent.trim().slice(0, 120)}`);
  return [...new Set(hits)];
};

const HIDDEN_IN_SUPERVISED = new Set(['settings', 'profiles', 'collections', 'stats', 'logs', 'outputs', 'relay', 'outputs-relay']);

async function walk(p, fake, { supervised }) {
  const hits = new Map(); // where → strings
  const take = async (where) => {
    for (const x of await p.evaluate(collect)) hits.set(x, where);
  };
  await take('main view');
  const navs = await p.$$eval('#rail [data-nav], #tabbar [data-view]', (els) => els.filter((e) => e.offsetParent)
    .map((e) => ({ sel: e.dataset.nav ? `#rail [data-nav="${e.dataset.nav}"]` : `#tabbar [data-view="${e.dataset.view}"]`, id: e.dataset.nav || e.dataset.view })));
  for (const { sel, id } of navs) {
    if (supervised && HIDDEN_IN_SUPERVISED.has(id)) continue;
    if (await p.$('.drawer, .scrim')) {
      await p.keyboard.press('Escape');
      await p.waitForSelector('.drawer, .scrim', { state: 'detached', timeout: 3000 }).catch(() => {});
    }
    await p.click(sel, { timeout: 3000 }).catch(() => {});
    await p.waitForTimeout(500);
    await take(`after ${sel}`);
  }
  if (await p.$('.drawer, .scrim')) {
    await p.keyboard.press('Escape');
    await p.waitForSelector('.drawer, .scrim', { state: 'detached', timeout: 3000 }).catch(() => {});
  }
  // the keyboard help, which carries the licence line
  await p.locator('body').press('?');
  await p.waitForSelector('#shortcuts-dialog', { timeout: 3000 }).catch(() => {});
  await take('keyboard help');
  const help = await p.textContent('#shortcuts-dialog').catch(() => '');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  // a dropped connection: the banner, the toast, the mixer's note
  fake.dropClients();
  await p.waitForSelector('#conn-banner:not([hidden])', { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(400);
  await take('connection dropped');
  const banner = await p.textContent('#conn-banner').catch(() => '');
  const toasts = await p.textContent('#toast').catch(() => '');
  return { hits, help, banner, toasts, title: await p.title(), heading: await p.textContent('#app h1.sr-only').catch(() => '') };
}

export default async function ({ browser, check, until }) {
  for (const mode of ['supervised', 'standalone']) {
    const supervised = mode === 'supervised';
    const fake = createFakeObs({ password: 'test-pass', auth: !supervised });
    const ws = { refuse: false }; // true: the engine isn't answering yet (the WebSocket is refused)
    const server = await serve(fake, supervised, ws);
    const base = `http://127.0.0.1:${server.address().port}/`;
    try {
      for (const [width, height, extra] of [[1440, 900, {}], [390, 844, { isMobile: true, hasTouch: true }]]) {
        const tag = `W1 words, ${mode}, ${width}×${height}`;
        const p = await browser.newPage({ viewport: { width, height }, ...extra });
        const errors = [];
        p.on('pageerror', (e) => errors.push(e.message));
        try {
          if (supervised) {
            // video still starting: the sign-in screen stays up while the page retries, and says so without "CTD OBS"
            ws.refuse = true;
            await p.goto(base);
            await until(() => p.isVisible('#signin h1'), 5000);
            await p.waitForTimeout(400);
            const waiting = await p.evaluate(collect);
            check(waiting.length === 0, `${tag}: no "CTD OBS" while video is starting${waiting.length ? ` — ${waiting.join(' | ')}` : ''}`);
            check((await p.textContent('#signin h1')).trim() === 'Waiting for video…', `${tag}: the waiting screen says "Waiting for video…"`);
            check(!(await p.isVisible('#password')) && !(await p.isVisible('#signin-btn')), `${tag}: no password form while waiting`);
            ws.refuse = false; // the page signs in on its next try
          } else {
            await p.goto(base);
          }
          if (!supervised) {
            await p.fill('#password', 'test-pass');
            await p.click('#signin-btn');
          }
          await until(() => p.isVisible('#app'), 10000);
          await until(async () => (await p.$$('#scenes li')).length > 0, 8000);
          await p.waitForTimeout(800);
          if (supervised) {
            await p.screenshot({ path: join(webRoot, 'test', `out-w1-words-${width}.png`) }).catch(() => {});
          }
          const r = await walk(p, fake, { supervised });
          if (supervised) {
            const list = [...r.hits].map(([what, where]) => `${where}: ${what}`);
            check(list.length === 0, `${tag}: no "CTD OBS" anywhere a person reads${list.length ? ` — ${list.join(' | ')}` : ''}`);
            check(r.title === 'Switcher · Relay Pro Max', `${tag}: the document title is "Switcher · <Relay's name>", as Relay titles its pages (${r.title})`);
            check(r.heading === 'Switcher', `${tag}: the screen-reader heading is "Switcher"`);
            check(/Video isn't responding/.test(r.banner) && /Video isn't responding/.test(r.toasts), `${tag}: a dropped connection says "Video isn't responding"`);
            check(/The video engine is free software under the GNU GPL/.test(r.help), `${tag}: the licence line stays, naming the engine`);
          } else {
            check(r.title === 'CTD OBS Web', `${tag}: standalone keeps the title "CTD OBS Web"`);
            check(r.heading === 'CTD OBS', `${tag}: standalone keeps the heading "CTD OBS"`);
            check(/Connection to CTD OBS lost/.test(r.banner), `${tag}: standalone keeps "Connection to CTD OBS lost"`);
            check(/CTD OBS is free software/.test(r.help), `${tag}: standalone keeps "CTD OBS is free software"`);
            check((await p.textContent('#signin h1')).trim() === 'Sign in to CTD OBS', `${tag}: standalone keeps "Sign in to CTD OBS"`);
          }
          check(errors.length === 0, `${tag}: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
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
