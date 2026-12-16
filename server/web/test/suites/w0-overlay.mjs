// W0: Escape closes a context menu opened over a dialog first, then the dialog.
export default async function ({ page, check, until }) {
  await page.evaluate(async () => {
    const ui = await import('./js/ui/index.js');
    const row = ui.h('button', { id: 'menu-host', type: 'button' }, 'Row');
    ui.modal({ title: 'Esc test', body: row });
    ui.contextMenu(row, () => [{ label: 'One', onselect() {} }]);
  });
  await page.click('#menu-host', { button: 'right' });
  check(await until(() => page.isVisible('.menu')), 'W0: menu opens over a dialog');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('.menu')) === null) && (await page.isVisible('.modal')),
    'W0: first Escape closes the menu, the dialog stays');
  await page.keyboard.press('Escape');
  check(await until(async () => (await page.$('.modal')) === null), 'W0: second Escape closes the dialog');
}
