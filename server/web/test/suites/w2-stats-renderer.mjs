// Stats: "Software rendering (no GPU)" when the CTD plugin says the server renders in software
// (GetSupervisedState.renderer, ctd-obs-plugin #87; the CTO's decision for no-GPU servers). Nothing for "gpu",
// for an answer without the field, or with no such request (older plugin, desktop CTD OBS).

export default async function ({ page, phone, fake, check, until, openNav }) {
  const health = fake.plugins['supervised-health'];
  const note = '#drawer-stats [data-role="renderer"]';
  const NAME = 'llvmpipe (LLVM 17.0.6, 256 bits)';
  // the Stats drawer mounts afresh when opened, and asks the plugin then
  const reopen = async (p = page) => {
    await openNav(p, 'stats');
    await until(async () => (await p.textContent('#drawer-stats [data-role="updated"]')).startsWith('Updated'), 8000);
  };
  try {
    // software: the words, a warning mark, and the GL renderer's name as tooltip and for screen readers
    health.set({ landscape: 'live' }, { renderer: 'software', rendererName: NAME });
    await reopen();
    check(await until(() => page.isVisible(note)), 'W2 stats: "Software rendering (no GPU)" shown when the plugin says software');
    const shown = await page.$eval(note, (e) => ({
      text: e.textContent, title: e.getAttribute('title'), tip: e.dataset.tip,
      mark: !!e.querySelector('.w7-render-ico'),
      border: getComputedStyle(e).borderTopColor, color: getComputedStyle(e).color,
      warn: getComputedStyle(document.documentElement).getPropertyValue('--warn').trim(),
      rec: getComputedStyle(document.documentElement).getPropertyValue('--rec').trim(),
    }));
    check(shown.text.includes('Software rendering (no GPU)') && shown.text.includes(NAME), 'W2 stats: words plus the renderer\'s name (for screen readers)');
    check(shown.title === NAME && shown.tip === NAME, 'W2 stats: the renderer\'s name is the tooltip');
    check(shown.mark, 'W2 stats: a warning mark as well as words and colour');
    check(shown.text.includes('A 720p camera is the supported setup without a graphics card.'), 'W2 stats: says what is supported without a graphics card');

    // desktop (1280 px): the Outputs table's header cells sit over their columns
    const size = page.viewportSize();
    await page.setViewportSize({ width: 1280, height: 900 });
    fake.state.verticalStream = 'live';
    await until(async () => (await page.$$('#drawer-stats [data-output]')).length === 2, 6000);
    const cols = await page.evaluate(() => {
      const t = document.querySelector('#drawer-stats .w7-outtable');
      const x = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; };
      return { head: [...t.querySelectorAll('thead th')].map(x), rows: [...t.querySelectorAll('tbody [data-output]')].map((tr) => [...tr.children].map(x)),
        aligns: [...t.querySelectorAll('thead th')].map((th) => getComputedStyle(th).textAlign) };
    });
    const lined = cols.head.length === 3 && cols.rows.every((r) => r.length === 3 && r.every(([l, rt], i) => Math.abs(l - cols.head[i][0]) <= 1 && Math.abs(rt - cols.head[i][1]) <= 1));
    check(lined, `W2 stats desktop: Output, Bitrate and Dropped sit over their columns (${JSON.stringify(cols.head)} vs ${JSON.stringify(cols.rows[0])})`);
    check(cols.aligns.join() === 'left,right,right', 'W2 stats desktop: number headers line up with their numbers (right)');
    fake.state.verticalStream = null;
    await page.setViewportSize(size);
    const rgb = (hex) => (hex.startsWith('#') ? `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})` : hex);
    check(shown.border === rgb(shown.warn) && shown.border !== rgb(shown.rec) && shown.color !== rgb(shown.rec),
      'W2 stats: a muted warning (amber), not REC red');

    // gpu: nothing
    health.set({ landscape: 'live' }, { renderer: 'gpu', rendererName: 'NVIDIA GeForce RTX 4070/PCIe/SSE2' });
    await reopen();
    check(await page.isHidden(note), 'W2 stats: nothing shown with a GPU');

    // a plugin that answers without the field: nothing
    health.set({ landscape: 'live' });
    await reopen();
    check(await page.isHidden(note), 'W2 stats: nothing shown when the answer has no renderer');

    // no such request (an older plugin, a desktop CTD OBS): nothing, and Stats still works
    health.set(null);
    await reopen();
    check(await page.isHidden(note), 'W2 stats: nothing shown when the plugin has no GetSupervisedState');

    // the vertical output off (Relay makes the vertical, plugin #88): words instead of bitrate and dropped
    const before = fake.state.verticalStream;
    fake.state.verticalStream = 'live'; // OBS lists vertical_canvas_stream
    health.set({ landscape: 'live', vertical: 'off' }, { verticalCanvas: false });
    await reopen();
    const vrow = '#drawer-stats [data-output="vertical_canvas_stream"]';
    check(await until(async () => (await page.textContent(vrow).catch(() => '')).includes('Off (Relay makes the vertical)'), 6000),
      'W2 stats: the vertical output says "Off (Relay makes the vertical)" when it\'s off');
    check(!/Mb\/s|\d+ \/ \d+/.test(await page.textContent(vrow)), 'W2 stats: …with no bitrate or dropped numbers');
    check(/Mb\/s|…|Inactive/.test(await page.textContent('#drawer-stats [data-output="simple_stream"]')), 'W2 stats: the landscape output keeps its numbers');
    // OBS doesn't list it at all: still said
    fake.state.verticalStream = null;
    check(await until(async () => (await page.textContent('#drawer-stats [data-output="Vertical"]').catch(() => '')).includes('Off (Relay makes the vertical)'), 6000),
      'W2 stats: a vertical row says it\'s off even when OBS lists no vertical output');
    // back on: the numbers again
    fake.state.verticalStream = 'live';
    health.set({ landscape: 'live', vertical: 'live' }, { verticalCanvas: true });
    check(await until(async () => !(await page.textContent(vrow).catch(() => 'Off')).includes('Off'), 6000), 'W2 stats: the vertical row has its numbers again when it\'s on');
    fake.state.verticalStream = before;

    // phone: the note fits
    health.set({ landscape: 'live' }, { renderer: 'software', rendererName: NAME });
    const p = await phone();
    await p.click('#tabbar [data-view="more"]');
    await p.click('#more-nav [data-nav="stats"]');
    check(await until(() => p.isVisible(note), 8000), 'W2 stats phone: the note shows');
    // measured once the drawer has finished sliding in (it enters from the right)
    const measure = () => p.$eval(note, (e) => ({ right: e.getBoundingClientRect().right, sw: document.documentElement.scrollWidth, w: innerWidth,
      // the drawer's own opening animation (not the endless pulse on a LIVE dot elsewhere)
      moving: document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.target
        && a.effect.target.closest && a.effect.target.closest('.drawer, .scrim')
        && !(a.effect.getComputedTiming && a.effect.getComputedTiming().iterations === Infinity)) }));
    let m = await measure();
    await until(async () => {
      m = await measure();
      return !m.moving && m.right <= m.w && m.sw <= m.w;
    }, 4000);
    check(!m.moving && m.right <= m.w && m.sw <= m.w,
      `W2 stats phone: the note fits the screen (note ends ${Math.round(m.right)}, page ${m.sw}, screen ${m.w}px)`);
  } finally {
    health.set(null);
  }
}
