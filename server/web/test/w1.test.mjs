// Lane W1 end-to-end checks: Scenes, Sources, Transform and the Preview editor, against fake-obs.mjs.
// The panels are mounted by test/w1-harness.html (it stands in for lane W0's shell until that lands).

import { join } from 'node:path';

export async function w1Tests(browser, { check, until, sleep, serve, webRoot, createFakeObs }) {
  const fake = createFakeObs({ password: 'test-pass', w1: true });
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/__w1/harness.html`;
  const asked = (type) => fake.calls.filter((c) => c.requestType === type || c.requestData.requestType === type);
  const items = (scene) => fake.state.items[scene] || [];
  const item = (scene, name) => items(scene).find((i) => i.sourceName === name);

  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.evaluate(() => window.w1Start('test-pass'));

  const scene = (name) => `#dock-scenes li[data-scene="${name}"]`;
  const src = (name) => `#dock-sources li[data-source="${name}"]`;
  const menuItem = (id) => `.w1-menu-item[data-action="${id}"]`;
  const openSceneMenu = async (name) => {
    await page.click(`${scene(name)} .w1-row-more`);
    await page.waitForSelector('.w1-menu-root');
  };
  const openSourceMenu = async (name) => {
    await page.click(`${src(name)} .w1-row-more`);
    await page.waitForSelector('.w1-menu-root');
  };
  const dialogTitle = () => page.textContent('.w1-dialog-title').catch(() => '');
  const fillPrompt = async (text) => {
    await page.waitForSelector('.w1-dialog input[type=text]');
    await page.fill('.w1-dialog input[type=text]', text);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.w1-dialog', { state: 'detached' });
  };

  // ------------------------------------------------------------ Scenes
  check(await until(async () => (await page.$$('#dock-scenes li')).length === 3), 'W1 scenes: three scenes listed');
  const badge = await page.textContent(`${scene('Camera 1')} .w1-badge`);
  check(badge.trim() === 'Program' && (await page.$(`${scene('Camera 1')} .w1-badge svg`)) !== null,
    'W1 scenes: Program shown with colour, icon and word');
  check(await page.evaluate(() => window.__xss === undefined), 'W1 scenes: names are text, never HTML');

  await page.click('#dock-scenes [aria-label="Add scene"]');
  await fillPrompt('Interview');
  check(await until(() => fake.state.scenes.includes('Interview')), 'W1 scenes: add a scene');
  check(await until(async () => (await page.$(scene('Interview'))) !== null), 'W1 scenes: the new scene is listed');

  await page.click('#dock-scenes [aria-label="Add scene"]');
  await page.fill('.w1-dialog input[type=text]', 'Camera 2');
  check(await page.isDisabled('.w1-dialog [data-value="__ok"]'), 'W1 scenes: a taken name is refused before asking OBS');
  await page.keyboard.press('Escape');

  await openSceneMenu('Interview');
  await page.click(menuItem('rename'));
  await fillPrompt('Guest');
  check(await until(() => fake.state.scenes.includes('Guest') && !fake.state.scenes.includes('Interview')), 'W1 scenes: rename');

  await openSceneMenu('Camera 1');
  await page.click(menuItem('duplicate'));
  await fillPrompt('Camera 1 copy');
  check(await until(() => items('Camera 1 copy').length === 2), 'W1 scenes: duplicate copies the sources (references)');
  check(item('Camera 1 copy', 'Lower third') && item('Camera 1 copy', 'Lower third').t.positionY === 880, 'W1 scenes: duplicate keeps transforms');
  check(await until(async () => (await page.textContent('#w1-toast')).includes('group')), 'W1 scenes: duplicate says groups were left out');

  await openSceneMenu('Camera 1');
  await page.click(menuItem('remove'));
  check(await until(async () => (await dialogTitle()).includes("Can't remove the Program scene")), 'W1 scenes: removing the Program scene is blocked, with why');
  await page.click('.w1-dialog [data-value="true"]');
  check(fake.state.scenes.includes('Camera 1') && !asked('RemoveScene').length, 'W1 scenes: Program scene kept');

  await openSceneMenu('Guest');
  await page.click(menuItem('remove'));
  await page.waitForSelector('.w1-dialog');
  await page.click('.w1-dialog [data-value="false"]');
  check(fake.state.scenes.includes('Guest'), 'W1 scenes: Cancel keeps the scene');
  await openSceneMenu('Guest');
  await page.click(menuItem('remove'));
  await page.click('.w1-dialog .danger');
  check(await until(() => !fake.state.scenes.includes('Guest')), 'W1 scenes: remove after confirming');

  // order: top first in the dock; fake keeps OBS's order (bottom first)
  const topFirst = () => [...fake.state.scenes].reverse();
  await openSceneMenu('Camera 2');
  await page.hover(menuItem('order'));
  await page.click(menuItem('order'));
  await page.click(menuItem('move-up'));
  check(await until(() => topFirst().indexOf('Camera 2') === topFirst().length - 3), `W1 scenes: Order > Move up (${topFirst().join(' | ')})`);
  const domScenes = () => page.$$eval('#dock-scenes li .w1-name', (els) => els.map((e) => e.textContent));
  await until(async () => (await domScenes()).join('|') === topFirst().join('|'));
  await sleep(150);
  const rowsNow = await domScenes();
  const last = rowsNow[rowsNow.length - 1];
  const grip = await page.$(`#dock-scenes li:last-child .w1-grip`);
  const firstRow = await page.$('#dock-scenes li');
  const gb = await grip.boundingBox();
  const fb = await firstRow.boundingBox();
  await page.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2);
  await page.mouse.down();
  await page.mouse.move(gb.x + gb.width / 2, fb.y + 4, { steps: 8 });
  await page.mouse.up();
  check(await until(() => topFirst()[0] === last), `W1 scenes: drag a scene to the top (${topFirst().join(' | ')})`);

  await openSceneMenu('Camera 2');
  await page.click(menuItem('transition-override'));
  await page.selectOption('.w1-dialog select[name=transition]', 'Fade');
  await page.fill('.w1-dialog input[name=duration]', '500');
  await page.click('.w1-dialog [data-value="save"]');
  check(await until(() => fake.state.overrides['Camera 2'] && fake.state.overrides['Camera 2'].transitionName === 'Fade'
    && fake.state.overrides['Camera 2'].transitionDuration === 500), 'W1 scenes: per-scene transition override');

  // keyboard: a scene row opens its menu with the context-menu key; Escape closes it
  await page.focus(scene('Camera 1'));
  await page.keyboard.press('Shift+F10');
  check(await until(() => page.isVisible('.w1-menu-root')), 'W1 keyboard: Shift+F10 opens the scene menu');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('.w1-menu-root')) === null), 'W1 keyboard: Escape closes it');

  // ------------------------------------------------------------ Sources
  check(await until(async () => (await page.$$('#dock-sources li.w1-row')).length === 3), 'W1 sources: the Program scene\'s sources');
  const srcOrder = await page.$$eval('#dock-sources li.w1-row .w1-name', (els) => els.map((e) => e.textContent));
  check(srcOrder.join('|') === 'Graphics|Lower third|CTD cam A', `W1 sources: top source first (${srcOrder.join(' | ')})`);
  await page.click(`${src('Graphics')} .w1-expander`);
  check(await until(async () => (await page.$(src('Clock'))) !== null), 'W1 sources: expand a group');
  check((await page.textContent(`${src('Clock')} .w1-badge`)).includes('Hidden'), 'W1 sources: hidden shown with icon and word');

  await page.click(`${src('Lower third')} .w1-toggle.eye`);
  check(await until(() => item('Camera 1', 'Lower third').sceneItemEnabled === false), 'W1 sources: hide');
  await page.click(`${src('Lower third')} .w1-toggle.eye`);
  check(await until(() => item('Camera 1', 'Lower third').sceneItemEnabled === true), 'W1 sources: show');
  await page.click(`${src('Clock')} .w1-toggle.eye`);
  check(await until(() => fake.state.groups.Graphics[1].sceneItemEnabled === true), 'W1 sources: show a source inside a group');
  await page.click(`${src('CTD cam A')} .w1-toggle.lock`);
  check(await until(() => item('Camera 1', 'CTD cam A').sceneItemLocked === true), 'W1 sources: lock');

  // add: type picker
  await page.click('#dock-sources [aria-label="Add source"]');
  await page.waitForSelector('.w1-menu-root');
  const labels = await page.$$eval('.w1-menu-root .w1-menu-label', (els) => els.map((e) => e.textContent));
  check(labels.includes('Image') && labels.includes('Color Source') && labels.includes('Scene'), 'W1 sources: type picker from GetInputKindList');
  check(!labels.some((l) => /xshm|output/i.test(l)), 'W1 sources: desktop capture and speaker capture not offered');
  await page.click(menuItem('add-color_source_v3'));
  await page.waitForSelector('.w1-dialog');
  check((await dialogTitle()) === 'Add Color Source', 'W1 sources: Create new / Add existing window');
  await page.click('.w1-dialog [data-value="add"]');
  check(await until(() => !!item('Camera 1', 'Color Source')), 'W1 sources: new source created in the scene');
  check(await until(async () => (await dialogTitle()).includes('Properties for “Color Source”')), 'W1 sources: a new source opens Properties');
  await page.click('.w1-dialog [data-value="null"]');

  await page.click('#dock-sources [aria-label="Add source"]');
  await page.click(menuItem('add-image_source'));
  await page.waitForSelector('.w1-dialog');
  await page.check('.w1-dialog input[value="existing"]');
  await page.selectOption('.w1-dialog select', 'Logo');
  await page.click('.w1-dialog [data-value="add"]');
  check(await until(() => !!item('Camera 1', 'Logo')), 'W1 sources: add an existing source');

  // rename (F2), remove (confirm)
  await page.click(`${src('Color Source')} .w1-name`);
  await page.keyboard.press('F2');
  await fillPrompt('Backdrop');
  check(await until(() => !!item('Camera 1', 'Backdrop') && fake.state.inputs.some((i) => i.inputName === 'Backdrop')), 'W1 sources: rename (F2)');
  await openSourceMenu('Backdrop');
  await page.click(menuItem('remove'));
  await page.waitForSelector('.w1-dialog');
  check((await page.textContent('.w1-dialog')).includes('on Program'), 'W1 sources: removing from the Program scene warns it is on air');
  await page.click('.w1-dialog .danger');
  check(await until(() => !item('Camera 1', 'Backdrop')), 'W1 sources: remove after confirming');

  // reorder: buttons and drag (top first in the list; OBS index 0 = bottom)
  const obsOrder = () => items('Camera 1').map((i) => i.sourceName);
  await page.click(`${src('Lower third')} .w1-name`);
  await page.click('#dock-sources [aria-label="Move source up"]');
  check(await until(() => obsOrder().indexOf('Lower third') > obsOrder().indexOf('Graphics')), `W1 sources: Move up (${obsOrder().join(' | ')})`);
  await page.click(`${src('Graphics')} .w1-expander`); // collapse, so the list is one level
  await until(async () => (await page.$(src('Clock'))) === null);
  const g2 = await (await page.$(`${src('CTD cam A')} .w1-grip`)).boundingBox();
  const top2 = await (await page.$('#dock-sources li.w1-row')).boundingBox();
  await page.mouse.move(g2.x + 5, g2.y + 5);
  await page.mouse.down();
  await page.mouse.move(g2.x + 5, top2.y + 3, { steps: 8 });
  await page.mouse.up();
  check(await until(() => obsOrder()[obsOrder().length - 1] === 'CTD cam A'), `W1 sources: drag a source to the top (${obsOrder().join(' | ')})`);

  // context menu mirrors OBS's
  await page.click(`${src('Lower third')} .w1-name`, { button: 'right' });
  await page.waitForSelector('.w1-menu-root');
  const menuIds = await page.$$eval('.w1-menu-root > .w1-menu-item', (els) => els.map((e) => e.dataset.action));
  const want = ['add', 'copy', 'paste-reference', 'paste-duplicate', 'copy-filters', 'paste-filters', 'rename', 'remove', 'order', 'transform', 'visible', 'lock', 'blending', 'properties'];
  check(want.every((id) => menuIds.includes(id)) && menuIds.indexOf('copy') < menuIds.indexOf('rename') && menuIds.indexOf('transform') < menuIds.indexOf('properties'),
    `W1 sources: right-click menu like OBS's (${menuIds.join(', ')})`);
  await page.keyboard.press('Escape');

  // blending mode
  await openSourceMenu('Lower third');
  await page.click(menuItem('blending'));
  await page.click(menuItem('blend-OBS_BLEND_SCREEN'));
  check(await until(() => item('Camera 1', 'Lower third').blend === 'OBS_BLEND_SCREEN'), 'W1 sources: blending mode');
  await openSourceMenu('Lower third');
  await page.click(menuItem('scale-filtering'));
  await page.click(menuItem('scale-lanczos'));
  check(await until(() => item('Camera 1', 'Lower third').scaleFilter === 'lanczos'), 'W1 sources: scale filtering (CTD plugin)');

  // copy with transform, paste into another scene
  item('Camera 1', 'CTD cam A').sceneItemLocked = false;
  item('Camera 1', 'CTD cam A').t.positionX = 321;
  await openSourceMenu('CTD cam A');
  await page.click(menuItem('copy'));
  await page.click(scene('Camera 2'));
  check(await until(async () => (await page.$(src('CTD cam B'))) !== null), 'W1 sources: follow the Program scene');
  await openSourceMenu('CTD cam B');
  await page.click(menuItem('paste-reference'));
  check(await until(() => !!item('Camera 2', 'CTD cam A') && item('Camera 2', 'CTD cam A').t.positionX === 321), 'W1 sources: Paste (Reference) keeps the transform');
  await openSourceMenu('CTD cam B');
  await page.click(menuItem('paste-duplicate'));
  check(await until(() => !!item('Camera 2', 'CTD cam A 2')), 'W1 sources: Paste (Duplicate) makes a new source');
  check(await until(() => (fake.state.filters['CTD cam A 2'] || []).length === 1), 'W1 sources: Paste (Duplicate) copies the filters');
  check((fake.state.settings['CTD cam A 2'] || {}).feed === 'cam-a', 'W1 sources: Paste (Duplicate) copies the settings');

  // copy / paste filters
  await openSourceMenu('CTD cam A');
  await page.click(menuItem('copy-filters'));
  await openSourceMenu('CTD cam B');
  await page.click(menuItem('paste-filters'));
  check(await until(() => (fake.state.filters['CTD cam B'] || []).length === 1), 'W1 sources: Paste Filters');

  // groups (CTD plugin): select two, group, ungroup
  await page.click(`${src('CTD cam B')} .w1-name`);
  await page.click(`${src('CTD cam A')} .w1-name`, { modifiers: ['Control'] });
  await openSourceMenu('CTD cam A');
  await page.click(menuItem('group'));
  await fillPrompt('Cams');
  check(await until(() => (fake.state.groups.Cams || []).length === 2), 'W1 sources: group selected items');
  check(await until(async () => (await page.$(src('Clock'))) === null && (await page.$(src('CTD cam B'))) !== null), 'W1 sources: the new group opens expanded');
  await openSourceMenu('Cams');
  await page.click(menuItem('ungroup'));
  check(await until(() => !fake.state.groups.Cams && !!item('Camera 2', 'CTD cam B')), 'W1 sources: ungroup');

  // duplicate / reference in place
  await openSourceMenu('CTD cam B');
  await page.click(menuItem('reference'));
  check(await until(() => items('Camera 2').filter((i) => i.sourceName === 'CTD cam B').length === 2), 'W1 sources: add a reference in the same scene');

  // ------------------------------------------------------------ Transform
  await page.click(scene('Camera 1'));
  await until(async () => (await page.$(src('Lower third'))) !== null);
  await page.click(`${src('Lower third')} .w1-name`);
  check(await until(async () => (await page.textContent('#dock-transform .w1-name')) === 'Lower third'), 'W1 transform: the dock follows the selection');
  await page.click('#dock-transform button:has-text("Edit Transform…")');
  await page.waitForSelector('.w1-transform-dialog');
  await page.fill('.w1-transform-dialog input[name=positionX]', '100');
  await page.fill('.w1-transform-dialog input[name=rotation]', '0');
  check(await until(() => item('Camera 1', 'Lower third').t.positionX === 100), 'W1 transform: Edit Transform applies live');
  await page.selectOption('.w1-transform-dialog select[name=boundsType]', 'OBS_BOUNDS_STRETCH');
  check(await until(() => item('Camera 1', 'Lower third').t.boundsType === 'OBS_BOUNDS_STRETCH'), 'W1 transform: bounding box type');
  await page.click('.w1-transform-dialog [data-value="cancel"]');
  check(await until(() => item('Camera 1', 'Lower third').t.positionX === 0 && item('Camera 1', 'Lower third').t.boundsType === 'OBS_BOUNDS_NONE'),
    'W1 transform: Cancel puts the old transform back');
  await page.click('#dock-transform [data-quick="fit"]');
  check(await until(() => item('Camera 1', 'Lower third').t.boundsType === 'OBS_BOUNDS_SCALE_INNER' && item('Camera 1', 'Lower third').t.boundsWidth === 1920),
    'W1 transform: Fit to screen');
  await page.click('#dock-transform [data-quick="flipH"]');
  check(await until(() => item('Camera 1', 'Lower third').t.scaleX === -1), 'W1 transform: Flip horizontal');
  await page.click('#dock-transform [data-quick="reset"]');
  check(await until(() => {
    const t = item('Camera 1', 'Lower third').t;
    return t.scaleX === 1 && t.boundsType === 'OBS_BOUNDS_NONE' && t.positionY === 0;
  }), 'W1 transform: Reset');
  await openSourceMenu('Lower third');
  await page.click(menuItem('transform'));
  await page.click(menuItem('center'));
  check(await until(() => item('Camera 1', 'Lower third').t.positionY === 440), 'W1 transform: Center to screen (menu)');

  // ------------------------------------------------------------ Preview editor
  const t = item('Camera 1', 'Lower third').t;
  Object.assign(t, { positionX: 0, positionY: 880, scaleX: 1, scaleY: 1, cropLeft: 0, cropRight: 0, rotation: 0 });
  await page.evaluate(() => window.w1Editor.refresh());
  await sleep(300);
  const ov = await (await page.$('.w1-pe-overlay')).boundingBox();
  const at = (x, y) => ({ x: ov.x + (x / 1920) * ov.width, y: ov.y + (y / 1080) * ov.height });
  let p = at(960, 980);
  await page.mouse.click(p.x, p.y);
  check(await until(async () => (await page.getAttribute('.w1-pe-overlay', 'data-selected')) === 'Lower third'), 'W1 preview: click selects the source under it');
  check(await page.$('.w1-pe-box') !== null && (await page.$$('.w1-pe-handle')).length === 8, 'W1 preview: red selection box with handles');
  const before = asked('SetSceneItemTransform').length;
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const q = at(960, 880);
  await page.mouse.move(q.x, q.y, { steps: 30 });
  await page.mouse.up();
  check(await until(() => Math.abs(item('Camera 1', 'Lower third').t.positionY - 780) < 4), `W1 preview: drag moves it (y ${Math.round(item('Camera 1', 'Lower third').t.positionY)})`);
  const sent = asked('SetSceneItemTransform').length - before;
  check(sent >= 1 && sent < 25, `W1 preview: Set calls throttled while dragging (${sent} for 30 moves)`);

  // snapping: drop the left edge 6 px from the canvas edge
  await page.evaluate(() => window.w1Editor.refresh());
  await sleep(200);
  p = at(960, 880);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const sn = at(966, 880);
  await page.mouse.move(sn.x, sn.y, { steps: 6 });
  await page.mouse.up();
  await sleep(200);
  check(await until(() => item('Camera 1', 'Lower third').t.positionX === 0), 'W1 preview: snaps to the canvas edge');
  await page.click('.w1-pe-btn:has-text("Snapping")');
  check((await page.getAttribute('.w1-pe-btn:has-text("Snapping")', 'aria-pressed')) === 'false', 'W1 preview: snapping toggles off');
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  const sn2 = at(1000, 880);
  await page.mouse.move(sn2.x, sn2.y, { steps: 6 });
  await page.mouse.up();
  check(await until(() => Math.abs(item('Camera 1', 'Lower third').t.positionX - 40) < 4), 'W1 preview: without snapping it lands where dropped');
  await page.click('.w1-pe-btn:has-text("Snapping")');

  // scale from the top-left corner handle (keeps the aspect ratio)
  Object.assign(t, { positionX: 0, positionY: 880 });
  await page.evaluate(() => window.w1Editor.refresh());
  await sleep(300);
  const hl = at(0, 880);
  await page.mouse.move(hl.x + 1, hl.y + 1);
  await page.mouse.down();
  const hl2 = at(480, 930);
  await page.mouse.move(hl2.x, hl2.y, { steps: 10 });
  await page.mouse.up();
  check(await until(() => t.scaleX < 0.95 && t.scaleX > 0.6 && Math.abs(t.scaleX - t.scaleY) < 0.01 && t.positionX > 100),
    `W1 preview: corner handle scales, keeping the aspect ratio (scale ${t.scaleX.toFixed(2)}×${t.scaleY.toFixed(2)})`);

  // alt-drag the right edge handle: crop
  Object.assign(t, { positionX: 0, positionY: 880, scaleX: 1, scaleY: 1 });
  await page.evaluate(() => window.w1Editor.refresh());
  await sleep(300);
  const re = at(1919, 980);
  await page.mouse.move(re.x, re.y);
  await page.keyboard.down('Alt');
  await page.mouse.down();
  const re2 = at(1720, 980);
  await page.mouse.move(re2.x, re2.y, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  check(await until(() => Math.abs(t.cropRight - 200) < 8 && t.positionX === 0 && t.scaleX === 1), `W1 preview: Alt-drag crops (right ${t.cropRight})`);

  // arrow keys nudge
  await page.focus('.w1-pe-overlay');
  const y0 = t.positionY;
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  check(await until(() => t.positionY === y0 - 11), `W1 preview: arrow keys nudge (Shift ×10) (${y0} → ${t.positionY})`);

  // a locked source can be selected but not moved
  item('Camera 1', 'Lower third').sceneItemLocked = true;
  await page.evaluate(() => window.w1Editor.refresh());
  await sleep(300);
  const lockedY = t.positionY;
  p = at(900, lockedY + 100);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x, p.y - 100, { steps: 5 });
  await page.mouse.up();
  await sleep(300);
  check(t.positionY === lockedY, 'W1 preview: a locked source does not move');
  item('Camera 1', 'Lower third').sceneItemLocked = false;
  check(await page.isVisible('.w1-pe-live'), 'W1 preview: editing the Program scene says it is on air');

  await page.screenshot({ path: join(webRoot, 'test', 'out-w1-desktop.png') }).catch(() => {});
  check(errors.length === 0, `W1: no page errors${errors.length ? `: ${errors.join('; ')}` : ''}`);
  await page.close();

  // ------------------------------------------------------------ phone
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const perrors = [];
  phone.on('pageerror', (e) => perrors.push(e.message));
  await phone.goto(base);
  await phone.evaluate(() => window.w1Start('test-pass'));
  await until(async () => (await phone.$$('#dock-sources li.w1-row')).length > 0);
  await sleep(500);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `W1 phone: no sideways scrolling (${overflow}px)`);
  const small = await phone.$$eval('.w1-tool:not([hidden]), .w1-row-more, .w1-toggle, .w1-pe-btn', (els) =>
    els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length);
  check(small === 0, `W1 phone: 44 px touch targets (${small} smaller)`);
  check(await phone.isVisible('.w1-pe-btn:has-text("Edit layout")'), 'W1 phone: layout editing switch shown');
  await phone.tap(`#dock-sources li[data-source="Lower third"] .w1-row-more`);
  await phone.waitForSelector('.w1-menu-root');
  const mb = await (await phone.$('.w1-menu-root')).boundingBox();
  check(mb.x >= 0 && mb.x + mb.width <= 390, 'W1 phone: the context menu fits the screen');
  await phone.tap(menuItem('transform'));
  await sleep(200);
  const sub = await phone.$('.w1-menu-sub');
  const sb = sub && (await sub.boundingBox());
  check(sb && sb.x >= 0 && sb.x + sb.width <= 391, 'W1 phone: submenus fit the screen');
  await phone.screenshot({ path: join(webRoot, 'test', 'out-w1-phone-menu.png') }).catch(() => {});
  await phone.keyboard.press('Escape');
  await phone.screenshot({ path: join(webRoot, 'test', 'out-w1-phone.png'), fullPage: true }).catch(() => {});
  check(perrors.length === 0, `W1 phone: no page errors${perrors.length ? `: ${perrors.join('; ')}` : ''}`);
  await phone.close();
  fake.close();
  server.close();
}
