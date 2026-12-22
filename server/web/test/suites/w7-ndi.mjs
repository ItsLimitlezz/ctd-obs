// Lane W7: the NDI panel (the CTD NDI module's vendor "ctd-ndi"). The fake's state is fake.state.ndi*;
// fake.state.ndiLast records the last SetNdiMode request (what the panel sent with it).
export default async function ({ page, fake, check, until, sleep, openNav }) {
  const N = '#drawer-ndi';
  const stateText = () => page.textContent(`${N} [data-role=state]`);

  await openNav(page, 'ndi');
  check(await until(async () => (await stateText()).includes('NDI is off.')), 'NDI: the panel opens');

  // choices made while NDI is off are saved, not put back by the next status, and start nothing
  await page.click(`${N} [data-role=program]`);
  check(await until(() => fake.state.ndiProgram === false), 'NDI: unticking Program while off saves it');
  await page.click(`${N} [data-role=vertical]`);
  check(await until(() => fake.state.ndiVertical === true) && fake.state.ndiConfigured === 'off', 'NDI: ticking Vertical while off saves it, and NDI stays off');
  await sleep(2500); // past the next status
  check(!(await page.isChecked(`${N} [data-role=program]`)) && (await page.isChecked(`${N} [data-role=vertical]`)), 'NDI: the choices stay');
  await page.click(`${N} [data-act=mode]`);
  check(await until(() => fake.state.ndiConfigured === 'send') && fake.state.ndiLast.program === false && fake.state.ndiLast.vertical === true,
    'NDI: Turn NDI on sends only what was chosen');
  await page.click(`${N} [data-act=mode]`);
  check(await until(() => fake.state.ndiConfigured === 'off'), 'NDI: off again');
  await page.click(`${N} [data-role=program]`);
  check(await until(() => fake.state.ndiProgram === true), 'NDI: Program again');
  await page.click(`${N} [data-role=vertical]`);
  check(await until(() => fake.state.ndiVertical === false), 'NDI: Vertical off again');

  await page.click(`${N} [data-act=mode]`);
  check(await until(async () => fake.state.ndiConfigured === 'send' &&
    fake.state.ndiLast.program === true && fake.state.ndiLast.vertical === false), 'NDI: Turn NDI on sends mode send with program and vertical');

  check(await until(async () => (await stateText()).includes('2 of 8 senders running, program')), 'NDI: the state line counts the senders');

  await page.click(`${N} [data-role=vertical]`);
  check(await until(() => fake.state.ndiVertical === true), 'NDI: ticking Vertical while on sends it');

  await page.click(`${N} [data-act=pause]`);
  check(await until(async () => fake.state.ndiPaused === true && (await stateText()).includes('paused')), 'NDI: pause stops every sender');

  await page.click(`${N} [data-act=pause]`);
  check(await until(() => fake.state.ndiPaused === false), 'NDI: resume');

  check(await until(async () => (await page.$(`${N} [data-row="Camera/NDI® Output"]`)) !== null &&
    (await page.textContent(`${N} [data-row="Camera/NDI® Output"]`)).includes('Sending')), 'NDI: per-source senders are listed');

  fake.state.ndiFilters = [];
  check(await until(async () => (await page.textContent(`${N} [data-role=filters]`)).includes('No NDI® Output filters')), 'NDI: no filters says how to add one');

  fake.state.ndiLaunchDisabled = true;
  check(await until(() => page.isVisible(`${N} [data-role=launch]`)), 'NDI: launch-disabled is said');
  fake.state.ndiLaunchDisabled = false;

  await page.click(`${N} [data-act=mode]`);
  check(await until(() => fake.state.ndiConfigured === 'off'), 'NDI: Turn NDI off');

  // saved somewhere else (the desktop Settings): the checkboxes follow the status, not the panel's own guess
  fake.state.ndiProgram = false;
  fake.state.ndiVertical = true;
  check(await until(async () => !(await page.isChecked(`${N} [data-role=program]`)) &&
    (await page.isChecked(`${N} [data-role=vertical]`))), 'NDI: the checkboxes show the saved choices');
  fake.state.ndiProgram = true;
  fake.state.ndiVertical = false;

  // CTD OBS is busy for a moment: the panel stays and recovers
  fake.state.ndiBusy = true;
  check(await until(async () => (await stateText()).includes("isn't answering")) && (await page.isHidden(`${N} [data-role=unavailable]`)),
    'NDI: no answer is said, not taken for "no NDI"');
  fake.state.ndiBusy = false;
  check(await until(async () => (await stateText()).includes('NDI is off.')), 'NDI: and the panel recovers');

  fake.state.ndiAvailable = false;
  check(await until(() => page.isVisible(`${N} [data-role=unavailable]`)), 'NDI: a server without NDI says so');
  fake.state.ndiAvailable = true;
  check(await until(() => page.isHidden(`${N} [data-role=unavailable]`), 15000), 'NDI: and it is found once it is there');

  fake.state.ndiFilters = [{ sourceName: 'Camera', filterName: 'NDI® Output', enabled: true, state: 'Sending' }];
}
