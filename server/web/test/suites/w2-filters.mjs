// Lane W2: the Filters window, against the fake (test/fake/w2-filters.mjs). FILTERS_SLOW=6 throttles the CPU, like a
// slow CI runner. The fake is shared with other suites: nothing here assumes what they did before.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const axeSource = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// axe-core (WCAG 2.2 AA) on the open Filters window: the serious and critical findings
async function axeWindow(p) {
  await p.addScriptTag({ content: axeSource });
  return p.evaluate(async () => {
    const r = await window.axe.run(document.querySelector('.modal.flt'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.nodes.length})`);
  });
}

export default async function ({ page, phone, fake, check, until, sleep, openNav, asked }) {
  if (process.env.FILTERS_SLOW) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FILTERS_SLOW) });
  }
  const win = '.modal.flt';
  const item = (name) => `${win} .flt-row[data-filter="${name}"]`;
  const names = (section) => page.$$eval(`${win} [data-section="${section}"] .flt-row`, (els) => els.map((e) => e.dataset.filter));
  const camA = () => fake.state.filters['CTD cam A'].map((f) => f.filterName);
  const toastHas = (p, text) => until(async () => (await p.textContent('#toast')).includes(text));
  // W6's form (.pf-row[data-prop]) once it's on the page, else the plain form (#flt-p-<name>)
  const field = (name) => `${win} #flt-p-${name}, ${win} .pf-row[data-prop="${name}"] [data-role="value"]`;
  const menuItem = (p, name) => p.getByRole('menuitem', { name, exact: true });
  const confirmYes = async (p, yes = true) => {
    await p.waitForSelector('.modal.confirm', { timeout: 3000 });
    await p.click(yes ? '.modal.confirm [data-confirm]' : '.modal.confirm [data-cancel]');
    await p.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  };
  const drawerRow = (name) => `#filters-sources li[data-source="${name}"]`;
  const closeDrawer = async (p = page) => {
    if (await p.$('.drawer')) {
      await p.keyboard.press('Escape');
      await p.waitForSelector('.drawer', { state: 'detached', timeout: 3000 });
    }
  };
  // open a source's window from the Filters drawer
  const openFrom = async (name, p = page) => {
    if (!(await p.$('#drawer-filters'))) await openNav(p, 'filters');
    await until(() => p.isVisible(drawerRow(name)));
    await p.click(`${drawerRow(name)} .name`);
    await until(() => p.isVisible(win));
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
  const program = fake.state.program;

  // ---- the Filters drawer (side rail): every source and scene, with its filter count
  await openNav(page, 'filters');
  check(await until(() => page.isVisible(drawerRow('CTD cam A'))), 'W2: the Filters drawer lists sources');
  check(await until(() => page.isVisible('#filters-sources li[data-type="scene"]')), 'W2: …and scenes');
  check(await until(async () => (await page.textContent(drawerRow('CTD cam A'))).includes('3 filters')), 'W2: with how many filters');
  await page.click(`${drawerRow('CTD cam A')} .name`);
  check(await until(() => page.isVisible(win)), 'W2: the Filters window opens');
  check((await page.textContent(`${win} .modal-title`)).includes('CTD cam A'), 'W2: titled with the source');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'W2: Effect Filters in order');
  check((await names('av')).join() === 'Video Delay', 'W2: async video filter under Audio/Video Filters');
  check(asked('CallVendorRequest').some((c) => c.requestData.requestType === 'GetSourceCaps'), 'W2: asks the plugin what the source is');
  check(await until(async () => (await page.getAttribute(`${win} .flt-preview-img`, 'src') || '').startsWith('data:image/jpeg')),
    'W2: live preview of the source');

  // on/off three ways: colour (class), icon, word
  const off = await page.$eval(`${item('Crop')} .flt-toggle`, (e) => ({ word: e.textContent, icon: !!e.querySelector('svg'), cls: e.className, pressed: e.getAttribute('aria-pressed') }));
  check(off.word === 'Off' && off.icon && off.cls.includes('off') && off.pressed === 'false', 'W2: an off filter says Off (colour, icon, word)');

  // properties
  await page.click(`${item('Color Correction')} .flt-name`);
  check(await until(() => page.isVisible(field('saturation'))), 'W2: properties of the chosen filter');
  check(await page.$eval(item('Color Correction'), (e) => e.classList.contains('selected') && e.getAttribute('aria-current') === 'true'),
    'W2: the chosen row is marked (cyan bar, aria-current)');
  if (await page.$(`${win} .pf-row`)) {
    await page.fill(field('gamma'), '0.5');
    await page.press(field('gamma'), 'Tab');
    check(await until(() => asked('CallVendorRequest').some((c) => c.requestData.requestType === 'SetPropertiesSettings'
      && c.requestData.requestData.filterName === 'Color Correction')), 'W2: W6\'s form saves the filter\'s properties');
  } else {
    check((await page.inputValue(field('saturation'))) === '0.2', 'W2: the filter\'s own value');
    check((await page.inputValue(field('opacity'))) === '1', 'W2: a default fills an unset value');
    await page.fill(field('gamma'), '0.5');
    check(await until(() => fake.state.filters['CTD cam A'][0].filterSettings.gamma === 0.5), 'W2: a property reaches OBS');
    check(fake.state.filters['CTD cam A'][0].filterSettings.saturation === 0.2, 'W2: sent as an overlay (the rest kept)');
  }

  // on / off
  await page.click(`${item('Crop')} .flt-toggle`);
  check(await until(() => fake.state.filters['CTD cam A'][2].filterEnabled === true), 'W2: turn a filter on');
  check(await until(async () => (await page.textContent(`${item('Crop')} .flt-toggle`)) === 'On'), 'W2: says On');

  // reorder: Move up, Alt+↓, drag
  await page.click(`${item('Crop')} .flt-name`);
  await page.click(`${win} [data-section="fx"] .flt-up`);
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'W2: Move up');
  check(await until(() => camA().indexOf('Crop') < camA().indexOf('Color Correction')), `W2: OBS reordered (${camA().join()})`);
  check((await names('av')).join() === 'Video Delay', 'W2: the other list is untouched');
  await settle();
  await page.focus(item('Crop'));
  await page.keyboard.press('Alt+ArrowDown');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'W2: Alt+↓ moves down');
  await settle();
  const grip = await (await page.$(`${item('Crop')} .drag-handle`)).boundingBox();
  const target = await (await page.$(item('Color Correction'))).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, target.y + 4, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'W2: drag to reorder');
  check(await until(() => camA().indexOf('Crop') < camA().indexOf('Color Correction')), 'W2: OBS has the dragged order');
  await settle();

  // add: the kind picker, per list, with the plugin's names and flags
  await page.click(`${win} [data-section="fx"] .flt-add`);
  check(await until(() => page.isVisible('.menu.flt-kind-menu')), 'W2: kind picker');
  const fxKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(fxKinds.includes('chroma_key_filter_v2') && !fxKinds.includes('gain_filter') && !fxKinds.includes('async_delay_filter'),
    'W2: Effect kinds only in Effect Filters');
  check(!fxKinds.includes('color_filter'), 'W2: deprecated kinds not offered');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('.menu.flt-kind-menu')), 'W2: Esc closes the picker…');
  check(await page.isVisible(win), 'W2: …and not the window');
  await page.click(`${win} [data-section="av"] .flt-add`);
  const avKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(avKinds.includes('gain_filter') && avKinds.includes('async_delay_filter'), 'W2: audio and async video kinds for an async source with sound');
  await page.keyboard.press('Escape');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  await page.click('.menu.flt-kind-menu [data-kind="chroma_key_filter_v2"]');
  check(await until(() => page.isVisible('.modal.flt-name-dialog')), 'W2: asks for a name');
  check((await page.inputValue('.flt-new-name')) === 'Chroma Key', 'W2: named after its kind');
  check((await page.textContent('.modal.flt-name-dialog [data-confirm]')) === 'Add filter', 'W2: the button says Add filter');
  await page.keyboard.press('Enter');
  check(await until(() => camA().includes('Chroma Key')), 'W2: filter created in OBS');
  check(await until(() => page.$eval(item('Chroma Key'), (e) => e.classList.contains('selected'))), 'W2: the new filter is chosen');
  check(await until(() => page.isVisible(field('similarity'))), 'W2: its properties');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  await page.click('.menu.flt-kind-menu [data-kind="chroma_key_filter_v2"]');
  await until(() => page.isVisible('.modal.flt-name-dialog'));
  check((await page.inputValue('.flt-new-name')) === 'Chroma Key 2', 'W2: a taken name gets a number');
  await page.fill('.flt-new-name', 'Crop');
  await page.click('.modal.flt-name-dialog [data-confirm]');
  check(await until(async () => (await page.textContent('.modal.flt-name-dialog .flt-err')).includes('already')), 'W2: a duplicate name is refused');
  await page.click('.modal.flt-name-dialog [data-cancel]');
  check(await until(() => page.isHidden('.modal.flt-name-dialog')), 'W2: Cancel adds nothing');
  check(camA().filter((x) => x.startsWith('Chroma')).length === 1 && await page.isVisible(win), 'W2: still one Chroma Key, window open');

  // a kind the server lists but can't make: the note comes only once it fails
  await page.click(`${win} [data-section="fx"] .flt-add`);
  const nvLabel = () => page.textContent('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]');
  check(!(await nvLabel()).includes('not available'), 'W2: no note before trying');
  await page.click('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]');
  await until(() => page.isVisible('.modal.flt-name-dialog'));
  await page.click('.modal.flt-name-dialog [data-confirm]');
  check(await toastHas(page, 'Not available on a server'), 'W2: the failure says not available on a server');
  await page.click(`${win} [data-section="fx"] .flt-add`);
  check(await until(async () => (await nvLabel()).includes('not available on a server')), 'W2: the picker keeps the note');
  check(await page.isDisabled('.menu.flt-kind-menu [data-kind="nv_greenscreen_filter"]'), 'W2: …and greys it out');
  await page.keyboard.press('Escape');

  // rename in place
  await page.click(`${item('Chroma Key')} .flt-name`);
  await page.click(`${win} .flt-rename-btn`);
  check(await until(() => page.isVisible(`${item('Chroma Key')} input.flt-rename`)), 'W2: rename in the row');
  await page.fill(`${win} input.flt-rename`, 'Crop');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent(`${win} .flt-name.editing .flt-err`)).includes('already')), 'W2: a taken name is refused inline');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(`${win} input.flt-rename`)), 'W2: Esc cancels the rename…');
  check(await page.isVisible(win) && camA().includes('Chroma Key'), 'W2: …leaving the window open and the name as it was');
  await page.focus(item('Chroma Key'));
  await page.keyboard.press('F2');
  await until(() => page.isVisible(`${win} input.flt-rename`));
  await page.fill(`${win} input.flt-rename`, 'Green screen');
  await page.keyboard.press('Enter');
  check(await until(() => camA().includes('Green screen') && !camA().includes('Chroma Key')), 'W2: renamed in OBS');
  check(await until(() => page.isVisible(item('Green screen'))), 'W2: and in the list');

  // copy one
  await page.click(`${item('Green screen')} .flt-name`);
  await page.click(`${win} .flt-copy-btn`);
  check(await page.isEnabled(`${win} .flt-paste`), 'W2: Paste ready after Copy');

  // remove: asks first (Cancel has the focus); cancel keeps it
  await page.click(`${win} .flt-remove-btn`);
  await page.waitForSelector('.modal.confirm');
  check((await page.textContent('.modal.confirm')).includes('Green screen'), 'W2: remove asks first, naming the filter');
  check((await page.textContent('.modal.confirm [data-confirm]')) === 'Remove filter', 'W2: the button says Remove filter');
  check(await page.evaluate(() => document.activeElement?.hasAttribute('data-cancel')), 'W2: Cancel has the focus');
  await confirmYes(page, false);
  check(camA().includes('Green screen') && await page.isVisible(win), 'W2: Cancel keeps it (and the window)');
  await page.focus(item('Green screen'));
  await page.keyboard.press('Delete');
  await confirmYes(page, true);
  check(await until(() => !camA().includes('Green screen')), 'W2: Delete key removes, after confirming');

  // a row's own menu
  await page.click(item('Crop'), { button: 'right' });
  check(await until(() => menuItem(page, 'Rename').isVisible()) && await menuItem(page, 'Remove').isVisible(), 'W2: a filter has a context menu');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('.menu')) && await page.isVisible(win), 'W2: Esc closes that menu, not the window');

  // another client changes things: the window follows
  const first = fake.state.filters['CTD cam A'][0];
  first.filterEnabled = false;
  fake.emit('SourceFilterEnableStateChanged', { sourceName: 'CTD cam A', filterName: first.filterName, filterEnabled: false });
  check(await until(async () => (await page.textContent(`${item(first.filterName)} .flt-toggle`)) === 'Off'), 'W2: follows OBS events');

  // Esc closes the window; focus goes back to the row it was opened from
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(win)), 'W2: Esc closes the window');
  check(await until(() => page.evaluate(() => document.activeElement?.dataset?.source === 'CTD cam A')), 'W2: focus back where it was');

  // ---- an audio-only source: no picture, no Effect Filters, audio kinds only
  await openFrom('Mic');
  check(await until(async () => (await names('av')).join() === 'Noise Suppression'), 'W2: audio filter listed');
  check(await until(() => page.isHidden(`${win} [data-section="fx"]`)), 'W2: no Effect Filters without a picture');
  await page.click(`${win} [data-section="av"] .flt-add`);
  const micKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(micKinds.includes('gain_filter') && !micKinds.includes('async_delay_filter'), 'W2: audio kinds only (no video delay without a picture)');
  await page.keyboard.press('Escape');
  await page.click(`${win} .flt-paste`);
  check(await toastHas(page, 'Skipped'), 'W2: paste skips what doesn\'t fit');
  check(fake.state.filters.Mic.length === 1, 'W2: nothing wrong pasted');
  await page.click(`${win} [data-close]`);
  check(await until(() => page.isHidden(win)), 'W2: Close');

  // the same on an older plugin (no GetKinds / GetSourceCaps): the kind table and guesses still sort it right
  fake.plugins['w2-filters'].plugin(false);
  await openFrom('Mic');
  await until(async () => (await names('av')).length === 1);
  check(await until(() => page.isHidden(`${win} [data-section="fx"]`)), 'W2 (older plugin): no Effect Filters without a picture');
  await page.click(`${win} [data-section="av"] .flt-add`);
  const oldKinds = await page.$$eval('.menu.flt-kind-menu [data-kind]', (els) => els.map((e) => e.dataset.kind));
  check(oldKinds.includes('gain_filter') && !oldKinds.includes('chroma_key_filter_v2'), 'W2 (older plugin): audio kinds in Audio/Video Filters');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await until(() => page.isHidden(win));
  fake.plugins['w2-filters'].plugin(true);

  // ---- a scene: Effect Filters only, and a filter of a kind this server doesn't have
  await openFrom('Camera 2');
  check(await until(async () => (await names('fx')).join() === 'Old plug-in'), 'W2: scene filter listed');
  check(await page.isHidden(`${win} [data-section="av"]`), 'W2: no Audio/Video Filters on a scene');
  check(await until(async () => (await page.textContent(item('Old plug-in'))).includes('Not on server')), 'W2: an unknown kind is marked');
  check(await page.isVisible(`${win} .flt-banner`), 'W2: …and explained');
  await page.keyboard.press('Escape');
  await until(() => page.isHidden(win));
  check(fake.state.program === program, 'W2: Program never changed');

  // ---- Copy Filters / Paste Filters from a menu (the drawer's rows; Sources and Scenes menus use the same items)
  await page.click(drawerRow('CTD cam A'), { button: 'right' });
  check(await until(() => menuItem(page, 'Paste Filters').isVisible()), 'W2: a source\'s menu has Filters, Copy Filters, Paste Filters');
  await menuItem(page, 'Copy Filters').click();
  check(await toastHas(page, 'Copied 3 filters from CTD cam A'), 'W2: Copy Filters');
  await page.click(drawerRow('Lower third'), { button: 'right' });
  check(await until(() => menuItem(page, 'Paste Filters').isEnabled()), 'W2: Paste Filters ready');
  await menuItem(page, 'Paste Filters').click();
  const lower = () => (fake.state.filters['Lower third'] || []).map((f) => f.filterName);
  check(await until(() => lower().length === 2), `W2: Paste Filters onto an image: the effects (${lower().join()})`);
  check(await toastHas(page, 'Video Delay'), 'W2: …the async video delay skipped and named (an image isn\'t async)');
  const pastedCrop = fake.state.filters['Lower third'].find((f) => f.filterName === 'Crop');
  check(pastedCrop && pastedCrop.filterSettings.left === 10, 'W2: settings pasted too');
  const onOff = (src) => fake.state.filters[src].filter((f) => f.filterKind !== 'async_delay_filter').map((f) => `${f.filterName}:${f.filterEnabled}`).sort().join();
  check(onOff('Lower third') === onOff('CTD cam A'), `W2: on/off pasted too (${onOff('Lower third')})`);
  const sceneRow = await page.$eval('#filters-sources li[data-type="scene"]', (e) => e.dataset.source);
  const sceneBefore = (fake.state.filters[sceneRow] || []).length;
  await page.click(drawerRow(sceneRow), { button: 'right' });
  await menuItem(page, 'Paste Filters').click();
  check(await until(() => (fake.state.filters[sceneRow] || []).length === sceneBefore + 2), 'W2: onto a scene: the effects only');
  await page.click(drawerRow('Lower third'), { button: 'right' });
  await menuItem(page, 'Paste Filters').click();
  check(await until(() => lower().includes('Crop 2')), 'W2: pasting again gives new names');

  // every control in the window: a name, big enough, nothing printed as "null"; axe on the window
  await openFrom('Lower third');
  await until(async () => (await page.$$(`${win} .flt-row`)).length === 4);
  await sleep(300);
  const unnamed = await page.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent && !(e.getAttribute('aria-label') || e.textContent.trim())).length);
  check(unnamed === 0, `W2: every button has a name (${unnamed} without)`);
  const small = await page.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width < 24 || r.height < 24).length);
  check(small === 0, `W2: no button under 24px (${small})`);
  check(!/\bnull\b|undefined/.test(await page.textContent(win)), 'W2: no "null" or "undefined" printed in the window');
  const axeDesk = await axeWindow(page);
  check(axeDesk.length === 0, `W2: axe, desktop: no serious or critical findings${axeDesk.length ? `: ${axeDesk.join(', ')}` : ''}`);
  await page.screenshot({ path: join(outDir, 'out-filters-desktop.png') }).catch(() => {});
  await page.keyboard.press('Escape');
  await closeDrawer();

  // ---- phone: a full-screen sheet, the lists first
  const p = await phone();
  await p.click('#tabbar [data-view="more"]');
  await p.click('#more-nav [data-nav="filters"]');
  check(await until(() => p.isVisible(drawerRow('Lower third'))), 'W2 phone: the drawer under More');
  await p.tap(`${drawerRow('Lower third')} .name`);
  check(await until(() => p.isVisible(win)), 'W2 phone: opens');
  await until(async () => (await p.$$(`${win} .flt-row`)).length > 0);
  await sleep(500); // the sheet's opening animation
  const box = await p.$eval(win, (e) => {
    const r = e.getBoundingClientRect();
    const b = e.querySelector('.modal-body');
    const top = (sel) => e.querySelector(sel).getBoundingClientRect().top;
    return { w: r.width, h: r.height, sw: b.scrollWidth - b.clientWidth, order: top('.flt-lists') < top('.flt-preview') && top('.flt-preview') < top('.flt-detail') };
  });
  check(box.w === 390 && box.h === 844 && box.sw <= 0, `W2 phone: full screen, no sideways scrolling (${box.w}×${box.h}, ${box.sw})`);
  check(box.order, 'W2 phone: the lists first, then picture and properties');
  const tiny = await p.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width < 44 || r.height < 44).length);
  check(tiny === 0, `W2 phone: every button at least 44px (${tiny} smaller)`);
  await p.tap(`${win} .flt-row .flt-name >> nth=0`);
  check(await until(() => p.isVisible(`${win} .flt-form`)), 'W2 phone: tap shows the properties');
  await sleep(400);
  const axePhone = await axeWindow(p);
  check(axePhone.length === 0, `W2 phone: axe: no serious or critical findings${axePhone.length ? `: ${axePhone.join(', ')}` : ''}`);
  await p.screenshot({ path: join(outDir, 'out-filters-phone.png') }).catch(() => {});
}
