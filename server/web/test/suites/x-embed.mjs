// The OBS page inside a page of Relay's: /obs/?embed=1 in a same-origin frame (js/core/embed.js). No header or footer
// of its own, the window filled, links that leave it leave in the window around it, and the "Make or edit overlays…"
// address from the shell's `files` (the Library's tabs) before its `nav`. Without the parameter nothing changes, and
// standalone CTD OBS Web ignores it.

import { createFakeObs } from '../fake-obs.mjs';
import { relayFake, serveOneApp } from './x-one-app.mjs';

const LIBRARY = [{ id: 'overlays', label: 'Overlays', href: '/studio/#/library/overlays' }, { id: 'templates', label: 'Templates', href: '/studio/#/templates' }];

export default async function ({ browser, check, until, sleep }) {
  const errors = [];
  async function world(relay) {
    const fake = createFakeObs({ password: 'test-pass', auth: !relay });
    const server = await serveOneApp(fake, relay);
    return { fake, server, base: `http://127.0.0.1:${server.address().port}/` };
  }
  const ready = async (f) => (await until(async () => (await f.$$('#scenes li').catch(() => [])).length >= 3, 10000)) && (await sleep(300), true);
  const look = (f) => f.evaluate(() => {
    const app = document.getElementById('app').getBoundingClientRect();
    const shown = (sel) => [...document.querySelectorAll(sel)].some((e) => e.getClientRects().length > 0);
    const root = document.scrollingElement;
    return { header: shown('.pro-topbar, #topbar'), footer: shown('.pro-app-footer, .foot'), look: document.documentElement.classList.contains('relay-shell'),
      app: [app.left, app.top, app.right, app.bottom].map(Math.round), win: [0, 0, innerWidth, innerHeight],
      scrolls: root.scrollHeight > innerHeight || root.scrollWidth > innerWidth };
  });
  // a page of Relay's with the OBS page in a frame
  async function framed(w, { width = 1000, height = 700, viewport = { width: 1440, height: 900 }, query = '?embed=1' } = {}) {
    const page = await browser.newPage({ viewport });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${w.base}studio/`);
    await page.evaluate(({ src, width: fw, height: fh }) => {
      const f = document.createElement('iframe');
      f.id = 'switcher';
      f.src = src;
      f.style.cssText = `border:0;width:${fw}px;height:${fh}px`;
      document.body.replaceChildren(f);
    }, { src: `/${query}`, width, height });
    const f = await (await page.waitForSelector('#switcher')).contentFrame();
    return { page, f };
  }
  const openOverlays = async (f) => {
    await f.click('#dock-sources .dock-toolbar [data-act="add"]');
    await f.click('.menu .menu-item:has-text("Overlay ▸")', { timeout: 5000 });
    await f.waitForSelector('.menu .menu-item:has-text("Scoreboard")', { timeout: 5000 });
  };

  const relay = relayFake();
  relay.shell.nav = relay.shell.nav.filter((it) => it.id !== 'overlays' && it.id !== 'obs'); // Relay Max's five-item menu
  relay.shell.files = LIBRARY;
  const w = await world(relay);
  try {
    for (const [name, size] of [['1000×700', { width: 1000, height: 700 }], ['390×800', { width: 390, height: 800 }]]) {
      const { page, f } = await framed(w, size);
      check(await ready(f), `Embed ${name}: works in a frame of the same origin (connected, scenes listed)`);
      await until(() => f.evaluate(() => document.documentElement.classList.contains('relay-embed')), 5000);
      const l = await look(f);
      check(!l.header && !l.footer && l.look, `Embed ${name}: no header and no footer, Relay's look kept (${JSON.stringify(l)})`);
      check(l.app.join() === l.win.join() && !l.scrolls, `Embed ${name}: fills its window, no margin and nothing to scroll (${l.app} in ${l.win})`);
      await page.close();
    }
    {
      const { page, f } = await framed(w);
      await ready(f);
      await openOverlays(f);
      await f.click('.menu .menu-item:has-text("Make or edit overlays…")');
      check(await until(() => page.url() === `${w.base}studio/#/library/overlays`, 5000), `Embed: "Make or edit overlays…" goes to the Library's Overlays, in the window around the frame (${page.url()})`);
      await page.close();
    }
    {
      // the confirms still know that the show is live, though the header that says it isn't drawn
      const { page, f } = await framed(w);
      await ready(f);
      check(await until(() => f.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.endsWith('/api/pro/status'))), 5000),
        'Embed: still asks Relay whether the show is live');
      await page.close();
    }
    {
      // without the parameter: as before, in a frame too; the Library's address, else the menu's
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(w.base);
      await ready(page);
      await until(() => page.isVisible('.pro-topbar'), 5000);
      const l = await look(page);
      check(l.header && l.app[1] === 96, `Without embed: Relay's header as before (${JSON.stringify(l)})`);
      await openOverlays(page);
      await page.click('.menu .menu-item:has-text("Make or edit overlays…")');
      check(await until(() => page.url() === `${w.base}studio/#/library/overlays`, 5000), `Without embed: the Library's Overlays, in the page's own window (${page.url()})`);
      await page.close();
    }
    {
      // a Relay from before the Library: `files` without overlays, and the menu item
      relay.shell.nav.push({ id: 'overlays', label: 'Overlays', href: '/studio/#/overlays' });
      relay.shell.files = [{ id: 'media', label: 'For overlays', href: '/studio/#/media' }];
      const { page, f } = await framed(w);
      await ready(f);
      await openOverlays(f);
      await f.click('.menu .menu-item:has-text("Make or edit overlays…")');
      check(await until(() => page.url() === `${w.base}studio/#/overlays`, 5000), `Embed, an older Relay: the menu's Overlays (${page.url()})`);
      await page.close();
    }
  } finally {
    w.server.close();
  }

  const alone = await world(null);
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${alone.base}?embed=1`);
    await page.fill('#password', 'test-pass');
    await page.click('#signin-btn');
    await ready(page);
    check(await page.isVisible('#topbar') && await page.isVisible('#stream-btn'), 'Standalone: ?embed=1 means nothing, its own bar stays');
    await page.close();
  } finally {
    alone.server.close();
  }
  check(errors.length === 0, `Embed: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
}
