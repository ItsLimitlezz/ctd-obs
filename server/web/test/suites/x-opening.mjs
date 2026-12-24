// The page while it opens under Relay Max (html[data-by-relay], marked by server/web-server/server.mjs, whose own test
// checks the mark): never the password form or "CTD OBS", whatever is slow or fails. config.json is asked again until
// it answers (js/core/auth.js), and a page that lost one of its files loads itself again (js/boot.js). Standalone CTD
// OBS Web keeps its form, and only a 404 on config.json means standalone.

import { readFile } from 'node:fs/promises';
import { byRelay } from '../../../web-server/server.mjs';
import { createFakeObs } from '../fake-obs.mjs';
import { relayFake, serveOneApp } from './x-one-app.mjs';

const marked = async () => byRelay(await readFile(new URL('../../index.html', import.meta.url), 'utf8'));

export default async function ({ browser, check, until: untilFor, sleep }) {
  const until = (fn) => untilFor(fn, 45000); // a busy machine takes long to load the page's modules
  const errors = [];
  // routes: path → (n-th time asked) → a status, 'drop' (no network) or null (answer as usual)
  async function open(relay, routes = {}) {
    const fake = createFakeObs({ password: 'test-pass', auth: !relay });
    const server = await serveOneApp(fake, relay);
    const seen = { form: 0, name: 0, loads: 0, asked: {} };
    const [usual] = server.listeners('request');
    server.removeAllListeners('request');
    server.on('request', async (req, res) => {
      const path = new URL(req.url, 'http://x').pathname;
      if (path === '/') seen.loads++;
      if (routes[path]) {
        seen.asked[path] = (seen.asked[path] || 0) + 1;
        const answer = await routes[path](seen.asked[path]);
        if (answer === 'drop') return req.socket.destroy();
        if (answer) return res.writeHead(answer).end();
      }
      if (relay && path === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(await marked());
      return usual(req, res);
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    page.on('pageerror', (e) => errors.push(e.message));
    // until it is signed in, over reloads too: is the form there, or the product's name?
    await page.exposeFunction('sawIt', (what) => seen[what]++);
    await page.addInitScript(() => {
      const shown = (e) => !!e && e.getClientRects().length > 0;
      const look = () => {
        if (document.body) {
          if (document.body.classList.contains('signed-in')) return;
          if (shown(document.getElementById('password'))) window.sawIt('form');
          if (/CTD OBS/.test(document.body.innerText)) window.sawIt('name');
        }
        setTimeout(() => requestAnimationFrame(look), 50);
      };
      requestAnimationFrame(look); // only what is drawn: no frame comes before the stylesheets
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'commit' });
    const close = async () => {
      await page.close();
      fake.close?.();
      server.closeAllConnections?.();
      server.close();
    };
    return { page, seen, close };
  }
  const ready = (page) => until(() => page.evaluate(() => document.body.classList.contains('signed-in') && document.documentElement.classList.contains('supervised')));
  const clean = (seen) => seen.form === 0 && seen.name === 0;
  const said = (seen) => `form ${seen.form}, "CTD OBS" ${seen.name}, loads ${seen.loads}, asked ${JSON.stringify(seen.asked)}`;

  await Promise.all([
    (async () => {
      let release;
      const held = new Promise((ok) => (release = ok));
      const w = await open(relayFake(), { '/config.json': () => held });
      check(await until(() => w.page.isVisible('#opening')) && (await w.page.textContent('#opening')) === 'Opening video…', 'by Relay: "Opening video…" while it loads');
      await sleep(700);
      check(!(await w.page.evaluate(() => document.documentElement.classList.contains('supervised'))), 'by Relay: no html.supervised before config.json answered');
      release();
      check(await ready(w.page) && clean(w.seen) && !(await w.page.isVisible('#opening')), `by Relay: opens without ever showing the sign-in form (${said(w.seen)})`);
      await w.close();
    })(),
    (async () => {
      const w = await open(relayFake(), { '/config.json': (n) => [502, 'drop', 404][n - 1] });
      check(await ready(w.page) && clean(w.seen) && w.seen.asked['/config.json'] >= 4 && w.seen.loads === 1, `by Relay: a 502, no network and a 404 on config.json are asked again (${said(w.seen)})`);
      await w.close();
    })(),
    (async () => {
      const w = await open(relayFake(), { '/js/core/store.js': (n) => n === 1 && 502 });
      check(await ready(w.page) && clean(w.seen) && w.seen.loads === 2, `by Relay: one script lost, the page loads itself again (${said(w.seen)})`);
      check((await w.page.evaluate(() => sessionStorage.length)) === 0, 'by Relay: nothing left to count after a good load');
      await w.close();
    })(),
    (async () => {
      const w = await open(relayFake(), { '/js/app.js': (n) => n <= 3 && 502 });
      check(await ready(w.page) && clean(w.seen) && w.seen.loads === 2, `by Relay: no reload while that file still can't be loaded (${said(w.seen)})`);
      await w.close();
    })(),
    (async () => {
      // the stylesheet lost while config.json is slow: the page is drawn without it, and still shows no form
      const w = await open(relayFake(), { '/css/shell.css': (n) => n <= 2 && 502, '/config.json': async (n) => (n === 1 ? (await sleep(3000), 502) : null) });
      check(await until(() => w.page.isVisible('#opening')) && !(await w.page.isVisible('#password')), 'by Relay: a lost stylesheet shows no form either');
      check(await until(() => w.seen.loads === 2) && await ready(w.page) && clean(w.seen), `by Relay: and the page loads itself again for it (${said(w.seen)})`);
      await w.close();
    })(),
    (async () => {
      const w = await open(null, { '/config.json': () => 404 });
      check(await until(() => w.page.isVisible('#password')) && !(await w.page.isVisible('#opening')), 'standalone: the sign-in form, as before');
      await until(() => w.seen.asked['/config.json']);
      await sleep(2500);
      check(w.seen.asked['/config.json'] === 1, 'standalone: a 404 on config.json is the answer');
      await w.close();
    })(),
    (async () => {
      const w = await open(null, { '/config.json': () => 502 });
      check(await until(() => w.seen.asked['/config.json'] >= 2), 'standalone: any other failure is asked again');
      await w.page.fill('#password', 'test-pass');
      await w.page.click('#signin-btn');
      check(await until(() => w.page.isVisible('#app')), 'standalone: signing in works meanwhile');
      const asked = w.seen.asked['/config.json'];
      await sleep(2500);
      check(w.seen.asked['/config.json'] <= asked + 1 && (await w.page.isVisible('#app')), 'standalone: and ends the asking');
      await w.close();
    })(),
  ]);
  check(errors.length === 0, `opening: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
}
