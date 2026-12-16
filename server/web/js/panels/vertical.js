// Vertical: the CTD vertical canvas's program, picture only. No switching from here (Juan, 2026-12-16):
// vertical scenes follow the landscape program.

export const panel = {
  id: 'vertical',
  title: 'Vertical',
  icon: 'vertical',
  area: 'nav',
  order: 80,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const name = h('span', { id: 'vertical-name', class: 'monitor-scene' });
    const img = h('img', { id: 'vertical-img', alt: t('Vertical program') });
    const monitor = h('figure', { class: 'monitor monitor-vertical', id: 'vertical-monitor', hidden: true },
      h('figcaption', {}, ui.statusPill('program', t('VERTICAL')), name), h('div', { class: 'screen screen-vertical' }, img));
    const none = ui.empty({ icon: 'vertical', title: t('No vertical canvas'), text: t('This CTD OBS has no CTD vertical canvas.') });
    none.hidden = true;
    el.append(monitor, none, h('p', { class: 'dim note' }, t('Vertical scenes follow the landscape program; switch scenes there.')));
    let vertical = null;

    const render = () => {
      monitor.hidden = !vertical;
      none.hidden = !!vertical;
      name.textContent = vertical ? vertical.scene : '';
    };
    async function load() {
      let r;
      try {
        r = await obs.vendor('GetProgramScenes');
      } catch {
        r = null; // no CTD plugin
      }
      const v = r && (r.scenes || []).find((c) => c.canvas === 'vertical');
      vertical = v ? { scene: v.scene, sceneUuid: v.sceneUuid } : null;
      render();
    }
    let busy = false;
    async function picture() {
      if (!vertical || !vertical.sceneUuid || busy) return;
      busy = true;
      try {
        const r = await obs.call('GetSourceScreenshot', { sourceUuid: vertical.sceneUuid, imageFormat: 'jpg', imageCompressionQuality: 70, imageHeight: 480 });
        if (r.imageData) img.src = r.imageData;
      } catch {
        // the next round asks again
      } finally {
        busy = false;
      }
    }
    obs.on('ctd:ProgramSceneChanged', (d) => {
      if (d.canvas !== 'vertical') return;
      vertical = { scene: d.scene, sceneUuid: d.sceneUuid };
      render();
    });
    obs.onConnect(load);
    obs.every(5000, load);
    obs.every(300, picture);
  },
};
