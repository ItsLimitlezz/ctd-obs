// The Filters window (lane W2) against the fake obs-websocket, in W0's shell. Called from run.mjs with its helpers.
// FILTERS_SLOW=6 runs it on a throttled CPU, like a slow CI runner.

import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
// axe-core (WCAG 2.2 AA) on the open Filters window: the serious and critical findings
async function axeWindow(p) {
  await p.addScriptTag({ content: axeSource });
  return p.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('.modal.flt'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.nodes.length})`);
  });
}

export async function filtersTests(browser, { createFakeObs, serve, signIn, check, until, sleep, webRoot }) {
  const fake = createFakeObs({ password: 'test-pass' });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (process.env.FILTERS_SLOW) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FILTERS_SLOW) });
  }
  const asked = (type) => fake.calls.filter((c) => c.requestType === type);
  const win = '.modal.flt';
  const item = (name) => `${win} .flt-row[data-filter="${name}"]`;
  const names = (section) => page.$$eval(`${win} [data-section="${section}"] .flt-row`, (els) => els.map((e) => e.dataset.filter));
  const camA = () => fake.state.filters['CTD cam A'].map((f) => f.filterName);
  const toastHas = (p, text) => until(async () => (await p.textContent('#toast')).includes(text));
  const field = (name) => `${win} #flt-p-${name}, ${win} .pf-row[data-prop="${name}"] [data-role="value"]`;
  const menuItem = (p, name) => p.getByRole('menuitem', { name, exact: true });
  const confirmYes = async (p, yes = true) => {
    await p.waitForSelector('.modal.confirm', { timeout: 3000 });
    await p.click(yes ? '.modal.confirm [data-confirm]' : '.modal.confirm [data-cancel]');
    await p.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  };
  // wait until the window stops reloading (no new GetSourceFilterList for half a second)
  const settle = async () => {
    for (let seen = -1, end = Date.now() + 5000; Date.now() < end;) {
      const now = asked('GetSourceFilterList').length;
      if (now === seen) return;
      seen = now;
      await sleep(500);
    }
  };

  await page.goto(base);
  await signIn(page, 'test-pass');
  await until(() => page.isVisible('#app'));
  await until(async () => (await page.$$('#sources li[data-source]')).length === 2);

  // ---- entry point: the Sources context menu
  await page.click('#sources li[data-source="CTD cam A"]', { button: 'right' });
  check(await until(() => menuItem(page, 'Filters').isVisible()), 'filters: Sources menu has Filters');
  check(await menuItem(page, 'Copy Filters').isVisible() && await menuItem(page, 'Paste Filters').isDisabled(),
    'filters: …and Copy Filters, Paste Filters (greyed until something is copied)');
  await menuItem(page, 'Filters').click();
  check(await until(() => page.isVisible(win)), 'filters: the Filters window opens');
  check((await page.textContent(`${win} .modal-title`)).includes('CTD cam A'), 'filters: titled with the source');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'filters: Effect Filters in order');
  check((await names('av')).join() === 'Video Delay', 'filters: async video filter under Audio/Video Filters');
  check(await until(async () => (await page.getAttribute(`${win} .flt-preview-img`, 'src') || '').startsWith('data:image/jpeg')),
    'filters: live preview of the source');
  check(asked('GetSourceScreenshot').some((c) => c.requestData.sourceName === 'CTD cam A'), 'filters: the preview is the source itself');

  // on/off three ways: colour (class), icon, word
  const off = await page.$eval(`${item('Crop')} .flt-toggle`, (e) => ({ word: e.textContent, icon: !!e.querySelector('svg'), cls: e.className, pressed: e.getAttribute('aria-pressed') }));
  check(off.word === 'Off' && off.icon && off.cls.includes('off') && off.pressed === 'false', 'filters: an off filter says Off (colour, icon, word)');

  // properties: W6's form (js/ui/properties-dialog.js, rows .pf-row[data-prop]) once it's on the page, else the
  // plain form (#flt-p-<name>), with defaults filling the gaps
  await page.click(`${item('Color Correction')} .flt-name`);
  check(await until(() => page.isVisible(field('saturation'))), 'filters: properties of the chosen filter');
  check(await page.$eval(`${item('Color Correction')}`, (e) => e.classList.contains('selected') && e.getAttribute('aria-current') === 'true'),
    'filters: the chosen row is marked (cyan bar, aria-current)');
  const sharedForm = !!(await page.$(`${win} .pf-row`));
  if (sharedForm) {
    await page.fill(field('gamma'), '0.5');
    await page.press(field('gamma'), 'Tab');
    check(await until(() => asked('CallVendorRequest').some((c) => c.requestData.requestType === 'SetPropertiesSettings'
      && c.requestData.requestData.filterName === 'Color Correction')), 'filters: W6\'s form saves the filter\'s properties');
  } else {
    check(asked('GetSourceFilterDefaultSettings').some((c) => c.requestData.filterKind === 'color_filter_v2'), 'filters: defaults asked for');
    check((await page.inputValue(field('saturation'))) === '0.2', 'filters: the filter\'s own value');
    check((await page.inputValue(field('opacity'))) === '1', 'filters: a default fills an unset value');
    await page.fill(field('gamma'), '0.5');
    check(await until(() => fake.state.filters['CTD cam A'][0].filterSettings.gamma === 0.5), 'filters: a property reaches OBS');
    check(fake.state.filters['CTD cam A'][0].filterSettings.saturation === 0.2, 'filters: sent as an overlay (the rest kept)');
  }

  // on / off
  await page.click(`${item('Crop')} .flt-toggle`);
  check(await until(() => fake.state.filters['CTD cam A'][2].filterEnabled === true), 'filters: turn a filter on');
  check(await until(async () => (await page.textContent(`${item('Crop')} .flt-toggle`)) === 'On'), 'filters: says On');

  // reorder: Move up, Alt+↓, drag
  await page.click(`${item('Crop')} .flt-name`);
  await page.click(`${win} [data-section="fx"] .flt-up`);
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'filters: Move up');
  check(await until(() => camA().indexOf('Crop') < camA().indexOf('Color Correction')), `filters: OBS reordered (${camA().join()})`);
  check((await names('av')).join() === 'Video Delay', 'filters: the other list is untouched');
  await settle();
  await page.focus(item('Crop'));
  await page.keyboard.press('Alt+ArrowDown');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'filters: Alt+↓ moves down');
  await settle();
  const grip = await (await page.$(`${item('Crop')} .drag-handle`)).boundingBox();
  const target = await (await page.$(item('Color Correction'))).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, target.y + 4, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'filters: drag to reorder');
  check(await until(() => camA().indexOf('Crop') < camA().indexOf('Color Correction')), 'filters: OBS has the dragged order');
  await settle();

  // add: the kind picker, per list
  await page.click(`${win} [data-section="fx"] .flt-add`);
  check(await until(() => page.isVisible('.menu.flt-kind-menu')), 'filters: kind picker');
  const fxKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(fxKinds.includes('chroma_key_filter_v2') && !fxKinds.includes('gain_filter'), 'filters: Effect kinds only in Effect Filters');
  check(!fxKinds.includes('color_filter'), 'filters: deprecated kinds not offered');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('.menu.flt-kind-menu')), 'filters: Esc closes the picker…');
  check(await page.isVisible(win), 'filters: …and not the window');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  await page.click('.menu.flt-kind-menu [data-kind="chroma_key_filter_v2"]');
  check(await until(() => page.isVisible('.modal.flt-name-dialog')), 'filters: asks for a name');
  check((await page.inputValue('.flt-new-name')) === 'Chroma Key', 'filters: named after its kind');
  check((await page.textContent('.modal.flt-name-dialog [data-confirm]')) === 'Add filter', 'filters: the button says Add filter');
  await page.keyboard.press('Enter');
  check(await until(() => camA().includes('Chroma Key')), 'filters: filter created in OBS');
  check(await until(() => page.$eval(item('Chroma Key'), (e) => e.classList.contains('selected'))), 'filters: the new filter is chosen');
  check(await until(() => page.isVisible(field('similarity'))), 'filters: its properties');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  await page.click('.menu.flt-kind-menu [data-kind="chroma_key_filter_v2"]');
  await until(() => page.isVisible('.modal.flt-name-dialog'));
  check((await page.inputValue('.flt-new-name')) === 'Chroma Key 2', 'filters: a taken name gets a number');
  await page.fill('.flt-new-name', 'Crop');
  await page.click('.modal.flt-name-dialog [data-confirm]');
  check(await until(async () => (await page.textContent('.modal.flt-name-dialog .flt-err')).includes('already')), 'filters: a duplicate name is refused');
  await page.click('.modal.flt-name-dialog [data-cancel]');
  check(await until(() => page.isHidden('.modal.flt-name-dialog')), 'filters: Cancel adds nothing');
  check(camA().filter((x) => x.startsWith('Chroma')).length === 1 && await page.isVisible(win), 'filters: still one Chroma Key, window open');

  // a kind the server lists but can't make: the note comes only once it fails
  await page.click(`${win} [data-section="fx"] .flt-add`);
  const nvLabel = () => page.textContent('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]');
  check(!(await nvLabel()).includes('not available'), 'filters: no note before trying');
  await page.click('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]');
  await until(() => page.isVisible('.modal.flt-name-dialog'));
  await page.click('.modal.flt-name-dialog [data-confirm]');
  check(await toastHas(page, 'Not available on a server'), 'filters: the failure says not available on a server');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  check(await until(async () => (await nvLabel()).includes('not available on a server')), 'filters: the picker keeps the note');
  check(await page.isDisabled('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]'), 'filters: …and greys it out');
  await page.keyboard.press('Escape');

  // rename in place
  await page.click(`${item('Chroma Key')} .flt-name`);
  await page.click(`${win} .flt-rename-btn`);
  check(await until(() => page.isVisible(`${item('Chroma Key')} input.flt-rename`)), 'filters: rename in the row');
  await page.fill(`${win} input.flt-rename`, 'Crop');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent(`${win} .flt-name.editing .flt-err`)).includes('already')), 'filters: a taken name is refused inline');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(`${win} input.flt-rename`)), 'filters: Esc cancels the rename…');
  check(await page.isVisible(win) && camA().includes('Chroma Key'), 'filters: …leaving the window open and the name as it was');
  await page.focus(item('Chroma Key'));
  await page.keyboard.press('F2');
  await until(() => page.isVisible(`${win} input.flt-rename`));
  await page.fill(`${win} input.flt-rename`, 'Green screen');
  await page.keyboard.press('Enter');
  check(await until(() => camA().includes('Green screen') && !camA().includes('Chroma Key')), 'filters: renamed in OBS');
  check(await until(() => page.isVisible(item('Green screen'))), 'filters: and in the list');

  // copy one
  await page.click(`${item('Green screen')} .flt-name`);
  await page.click(`${win} .flt-copy-btn`);
  check(await page.isEnabled(`${win} .flt-paste`), 'filters: Paste ready after Copy');

  // remove: asks first (Cancel has the focus); cancel keeps it
  await page.click(`${win} .flt-remove-btn`);
  await page.waitForSelector('.modal.confirm');
  check((await page.textContent('.modal.confirm')).includes('Green screen'), 'filters: remove asks first, naming the filter');
  check((await page.textContent('.modal.confirm [data-confirm]')) === 'Remove filter', 'filters: the button says Remove filter');
  check(await page.evaluate(() => document.activeElement?.hasAttribute('data-cancel')), 'filters: Cancel has the focus');
  await confirmYes(page, false);
  check(camA().includes('Green screen') && await page.isVisible(win), 'filters: Cancel keeps it (and the window)');
  await page.focus(item('Green screen'));
  await page.keyboard.press('Delete');
  await confirmYes(page, true);
  check(await until(() => !camA().includes('Green screen')), 'filters: Delete key removes, after confirming');

  // a row's own menu
  await page.click(item('Crop'), { button: 'right' });
  check(await until(() => menuItem(page, 'Rename').isVisible()) && await menuItem(page, 'Remove').isVisible(), 'filters: a filter has a context menu');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('.menu')) && await page.isVisible(win), 'filters: Esc closes that menu, not the window');

  // another client changes things: the window follows
  const first = fake.state.filters['CTD cam A'][0];
  first.filterEnabled = false;
  fake.emit('SourceFilterEnableStateChanged', { sourceName: 'CTD cam A', filterName: first.filterName, filterEnabled: false });
  check(await until(async () => (await page.textContent(`${item(first.filterName)} .flt-toggle`)) === 'Off'), 'filters: follows OBS events');

  // Esc closes the window; focus goes back to the row it was opened from
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(win)), 'filters: Esc closes the window');
  check(await until(() => page.evaluate(() => document.activeElement?.dataset?.source === 'CTD cam A')), 'filters: focus back where it was');

  // ---- the Filters drawer: an audio-only source (no picture, no Effect Filters)
  await page.click('#rail [data-nav="filters"]');
  check(await until(() => page.isVisible('#filters-sources li[data-source="Mic"]')), 'filters: the Filters drawer lists sources');
  check(await until(async () => (await page.textContent('#filters-sources li[data-source="CTD cam A"]')).includes('filters')), 'filters: with how many filters');
  await page.click('#filters-sources li[data-source="Mic"] .name');
  check(await until(() => page.isVisible(win)), 'filters: the drawer opens a source\'s window');
  check(await until(async () => (await names('av')).join() === 'Noise Suppression'), 'filters: audio filter listed');
  check(await until(() => page.isHidden(`${win} [data-section="fx"]`)), 'filters: no Effect Filters without a picture');
  await page.click(`${win} [data-section="av"] .flt-add`);
  const avKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(avKinds.includes('gain_filter') && !avKinds.includes('async_delay_filter'), 'filters: audio kinds only (no video delay without a picture)');
  await page.keyboard.press('Escape');
  await page.click(`${win} .flt-paste`);
  check(await toastHas(page, 'Skipped'), 'filters: paste skips what doesn\'t fit');
  check(fake.state.filters.Mic.length === 1, 'filters: nothing wrong pasted');
  await page.click(`${win} .flt-copy-all`);
  await page.click(`${win} [data-close]`);
  check(await until(() => page.isHidden(win)), 'filters: Close');
  await page.keyboard.press('Escape');
  await until(async () => !(await page.$('.drawer')));

  // ---- the Scenes context menu: Effect Filters only, and a filter of a kind this server doesn't have
  await page.click('#scenes li[data-scene="Camera 2"]', { button: 'right' });
  await menuItem(page, 'Filters').click();
  check(await until(() => page.isVisible(win)), 'filters: the Scenes menu opens the window');
  check(await until(async () => (await names('fx')).join() === 'Old plug-in'), 'filters: scene filter listed');
  check(await page.isHidden(`${win} [data-section="av"]`), 'filters: no Audio/Video Filters on a scene');
  check(await until(async () => (await page.textContent(item('Old plug-in'))).includes('Not on server')), 'filters: an unknown kind is marked');
  check(await page.isVisible(`${win} .flt-banner`), 'filters: …and explained');
  await page.click(`${win} .flt-paste`);
  check(await toastHas(page, 'Skipped'), 'filters: audio filters not pasted on a scene');
  await page.keyboard.press('Escape');
  await until(() => page.isHidden(win));
  check(fake.state.program === 'Camera 1', 'filters: Program never changed');

  // ---- Copy Filters / Paste Filters from the menus, without the window
  await page.click('#sources li[data-source="CTD cam A"]', { button: 'right' });
  await menuItem(page, 'Copy Filters').click();
  check(await toastHas(page, 'Copied 3 filters from CTD cam A'), 'filters: Copy Filters from the Sources menu');
  await page.click('#sources li[data-source="Lower third"]', { button: 'right' });
  check(await until(() => menuItem(page, 'Paste Filters').isEnabled()), 'filters: Paste Filters ready');
  await menuItem(page, 'Paste Filters').click();
  const lower = () => (fake.state.filters['Lower third'] || []).map((f) => f.filterName);
  check(await until(() => lower().length === 3), `filters: Paste Filters onto another source (${lower().join()})`);
  check(await toastHas(page, 'Pasted 3 filters onto Lower third'), 'filters: says what was pasted');
  await page.click('#scenes li[data-scene="Camera 1"]', { button: 'right' });
  await menuItem(page, 'Paste Filters').click();
  check(await until(() => (fake.state.filters['Camera 1'] || []).length === 2), 'filters: onto a scene: the effects only');
  const pastedCrop = fake.state.filters['Lower third'].find((f) => f.filterName === 'Crop');
  check(pastedCrop && pastedCrop.filterSettings.left === 10, 'filters: settings pasted too');
  const onOff = (src) => fake.state.filters[src].map((f) => `${f.filterName}:${f.filterEnabled}`).sort().join();
  check(onOff('Lower third') === onOff('CTD cam A'), `filters: on/off pasted too (${onOff('Lower third')})`);
  // twice: new names
  await page.click('#sources li[data-source="Lower third"]', { button: 'right' });
  await menuItem(page, 'Paste Filters').click();
  check(await until(() => lower().includes('Crop 2')), 'filters: pasting again gives new names');

  // every control in the window: a name, and big enough
  await page.click('#sources li[data-source="Lower third"]', { button: 'right' });
  await menuItem(page, 'Filters').click();
  await until(async () => (await page.$$(`${win} .flt-row`)).length === 6);
  await sleep(300);
  const unnamed = await page.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent && !(e.getAttribute('aria-label') || e.textContent.trim())).length);
  check(unnamed === 0, `filters: every button has a name (${unnamed} without)`);
  const small = await page.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width < 24 || r.height < 24).length);
  check(small === 0, `filters: no button under 24px (${small})`);
  check(!/\bnull\b|undefined/.test(await page.textContent(win)), 'filters: no "null" or "undefined" printed in the window');
  const axeDesk = await axeWindow(page);
  check(axeDesk.length === 0, `filters: axe, desktop: no serious or critical findings${axeDesk.length ? `: ${axeDesk.join(', ')}` : ''}`);
  await page.screenshot({ path: join(webRoot, 'test', 'out-filters-desktop.png') }).catch(() => {});
  await page.keyboard.press('Escape');

  // ---- phone: a full-screen sheet, the lists first
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  phone.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
  await phone.goto(base);
  await signIn(phone, 'test-pass');
  await until(() => phone.isVisible('#app'));
  await phone.click('#tabbar [data-view="more"]');
  await phone.click('#more-nav [data-nav="filters"]');
  check(await until(() => phone.isVisible('#filters-sources li[data-source="Lower third"]')), 'filters phone: the drawer under More');
  await phone.tap('#filters-sources li[data-source="Lower third"] .name');
  check(await until(() => phone.isVisible(win)), 'filters phone: opens');
  await until(async () => (await phone.$$(`${win} .flt-row`)).length > 0);
  await sleep(500); // the sheet's opening animation
  const box = await phone.$eval(win, (e) => {
    const r = e.getBoundingClientRect();
    const b = e.querySelector('.modal-body');
    const top = (sel) => e.querySelector(sel).getBoundingClientRect().top;
    return { w: r.width, h: r.height, sw: b.scrollWidth - b.clientWidth, order: top('.flt-lists') < top('.flt-preview') && top('.flt-preview') < top('.flt-detail') };
  });
  check(box.w === 390 && box.h === 844 && box.sw <= 0, `filters phone: full screen, no sideways scrolling (${box.w}×${box.h}, ${box.sw})`);
  check(box.order, 'filters phone: the lists first, then picture and properties');
  const tiny = await phone.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width < 44 || r.height < 44).length);
  check(tiny === 0, `filters phone: every button at least 44px (${tiny} smaller)`);
  await phone.tap(`${win} .flt-row .flt-name >> nth=0`);
  check(await until(() => phone.isVisible(`${win} .flt-form`)), 'filters phone: tap shows the properties');
  await sleep(400);
  const axePhone = await axeWindow(phone);
  check(axePhone.length === 0, `filters phone: axe: no serious or critical findings${axePhone.length ? `: ${axePhone.join(', ')}` : ''}`);
  await phone.screenshot({ path: join(webRoot, 'test', 'out-filters-phone.png') }).catch(() => {});
  await phone.close();

  check(errors.length === 0, `filters: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();
  fake.close();
  server.close();
}
