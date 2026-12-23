// Relay Max: an overlay in a scene is the engine's own "Overlay" source (kind ctd_overlay_source, supervised mode;
// plugins/ctd-live-source/docs/supervised.md section 9). In Add source it is the "Overlay ▸" entry at the top, never
// a second entry and never under Browser, and it is still added through Relay (Relay makes the source). A row shows
// the kind "Overlay" and the overlay's name, and says when the overlay was deleted or has a problem. With an engine
// from before the kind everything is as it was (marked browser sources), and standalone CTD OBS Web gains nothing.
//
// The page is served with x-one-app.mjs's stand-in Relay; the engine's side is fake/x-overlay-source.mjs.

import { createFakeObs } from '../fake-obs.mjs';
import { relayFake, serveOneApp } from './x-one-app.mjs';

const KIND = 'ctd_overlay_source';
const KINDS = ['ctd_relay_feed_source', 'ctd_live_audio_source', 'browser_source', 'alsa_input_capture'];
const LIST = [{ id: 'scoreboard', name: 'Scoreboard', width: 1920, height: 1080, problem: '' }, { id: 'lower-3rd', name: 'Lower third bar', width: 1920, height: 1080, problem: '' }];
const D = '.scrim .modal';

export default async function ({ browser, check, until, sleep }) {
  async function world(relay, { kind = true } = {}) {
    const fake = createFakeObs({ password: 'test-pass', auth: !relay });
    fake.state.extraKinds = kind ? [...KINDS, KIND] : [...KINDS];
    fake.state.overlayList = LIST.map((o) => ({ ...o }));
    const server = await serveOneApp(fake, relay);
    const base = `http://127.0.0.1:${server.address().port}/`;
    const errors = [];
    const open = async () => {
      const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      p.on('pageerror', (e) => errors.push(e.message));
      await p.emulateMedia({ reducedMotion: 'reduce' });
      await p.goto(base);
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
    return { fake, ov: fake.plugins['x-overlay-source'], server, open, errors, asked };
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
  const mi = (label) => `.menu .menu-item:has-text("${label}")`;
  const src = (name) => `#sources li[data-source="${name}"]`;
  const kindOf = (page, name) => page.textContent(`${src(name)} .kind`).catch(() => null);
  const pill = (page, name) => page.$eval(`${src(name)} [data-overlay-state]`, (e) => ({ text: e.textContent, state: e.dataset.overlayState, title: e.title })).catch(() => null);
  const kindIs = (page, name, text) => until(async () => (await kindOf(page, name)) === text, 5000);
  const plain = (items) => items.filter((l) => /^(Overlay|Ctd Overlay Source|ctd_overlay_source)( \(.*\))?$/.test(l));
  const addScoreboard = async (page) => {
    await openAdd(page);
    await page.click(mi('Overlay ▸'));
    await until(async () => (await menu(page)).includes('Scoreboard'), 5000);
    await page.click(mi('Scoreboard'));
  };

  // ------------------------------------------------------------- Relay Max, an engine with the Overlay kind
  {
    const tag = 'Overlay source (Relay Max)';
    const relay = relayFake();
    const w = await world(relay);
    const { fake, ov } = w;
    const NAME = 'Overlay: Scoreboard';
    try {
      const page = await w.open();

      // -------- Add source
      let items = await openAdd(page);
      check(items[0] === 'Overlay ▸' && items[1] === '-' && plain(items).length === 0 && items.includes('Browser'),
        `${tag}: Add source starts with "Overlay ▸"; the kind is not listed a second time (${items.slice(0, 4).join(' | ')})`);
      if (items.includes('More ▸')) {
        await page.click(mi('More ▸'));
        await until(async () => (await menu(page))[0] === '‹ Add source', 3000);
        items = await menu(page);
        check(plain(items).length === 0, `${tag}: … nor under More (${items.join(' | ')})`);
      }
      await closeMenu(page);

      await addScoreboard(page);
      check(await until(() => relay.posts.length === 1, 5000) && relay.posts[0].id === 'scoreboard' && JSON.stringify(relay.posts[0].body) === '{"scene":"Camera 1"}',
        `${tag}: an overlay is still added through Relay (${JSON.stringify(relay.posts[0])})`);
      check(await until(() => page.isVisible(src(NAME)), 5000) && (fake.state.inputs.find((i) => i.inputName === NAME) || {}).inputKind === KIND,
        `${tag}: the source Relay made is the engine's Overlay kind, and it is in the list`);
      check(!w.asked('CreateInput').length && !w.asked('SetInputSettings').length, `${tag}: the page creates nothing and writes no settings itself`);
      check(await kindIs(page, NAME, 'Overlay'), `${tag}: its row shows the kind; the source's own name already has the overlay's (${await kindOf(page, NAME)})`);
      check((await pill(page, NAME)) === null && w.asked('GetOverlayState').length > 0, `${tag}: no pill while it is showing; the engine was asked how it is doing`);
      check(JSON.stringify(fake.state.inputSettings[NAME]) === '{"overlay_id":"scoreboard","overlay_name":"Scoreboard"}', `${tag}: its settings hold the id and the name, no address`);

      // -------- what the row says when the overlay changes
      ov.setList(LIST.filter((o) => o.id !== 'scoreboard'));
      check(await until(async () => ((await pill(page, NAME)) || {}).state === 'removed', 5000), `${tag}: deleted in Overlays: the row says so`);
      let p = await pill(page, NAME);
      check(p && p.text === 'Deleted' && /deleted/.test(p.title) && (await kindOf(page, NAME)) === 'Overlay', `${tag}: … "Deleted", with the engine's words behind it, and still by name (${JSON.stringify(p)})`);
      ov.setList([{ ...LIST[0], name: 'Scoreboard (final)' }, LIST[1]]);
      check(await until(async () => (await pill(page, NAME)) === null, 5000) && await kindIs(page, NAME, 'Overlay · Scoreboard (final)'),
        `${tag}: back and renamed: no pill, the new name (${await kindOf(page, NAME)})`);
      ov.say(NAME, 'problem', 'This overlay has no page yet. <b>Save</b> it in Overlays.');
      check(await until(async () => ((await pill(page, NAME)) || {}).state === 'problem', 5000), `${tag}: an overlay with a problem: the row says "Problem"`);
      p = await pill(page, NAME);
      check(p && p.text === 'Problem' && p.title === 'This overlay has no page yet. <b>Save</b> it in Overlays.' && (await page.$(`${src(NAME)} b`)) === null, `${tag}: … with Relay's words as text (${JSON.stringify(p)})`);
      for (const state of ['waiting', 'loading']) {
        ov.say(NAME, state);
        await until(async () => (await pill(page, NAME)) === null, 5000);
      }
      check((await pill(page, NAME)) === null, `${tag}: waiting for Relay or opening the page shows no pill: nothing for a person to do`);
      ov.say(NAME, null);
      ov.add('Camera 1', 'Empty overlay', '');
      check(await until(async () => ((await pill(page, 'Empty overlay')) || {}).text === 'No overlay chosen', 5000) && (await kindOf(page, 'Empty overlay')) === 'Overlay',
        `${tag}: a source with no overlay chosen says so (${JSON.stringify(await pill(page, 'Empty overlay'))})`);

      // an engine whose plugin can't say (GetOverlayState missing): the name from the settings, no pill
      fake.state.overlayRequests = false;
      fake.emit('InputSettingsChanged', { inputName: NAME, inputSettings: { ...fake.state.inputSettings[NAME] } });
      check(await until(async () => (await pill(page, 'Empty overlay')) === null, 5000) && (await kindOf(page, NAME)) === 'Overlay · Scoreboard (final)',
        `${tag}: without GetOverlayState the row still names the overlay, from its settings (${await kindOf(page, NAME)})`);
      fake.state.overlayRequests = true;
      fake.emit('InputSettingsChanged', { inputName: NAME, inputSettings: { ...fake.state.inputSettings[NAME] } });
      await until(async () => (await pill(page, 'Empty overlay')) !== null, 5000);

      // -------- Properties: the engine's own (a list by name and a status line), no browser-source note, no address
      await page.click(`${src(NAME)} .name`);
      await page.click('#dock-sources .dock-toolbar [data-act="properties"]');
      await until(() => page.isVisible(`${D} [data-prop="overlay_id"]`), 6000);
      const rows = await page.$$eval(`${D} [data-prop]`, (els) => els.map((e) => e.dataset.prop));
      const options = await page.$$eval(`${D} [data-prop="overlay_id"] select option`, (els) => els.map((e) => e.textContent));
      check(rows.join() === 'overlay_id,status' && options.join(' | ') === 'Choose an overlay | Scoreboard (final) | Lower third bar',
        `${tag}: Properties are the overlays by name and a status line (${rows.join()}: ${options.join(' | ')})`);
      check(await page.isHidden(`${D} [data-overlay-note]`) && !(await page.textContent(D)).includes('CTD'), `${tag}: no browser-source note, and no "CTD" anywhere in the dialog`);
      await page.selectOption(`${D} [data-prop="overlay_id"] select`, { label: 'Lower third bar' });
      check(await until(() => fake.state.inputSettings[NAME].overlay_id === 'lower-3rd', 5000) && await kindIs(page, NAME, 'Overlay · Lower third bar'),
        `${tag}: another overlay chosen there: the source shows it and the row follows (${await kindOf(page, NAME)})`);
      await page.click(`${D} [data-action="defaults"]`);
      await sleep(500);
      await page.click(`${D} [data-action="ok"]`);
      await page.waitForSelector('.scrim', { state: 'detached', timeout: 5000 }).catch(() => {});
      check(fake.state.inputSettings[NAME].overlay_id === 'lower-3rd', `${tag}: Defaults and OK leave the choice of overlay alone (${JSON.stringify(fake.state.inputSettings[NAME])})`);

      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors[0]}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
      fake.close();
    }
  }

  // ------------------------------------------------------------- Relay Max, an engine from before the kind
  {
    const tag = 'Overlay source (older engine)';
    const relay = relayFake();
    const w = await world(relay, { kind: false });
    try {
      const page = await w.open();
      const items = await openAdd(page);
      check(items[0] === 'Overlay ▸' && plain(items).length === 0, `${tag}: Add source is as it was (${items.slice(0, 3).join(' | ')})`);
      await closeMenu(page);
      await addScoreboard(page);
      await until(() => page.isVisible(src('Overlay: Scoreboard')), 5000);
      const made = w.fake.state.inputs.find((i) => i.inputName === 'Overlay: Scoreboard') || {};
      check(made.inputKind === 'browser_source' && w.fake.state.inputSettings['Overlay: Scoreboard'].relay_overlay_id === 'scoreboard' && (await kindOf(page, 'Overlay: Scoreboard')) === 'Browser',
        `${tag}: Relay makes a marked browser source, and its row reads as before (${await kindOf(page, 'Overlay: Scoreboard')})`);
      check((await pill(page, 'Overlay: Scoreboard')) === null && w.asked('GetOverlayState').length === 0, `${tag}: the engine is not asked about Overlay sources it doesn't have`);
      // its Properties (the fake engine has a browser source's schema for the input named "Overlay")
      const st = w.fake.state;
      st.inputs.push({ inputName: 'Overlay', inputKind: 'browser_source', audio: false });
      st.inputSettings.Overlay = { relay_overlay_id: 'scoreboard', url: 'http://127.0.0.1:1/overlay/scoreboard' };
      w.fake.plugins['w6-properties'].user['input:Overlay'] = { ...st.inputSettings.Overlay, width: 1920, height: 1080 };
      st.items['Camera 1'].push({ sceneItemId: 811, sourceName: 'Overlay', sceneItemEnabled: true, sceneItemLocked: false, sceneItemIndex: st.items['Camera 1'].length });
      w.fake.emit('SceneItemCreated', { sceneName: 'Camera 1', sourceName: 'Overlay', sceneItemId: 811 });
      await until(() => page.isVisible(src('Overlay')), 5000);
      await page.click(`${src('Overlay')} .name`);
      await page.click('#dock-sources .dock-toolbar [data-act="properties"]');
      check(await until(async () => (await page.textContent(`${D} [data-overlay-note]`).catch(() => '')).startsWith('This source shows the overlay “Scoreboard”.'), 6000)
        && !(await page.$$eval(`${D} [data-prop]`, (els) => els.map((e) => e.dataset.prop))).includes('url'),
        `${tag}: a marked browser source keeps its note in Properties, and no address to edit`);
      await page.keyboard.press('Escape');
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors[0]}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
      w.fake.close();
    }
  }

  // ------------------------------------------------------------- the kind, and a Relay that offers no overlays here
  {
    const tag = 'Overlay source (no overlay list from Relay)';
    const relay = relayFake();
    delete relay.shell.videoOverlays;
    const w = await world(relay);
    try {
      const page = await w.open();
      const items = await openAdd(page);
      check(items[0] === 'Overlay' && items[1] === '-' && plain(items).length === 1 && !items.includes('Overlay ▸'),
        `${tag}: the kind stands at the top by itself, once (${items.slice(0, 3).join(' | ')})`);
      await closeMenu(page);
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors[0]}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
      w.fake.close();
    }
  }

  // ------------------------------------------------------------- standalone CTD OBS Web: nothing of this
  {
    const tag = 'Overlay source (standalone)';
    const w = await world(null, { kind: false });
    try {
      const page = await w.open();
      const items = await openAdd(page);
      check(!items.includes('Overlay ▸') && plain(items).length === 0, `${tag}: no Overlay in Add source (${items.slice(0, 3).join(' | ')})`);
      await closeMenu(page);
      check(w.asked('GetOverlayState').length === 0 && w.asked('GetOverlayChoices').length === 0 && (await page.$('[data-overlay-state]')) === null,
        `${tag}: the engine is asked nothing about overlays, and no row says anything about one`);
      check(w.errors.length === 0, `${tag}: no page errors${w.errors.length ? `: ${w.errors[0]}` : ''}`);
      await page.close();
    } finally {
      w.server.close();
      w.fake.close();
    }
  }
}
