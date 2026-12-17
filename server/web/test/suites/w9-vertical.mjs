// Lane W9's suite: the vertical canvas's on/off switch in the Vertical drawer (Relay Pro Max). Fake: test/fake/w9-vertical.mjs.
//   off → "Vertical is off" in place of the picture, the vertical stream state hidden, Outputs to Relay says so
//   on with software rendering → a calm confirm with Lucia's exact words; on with a GPU or on a desktop → no confirm
//   off while on air → "Switch off" / "Keep it on" (the default); off when not on air → no confirm
//   an older canvas (no get_enabled) → no switch

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = (name) => join(dirname(fileURLToPath(import.meta.url)), '..', name);
const WARNING = 'Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.';
const ON_AIR = 'The vertical is on air. Switching it off stops it now; inside Relay Pro, Relay makes the vertical from the landscape again within a few seconds.';

export default async function ({ page, phone, fake, check, until, sleep, openNav }) {
  const vf = fake.plugins['w9-vertical'];
  const sets = () => fake.calls.filter((c) => c.requestType === 'CallVendorRequest' && c.requestData.vendorName === 'aitum-vertical-canvas'
    && c.requestData.requestType === 'set_enabled');
  const lastSet = () => sets().slice(-1)[0]?.requestData.requestData;
  const modal = () => page.$('.modal.confirm');
  const click = () => page.click('#vertical-switch .toggle');
  vf.setCanvas({ switchable: true, enabled: true });
  vf.setRenderer(null);

  await openNav(page, 'vertical');
  check(await until(() => page.isVisible('#vertical-switch')), 'vertical switch: shown in the Vertical drawer');
  check(await page.isChecked('#vertical-enabled'), 'vertical switch: on');
  check(await page.isHidden('#vertical-off'), 'vertical switch: no "off" text while on');
  check(await page.getAttribute('#vertical-enabled', 'role') === 'switch', 'vertical switch: a real switch (role="switch")');
  const box = await page.locator('#vertical-switch .toggle').boundingBox();
  check(box.height >= 44, `vertical switch: a 44 px target (${Math.round(box.height)})`);

  // switched off elsewhere (Relay, another tab): the event updates the drawer
  vf.flip(false);
  check(await until(() => page.isVisible('#vertical-off')), 'off: the picture says "Vertical is off"');
  check((await page.textContent('#vertical-off')).trim() === 'Vertical is off', 'off: plain text, exactly "Vertical is off"');
  check(await page.isHidden('#vertical-img') && await page.isHidden('#vertical-waiting'), 'off: no picture and no "No picture yet"');
  check(!(await page.isChecked('#vertical-enabled')), 'off: the switch shows off');
  check(await page.isHidden('#vertical-outputs'), 'off: the vertical stream state is hidden');
  check((await page.textContent('#vertical-enabled-hint')).includes('Relay makes the vertical from the landscape'), 'off: the hint says Relay makes it from landscape');
  await sleep(400); // the drawer's slide-in
  await page.screenshot({ path: out('out-vertical-off.png') }).catch(() => {});
  const shots = fake.calls.filter((c) => c.requestType === 'GetSourceScreenshot' && c.requestData.sourceUuid === 'vuuid-0').length;
  await sleep(1200);
  check(fake.calls.filter((c) => c.requestType === 'GetSourceScreenshot' && c.requestData.sourceUuid === 'vuuid-0').length === shots,
    'off: no vertical screenshots asked for (saves the server)');

  // on, without a graphics card: ask first, with the exact words; Cancel leaves it off
  vf.setRenderer('software');
  let n = sets().length;
  await click();
  check(await until(async () => !!(await modal())), 'software: switching on asks first');
  check((await page.textContent('.modal.confirm .modal-body')).trim() === WARNING, 'software: the confirm says exactly the CTO\'s words');
  await page.screenshot({ path: out('out-vertical-confirm.png') }).catch(() => {});
  check(!(await page.$('.modal.confirm.confirm-danger')), 'software: a calm confirm, not a red one');
  await page.click('.modal.confirm [data-cancel]');
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  check(sets().length === n && !(await page.isChecked('#vertical-enabled')) && fake.state.verticalEnabled === false,
    'software: Cancel leaves it off');
  await click();
  await until(async () => !!(await modal()));
  await page.click('.modal.confirm [data-confirm]');
  check(await until(() => fake.state.verticalEnabled === true), 'software: confirmed, it switches on');
  check(lastSet() && lastSet().enabled === true, 'software: set_enabled {enabled: true}');
  check(await until(() => page.isHidden('#vertical-off')) && await page.isChecked('#vertical-enabled'), 'on: the "off" text goes, the switch shows on');

  // on air: switching off asks first, with any renderer; "Keep it on" is the default
  fake.state.supervisedOutputs = { landscape: { state: 'live' }, vertical: { state: 'live' } };
  n = sets().length;
  await click();
  check(await until(async () => !!(await modal())), 'on air: switching off asks first');
  check((await page.textContent('.modal.confirm .modal-body')).trim() === ON_AIR, 'on air: the confirm says exactly Lucia\'s words');
  check((await page.textContent('.modal.confirm [data-confirm]')).trim() === 'Switch off' && (await page.textContent('.modal.confirm [data-cancel]')).trim() === 'Keep it on',
    'on air: the buttons are "Switch off" and "Keep it on"');
  check(await page.evaluate(() => document.activeElement && document.activeElement.hasAttribute('data-cancel')), 'on air: "Keep it on" has the focus (the default)');
  await page.screenshot({ path: out('out-vertical-onair.png') }).catch(() => {});
  await page.keyboard.press('Enter'); // Enter takes the default: keep it on
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  check(sets().length === n && fake.state.verticalEnabled === true && await page.isChecked('#vertical-enabled'), 'on air: "Keep it on" (Enter) leaves it on');
  await click();
  await until(async () => !!(await modal()));
  await page.click('.modal.confirm [data-confirm]');
  check(await until(() => fake.state.verticalEnabled === false), 'on air: "Switch off" switches it off');
  fake.state.supervisedOutputs = null;
  // on a desktop (no renderer, no supervised state): GetProgramScenes says the vertical is streaming
  vf.setRenderer(null);
  await click();
  await until(() => fake.state.verticalEnabled === true);
  const stream0 = fake.state.verticalStream;
  fake.state.verticalStream = 'live';
  await click();
  check(await until(async () => !!(await modal())), 'on air (desktop): asks first too');
  await page.click('.modal.confirm [data-cancel]');
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  check(fake.state.verticalEnabled === true, 'on air (desktop): Keep it on');
  fake.state.verticalStream = stream0;
  // the canvas's own status says it is streaming
  fake.state.verticalCanvasStreaming = true;
  await click();
  check(await until(async () => !!(await modal())), 'on air (canvas status): asks first too');
  await page.click('.modal.confirm [data-cancel]');
  await page.waitForSelector('.modal.confirm', { state: 'detached', timeout: 3000 });
  fake.state.verticalCanvasStreaming = false;
  check(fake.state.verticalEnabled === true && await page.isChecked('#vertical-enabled'), 'on air (canvas status): still on after Keep it on');

  // not on air: off never asks
  n = sets().length;
  await click();
  check(await until(() => fake.state.verticalEnabled === false), 'switching off: straight away');
  await sleep(300);
  check(!(await modal()) && sets().length === n + 1 && lastSet().enabled === false, 'switching off: no confirm, set_enabled {enabled: false}');

  // with a GPU, and on a desktop (no renderer): no confirm
  vf.setRenderer('gpu');
  await click();
  check(await until(() => fake.state.verticalEnabled === true), 'GPU: switches on');
  check(!(await modal()), 'GPU: no confirm');
  await click();
  await until(() => fake.state.verticalEnabled === false);
  vf.setRenderer(null);
  await click();
  check(await until(() => fake.state.verticalEnabled === true) && !(await modal()), 'desktop (no renderer): switches on without asking');

  // switching off is slow on the real canvas (its outputs stop first): busy until it answers, and no double clicks
  vf.slowOff(1500);
  n = sets().length;
  await click();
  check(await until(async () => (await page.getAttribute('#vertical-switch', 'aria-busy')) === 'true', 1000), 'busy: the switch says it is busy while switching off');
  check(await page.isDisabled('#vertical-enabled'), 'busy: the switch is disabled');
  check((await page.textContent('#vertical-enabled-hint')).includes('Switching off'), 'busy: "Switching off…" with a spinner');
  check(!!(await page.$('#vertical-switch .ctd-spinner')), 'busy: a spinner is shown');
  await page.click('#vertical-switch .toggle', { force: true }).catch(() => {});
  await sleep(200);
  check(sets().length === n + 1, `busy: a second click doesn't ask again (${sets().length - n} set_enabled)`);
  check(await until(async () => (await page.getAttribute('#vertical-switch', 'aria-busy')) === 'false', 4000), 'busy: ends when the canvas answers');
  check(fake.state.verticalEnabled === false && await page.isEnabled('#vertical-enabled') && await page.isVisible('#vertical-off'),
    'busy: then off, and the switch works again');
  vf.slowOff(0);

  // the canvas refuses: say so, and show what it really is
  vf.refuseNext('the encoder is busy');
  await click();
  check(await until(async () => ((await page.textContent('#toast')) || '').includes('the encoder is busy')), 'refused: the error is shown');
  check(await until(async () => !(await page.isChecked('#vertical-enabled'))) && fake.state.verticalEnabled === false,
    'refused: the switch stays as the canvas really is');

  // an older canvas without get_enabled: no switch, the drawer as before
  vf.setCanvas({ switchable: false, enabled: true });
  await openNav(page, 'vertical');
  check(await until(() => page.isVisible('#vertical-monitor')), 'older canvas: the vertical picture as before');
  await sleep(500);
  check(await page.isHidden('#vertical-switch'), 'older canvas: no switch');
  check(await page.isHidden('#vertical-off'), 'older canvas: never "off"');

  // phone: the switch fits and is a 44 px target
  vf.setCanvas({ switchable: true, enabled: false });
  const p = await phone();
  // on a phone the drawers are under More in the tab bar
  await p.click('#tabbar [data-view="more"]');
  await p.click('#more-nav [data-nav="vertical"]');
  await p.waitForSelector('#drawer-vertical', { timeout: 3000 });
  check(await until(() => p.isVisible('#vertical-switch')), 'phone: the switch is there');
  const pb = await p.locator('#vertical-switch .toggle').boundingBox();
  check(pb.height >= 44, `phone: the switch is a 44 px target (${Math.round(pb.height)})`);
  check(await until(() => p.isVisible('#vertical-off')), 'phone: "Vertical is off"');
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `phone: no sideways scrolling (${overflow}px)`);

  // leave the fake as the other suites expect it
  vf.setCanvas({ switchable: true, enabled: true });
  vf.setRenderer(null);
  fake.state.supervisedOutputs = null;
}
