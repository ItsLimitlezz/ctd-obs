// Lane W10: the Camera failover panel (js/panels/failover.js) against test/fake/w10-failover.mjs.
export default async function ({ page, phone, fake, check, until, sleep, openNav }) {
  const f = () => fake.state.failover;
  const last = () => fake.state.failoverSets.at(-1);
  const F = '#failover';
  const pill = (p, name) => p.textContent(`${F} [data-camera="${name}"] .pill`);
  const opts = (p, sel) => p.$$eval(`${sel} option`, (o) => o.map((x) => ({ value: x.value, text: x.textContent, off: x.disabled })));

  // the backups the page shows: it draws them a moment after the engine has them, and an edit goes by what is shown
  const shows = (names) => until(async () => (await page.$$eval(`${F} [data-backup]`, (els) => els.map((e) => e.dataset.backup).join())) === names);

  await openNav(page, 'failover');
  check(await until(async () => (await page.$$(`${F} [data-camera]`)).length === 2), 'failover: the cameras are listed');
  check(!(await page.isChecked('#fo-main-on')), 'failover: off until it is turned on');
  check((await pill(page, 'CTD cam A')) === 'Receiving' && (await pill(page, 'CTD cam B')) === 'Ready', 'failover: each camera says how it is');
  check((await page.$(`${F} [role=tab]`)) === null, 'failover: nothing about a vertical canvas that is off');

  await page.check('#fo-main-on');
  check(await until(() => f().enabled === true) && await until(() => page.isVisible(`${F} [data-role=no-backup]`)), 'failover: on without a backup says to choose one');

  const a = '#fo-main-target-0';
  const list = await opts(page, a);
  check(list.find((o) => o.value === 'Cam A').off && !list.find((o) => o.value === 'Cam B').off, "failover: a camera's own scene can't be its backup");
  check(list.find((o) => o.value === 'Cam B').text === 'Cam B (CTD cam B)' && list.find((o) => o.value === 'BRB').text === 'BRB', 'failover: a scene says which cameras it shows');
  await page.selectOption(a, 'Cam B');
  check(await until(() => f().cameras[0].target === 'Cam B') && JSON.stringify(last()) === JSON.stringify({ cameras: [{ source: 'CTD cam A', target: 'Cam B' }] }),
    'failover: choosing a backup camera saves only that');
  check(await until(async () => (await page.$(`${F} [data-role=no-backup]`)) === null), 'failover: and the reminder goes');

  await page.selectOption('#fo-main-add', 'BRB');
  check(await until(() => f().scenes.length === 1), 'failover: add a backup for every camera');
  await page.selectOption('#fo-main-add', 'Cam B');
  check(await until(() => f().scenes.map((s) => s.name).join() === 'BRB,Cam B'), 'failover: add another');
  await shows('BRB,Cam B');
  await page.click('#fo-main-up-1');
  check(await until(() => f().scenes.map((s) => s.name).join() === 'Cam B,BRB'), 'failover: move it up');
  await shows('Cam B,BRB');
  await page.click('#fo-main-remove-0');
  check(await until(() => f().scenes.map((s) => s.name).join() === 'BRB'), 'failover: remove it');
  // two edits before the first one is answered
  await shows('BRB');
  const sent = fake.state.failoverSets.length;
  await page.$eval('#fo-main-add', (e) => { for (const v of ['Cam A', 'Cam B']) { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); } });
  check(await until(() => fake.state.failoverSets.length === sent + 2) && f().scenes.map((s) => s.name).join() === 'BRB,Cam A,Cam B', 'failover: two quick additions are both kept');
  await shows('BRB,Cam A,Cam B');
  await page.evaluate(() => { document.getElementById('fo-main-remove-1').click(); document.getElementById('fo-main-remove-2').click(); });
  check(await until(() => fake.state.failoverSets.length === sent + 4) && f().scenes.map((s) => s.name).join() === 'BRB', 'failover: two quick removals too');

  // a camera fails while a list is in use: its state changes, the list stays as it is
  await shows('BRB');
  await page.focus(a);
  await page.$eval(a, (e) => { e.dataset.same = '1'; });
  fake.plugins['w10-failover'].failed('CTD cam A', 'Cam B', 'Switched to Cam B: CTD cam A lost its signal');
  check(await until(async () => (await pill(page, 'CTD cam A')) === 'No signal'), 'failover: a failed camera says so');
  check((await page.textContent(`${F} [data-role=last]`)).includes('Switched to Cam B'), 'failover: the last switch is said');
  check(await page.$eval(a, (e) => e.dataset.same === '1' && document.activeElement === e), 'failover: without redrawing what someone is using');

  // more settings
  await page.click('#fo-more');
  await page.fill('#fo-delay', '5');
  await page.press('#fo-delay', 'Enter');
  check(await until(() => f().delayMs === 5000), 'failover: the wait');
  await page.fill('#fo-delay', '900');
  await page.press('#fo-delay', 'Enter');
  check(await until(() => f().delayMs === 60000), 'failover: the wait has a limit');
  await page.check('#fo-return');
  check(await until(() => f().returnWhenBack) && await until(() => page.isVisible('#fo-return-after')), 'failover: go back when it works again');
  await page.check('#fo-frozen-1');
  check(await until(() => f().cameras[1].frozen === true), 'failover: a frozen picture counts');

  // what a camera shows when it fails: card A shows nothing now, card B can be saved
  await page.click('#fo-pictures-0');
  await page.click('#fo-picture-save-0');
  check(await until(async () => (await page.textContent('#toast')).includes('no picture right now')), 'failover: a refusal is said');
  await page.click('#fo-pictures-1');
  const B = `${F} [data-camera="CTD cam B"]`;
  const thumbs = () => page.$$eval(`${B} [data-picture]`, (els) => els.length);
  const dot = (n) => page.$$eval(`${B} canvas`, (els, i) => [...els[i].getContext('2d').getImageData(48, 18, 1, 1).data].join(), n);
  f().cameras[1].health = 'live';
  await page.click('#fo-picture-save-1');
  check(await until(async () => (await thumbs()) === 1), 'failover: what it shows now is saved');
  check(await until(async () => (await dot(0)) === '16,32,160,255'), 'failover: and shown as it was saved');
  check((await page.textContent(`${B} [data-picture]`)).includes('One plain colour'), 'failover: a plain one says what that means');
  check((await page.textContent('#fo-pictures-1')).includes('(1)') && await page.isVisible('#fo-picture-save-1'), 'failover: the list stays open after saving');
  // a file: red on the left, green on the right
  const file = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
    const g = c.getContext('2d');
    g.fillStyle = '#c81414'; g.fillRect(0, 0, 960, 1080);
    g.fillStyle = '#14c814'; g.fillRect(960, 0, 960, 1080);
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.setInputFiles('#fo-picture-file-1', { name: 'slate.png', mimeType: 'image/png', buffer: Buffer.from(file, 'base64') });
  check(await until(async () => (await thumbs()) === 2) && await until(async () => (await dot(1)) === '20,200,20,255'), 'failover: a picture file works too');
  const rgb = Buffer.from(fake.state.failoverPictures[f().cameras[1].pictures[1].id], 'base64');
  check(rgb.length === 6912 && rgb[0] === 200 && rgb[1] === 20 && rgb[63 * 3 + 1] === 200, 'failover: sent as 64 x 36 dots, row by row');
  await page.setInputFiles('#fo-picture-file-1', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') });
  check(await until(async () => (await page.textContent('#toast')).includes("isn't a picture")) && (await thumbs()) === 2, 'failover: any other file is refused');
  for (let n = 3; n <= 4; n++) {
    await page.click('#fo-picture-save-1');
    await until(async () => (await thumbs()) === n);
  }
  check(await page.isDisabled('#fo-picture-save-1') && await page.isDisabled('#fo-picture-choose-1'), 'failover: four at most');
  await page.click('#fo-picture-remove-1-0');
  check(await until(async () => (await thumbs()) === 3) && await until(async () => (await dot(0)) === '20,200,20,255') && !(await page.isDisabled('#fo-picture-save-1')), 'failover: one can be removed');
  check((await page.$(`${B} [data-role=pictures-off]`)) === null, 'failover: nothing to say about pictures while it is on');
  await page.uncheck('#fo-main-on');
  check(await until(async () => (await page.$(`${B} [data-role=pictures-off]`)) !== null), 'failover: saved pictures do nothing while it is off, and it says so');
  await page.check('#fo-main-on');
  check(await until(async () => (await page.$(`${B} [data-role=pictures-off]`)) === null), 'failover: until it is on again');
  await page.uncheck('#fo-watch-1');
  check(await until(() => f().cameras[1].watch === false) && await until(() => page.isDisabled('#fo-main-target-1')), 'failover: a camera that is not watched');

  // the vertical canvas is switched on
  f().vertical.state = 'ready';
  check(await until(async () => (await page.$$(`${F} [role=tab]`)).length === 2), 'failover: a vertical canvas gets its own tab');
  await page.click('#tab-fo-vertical');
  await page.check('#fo-vertical-on');
  check(await until(() => f().vertical.enabled === true) && f().enabled === true, 'failover: its own switch');
  await page.selectOption('#fo-vertical-target-0', 'Tall BRB');
  check(await until(() => f().cameras[0].verticalTarget === 'Tall BRB') && f().cameras[0].target === 'Cam B', 'failover: its own backup');
  check(await until(() => page.isVisible('#fo-vertical-on')), 'failover: saving stays on its tab');

  // a phone
  const p = await phone();
  const openOnPhone = async () => {
    await p.click('#tabbar [data-view="more"]');
    await p.click('#more-nav [data-nav="failover"]');
  };
  await openOnPhone();
  check(await until(async () => (await p.$$(`${F} [data-camera]`)).length === 2), 'failover: on a phone');
  await p.click('#fo-pictures-0');
  fake.state.failover.cameras[1].watch = true;
  await until(() => p.isVisible('#fo-pictures-1'));
  await p.click('#fo-pictures-1');
  await sleep(300);
  const tops = await p.$$eval(`${F} [data-camera="CTD cam B"] [data-picture]`, (els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  check(tops.length === 3 && tops[0] === tops[1] && tops[2] > tops[1], 'failover: two pictures side by side on a phone');
  check(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'failover: a phone never scrolls sideways');

  // an engine without it
  fake.state.failover = null;
  await p.reload();
  await until(() => p.isVisible('#app'));
  await openOnPhone();
  check(await until(async () => (await p.textContent(F)).includes("can't switch cameras by itself yet")), 'failover: an engine without it says so');
}
