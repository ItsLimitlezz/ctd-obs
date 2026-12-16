// Lane W3: the Audio Mixer and Advanced Audio Properties inside the real page (the deep checks are in ../audio.mjs).
export default async function ({ page, phone, fake, check, until, sleep }) {
  const strip = (n) => `#mixer .strip[data-input="${n}"]`;
  check(await until(async () => (await page.$$('#mixer .strip')).length === 2), 'W3: the mixer lists the inputs with audio');
  check(await page.isVisible(`${strip('Mic')} input.mx-fader[type=range]`), 'W3: each strip has a fader');

  // the gear menu opens Advanced Audio Properties (a nav panel in a drawer)
  await page.click(`${strip('Mic')} .mx-gear`);
  const items = await page.$$eval('.menu-item', (els) => els.map((e) => e.textContent.trim()));
  check(items.includes('Rename') && items.includes('Hide') && items.includes('Advanced Audio Properties'), `W3: gear menu (${items.join(' | ')})`);
  await page.click('.menu-item:has-text("Advanced Audio Properties")');
  check(await until(() => page.isVisible('#drawer-advanced-audio .aa-table')), 'W3: Advanced Audio Properties opens from the gear menu');
  check(await until(async () => (await page.$$('#drawer-advanced-audio tbody tr')).length === 2), 'W3: a row per audio input');
  await page.fill('#drawer-advanced-audio tr[data-input="Mic"] input[aria-label^="Sync offset"]', '120');
  await page.keyboard.press('Enter');
  check(await until(() => fake.state.inputs[0].syncOffset === 120), 'W3: sync offset reaches OBS');
  check((await page.textContent('#drawer-advanced-audio .aa-note')).includes('No speakers on a server'), 'W3: monitoring note');
  await page.keyboard.press('Escape');

  // the same drawer from the side rail
  await page.click('#rail [data-nav="advanced-audio"]');
  check(await until(() => page.isVisible('#drawer-advanced-audio .aa-table')), 'W3: Advanced Audio Properties is in the side rail');
  await page.keyboard.press('Escape');

  // phone: the mixer tab, one strip per source at full width
  const p = await phone();
  await p.click('#tabbar [data-view="mixer"]');
  check(await until(() => p.isVisible('#mixer .strip')), 'W3: phone mixer');
  const w = await p.$eval('#mixer .strip', (e) => Math.round(e.getBoundingClientRect().width));
  check(w > 300, `W3: phone strips are nearly full width (${w}px)`);
  check(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'W3: phone mixer does not scroll sideways');
}
