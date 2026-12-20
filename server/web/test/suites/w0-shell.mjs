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
  // a plugin's capabilities show up in the CTD plugin's GetCapabilities answer
  fake.state.capabilities.requests.push('W0ProbeRequest');
  fake.state.capabilities.hooks.w0Probe = () => true;
  const caps = await page.evaluate(async () => {
    const { ObsWs } = await import('./js/core/obsws.js');
    const ws = new ObsWs(location.href.replace(/^http/, 'ws').replace(/\/?$/, '/ws'));
    await ws.connect(sessionStorage.getItem('ctd-obs-web.password'));
    const r = await ws.vendor('GetCapabilities');
    ws.close();
    return r;
  });
  check((caps.requests || []).some((x) => x.name === 'W0ProbeRequest') && caps.hooks && caps.hooks.w0Probe === true,
    'W0: plugins add requests and hooks to GetCapabilities');
  fake.state.capabilities.requests.pop();
  delete fake.state.capabilities.hooks.w0Probe;
}
