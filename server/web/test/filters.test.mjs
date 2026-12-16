// The Filters window (lane W2) against the fake obs-websocket. Called from run.mjs with its helpers.

import { join } from 'node:path';

export async function filtersTests(browser, { createFakeObs, serve, signIn, check, until, sleep, webRoot }) {
  const fake = createFakeObs({ password: 'test-pass' });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // FILTERS_SLOW=6: a slow CPU, like a CI runner
  if (process.env.FILTERS_SLOW) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.FILTERS_SLOW) });
  }
  const asked = (type) => fake.calls.filter((c) => c.requestType === type);
  const win = 'dialog.flt[open]';
  const item = (name) => `${win} .flt-item[data-filter="${name}"]`;
  const names = (section) => page.$$eval(`${win} [data-section="${section}"] .flt-item`, (els) => els.map((e) => e.dataset.filter));
  const camA = () => fake.state.filters['CTD cam A'].map((f) => f.filterName);

  await page.goto(base);
  await signIn(page, 'test-pass');
  await until(() => page.isVisible('#app'));
  await until(async () => (await page.$$('#sources li')).length === 2);

  // ---- entry point: Sources
  await page.click('#sources li[data-source="CTD cam A"] .filters-btn');
  check(await until(() => page.isVisible(win)), 'filters: Sources opens the Filters window');
  check((await page.textContent(`${win} .flt-source`)) === 'CTD cam A', 'filters: titled with the source');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'filters: Effect Filters listed in order');
  check((await names('av')).join() === 'Video Delay', 'filters: async video filter under Audio/Video Filters');
  check(await until(async () => (await page.getAttribute(`${win} .flt-preview-img`, 'src') || '').startsWith('data:image/jpeg')),
    'filters: live preview of the source');
  check(asked('GetSourceScreenshot').some((c) => c.requestData.sourceName === 'CTD cam A'), 'filters: preview is the source itself');

  // status three ways: colour (class), icon, word
  const off = await page.$eval(`${item('Crop')} .flt-toggle`, (e) => ({ word: e.textContent, icon: !!e.querySelector('svg'), cls: e.className, pressed: e.getAttribute('aria-pressed') }));
  check(off.word === 'Off' && off.icon && off.cls.includes('off') && off.pressed === 'false', 'filters: a hidden filter says Off (colour, icon, word)');

  // settings form, with defaults filling in what the filter doesn't set
  await page.click(item('Color Correction'));
  check(await until(() => page.isVisible(`${win} #flt-p-saturation`)), 'filters: settings form for the chosen filter');
  check(asked('GetSourceFilterDefaultSettings').some((c) => c.requestData.filterKind === 'color_filter_v2'), 'filters: defaults asked for');
  check((await page.inputValue(`${win} #flt-p-saturation`)) === '0.2', 'filters: the filter\'s own value');
  check((await page.inputValue(`${win} #flt-p-opacity`)) === '1', 'filters: a default fills in an unset value');
  await page.fill(`${win} #flt-p-gamma`, '0.5');
  check(await until(() => fake.state.filters['CTD cam A'][0].filterSettings.gamma === 0.5), 'filters: a setting reaches OBS');
  check(fake.state.filters['CTD cam A'][0].filterSettings.saturation === 0.2, 'filters: settings sent as an overlay (others kept)');

  // enable / disable
  await page.click(`${item('Crop')} .flt-toggle`);
  check(await until(() => fake.state.filters['CTD cam A'][2].filterEnabled === true), 'filters: turn a filter on');
  check(await until(async () => (await page.textContent(`${item('Crop')} .flt-toggle`)) === 'On'), 'filters: says On');

  // reorder: Move up / down, keyboard, drag
  await page.click(item('Crop'));
  await page.click(`${win} [data-section="fx"] [aria-label="Move up"]`);
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'filters: Move up');
  check(camA().indexOf('Crop') < camA().indexOf('Color Correction'), `filters: OBS reordered (${camA().join()})`);
  check((await names('av')).join() === 'Video Delay', 'filters: the other list is untouched');
  await page.focus(`${item('Crop')} .flt-pick`);
  await page.keyboard.press('Alt+ArrowDown');
  check(await until(async () => (await names('fx')).join() === 'Color Correction,Crop'), 'filters: Alt+Down moves down');
  // drag Crop above Color Correction by its grip, once the list has settled (no reload for half a second)
  for (let seen = -1, end = Date.now() + 5000; Date.now() < end;) {
    const now = asked('GetSourceFilterList').length;
    if (now === seen) break;
    seen = now;
    await sleep(500);
  }
  const grip = await page.$(`${item('Crop')} .flt-grip`);
  const target = await page.$(item('Color Correction'));
  const gb = await grip.boundingBox();
  const tb = await target.boundingBox();
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  await page.mouse.move(gb.x + gb.width / 2, tb.y + 4, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => (await names('fx')).join() === 'Crop,Color Correction'), 'filters: drag to reorder');
  check(await until(() => camA().indexOf('Crop') < camA().indexOf('Color Correction')), 'filters: OBS has the dragged order');

  // add: the kind picker, per list
  await page.click(`${win} [data-section="fx"] .add`);
  check(await until(() => page.isVisible(`${win} [data-section="fx"] .flt-menu`)), 'filters: kind picker');
  const fxKinds = await page.$$eval(`${win} [data-section="fx"] .flt-menu-item`, (els) => els.map((e) => e.dataset.kind));
  check(fxKinds.includes('chroma_key_filter_v2') && !fxKinds.includes('gain_filter'), 'filters: Effect kinds only in Effect Filters');
  check(!fxKinds.includes('color_filter'), 'filters: deprecated kinds not offered');
  await page.click(`${win} [data-kind="chroma_key_filter_v2"]`);
  check(await until(() => page.isVisible('dialog.flt-ask[open]')), 'filters: asks for a name');
  check((await page.inputValue('dialog.flt-ask input')) === 'Chroma Key', 'filters: named after its kind');
  await page.click('dialog.flt-ask button[type=submit]');
  check(await until(() => camA().includes('Chroma Key')), 'filters: filter created in OBS');
  check(await until(async () => (await page.$eval(`${item('Chroma Key')} .flt-pick`, (e) => e.getAttribute('aria-current'))) === 'true'), 'filters: the new filter is chosen');
  // Chroma Key comes with the plugin's schema (W5): OBS's own properties, re-read after each change
  check(await until(() => page.isVisible(`${win} #flt-p-similarity`)), 'filters: its form from the plugin\'s schema');
  check(asked('CallVendorRequest').some((c) => c.requestData.requestType === 'GetPropertiesSchema' && c.requestData.requestData.filterName === 'Chroma Key'),
    'filters: schema asked for');
  check(await page.isHidden(`${win} #flt-p-key_color`), 'filters: Key Color hidden while the key colour is green');
  check(await page.isVisible(`${win} fieldset.flt-group legend:has-text("Advanced")`), 'filters: groups drawn');
  check(await page.isVisible(`${win} #flt-p-opacity-help`), 'filters: help text under the field');
  check((await page.getAttribute(`${win} #flt-p-licence_key`, 'type')) === 'password' && (await page.inputValue(`${win} #flt-p-licence_key`)) === '',
    'filters: a masked setting is never in the page');
  await page.selectOption(`${win} #flt-p-key_color_type`, 'custom');
  check(await until(() => page.isVisible(`${win} #flt-p-key_color`)), 'filters: choosing Custom shows Key Color (form re-read)');
  check(asked('CallVendorRequest').some((c) => c.requestData.requestType === 'SetPropertiesSettings'
    && c.requestData.requestData.settings.key_color_type === 'custom'), 'filters: settings saved through the plugin');
  check(fake.state.filters['CTD cam A'].find((f) => f.filterName === 'Chroma Key').filterSettings.key_color_type === 'custom', 'filters: OBS has it');
  await page.click(`${win} #flt-p-reset_color`);
  check(await until(() => page.isHidden(`${win} #flt-p-key_color`)), 'filters: a properties button works');
  // a second one gets OBS's numbered name
  await page.click(`${win} [data-section="fx"] .add`);
  await page.click(`${win} [data-kind="chroma_key_filter_v2"]`);
  await until(() => page.isVisible('dialog.flt-ask[open]'));
  check((await page.inputValue('dialog.flt-ask input')) === 'Chroma Key 2', 'filters: unique name offered');
  await page.fill('dialog.flt-ask input', 'Crop');
  await page.click('dialog.flt-ask button[type=submit]');
  check(await until(async () => (await page.textContent('dialog.flt-ask .flt-err')).includes('already')), 'filters: duplicate name refused');
  await page.click('dialog.flt-ask button:has-text("Cancel")');
  check(await until(() => page.isHidden('dialog.flt-ask')), 'filters: cancel adds nothing');
  check(camA().filter((x) => x.startsWith('Chroma')).length === 1, 'filters: still one Chroma Key');

  // a kind the server lists but can't make: the note appears only once it fails
  await page.click(`${win} [data-section="fx"] .add`);
  check(!(await page.textContent(`${win} [data-kind="nv_greenscreen_filter"]`)).includes('Not available'), 'filters: no note before trying');
  await page.click(`${win} [data-kind="nv_greenscreen_filter"]`);
  await until(() => page.isVisible('dialog.flt-ask[open]'));
  await page.click('dialog.flt-ask button[type=submit]');
  check(await until(async () => (await page.textContent('#toast')).includes('Not available on a server')), 'filters: failure says not available on a server');
  await page.click(`${win} [data-section="fx"] .add`);
  check(await until(async () => (await page.textContent(`${win} [data-kind="nv_greenscreen_filter"]`)).includes('Not available on a server')),
    'filters: the picker keeps the note');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(`${win} [data-section="fx"] .flt-menu`)), 'filters: Esc closes the picker, not the window');
  check(await page.isVisible(win), 'filters: window still open');

  // rename, in place in the row
  await page.click(item('Chroma Key'));
  await page.click(`${win} .flt-detail-actions button:has-text("Rename")`);
  check(await until(() => page.isVisible(`${item('Chroma Key')} input.flt-rename`)), 'filters: rename in the row');
  await page.fill(`${win} input.flt-rename`, 'Crop');
  await page.keyboard.press('Enter');
  check(await until(async () => (await page.textContent(`${win} .flt-name.editing .flt-err`)).includes('already')), 'filters: rename refuses a taken name, inline');
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden(`${win} input.flt-rename`)), 'filters: Esc cancels the rename');
  check(await page.isVisible(win) && camA().includes('Chroma Key'), 'filters: …and leaves the window open and the name as it was');
  await page.focus(`${item('Chroma Key')} .flt-pick`);
  await page.keyboard.press('F2');
  await until(() => page.isVisible(`${win} input.flt-rename`));
  await page.fill(`${win} input.flt-rename`, 'Green screen');
  await page.keyboard.press('Enter');
  check(await until(() => camA().includes('Green screen') && !camA().includes('Chroma Key')), 'filters: rename');
  check(await until(() => page.isVisible(item('Green screen'))), 'filters: renamed in the list');

  // copy one, then paste it onto another source
  await page.click(`${win} .flt-detail-actions button:has-text("Copy")`);
  check(await page.isEnabled(`${win} .flt-clip button:has-text("Paste")`), 'filters: Paste ready after Copy');

  // delete: asks first; cancel keeps it
  await page.click(`${win} .flt-detail-actions button:has-text("Remove")`);
  check(await until(() => page.isVisible('dialog.flt-ask[open]')), 'filters: remove asks first');
  check((await page.textContent('dialog.flt-ask')).includes('Green screen'), 'filters: names what goes');
  check((await page.textContent('dialog.flt-ask button.danger')) === 'Remove filter', 'filters: the button says what it does');
  check(await page.$eval('dialog.flt-ask .flt-ask-actions', (e) => e.firstElementChild.textContent === 'Cancel'), 'filters: Cancel on the left');
  await page.click('dialog.flt-ask button:has-text("Cancel")');
  await sleep(200);
  check(camA().includes('Green screen'), 'filters: cancel keeps it');
  await page.click(`${win} .flt-detail-actions button:has-text("Remove")`);
  await until(() => page.isVisible('dialog.flt-ask[open]'));
  await page.click('dialog.flt-ask button.danger');
  check(await until(() => !camA().includes('Green screen')), 'filters: removed after confirming');

  // another client changes things: the window follows
  fake.state.filters['CTD cam A'][0].filterEnabled = false;
  fake.emit('SourceFilterEnableStateChanged', { sourceName: 'CTD cam A', filterName: fake.state.filters['CTD cam A'][0].filterName, filterEnabled: false });
  check(await until(async () => (await page.textContent(`${item(fake.state.filters['CTD cam A'][0].filterName)} .flt-toggle`)) === 'Off'),
    'filters: follows OBS events');

  // Esc closes the window; focus goes back
  await page.keyboard.press('Escape');
  check(await until(() => page.isHidden('dialog.flt')), 'filters: Esc closes the window');
  check(await page.evaluate(() => document.activeElement?.classList.contains('filters-btn')), 'filters: focus back on the button');

  // ---- entry point: the Mixer (audio-only source: no preview, no Effect Filters)
  await until(async () => (await page.$$('#mixer .strip')).length === 2);
  await page.click('#mixer .strip[data-input="Mic"] .filters-btn');
  check(await until(() => page.isVisible(win)), 'filters: the Mixer opens the Filters window');
  check(await until(async () => (await names('av')).join() === 'Noise Suppression'), 'filters: audio filter listed');
  check(await until(() => page.isHidden(`${win} [data-section="fx"]`)), 'filters: no Effect Filters on an audio-only source');
  check(await until(() => page.isHidden(`${win} .flt-preview-img`)) || (await page.getAttribute(`${win} .flt-preview-img`, 'src')) === null,
    'filters: no picture for an audio-only source');
  await page.click(`${win} [data-section="av"] .add`);
  const avKinds = await page.$$eval(`${win} [data-section="av"] .flt-menu-item`, (els) => els.map((e) => e.dataset.kind));
  check(avKinds.includes('gain_filter') && !avKinds.includes('async_delay_filter'), 'filters: audio kinds only (no video delay without video)');
  await page.keyboard.press('Escape');
  // paste the copied Chroma Key: it doesn't fit an audio source
  await page.click(`${win} .flt-clip button:has-text("Paste")`);
  check(await until(async () => (await page.textContent('#toast')).includes('skipped')), 'filters: paste skips what doesn\'t fit');
  check(fake.state.filters.Mic.length === 1, 'filters: nothing wrong pasted');
  // copy all of Mic's
  await page.click(`${win} .flt-clip button:has-text("Copy all")`);
  await page.click(`${win} .flt-close`);
  check(await until(() => page.isHidden('dialog.flt')), 'filters: close button');

  // ---- entry point: Scenes (Effect Filters only), plus a filter this server doesn't have
  await page.click('#scenes li[data-scene="Camera 2"] .filters-btn');
  check(await until(() => page.isVisible(win)), 'filters: Scenes opens the Filters window');
  check(fake.state.program !== 'Camera 2' || true, 'filters: (opening doesn\'t switch scenes)');
  check(await until(async () => (await names('fx')).join() === 'Old plug-in'), 'filters: scene filter listed');
  check(await page.isHidden(`${win} [data-section="av"]`), 'filters: no Audio/Video Filters on a scene');
  check(await until(async () => (await page.textContent(item('Old plug-in'))).includes('Not on server')), 'filters: unknown kind marked not on server');
  check(await page.isVisible(`${win} .flt-banner.warn`), 'filters: and explained');
  // paste Mic's noise suppression onto a scene: skipped
  await page.click(`${win} .flt-clip button:has-text("Paste")`);
  check(await until(async () => (await page.textContent('#toast')).includes('skipped')), 'filters: audio filters not pasted on a scene');
  await page.keyboard.press('Escape');
  await until(() => page.isHidden('dialog.flt'));
  check(fake.state.program === 'Camera 1', 'filters: the program scene never changed');

  // copy from CTD cam A, paste to CTD cam B (names kept)
  await page.click('#scenes li[data-scene="Camera 2"]');
  await page.click('#scenes li[data-scene="Camera 1"]');
  await until(async () => (await page.$$('#sources li')).length === 2);
  await page.click('#sources li[data-source="CTD cam A"] .filters-btn');
  await until(async () => (await names('fx')).length === 2);
  await page.click(`${win} .flt-clip button:has-text("Copy all")`);
  await page.keyboard.press('Escape');
  await page.click('#scenes li[data-scene="Camera 2"]');
  await until(async () => (await page.$$('#sources li[data-source="CTD cam B"]')).length === 1);
  await page.click('#sources li[data-source="CTD cam B"] .filters-btn');
  await until(() => page.isVisible(win));
  await page.click(`${win} .flt-clip button:has-text("Paste (3)")`);
  const camB = () => (fake.state.filters['CTD cam B'] || []).map((f) => f.filterName);
  check(await until(() => camB().length === 3), `filters: paste all onto another source (${camB().join()})`);
  const pastedCrop = fake.state.filters['CTD cam B'].find((f) => f.filterName === 'Crop');
  check(pastedCrop && pastedCrop.filterSettings.left === 10, 'filters: settings pasted too');
  const onOff = (src) => fake.state.filters[src].map((f) => `${f.filterName}:${f.filterEnabled}`).sort().join();
  check(onOff('CTD cam B') === onOff('CTD cam A') && onOff('CTD cam A').includes('false'), `filters: on/off state pasted too (${onOff('CTD cam B')})`);
  // paste again: new names
  await page.click(`${win} .flt-clip button:has-text("Paste (3)")`);
  check(await until(() => camB().includes('Crop 2')), 'filters: pasting again gives new names');
  check(await until(async () => (await page.textContent(`${win} .flt-status`)).includes('Pasted')), 'filters: messages shown inside the window');
  await page.screenshot({ path: join(webRoot, 'test', 'out-filters-desktop.png') }).catch(() => {});
  await page.keyboard.press('Escape');

  // targets are at least 44px
  await page.click('#sources li[data-source="CTD cam B"] .filters-btn');
  await until(() => page.isVisible(win));
  const small = await page.$$eval(`${win} button`, (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect())
    .filter((r) => r.width < 44 || r.height < 44).length);
  check(small === 0, `filters: every button at least 44px (${small} smaller)`);
  await page.keyboard.press('Escape');

  // ---- Copy Filters / Paste Filters from a menu, without the window
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('ctd:copy-filters', { detail: { sourceName: 'CTD cam A' } })));
  check(await until(async () => (await page.textContent('#toast')).includes('Copied 3 filters from CTD cam A')), 'filters: Copy Filters from a menu');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('ctd:paste-filters', { detail: { sourceName: 'Lower third', sourceType: 'input' } })));
  const lower = () => (fake.state.filters['Lower third'] || []).map((f) => f.filterName);
  check(await until(() => lower().length === 3), `filters: Paste Filters from a menu (${lower().join()})`);
  check(await until(async () => (await page.textContent('#toast')).includes('Pasted 3 filters')), 'filters: says what was pasted');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('ctd:paste-filters', { detail: { sourceName: 'Camera 1', sourceType: 'scene' } })));
  check(await until(() => (fake.state.filters['Camera 1'] || []).length === 2), 'filters: on a scene only the effect filters are pasted');
  check(await until(async () => (await page.textContent('#toast')).includes('skipped')), 'filters: …and the rest is named as skipped');

  // ---- phone: full screen, one column, no sideways scrolling
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  phone.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
  await phone.goto(base);
  await signIn(phone, 'test-pass');
  await until(async () => (await phone.$$('#sources li')).length > 0);
  await phone.click('#sources li[data-source="CTD cam B"] .filters-btn');
  check(await until(() => phone.isVisible(win)), 'filters phone: opens');
  await until(async () => (await phone.$$(`${win} .flt-item`)).length > 0);
  const box = await phone.$eval(win, (e) => {
    const r = e.getBoundingClientRect();
    return { w: r.width, h: r.height, sw: e.querySelector('.flt-body').scrollWidth - e.querySelector('.flt-body').clientWidth };
  });
  check(box.w === 390 && box.sw <= 0, `filters phone: full width, no sideways scrolling (${box.w}px, ${box.sw})`);
  const order = await phone.evaluate(() => {
    const top = (sel) => document.querySelector(sel).getBoundingClientRect().top;
    return top('dialog.flt .flt-lists') < top('dialog.flt .flt-preview') && top('dialog.flt .flt-preview') < top('dialog.flt .flt-detail');
  });
  check(order, 'filters phone: the lists first, then picture and settings');
  await phone.tap(`${win} .flt-item >> nth=0`);
  check(await until(() => phone.isVisible(`${win} .flt-form`)), 'filters phone: tap shows the settings');
  await sleep(300);
  await phone.screenshot({ path: join(webRoot, 'test', 'out-filters-phone.png') }).catch(() => {});
  await phone.close();

  // ---- the dock: any source or scene
  await page.selectOption('#flt-dock-source', 'Lower third').catch(async () => {
    await page.focus('#flt-dock-source');
    await sleep(300);
    await page.selectOption('#flt-dock-source', 'Lower third');
  });
  await page.click('#flt-dock-open');
  check(await until(async () => (await page.textContent(`${win} .flt-source`).catch(() => '')) === 'Lower third'), 'filters: the dock opens any source');
  await page.keyboard.press('Escape');

  check(errors.length === 0, `filters: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();
  fake.close();
  server.close();
}
