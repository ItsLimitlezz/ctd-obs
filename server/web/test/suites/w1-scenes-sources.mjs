// Lane W1: editing in the Scenes and Sources docks (run by ../run.mjs, see README.md). Uses test/fake/w1-scenes.mjs.
// W5's requests (SetSceneIndex, CreateGroup, SetSceneItemOptions, …) are only offered when GetCapabilities lists
// them (the fake plugin announces them). Scene order also needs CTD OBS's frontend hook: off when the suite's own
// page connected ("needs a newer CTD plugin"), on for this suite's main page.

export default async function ({ page: bare, phone, fake, check, until, sleep, base, browser }) {
  const w1 = fake.plugins['w1-scenes'];
  const snap = w1.snapshot();
  try {
    Object.assign(fake.state, { program: 'Camera 1', preview: 'Camera 1', studio: false });
    w1.seed();
    fake.state.w1SceneReorderHook = true; // CTD OBS with the scene order hook, for this suite's main page
    const asked = (type) => fake.calls.filter((c) => c.requestType === type || c.requestData.requestType === type);
    const items = (scene) => fake.state.items[scene] || [];
    const item = (scene, name) => items(scene).find((i) => i.sourceName === name);
    const topFirst = () => [...fake.state.scenes].reverse();

    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(base);
    await page.fill('#password', 'test-pass');
    await page.click('#signin-btn');
    await until(() => page.isVisible('#app'));

    const scene = (name) => `#scenes li[data-scene="${name}"]`;
    const src = (name) => `#sources li[data-source="${name}"]`;
    const mi = (label) => `.menu .menu-item:has-text("${label}")`;
    const sceneMenu = async (name) => {
      await page.hover(scene(name)); // ⋯ shows on hover on desktop
      await page.click(`${scene(name)} .row-more`);
      await page.waitForSelector('.menu');
    };
    const sourceMenu = async (name) => {
      await page.hover(src(name)); // ⋯ shows on hover on desktop
      await page.click(`${src(name)} .row-more`);
      await page.waitForSelector('.menu');
    };
    const prompt = async (text) => {
      await page.waitForSelector('.w1-prompt input');
      await page.fill('.w1-prompt input', text);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.w1-prompt', { state: 'detached' });
    };
    const confirmAnswer = async (yes) => {
      await page.waitForSelector('.modal.confirm');
      await page.click(yes ? '.modal.confirm [data-confirm]' : '.modal.confirm [data-cancel]');
      await page.waitForSelector('.modal.confirm', { state: 'detached' });
    };
    const sceneTool = (act) => `#dock-scenes .dock-toolbar [data-act="${act}"]`;
    const sourceTool = (act) => `#dock-sources .dock-toolbar [data-act="${act}"]`;

    // ------------------------------------------------------------ Scenes
    check(await until(async () => (await page.$$('#scenes li')).length >= 3), 'W1 scenes: listed in the shell');
    await page.click(sceneTool('add'));
    await prompt('Interview');
    check(await until(() => fake.state.scenes.includes('Interview')), 'W1 scenes: add (+)');
    check(await until(async () => (await page.$(scene('Interview'))) !== null), 'W1 scenes: the new scene is listed');

    await page.click(sceneTool('add'));
    await page.fill('.w1-prompt input', 'Camera 2');
    check(await page.isDisabled('.w1-prompt [data-ok]'), 'W1 scenes: a taken name is refused before asking OBS');
    await page.keyboard.press('Escape');

    await sceneMenu('Interview');
    await page.click(mi('Rename…'));
    await prompt('Guest');
    check(await until(() => fake.state.scenes.includes('Guest') && !fake.state.scenes.includes('Interview')), 'W1 scenes: rename');

    await sceneMenu('Camera 1');
    await page.click(mi('Duplicate…'));
    await prompt('Camera 1 copy');
    check(await until(() => items('Camera 1 copy').length === 2), 'W1 scenes: duplicate copies the sources as references');
    check(item('Camera 1 copy', 'Lower third') && item('Camera 1 copy', 'Lower third').sceneItemTransform.positionY === item('Camera 1', 'Lower third').sceneItemTransform.positionY, 'W1 scenes: duplicate keeps transforms');
    check(await until(async () => (await page.textContent('#toast')).includes('group')), 'W1 scenes: duplicate says the group was left out');

    await sceneMenu('Camera 1');
    await page.click(mi('Remove…'));
    check(await until(async () => (await page.textContent('.modal-title')).includes("Can't remove the Program scene")), 'W1 scenes: removing the Program scene is blocked, with why');
    await confirmAnswer(true);
    check(fake.state.scenes.includes('Camera 1') && !asked('RemoveScene').length, 'W1 scenes: the Program scene is kept');

    await sceneMenu('Guest');
    await page.click(mi('Remove…'));
    check(await page.$('.modal.confirm-danger') !== null, 'W1 scenes: remove is a danger confirm');
    await confirmAnswer(false);
    check(fake.state.scenes.includes('Guest'), 'W1 scenes: Cancel keeps the scene');
    await sceneMenu('Guest');
    await page.click(mi('Remove…'));
    await confirmAnswer(true);
    check(await until(() => !fake.state.scenes.includes('Guest')), 'W1 scenes: remove after confirming');

    await sceneMenu('Camera 2');
    await page.click(mi('Order ▸'));
    await page.click(mi('Move Up'));
    check(await until(() => topFirst().indexOf('Camera 2') === 1), `W1 scenes: Order ▸ Move Up (CTD plugin) (${topFirst().join(' | ')})`);
    await until(async () => (await page.$$eval('#scenes li .name', (e) => e.map((x) => x.textContent))).join('|') === topFirst().join('|'));
    await sleep(150);
    const second = topFirst()[1];
    await page.$eval('#scenes', (e) => e.scrollIntoView({ block: 'start' }));
    const hb = await (await page.$('#scenes li:nth-child(2) .drag-handle')).boundingBox();
    const fb = await (await page.$('#scenes li:first-child')).boundingBox();
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + hb.width / 2, fb.y + 3, { steps: 8 });
    await page.mouse.up();
    check(await until(() => topFirst()[0] === second), `W1 scenes: drag a scene to the top (${topFirst().join(' | ')})`);

    await sceneMenu('Camera 2');
    await page.click(mi('Transition override…'));
    await page.selectOption('.modal select[name=transition]', 'Fade');
    await page.fill('.modal input[name=duration]', '500');
    await page.click('.modal [data-save]');
    check(await until(() => (fake.state.overrides['Camera 2'] || {}).transitionName === 'Fade' && fake.state.overrides['Camera 2'].transitionDuration === 500),
      'W1 scenes: per-scene transition override');

    await page.click(sceneTool('view'));
    check(await until(() => page.$eval('#scenes', (e) => e.classList.contains('scenes-grid'))), 'W1 scenes: grid view');
    await page.click(sceneTool('view'));

    // without CTD OBS's scene order hook (the suite's own page connected before it was on), reordering
    // shows as unavailable, not broken
    await bare.hover('#scenes li[data-scene="Camera 2"]');
    await bare.click('#scenes li[data-scene="Camera 2"] .row-more');
    await bare.waitForSelector('.menu');
    check(await bare.isDisabled('.menu .menu-item:has-text("needs a newer CTD plugin")'), 'W1 scenes: Order shows "needs a newer CTD plugin" without the plugin');
    check(await bare.isHidden('#dock-scenes .dock-toolbar [data-act="up"]'), 'W1 scenes: no up/down buttons without it');
    await bare.keyboard.press('Escape');

    // ------------------------------------------------------------ Sources
    await page.click(scene('Camera 1'));
    check(await until(async () => (await page.$$('#sources li')).length === 3), 'W1 sources: the Program scene\'s sources');
    await page.click(`${src('Graphics')} .expander`);
    check(await until(async () => (await page.$(src('Clock'))) !== null), 'W1 sources: expand a group');
    check((await page.textContent(`${src('Clock')} .pill`)).includes('Hidden'), 'W1 sources: hidden shown with icon and word');
    check((await page.textContent(`${src('Lower third')} .kind`)) === 'Image', 'W1 sources: each row says its type');
    await page.click(`${src('Clock')} .eye`);
    check(await until(() => fake.state.items.Graphics.find((x) => x.sourceName === 'Clock').sceneItemEnabled === true), 'W1 sources: show a source inside a group');

    // add: type picker
    await page.click(sourceTool('add'));
    await page.waitForSelector('.menu');
    const labels = await page.$$eval('.menu .menu-item', (els) => els.map((e) => [e.textContent, e.disabled]));
    check(labels.some(([l, d]) => l === 'Image' && !d) && labels.some(([l]) => l === 'Scene'), 'W1 sources: type picker from GetInputKindList');
    // what a server can't have (a screen, the speakers) is greyed out under "More ▸", off the main list
    check(!labels.some(([l]) => /not on a server/.test(l)) && labels[labels.length - 1][0] === 'More ▸', 'W1 sources: the main list has only what can be added; "More ▸" is last');
    await page.click(mi('More ▸'));
    await page.waitForSelector(mi('‹ Add source'));
    const more = await page.$$eval('.menu .menu-item', (els) => els.map((e) => [e.textContent, e.disabled]));
    check(more.filter(([l]) => /not on a server/.test(l)).every(([, d]) => d) && more.some(([l]) => /Screen Capture.*not on a server/.test(l)),
      'W1 sources: capture sources greyed out "not on a server" (under More)');
    await page.click(mi('‹ Add source'));
    await page.waitForSelector(mi('Color Source'));
    await page.click(mi('Color Source'));
    await page.waitForSelector('.w1-add-source');
    await page.click('.modal [data-add]');
    check(await until(() => !!item('Camera 1', 'Color Source')), 'W1 sources: create a new source');
    // as OBS does, a new source opens its Properties (W6)
    check(await until(async () => (await page.$$('.scrim')).length > 0 && (await page.textContent('.scrim')).includes('Color Source')),
      'W1 sources: a new source opens its Properties (W6)');
    await sleep(300);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.scrim', { state: 'detached' });
    await page.click(sourceTool('add'));
    await page.click('.menu .menu-item span:text-is("Image")');
    await page.waitForSelector('.w1-add-source');
    await page.check('.w1-add-source input[value="existing"]');
    await page.selectOption('.w1-add-source select', 'Logo');
    await page.click('.modal [data-add]');
    check(await until(() => !!item('Camera 1', 'Logo')), 'W1 sources: add an existing source');

    // rename (F2), remove (confirm)
    await page.click(`${src('Color Source')} .name`);
    await page.keyboard.press('F2');
    await prompt('Backdrop');
    check(await until(() => !!item('Camera 1', 'Backdrop')), 'W1 sources: rename (F2)');
    await sourceMenu('Backdrop');
    await page.click(mi('Remove…'));
    await page.waitForSelector('.modal.confirm-danger');
    check((await page.textContent('.modal.confirm')).includes('leaves the show'), 'W1 sources: removing a visible source from Program warns');
    await confirmAnswer(true);
    check(await until(() => !item('Camera 1', 'Backdrop')), 'W1 sources: remove after confirming');

    // toolbar reorder
    const obsOrder = () => items('Camera 1').map((i) => i.sourceName);
    await page.click(`${src('Lower third')} .name`);
    const before = obsOrder().indexOf('Lower third');
    await page.click(sourceTool('up'));
    check(await until(() => obsOrder().indexOf('Lower third') === before + 1), `W1 sources: Move up button (${obsOrder().join(' | ')})`);

    // the menu follows OBS's order
    await page.click(src('Lower third'), { button: 'right' });
    await page.waitForSelector('.menu');
    const menu = await page.$$eval('.menu .menu-item', (els) => els.map((e) => e.textContent));
    const want = ['Add ▸', 'Copy', 'Paste (Reference)', 'Paste (Duplicate)', 'Copy Filters', 'Paste Filters', 'Rename…', 'Remove…', 'Order ▸', 'Visible', 'Lock', 'Blending mode ▸'];
    const pos = want.map((w) => menu.indexOf(w));
    check(pos.every((p) => p >= 0) && pos.every((p, n) => n === 0 || p > pos[n - 1]), `W1 sources: right-click menu in OBS's order (${menu.join(', ')})`);
    await page.keyboard.press('Escape');

    await sourceMenu('Lower third');
    await page.click(mi('Blending mode ▸'));
    await page.click(mi('Screen'));
    check(await until(() => item('Camera 1', 'Lower third').blend === 'OBS_BLEND_SCREEN'), 'W1 sources: blending mode');
    await sourceMenu('Lower third');
    await page.click(mi('Scale filtering ▸'));
    await page.click(mi('Lanczos'));
    check(await until(() => (item('Camera 1', 'Lower third').options || {}).scaleFilter === 'lanczos'), 'W1 sources: scale filtering (W5 SetSceneItemOptions)');
    await sourceMenu('Lower third');
    await page.click(mi('Scale filtering ▸'));
    check(await until(() => page.$eval('.menu .menu-item[aria-checked="true"]', (e) => e.textContent).then((x) => x === 'Lanczos', () => false)),
      'W1 sources: the current scale filter is ticked (GetSceneItemOptionsList)');
    check((await page.$$eval('.menu .menu-item', (els) => els.map((e) => e.textContent)))[0] === '‹ Source actions', 'W1 sources: submenus drill back ("‹ Source actions")');
    await page.click(mi('‹ Source actions'));
    check(await until(() => page.isVisible('.menu .menu-item:has-text("Blending method ▸")')), 'W1 sources: … back to the source menu');
    await page.click(mi('Blending method ▸'));
    await page.click(mi('SRGB off'));
    check(await until(() => (item('Camera 1', 'Lower third').options || {}).blendingMethod === 'srgb_off'), 'W1 sources: blending method (W5)');

    // colour tags (W5 colorTag): a preset, then a custom colour; the row shows a bar
    await sourceMenu('Lower third');
    await page.click(mi('Set Color ▸'));
    await page.click(mi('Green'));
    check(await until(() => ((item('Camera 1', 'Lower third').options || {}).colorTag || {}).preset === 5), 'W1 sources: colour tag preset (W5 colorTag)');
    check(await until(async () => (await page.$(`${src('Lower third')} .tag-bar.tag-5`)) !== null), 'W1 sources: the row shows its colour tag');
    await sourceMenu('Lower third');
    await page.click(mi('Set Color ▸'));
    await page.click(mi('Custom Color…'));
    await page.waitForSelector('.modal input[type=color]');
    await page.$eval('.modal input[type=color]', (e) => { e.value = '#ff8800'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('.modal [data-save]');
    check(await until(() => JSON.stringify((item('Camera 1', 'Lower third').options || {}).colorTag) === JSON.stringify({ preset: 1, color: '#ff8800' })),
      'W1 sources: custom colour tag ({ preset: 1, color })');
    check(await until(() => page.$eval(`${src('Lower third')} .tag-bar`, (e) => e.style.getPropertyValue('--w1-tag')).then((v) => v === '#ff8800', () => false)),
      'W1 sources: the custom colour is drawn');

    // show / hide transitions (W5 showTransition / hideTransition)
    await sourceMenu('Lower third');
    await page.click(mi('Show transition…'));
    await page.waitForSelector('.modal select[name=kind]');
    await page.selectOption('.modal select[name=kind]', 'fade_transition');
    await page.fill('.modal input[name=duration]', '500');
    await page.click('.modal [data-save]');
    check(await until(() => JSON.stringify((item('Camera 1', 'Lower third').options || {}).showTransition) === JSON.stringify({ kind: 'fade_transition', duration: 500 })),
      'W1 sources: show transition (kind + duration)');
    await sourceMenu('Lower third');
    await page.click(mi('Hide transition…'));
    await page.waitForSelector('.modal select[name=kind]');
    check(await page.isDisabled('.modal input[name=duration]'), 'W1 sources: no hide transition yet: duration disabled');
    await page.selectOption('.modal select[name=kind]', 'swipe_transition');
    await page.click('.modal [data-save]');
    check(await until(() => ((item('Camera 1', 'Lower third').options || {}).hideTransition || {}).kind === 'swipe_transition'), 'W1 sources: hide transition');
    // None removes it the plugin's way ({ kind: '' }; null would be ignored)
    await sourceMenu('Lower third');
    await page.click(mi('Hide transition…'));
    await page.waitForSelector('.modal select[name=kind]');
    check((await page.$$eval('.modal select[name=kind] option', (o) => o.map((x) => x.value))).every((v) => !/stinger/.test(v)), 'W1 sources: stingers (need a file) are not offered');
    await page.selectOption('.modal select[name=kind]', '');
    await page.click('.modal [data-save]');
    check(await until(() => ((item('Camera 1', 'Lower third').options || {}).hideTransition || {}).kind === ''), 'W1 sources: None removes the hide transition ({ kind: "" })');
    check(asked('CallVendorRequest').filter((c) => c.requestData.requestType === 'SetSceneItemOptions').every((c) => c.requestData.requestData.hideTransition !== null && c.requestData.requestData.showTransition !== null),
      'W1 sources: never sends null for a transition');

    // deinterlacing: refused for an image, offered for a camera feed (W5 Get/SetSourceDeinterlace)
    await sourceMenu('Lower third');
    await page.click(mi('Deinterlacing ▸'));
    check(await until(async () => (await page.textContent('#toast')).includes('video capture and media sources only')), 'W1 sources: deinterlacing explains it is for video sources');
    await sourceMenu('CTD cam A');
    await page.click(mi('Deinterlacing ▸'));
    await page.waitForSelector('.menu .menu-item:has-text("Yadif 2x")');
    check(await page.isDisabled(mi('Top field first')), 'W1 sources: field order waits for a mode');
    await page.click('.menu .menu-item span:text-is("Yadif")');
    check(await until(() => ((fake.state.deinterlace || {})['CTD cam A'] || {}).mode === 'yadif'), 'W1 sources: deinterlacing mode');

    // Transform ▸ comes from W9's transform.js (same actions as the Transform panel)
    await sourceMenu('Lower third');
    await page.click(mi('Transform ▸'));
    await page.waitForSelector('.menu .menu-item:has-text("Edit transform…")');
    check(true, 'W1 sources: Transform ▸ submenu from W9');
    await page.keyboard.press('Escape');

    // copy with transform → paste into another scene
    item('Camera 1', 'CTD cam A').sceneItemTransform.positionX = 321;
    await sourceMenu('CTD cam A');
    await page.click(mi('Copy'));
    await page.click(scene('Camera 2'));
    check(await until(async () => (await page.$(src('CTD cam B'))) !== null), 'W1 sources: follow the Program scene');
    await sourceMenu('CTD cam B');
    await page.click(mi('Paste (Reference)'));
    check(await until(() => !!item('Camera 2', 'CTD cam A') && item('Camera 2', 'CTD cam A').sceneItemTransform.positionX === 321), 'W1 sources: Paste (Reference) keeps the transform');
    await sourceMenu('CTD cam B');
    await page.click(mi('Paste (Duplicate)'));
    check(await until(() => !!item('Camera 2', 'CTD cam A 2')), 'W1 sources: Paste (Duplicate) makes a new source');
    check(await until(() => (fake.state.filters['CTD cam A 2'] || []).length === (fake.state.filters['CTD cam A'] || []).length && (fake.state.filters['CTD cam A 2'] || []).length > 0) && (fake.state.inputSettings['CTD cam A 2'] || {}).feed === 'cam-a',
      'W1 sources: … with the same settings and filters');
    await sourceMenu('CTD cam A');
    await page.click(mi('Copy Filters'));
    await sourceMenu('CTD cam B');
    await page.click(mi('Paste Filters'));
    check(await until(() => (fake.state.filters['CTD cam B'] || []).length > 0), 'W1 sources: Copy / Paste Filters (W2\'s filterMenuItems)');

    // multi-select, group, ungroup (CTD plugin)
    await page.click(`${src('CTD cam B')} .name`);
    await page.click(`${src('CTD cam A')} .name`, { modifiers: ['Control'] });
    check(await until(async () => (await page.$$('#sources li.selected')).length === 2), 'W1 sources: Ctrl+click multi-select');
    await sourceMenu('CTD cam A');
    await page.click(mi('Group selected items…'));
    await prompt('Cams');
    check(await until(() => !!fake.state.groups.Cams && (fake.state.items.Cams || []).length === 2), 'W1 sources: group selected items');
    await until(async () => (await page.$(src('Cams'))) !== null);
    await sourceMenu('Cams');
    await page.click(mi('Ungroup'));
    check(await until(() => !fake.state.groups.Cams && !!item('Camera 2', 'CTD cam B')), 'W1 sources: ungroup');
    await sourceMenu('CTD cam B');
    await page.click(mi('Add reference'));
    check(await until(() => items('Camera 2').filter((i) => i.sourceName === 'CTD cam B').length === 2), 'W1 sources: add a reference in place');

    // selection is shared through the store (W9's Preview editor reads and writes selectedSceneItem)
    await page.click(`${src('CTD cam A')} .name`);
    await sleep(100);
    check(await page.$eval(`${src('CTD cam A')}`, (e) => e.getAttribute('aria-current')) === 'true', 'W1 sources: the selected row is marked');

    check(errors.length === 0, `W1: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
    await page.close();

    // phone
    const p = await phone();
    await sleep(800);
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 0, `W1 phone: no sideways scrolling (${overflow}px)`);
    const small = await p.$$eval('#dock-scenes .dock-toolbar button:not([hidden]), #scenes .row-more', (els) =>
      els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length);
    check(small === 0, `W1 phone: 44 px touch targets (${small} smaller)`);
    // the long Sources menu fits the phone and scrolls to its last item
    await p.click('#tabbar [data-view="sources"]');
    await p.waitForSelector('#sources li.list-row .row-more'); // whichever source is first in the Program scene
    await p.click('#sources li.list-row .row-more');
    await p.waitForSelector('.menu');
    await sleep(300);
    const fit = await p.$eval('.menu', (e) => {
      const b = e.getBoundingClientRect();
      e.scrollTop = e.scrollHeight;
      const last = [...e.querySelectorAll('.menu-item')].pop().getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, lastBottom: last.bottom, vh: innerHeight };
    });
    check(fit.top >= 0 && fit.bottom <= fit.vh && fit.lastBottom <= fit.vh, `W1 phone: the Sources menu fits and scrolls to Properties (${JSON.stringify(fit)})`);
  } finally {
    fake.state.w1SceneReorderHook = false;
    w1.restore(snap);
  }
}
