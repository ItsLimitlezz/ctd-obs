// W0: the registries and plugins that keep lanes out of each other's files.
export default async function ({ page, fake, check, until }) {
  const lanes = await page.evaluate(async () => {
    const { panels } = await import('./js/panels/index.js');
    return panels.map((p) => p.id);
  });
  check(new Set(lanes).size === lanes.length, `W0: panel ids are unique across lanes (${lanes.length})`);
  check(['program', 'scenes', 'sources', 'mixer', 'relay'].every((id) => lanes.includes(id)), 'W0: lane registries load');
  const sheets = await page.$$eval('link[rel=stylesheet][href^="css/lanes/"]', (l) => l.map((e) => e.sheet !== null));
  check(sheets.length === 11 && sheets.every(Boolean), `W0: lane stylesheets load (${sheets.length})`);
  check(typeof fake.plugins['w0-shell'] === 'object', 'W0: fake plugins load from test/fake/');
  check(await until(() => page.isVisible('#scenes li')), 'W0: suites get a signed-in page');
}
