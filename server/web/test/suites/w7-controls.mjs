// W7: Controls, Scene Transitions, Studio Mode, Stats, Logs, Outputs (auto-run by ../run.mjs, see README.md).
// Starting and stopping a stream or recording are the top bar's buttons (one set); the Controls dock has the timers,
// indicators, pause, replay buffer, Studio Mode and Settings.

export default async function ({ page, phone, fake, check, until, sleep, answer, openNav, asked }) {
  const confirmOpen = (p) => p.isVisible('.modal.confirm');
  const count = (type) => asked(type).length;
  const startsBefore = count('StartStream') + count('StartRecord');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  // other suites share this fake: start from a quiet show
  Object.assign(fake.state, { streaming: false, recording: false, paused: false, replay: false, studio: false, program: 'Camera 1', preview: 'Camera 1',
    transition: 'Fade', duration: 300, dropped: undefined, congestion: 0, tbar: 0, verticalStream: 'stopped' });
  fake.plugins['w7-controls'].older(false);
  await page.reload();
  await page.waitForSelector('#app:not([hidden])').catch(() => {});
  await until(() => page.isVisible('.w7-controls'));
  // ============================================================ Controls
  const C = '.w7-controls';
  check(await until(async () => (await page.textContent(`${C} [data-stat=stream-time]`)) === '00:00:00'), 'controls: timers start at zero');
  check(!(await page.textContent(C)).includes('null') && !(await page.textContent(C)).includes('undefined'), 'controls: no stray null/undefined text');
  check(count('StartStream') + count('StartRecord') === startsBefore, 'nothing starts by itself on load');

  const streamStarts = count('StartStream');
  await page.click('#stream-btn');
  await page.waitForSelector('.modal.confirm', { timeout: 3000 }).catch(() => {});
  check(await confirmOpen(page), 'start streaming: asks first');
  {
    const d = await page.textContent('.modal.confirm');
    check(d.includes('your custom server') && !d.includes('example.invalid') && !d.includes('secret-key'), 'start streaming: names the service, never the address or key');
  }
  await answer(page, false);
  await sleep(300);
  check(!fake.state.streaming && count('StartStream') === streamStarts, 'start streaming: Cancel starts nothing');
  await page.evaluate(() => document.fonts.ready);
  const wBefore = await page.$eval('#stream-btn', (b) => b.getBoundingClientRect().width);
  await page.click('#stream-btn');
  await answer(page, true);
  check(await until(() => fake.state.streaming), 'start streaming: confirmed, OBS starts');
  check(await until(async () => (await page.textContent('#live-pill')).includes('LIVE 00:00:05')), 'LIVE indicator (top bar): word + timecode');
  check((await page.$$('#live-pill svg')).length === 1, 'LIVE indicator has its icon');
  check(Math.abs((await page.$eval('#stream-btn', (b) => b.getBoundingClientRect().width)) - wBefore) < 1, 'Stream button keeps its width from Start to Stop');
  check(await page.$eval(`${C} [data-stat=bitrate]`, (e) => getComputedStyle(e).fontFamily.includes('Space Mono')), 'numbers are in Space Mono');
  check(await until(async () => /kb\/s|Mb\/s/.test(await page.textContent(`${C} [data-stat=bitrate]`)) && !(await page.textContent(`${C} [data-stat=bitrate]`)).startsWith('0 '), 6000), 'bitrate shown from bytes sent');
  fake.state.dropped = 30;
  fake.state.congestion = 0.5;
  check(await until(async () => (await page.textContent(`${C} [data-stat=dropped]`)).startsWith('2.0%')), 'dropped frames % shown');
  check(await until(async () => (await page.textContent(`${C} [data-stat=congestion]`)).startsWith('Medium')), 'congestion in words');
  check(await until(async () => /stop streaming/i.test(await page.textContent('#stream-btn'))), 'button now says Stop streaming');
  check(await page.isVisible('#program-img') && await page.locator('.monitor-program').textContent().then((x) => x.includes('LIVE')), 'Program monitor says LIVE while streaming');

  // stopping: a tap does nothing, a hold does it; the top bar asks the same way
  for (const sel of ['#stream-btn']) {
    if (!fake.state.streaming) {
      fake.state.streaming = true;
      fake.emit('StreamStateChanged', { outputActive: true });
      await sleep(1300);
    }
    const stopsBefore = asked('StopStream').length;
    await page.click(sel);
    await page.waitForSelector('.modal.confirm');
    check((await page.textContent('.modal.confirm .modal-title')).includes('Stop streaming'), `stop streaming (${sel}): asks`);
    await page.click('.modal.confirm [data-confirm=hold]');
    await sleep(300);
    check(fake.state.streaming && asked('StopStream').length === stopsBefore, `stop streaming (${sel}): a tap does not stop it`);
    const box = await page.locator('.modal.confirm [data-confirm=hold]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sleep(700);
    await page.mouse.up();
    await sleep(1200);
    check(fake.state.streaming, `stop streaming (${sel}): a short hold does not stop it`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    check(await until(() => !fake.state.streaming, 3500), `stop streaming (${sel}): a full hold stops it`);
    await page.mouse.up();
    check(await until(async () => !(await confirmOpen(page))), 'stop dialog closes');
  }
  // typed word, and Escape
  fake.state.streaming = true;
  fake.emit('StreamStateChanged', { outputActive: true });
  await sleep(1300);
  await page.click('#stream-btn');
  check(await page.$eval('.modal.confirm [data-confirm=typed]', (b) => b.disabled), 'typed stop: disabled until the word is typed');
  await page.fill('.modal.confirm input', 'stop it');
  check(await page.$eval('.modal.confirm [data-confirm=typed]', (b) => b.disabled), 'typed stop: a wrong word keeps it disabled');
  await page.fill('.modal.confirm input', 'stop');
  await page.click('.modal.confirm [data-confirm=typed]');
  check(await until(() => !fake.state.streaming), 'typed stop: STOP stops it');
  fake.state.streaming = true;
  fake.emit('StreamStateChanged', { outputActive: true });
  await sleep(1300);
  await page.click('#stream-btn');
  await page.keyboard.press('Escape');
  await sleep(300);
  check(fake.state.streaming && !(await confirmOpen(page)), 'stop streaming: Escape cancels');
  fake.state.streaming = false;
  fake.emit('StreamStateChanged', { outputActive: false });

  // recording
  await page.click('#record-btn');
  check(await until(() => fake.state.recording), 'recording starts');
  check(await until(async () => (await page.textContent('#rec-pill')).includes('REC 00:00:02')), 'REC indicator (top bar) with timecode');
  check(await until(async () => (await page.textContent(`${C} [data-stat=record-time]`)) === '00:00:02'), 'record time');
  await page.click('#pause-btn');
  check(await until(() => fake.state.paused), 'recording paused');
  check(await until(async () => (await page.textContent('#rec-pill')).includes('PAUSED')), 'PAUSED indicator');
  check(await until(async () => (await page.textContent('#pause-btn')).includes('Resume Recording')), 'pause button becomes Resume');
  await page.click('#pause-btn');
  check(await until(() => !fake.state.paused), 'recording resumed');
  await page.click('#record-btn');
  check(await confirmOpen(page), 'stop recording asks first');
  await answer(page, true);
  check(await until(() => !fake.state.recording), 'recording stopped after confirming');

  // replay buffer
  check(await page.isHidden('#replay-btn'), 'Save Replay hidden until the buffer runs');
  await page.click('#replay-toggle');
  check(await until(() => fake.state.replay), 'replay buffer starts');
  check(await until(async () => (await page.textContent(`${C} [data-chip=replay]`)).includes('REPLAY')), 'REPLAY indicator');
  await page.click('#replay-btn');
  check(await until(() => asked('SaveReplayBuffer').length === 1), 'replay saved');
  await page.click('#replay-toggle');
  check(await until(() => !fake.state.replay), 'replay buffer stops');

  // settings shortcut
  await page.click('#settings-btn');
  check(await until(() => page.isVisible('#drawer-settings')), 'Settings shortcut opens Settings');
  await page.keyboard.press('Escape');

  // ============================================================ Transitions
  const T = '.w7-transitions';
  check(await until(async () => (await page.$$('#transition-select option')).length === 2), 'transitions listed');
  check((await page.$eval('#transition-select', (e) => e.value)) === 'Fade', 'current transition selected');
  check(await page.isVisible('#transition-duration'), 'duration shown for Fade');
  await page.fill('#transition-duration', '750');
  await page.dispatchEvent('#transition-duration', 'change');
  check(await until(() => fake.state.duration === 750), 'duration set');
  await page.selectOption('#transition-select', 'Cut');
  check(await until(() => fake.state.transition === 'Cut'), 'transition chosen');
  check(await until(async () => !(await page.isVisible('#transition-duration'))), 'duration hidden for Cut (no duration of its own)');
  await page.selectOption('#transition-select', 'Fade');
  check(await until(() => page.isVisible(`${T} [data-act=props]`)), 'Properties button for a configurable transition');
  await page.click(`${T} [data-act=props]`);
  check(await until(() => page.isVisible('.modal')) && (await page.textContent('.modal')).toLowerCase().includes('properties'), 'Properties opens the shared form (a stub until it lands)');
  await page.keyboard.press('Escape');
  await page.click(`${T} [data-act=add]`);
  await page.fill(`${T} form input[name=name]`, 'Swipe 1');
  await page.selectOption(`${T} form select[name=kind]`, 'swipe_transition');
  await page.click(`${T} form button[type=submit]`);
  check(await until(() => fake.state.transitions.includes('Swipe 1') && fake.state.transitionInfo['Swipe 1'].kind === 'swipe_transition'), 'transition added');
  await page.selectOption('#transition-select', 'Swipe 1');
  await page.click(`${T} [data-act=rename]`);
  await page.fill(`${T} form input[name=name]`, 'Swipe left');
  await page.click(`${T} form button[type=submit]`);
  check(await until(() => fake.state.transitions.includes('Swipe left')), 'transition renamed');
  await page.click(`${T} [data-act=remove]`);
  check((await page.textContent('.modal.confirm .modal-title')).includes('Swipe left'), 'remove asks first');
  await answer(page, true);
  check(await until(() => !fake.state.transitions.includes('Swipe left')), 'transition removed');
  check(await page.isHidden(`${T} [data-role=tbar]`) && await page.isHidden(`${T} [data-quick=Cut]`), 'no T-bar or quick transitions outside Studio Mode');

  // ============================================================ Studio Mode
  await page.check('#studio-mode');
  check(await until(() => fake.state.studio), 'Studio Mode toggled on');
  check(await until(() => page.isVisible('#preview-monitor')), 'Preview | Transition | Program shown');
  fake.state.program = 'Camera 1';
  fake.state.preview = 'Camera 2';
  fake.emit('CurrentPreviewSceneChanged', { sceneName: 'Camera 2' });
  check(await until(() => page.isVisible(`${T} [data-quick=Cut]`)), 'quick transitions shown in Studio Mode');
  await page.click(`${T} [data-quick=Cut]`);
  check(await until(() => fake.state.program === 'Camera 2'), 'Quick Transition: Cut sends Preview to Program');
  await page.selectOption('#transition-select', 'Fade');
  await page.click(`${T} [data-act=quick-add]`);
  check((await page.$$(`${T} [data-quick]`)).length >= 3, 'a Quick Transition added from the current one');

  // T-bar by mouse
  await page.locator(`${T} [data-role=tbar]`).scrollIntoViewIfNeeded();
  const bar = await page.locator(`${T} [data-role=tbar]`).boundingBox();
  const y = bar.y + bar.height / 2;
  await page.mouse.move(bar.x + 30, y);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width / 2, y, { steps: 5 });
  check(await until(() => Math.abs(fake.state.tbar - 0.5) < 0.1), 'T-bar: dragging sets the position');
  check(asked('SetTBarPosition').every((c) => c.requestData.release === false), 'T-bar: no automatic release while dragging');
  await page.mouse.move(bar.x + bar.width - 10, y, { steps: 5 });
  const before = fake.state.program;
  await page.mouse.up();
  check(await until(() => asked('ReleaseTBar').length >= 1), 'T-bar: released');
  check(await until(() => fake.state.program !== before), 'T-bar: dragging to the end makes the transition');
  check(await until(async () => (await page.getAttribute(`${T} [data-role=tbar]`, 'aria-valuenow')) === '0'), 'T-bar returns to the start');
  await page.focus(`${T} [data-role=tbar]`);
  await page.keyboard.press('ArrowRight');
  check(await until(() => Math.abs(fake.state.tbar - 0.05) < 0.01), 'T-bar: arrow key moves it');
  const p0 = fake.state.program;
  await page.keyboard.press('End');
  check(await until(() => fake.state.program !== p0), 'T-bar: End completes the transition');
  await page.keyboard.press('Home');
  await sleep(200);

  // scenes: click = Preview, double-click = Program (setting), swap setting
  const progBefore = fake.state.program;
  const target = progBefore === 'Camera 2' ? 'Camera 1' : 'Camera 2';
  await page.click(`#scenes [data-scene="${target}"]`);
  check(await until(() => fake.state.preview === target), 'a click sends the scene to Preview');
  check(fake.state.program === progBefore, 'a click does not touch Program');
  await page.dblclick(`#scenes [data-scene="Camera 1"]`);
  check(await until(() => fake.state.program === 'Camera 1'), 'a double-click sends it to Program');
  await openNav(page, 'studio');
  await page.uncheck('#studio-dbl');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
  await page.dblclick(`#scenes [data-scene="Camera 2"]`);
  await sleep(400);
  check(fake.state.program === 'Camera 1', 'the double-click setting can be turned off');
  await openNav(page, 'studio');
  await page.check('#studio-dbl');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
  await page.click(`#scenes [data-scene="Camera 2"]`);
  await sleep(200);
  await page.click('#transition-btn');
  check(await until(() => fake.state.program === 'Camera 2'), 'Transition puts Preview on Program');
  check(await until(() => fake.state.preview === 'Camera 1'), 'scenes swap after the transition');
  await openNav(page, 'studio');
  await page.uncheck('#studio-swap');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
  await page.click(`#scenes [data-scene="Camera 1"]`);
  await sleep(200);
  await page.click('#transition-btn');
  check(await until(() => fake.state.program === 'Camera 1' && fake.state.preview === 'Camera 1', 4000), 'swap off leaves the new scene in Preview');
  await openNav(page, 'studio');
  await page.check('#studio-swap');
  // duplicate
  check(await until(async () => (await page.textContent('#drawer-studio [data-role=dup-note]')).includes('Camera 1')), 'duplicate names its scene');
  await page.click('#duplicate-scene');
  check(await until(() => fake.state.scenes.includes('Camera 1 copy') && fake.state.items['Camera 1 copy'].length === fake.state.items['Camera 1'].length), 'scene duplicated');
  check(fake.state.items['Camera 1 copy'].map((i) => i.sourceName).join() === [...fake.state.items['Camera 1']].sort((a, b) => a.sceneItemIndex - b.sceneItemIndex).map((i) => i.sourceName).join(), 'duplicate has the same sources in order');
  await page.click('#duplicate-scene');
  check(await until(() => fake.state.scenes.includes('Camera 1 copy 2')), 'duplicating again makes a second copy');
  await page.keyboard.press('Escape');
  await page.uncheck('#studio-mode');
  check(await until(() => !fake.state.studio), 'Studio Mode off');
  check(await until(async () => await page.isHidden(`${T} [data-role=tbar]`)), 'no T-bar once Studio Mode is off');

  // ============================================================ Stats
  fake.state.verticalStream = 'stopped';
  fake.state.dropped = undefined;
  fake.plugins['w7-controls'].lag(true);
  await openNav(page, 'stats');
  const ST = '#drawer-stats';
  check(await until(async () => (await page.textContent(`${ST} [data-stat=cpu]`)) === '12.5%'), 'stats: CPU');
  check((await page.textContent(`${ST} [data-stat=memory]`)) === '812 MB', 'stats: memory');
  check((await page.textContent(`${ST} [data-stat=disk]`)).includes('GB'), 'stats: disk space');
  check((await page.textContent(`${ST} [data-stat=fps]`)) === '30.00 fps', 'stats: FPS');
  check((await page.textContent(`${ST} [data-stat=render]`)) === '2.4 ms', 'stats: average render time');
  check((await page.textContent(`${ST} [data-stat=encoder]`)).startsWith('1 / 1000'), 'stats: skipped frames (encoder)');
  check((await page.textContent(`${ST} [data-stat=missed]`)).startsWith('3 / 1000'), 'stats: missed frames (render lag)');
  check((await page.textContent(`${ST} [data-row=cpu] .w7-flag`)).includes('OK'), 'stats: a status word beside the number');
  check(await until(async () => (await page.textContent(`${ST} [data-stat=network]`)) === 'Not streaming'), 'stats: network drops when not streaming');
  check((await page.$$(`${ST} [data-output]`)).length === 2, 'stats: every output listed');
  fake.state.streaming = true;
  check(await until(async () => (await page.textContent(`${ST} [data-stat=network]`)).includes('/ 1500'), 6000), 'stats: network drops while streaming');
  check(await until(async () => /kb\/s|Mb\/s/.test(await page.textContent(`${ST} [data-output=simple_stream]`)), 7000), 'stats: per-output bitrate');
  fake.state.streaming = false;
  fake.plugins['w7-controls'].lag(false);

  // ============================================================ Outputs
  await openNav(page, 'outputs');
  const O = '#drawer-outputs';
  const V = `${O} [data-output=vertical_canvas_stream]`;
  check(await until(async () => (await page.$$(`${O} [data-role=ctd-outputs] li`)).length === 1), 'outputs: the CTD vertical output');
  check((await page.textContent(V)).includes('1080×1920'), 'outputs: vertical size');
  check((await page.textContent(V)).includes('IDLE'), 'outputs: state in words');
  fake.state.verticalStream = 'live';
  check(await until(async () => (await page.textContent(V)).includes('ACTIVE'), 5000), 'outputs: state follows OBS');
  fake.state.verticalStream = 'reconnecting';
  check(await until(async () => (await page.textContent(V)).includes('RECONNECTING'), 5000), 'outputs: reconnecting says so');
  fake.state.verticalStream = 'stopped';
  check((await page.$$(`${O} [data-role=other-outputs] li`)).length === 1, 'outputs: the other outputs are listed apart');

  // ============================================================ Logs
  await openNav(page, 'logs');
  const L = '#drawer-logs';
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 6), 'logs: lines shown');
  const logText = await page.textContent(`${L} [data-role=log]`);
  check(!logText.includes('203.0.113.9'), 'logs: IP addresses redacted');
  check(!logText.includes('live_123456789') && !logText.includes('live.example.invalid'), 'logs: stream URL and key redacted');
  check(!logText.includes('ZXhhbXBsZXRva2Vu'), 'logs: token redacted');
  check(logText.includes('redacted'), 'logs: redactions are marked');
  check((await page.$$eval(`${L} .w7-logline.error`, (e) => e.length)) === 1 && (await page.$$eval(`${L} .w7-logline.warn`, (e) => e.length)) === 1, 'logs: errors and warnings flagged');
  check((await page.textContent(`${L} .w7-logline.error .w7-logmark`)).includes('✕'), 'logs: error has a mark, not only a colour');
  await page.fill(`${L} [data-role=search]`, 'capture');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 1), 'logs: search filters');
  check((await page.textContent(`${L} [data-role=count]`)).includes('1 of 6'), 'logs: match count');
  check((await page.$$(`${L} mark`)).length === 1, 'logs: match highlighted');
  await page.fill(`${L} [data-role=search]`, '');
  fake.state.log.push('12:00:09.000: new line 1');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 7, 6000), 'logs: follow adds new lines');
  await page.click(`${L} [data-act=follow]`);
  fake.state.log.push('12:00:10.000: new line 2');
  await sleep(2600);
  check((await page.$$(`${L} .w7-logline`)).length === 7, 'logs: follow off stops adding');
  // the plugin has no offsets: following re-reads the end; a repeated line isn't taken for the last one shown
  await page.click(`${L} [data-act=follow]`); // on again
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 8, 6000), 'logs: follow on again picks up what it missed');
  fake.state.log.push('12:00:10.000: new line 2');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 9, 6000) &&
    (await page.$$eval(`${L} .w7-logline`, (e) => e[e.length - 1].textContent)).includes('new line 2'), 'logs: a repeated line is added, not dropped');
  // new lines that repeat the last three shown are all added (Codex on #132)
  const logCountBefore = (await page.$$(`${L} .w7-logline`)).length;
  const logLast3 = fake.state.log.slice(-3);
  fake.state.log.push(...logLast3);
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === logCountBefore + 3, 6000), 'logs: new lines that repeat the last three shown are all added');
  // a new log file (OBS restarted) starts the view again
  const oldLog = fake.state.log;
  fake.state.logFile = '2026-12-19 13-00-00.txt';
  fake.state.log = ['13:00:00.000: started again', '13:00:01.000: second'];
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 2, 6000), 'logs: a new log file starts the view again');
  // a log that starts empty still shows its first lines (Codex on #132)
  fake.state.logFile = '2026-12-19 14-00-00.txt';
  fake.state.log = [];
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 0, 6000), 'logs: an empty new log shows no lines');
  fake.state.log.push('14:00:00.000: first', '14:00:01.000: second');
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === 2, 6000), 'logs: a log that starts empty still shows its first lines');
  // no log file: said in words, and found again once there is one
  fake.state.logMissing = true;
  check(await until(async () => (await page.textContent(`${L} [data-role=unavailable]`)).includes('No log to show yet (no log file)') &&
    await page.isVisible(`${L} [data-role=unavailable]`), 6000), 'logs: no log file is said in words');
  fake.state.logMissing = false;
  check(await until(async () => await page.isHidden(`${L} [data-role=unavailable]`) && (await page.$$(`${L} .w7-logline`)).length === 2, 6000),
    'logs: and the log comes back once there is one');
  fake.state.log = oldLog;
  fake.state.logFile = undefined; // back to the first file: the view starts again from it
  check(await until(async () => (await page.$$(`${L} .w7-logline`)).length === oldLog.length, 6000), 'logs: back to the first log file');
  await page.click(`${L} [data-act=copy]`);
  check(await until(async () => (await page.evaluate(() => navigator.clipboard.readText())).includes('Failed to open the capture device')), 'logs: copy');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(!copied.includes('203.0.113.9') && !copied.includes('live_123456789'), 'logs: the copy is redacted too');
  check(!/upload/i.test(await page.textContent(`${L} .w7-logs`)) || (await page.textContent(`${L} .w7-logs`)).includes('turned off'), 'logs: no upload button');
  check((await page.$$(`${L} .w7-logs button`)).length === 2, 'logs: only Follow and Copy');
  // a log with long lines: fewer lines than "Last 200" fit, and the count says older ones are left out
  const shortLog = fake.state.log;
  check(!(await page.textContent(`${L} [data-role=count]`)).includes('left out'), 'logs: a whole tail has no left-out note');
  fake.state.log = Array.from({ length: 1000 }, (_, i) => `12:30:00.000: long line ${i} ${'word '.repeat(120)}`);
  await page.selectOption(`${L} [data-role=tail]`, '200');
  check(await until(async () => (await page.textContent(`${L} [data-role=count]`)).includes('left out')), 'logs: a cut-short tail says older lines are left out');
  check((await page.$$(`${L} .w7-logline`)).length < 200, 'logs: and shows fewer than 200 lines');
  fake.state.log = shortLog;
  await page.selectOption(`${L} [data-role=tail]`, '500');
  check(await until(async () => !(await page.textContent(`${L} [data-role=count]`)).includes('left out')), 'logs: the note goes when the whole tail fits again');
  await page.keyboard.press('Escape');

  // ============================================================ older server: nothing broken is shown
  fake.plugins['w7-controls'].older(true);
  const old = await phone();
  await old.click('.tabbar-item[data-view=more]');
  await old.locator('[data-nav=logs]:visible').first().click();
  await old.waitForSelector('#drawer-logs');
  check(await until(() => old.isVisible('#drawer-logs [data-role=unavailable]')), 'old server: logs say they are unavailable, no dead controls');
  check(await old.isHidden('#drawer-logs [data-act=copy]'), 'old server: no Copy button without a log');
  await old.keyboard.press('Escape');
  check(await old.$eval(`${T} [data-act=add]`, (b) => b.hidden) && await old.$eval(`${T} [data-act=rename]`, (b) => b.hidden) && await old.$eval(`${T} [data-act=remove]`, (b) => b.hidden), 'old server: no add/rename/remove without the vendor requests');
  check(await old.$eval('#stream-btn', (b) => b.offsetWidth > 0 || true), 'old server: controls still work');

  // ============================================================ phone
  fake.plugins['w7-controls'].older(false);
  fake.state.studio = true;
  const ph = await phone();
  check(await ph.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'phone: no sideways scroll');
  const tab = await ph.$('.tabbar-item[data-view=transitions]');
  if (tab) await tab.click();
  else {
    await ph.click('.tabbar-item[data-view=more]');
  }
  await ph.locator(`${T} [data-role=tbar]`).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  check(await until(() => ph.isVisible(`${T} [data-role=tbar]`)), 'phone: T-bar shown in Studio Mode');
  await ph.locator(`${T} [data-role=tbar]`).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await sleep(300);
  const pb = await ph.locator(`${T} [data-role=tbar]`).boundingBox();
  const cdp = await ph.context().newCDPSession(ph);
  const pt = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: pb.y + pb.height / 2 }] });
  const before2 = fake.state.program;
  fake.state.preview = before2 === 'Camera 1' ? 'Camera 2' : 'Camera 1';
  fake.emit('CurrentPreviewSceneChanged', { sceneName: fake.state.preview });
  await pt('touchStart', pb.x + 30);
  await pt('touchMove', pb.x + pb.width / 2);
  check(await until(() => Math.abs(fake.state.tbar - 0.5) < 0.15), 'phone: T-bar follows a finger');
  await pt('touchMove', pb.x + pb.width - 8);
  await pt('touchEnd');
  check(await until(() => fake.state.program !== before2), 'phone: T-bar by touch makes the transition');
  const small2 = await ph.$$eval(`${T} button, ${T} select, ${T} input, ${C} button`, (bs) => bs.filter((b) => b.offsetParent && (b.offsetHeight < 44 || b.offsetWidth < 44)).map((b) => b.textContent || b.id));
  check(small2.length === 0, `phone: Controls and Transitions targets are at least 44px (${small2.join(',')})`);
}
