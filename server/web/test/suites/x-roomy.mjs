// Relay Max's OBS page in a low window (/obs/?embed=1 inside a page of Relay's, a MacBook's 1440×900): the Program
// picture comes first. One slim row over it, lower docks, the mixer's buttons in a menu, no notes that never go away,
// "PROGRAM" instead of "SENDING", and cameras by their names. Standalone CTD OBS Web keeps everything as it was.

import { createFakeObs } from '../fake-obs.mjs';
import { relayFake, serveOneApp } from './x-one-app.mjs';

const CAMERA = 'Stage left (Relay)';

export default async function ({ browser, check, until, sleep }) {
  const errors = [];
  async function world(relay) {
    const fake = createFakeObs({ password: 'test-pass', auth: !relay });
    const st = fake.state;
    fake.oneApp?.addRelayFeed?.(st.program, CAMERA, { feed: 'guest/left', label: 'Stage left', id: 940 });
    if (!st.inputs.some((i) => i.inputName === CAMERA)) {
      st.inputs.push({ inputName: CAMERA, inputKind: 'ctd_relay_feed_source', volumeDb: 0, muted: false, audio: true });
      st.items[st.program].push({ sceneItemId: 940, sourceName: CAMERA, sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: 9 });
    }
    st.items[st.program].push({ sceneItemId: 941, sourceName: 'A hidden overlay', sceneItemEnabled: false, sceneItemLocked: false, sceneItemIndex: 10 });
    st.streaming = true;
    const server = await serveOneApp(fake, relay);
    return { fake, server, signIn: !relay, base: `http://127.0.0.1:${server.address().port}/` };
  }
  async function open(w, size, query = '') {
    const page = await browser.newPage({ viewport: size });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(w.base + query);
    if (w.signIn) {
      await page.fill('#password', 'test-pass');
      await page.click('#signin-btn');
    }
    await until(async () => (await page.$$('#scenes li')).length >= 3 && (await page.$$('.mx-strip')).length > 0, 10000);
    await sleep(400);
    return page;
  }
  const box = (page, sel) => page.evaluate((q) => {
    const r = document.querySelector(q).getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right), left: Math.round(r.left), bottom: Math.round(r.bottom) };
  }, sel);
  const pill = (page) => page.evaluate(() => {
    const p = document.querySelector('.monitor-program .monitor-pill .pill');
    return `${p.className.match(/pill-(\w+)/)[1]} ${p.textContent.trim()}`;
  });
  const setStream = (w, d) => {
    w.fake.state.streaming = d.outputActive;
    w.fake.emit('StreamStateChanged', d);
  };

  const relay = relayFake();
  relay.status.profiles[0].status = 'offline';
  const w = await world(relay);
  try {
    {
      const page = await open(w, { width: 1330, height: 735 }, '?embed=1');
      const pic = await box(page, '.monitor-program .screen');
      check(pic.w >= 760 && pic.h >= 428, `Roomy: at 1440×900 the Program picture is at least 760×428 (${pic.w}×${pic.h})`);
      const bar = await box(page, '.pe-toolbar');
      check(bar.bottom <= pic.top && bar.right <= pic.right + 1, `Roomy: the edit controls are in one row over the picture (${JSON.stringify(bar)})`);
      check((await page.getAttribute('.pe-live', 'title') || '').includes('read-only') && (await page.textContent('.pe-status')).includes('read-only'),
        'Roomy: why it is read-only is on Edit live, and still read out');
      const docks = await page.evaluate(() => [...document.querySelectorAll('.docks > .dock')].map((d) => Math.round(d.getBoundingClientRect().height)));
      check(docks.length === 5 && docks.every((h) => h >= 200), `Roomy: five docks, none squashed (${docks})`);
      const mixer = await page.evaluate(() => {
        const d = document.querySelector('#dock-mixer .dock-body').getBoundingClientRect();
        const s = document.querySelector('.mx-strip').getBoundingClientRect();
        return { above: Math.round(s.top - d.top), whole: s.bottom <= d.bottom, bar: document.querySelector('.mx-bar').getClientRects().length };
      });
      check(mixer.above <= 12 && mixer.whole && !mixer.bar, `Roomy: the mixer starts with a whole strip (${JSON.stringify(mixer)})`);
      check(await page.isHidden('#scenes-live-hint'), 'Roomy: no "a click goes straight to Program" note, though the engine is sending');
      check(await page.isHidden('.w7-transitions h3:has-text("Quick Transitions")'), 'Roomy: no Quick Transitions while Studio Mode is off');
      const lap = await page.evaluate(() => {
        const l = document.querySelector('.w7-transitions .w7-lbl');
        const range = document.createRange();
        range.selectNodeContents(l);
        return range.getBoundingClientRect().right - document.querySelector('#transition-select').getBoundingClientRect().left;
      });
      check(lap <= 0, `Roomy: "Transition" doesn't run under its list (${lap})`);

      const row = `#sources [data-source="${CAMERA}"]`;
      check((await page.textContent(`${row} .name`)) === 'Stage left' && (await page.textContent(`${row} .kind`)) === 'Camera', 'Roomy: a camera is "Stage left · Camera" in Sources');
      const strip = `.mx-strip[data-input="${CAMERA}"]`;
      check((await page.textContent(`${strip} .mx-name`)) === 'Stage left' && (await page.getAttribute(`${strip} .mx-name`, 'title')) === CAMERA,
        'Roomy: and "Stage left" in the mixer, with its real name as the tooltip');
      await page.click(`${strip} .mx-mute`);
      check(await until(() => w.fake.state.inputs.find((i) => i.inputName === CAMERA).muted === true), 'Roomy: muting it still names the real source');
      // a second source that would then read the same: both keep their full names
      w.fake.state.inputs.push({ inputName: 'Stage left', inputKind: 'ffmpeg_source', volumeDb: 0, muted: false, audio: true });
      w.fake.emit('InputCreated', { inputName: 'Stage left', inputKind: 'ffmpeg_source' });
      check(await until(async () => (await page.textContent(`${strip} .mx-name`)) === CAMERA), 'Roomy: two that would read the same keep their full names');
      w.fake.state.inputs = w.fake.state.inputs.filter((i) => i.inputName !== 'Stage left');
      w.fake.emit('InputRemoved', { inputName: 'Stage left' });

      // the mixer's menu does what its buttons did
      const menu = async (label) => {
        await page.click('[data-act="mixer-menu"]');
        await page.click(`.menu .menu-item:has-text("${label}")`);
      };
      await menu('Vertical');
      check((await page.getAttribute('.mx', 'data-layout')) === 'vertical', 'Roomy: the mixer menu switches the layout');
      await menu('Horizontal');
      await menu('Hide all');
      check(await until(async () => (await page.$$('.mx-strip:not([hidden])')).length === 0) && (await page.textContent('.mx-empty')).includes('menu'),
        'Roomy: Hide all from the menu, and the note says where Show all is');
      await menu('Show all');
      check(await until(async () => (await page.$$('.mx-strip:not([hidden])')).length > 0), 'Roomy: Show all from the menu');
      await menu('Advanced Audio Properties');
      check(await until(() => page.isVisible('.aa')), 'Roomy: Advanced Audio Properties from the menu');
      await page.keyboard.press('Escape');

      // the pill: calm while it only sends, magenta when Relay says live, a warning when Relay gets nothing
      check((await pill(page)) === 'program PROGRAM' && !(await page.evaluate(() => document.body.classList.contains('on-air'))),
        `Roomy: sending to Relay reads PROGRAM, not on air (${await pill(page)})`);
      relay.status.profiles[0].status = 'live';
      check(await until(async () => (await pill(page)) === 'live PROGRAM' && page.evaluate(() => document.body.classList.contains('on-air')), 6000), 'Roomy: on air once Relay is live');
      relay.status.profiles[0].status = 'offline';
      setStream(w, { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
      check(await until(async () => (await pill(page)) === 'warn NOT SENDING', 6000), `Roomy: says so when nothing is sent (${await pill(page)})`);
      setStream(w, { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });

      // Studio Mode brings Quick Transitions back
      w.fake.state.studio = true;
      w.fake.emit('StudioModeStateChanged', { studioModeEnabled: true });
      check(await until(() => page.isVisible('.w7-transitions h3:has-text("Quick Transitions")')), 'Roomy: Quick Transitions with Studio Mode on');
      w.fake.state.studio = false;
      w.fake.emit('StudioModeStateChanged', { studioModeEnabled: false });

      // a height someone dragged stays
      await page.evaluate(() => localStorage.setItem('ctd-obs-web.layout', JSON.stringify({ dockH: 340 })));
      await page.reload();
      check(await until(async () => (await box(page, '.docks')).h === 340, 8000), 'Roomy: a dock height someone chose stays');
      await page.evaluate(() => localStorage.removeItem('ctd-obs-web.layout'));
      await page.close();
    }
    {
      // Relay's own dock open, Studio Mode on: nothing overlaps, both names readable
      w.fake.state.studio = true;
      w.fake.state.preview = w.fake.state.scenes.find((s) => s !== w.fake.state.program);
      const page = await open(w, { width: 1076, height: 735 }, '?embed=1');
      await until(() => page.isVisible('#preview-monitor'));
      const pic = await box(page, '#preview-monitor .screen');
      const bar = await box(page, '#preview-monitor .pe-toolbar');
      const name = await box(page, '#preview-name');
      check(bar.right <= pic.right + 1 && name.w >= 40 && name.right <= bar.left, `Roomy: Studio Mode in a narrow frame: name and controls fit over the Preview (${JSON.stringify({ pic, bar, name })})`);
      w.fake.state.studio = false;
      await page.close();
    }
    // the row in every state (inside a group with a long name, editing live, both), from a wide frame to the narrowest
    // one that isn't a phone: nothing past the picture's edge, nothing on top of something else
    for (const studio of [false, true]) {
      w.fake.state.studio = studio;
      for (const width of [1330, 1076, 900, 722]) {
        const page = await open(w, { width, height: 735 }, '?embed=1');
        const wrong = await page.evaluate((mon) => {
          const bar = document.querySelector('.pe-toolbar');
          const out = bar.querySelector('.pe-out');
          const chip = bar.querySelector('.pe-live-chip');
          const live = bar.querySelector('.pe-live');
          const right = document.querySelector(`${mon} .screen`).getBoundingClientRect().right;
          const found = [];
          live.hidden = false;
          out.textContent = '↑ A group with a very long name, longer than any row';
          for (const [inGroup, editing] of [[false, false], [true, false], [false, true], [true, true]]) {
            out.hidden = !inGroup;
            chip.hidden = !editing;
            const parts = [...document.querySelectorAll(`${mon} figcaption > :not(.pe-toolbar), .pe-toolbar > :not(.pe-status)`)]
              .map((e) => [e.className, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0);
            parts.forEach(([name, r], i) => {
              if (r.right > right + 1) found.push(`${name} past the edge by ${Math.round(r.right - right)} (group ${inGroup}, live ${editing})`);
              if (i && r.left < parts[i - 1][1].right - 1) found.push(`${name} over ${parts[i - 1][0]} (group ${inGroup}, live ${editing})`);
            });
            if (inGroup && out.getBoundingClientRect().width < 24) found.push('no way out of the group');
          }
          return found;
        }, studio ? '#preview-monitor' : '.monitor-program');
        // the lists: one row of buttons, nothing over a row's edge, no line of its own for "Hidden" or PROGRAM
        const lists = await page.evaluate(() => {
          const found = [];
          for (const id of ['scenes', 'sources']) {
            const dock = document.getElementById(`dock-${id}`);
            const buttons = [...dock.querySelectorAll('.dock-toolbar .btn')].map((b) => b.getBoundingClientRect()).filter((r) => r.width);
            if (new Set(buttons.map((r) => Math.round(r.top))).size !== 1) found.push(`${id}: its buttons break into two rows`);
            if (buttons.some((r) => r.width < 24 || r.right > dock.getBoundingClientRect().right)) found.push(`${id}: a button is too small or cut`);
            for (const row of dock.querySelectorAll('.list-row')) {
              const edge = row.getBoundingClientRect();
              for (const part of row.querySelectorAll('.pill, .name, .kind')) {
                const r = part.getBoundingClientRect();
                if (r.width && (r.bottom > edge.bottom || r.top < edge.top || r.right > edge.right)) found.push(`${id}: ${part.className} "${part.textContent}" over the row's edge`);
              }
            }
          }
          const strip = document.querySelector('.mx-strip').getBoundingClientRect();
          if ([...document.querySelectorAll('.mx-strip:first-of-type *')].some((e) => e.getBoundingClientRect().right > strip.right + 1)) found.push('mixer: a strip is wider than its frame');
          if (!document.querySelector('#scenes .list-row.program .pill').textContent.includes('PROGRAM')) found.push('scenes: PROGRAM is not read out');
          return found;
        });
        check(!lists.length, `Roomy: the lists are tidy at ${width} px${studio ? ', Studio Mode' : ''}${lists.length ? `: ${lists.join('; ')}` : ''}`);
        check(!wrong.length, `Roomy: the row fits in every state at ${width} px${studio ? ', Studio Mode' : ''}${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
        await page.close();
      }
    }
    w.fake.state.studio = false;
    {
      const page = await open(w, { width: 390, height: 800 }, '?embed=1');
      const pic = await box(page, '.monitor-program .screen');
      check((await box(page, '.pe-toolbar')).top >= pic.bottom && await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), 'Roomy: a phone keeps the controls under the picture');
      await page.close();
    }
  } finally {
    w.server.close();
  }

  const alone = await world(null);
  try {
    const page = await open(alone, { width: 1440, height: 900 });
    const pic = await box(page, '.monitor-program .screen');
    check((await box(page, '.pe-toolbar')).top >= pic.bottom && (await box(page, '.docks')).h === 300 && await page.isVisible('.mx-bar') && !(await page.$('.mx-more')),
      'Standalone: controls under the picture, 300 px docks and the mixer buttons, as before');
    check((await pill(page)) === 'live LIVE' && await page.isVisible('#scenes-live-hint') && await page.isVisible('.w7-transitions h3:has-text("Quick Transitions")'),
      `Standalone: LIVE, the live note and Quick Transitions, as before (${await pill(page)})`);
    check((await page.textContent(`#sources [data-source="${CAMERA}"] .name`)) === CAMERA && (await page.textContent(`#sources [data-source="${CAMERA}"] .kind`)) === 'CTD Relay Feed',
      'Standalone: a relay feed keeps its full name and type');
    await page.close();
  } finally {
    alone.server.close();
  }
  check(errors.length === 0, `Roomy: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
}
