// Vertical (lane W10): the vertical (9:16) canvas's picture, whether its stream is on air, and its encoder settings
// (W6's properties form, once the shell has it). No vertical scene switching: the vertical canvas follows the
// landscape scene (Juan, 2026-12-16), so nothing here can switch it.
// Data: GetProgramScenes (the "vertical" entry: scene, sceneUuid, streaming, outputs); obs-websocket's
// GetSourceScreenshot by sourceUuid (never by name: names are per canvas); events ProgramSceneChanged and
// OutputStateChanged with canvas "vertical".

import { VERTICAL_OUTPUT } from './outputs-relay.js';

const OUTPUT_STATE = {
  live: ['live', 'On air'],
  reconnecting: ['warn', 'Reconnecting'],
  stopped: ['idle', 'Off air'],
};

export const panel = {
  id: 'vertical',
  title: 'Vertical',
  icon: 'vertical',
  area: 'nav',
  order: 80,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const name = h('span', { id: 'vertical-name', class: 'monitor-scene' });
    // no broken-image frame: the picture shows once the first screenshot arrives, "No picture yet" until then
    const img = h('img', { id: 'vertical-img', alt: t('Vertical canvas picture'), hidden: true });
    const waiting = h('p', { class: 'ctd-screen-empty dim', id: 'vertical-waiting' }, t('No picture yet'));
    const monitor = h('figure', { class: 'monitor monitor-vertical', id: 'vertical-monitor', hidden: true },
      h('figcaption', {}, ui.statusPill('program', t('VERTICAL')), name), h('div', { class: 'screen screen-vertical' }, img, waiting));
    const stateBox = h('div', { class: 'row', id: 'vertical-outputs' });
    // encoder settings open the shared properties form (W6); hidden until the shell has one (never a broken control)
    const encoder = typeof ui.openProperties === 'function'
      ? ui.button({ id: 'vertical-encoder', icon: 'settings', label: t('Encoder settings'),
        onclick: () => ui.openProperties({ kind: 'output', outputName, title: t('Vertical encoder settings') }) })
      : null;
    const side = h('div', { class: 'stack ctd-vertical-side', id: 'vertical-side', hidden: true },
      h('p', { class: 'dim', id: 'vertical-help' }, t('The vertical canvas follows the landscape scene, so there is nothing to switch here.')),
      h('div', { class: 'field' }, h('span', { class: 'field-label' }, t('Vertical stream')), stateBox),
      encoder);
    const none = ui.empty({ icon: 'vertical', title: t('No vertical canvas'), text: t('This OBS has no vertical canvas set up, so there is no 9:16 picture to show.') });
    none.id = 'vertical-none';
    none.hidden = true;
    el.append(h('div', { class: 'ctd-vertical ctd-panel' }, monitor, side), none);

    let vertical = null;
    let outputName = VERTICAL_OUTPUT;
    let outSig = null;

    function renderOutputs(outputs) {
      const outs = (outputs || []).filter((o) => o.kind !== 'record');
      const sig = JSON.stringify(outs);
      if (sig === outSig) return;
      outSig = sig;
      const stream = outs.find((o) => o.kind === 'stream');
      if (stream) outputName = stream.output;
      if (!outs.length) {
        stateBox.replaceChildren(ui.statusPill('idle', t('Off air'), { id: 'vertical-state', 'data-state': 'stopped' }),
          h('span', { class: 'dim' }, t('It has not run since OBS started.')));
        return;
      }
      stateBox.replaceChildren(...outs.map((o, i) => {
        const [kind, word] = OUTPUT_STATE[o.state] || ['idle', o.state];
        return ui.statusPill(kind, o.output === VERTICAL_OUTPUT || outs.length === 1 ? t(word) : `${o.output}: ${t(word)}`,
          i === 0 ? { id: 'vertical-state', 'data-state': o.state } : { 'data-state': o.state });
      }));
    }

    const render = () => {
      monitor.hidden = !vertical;
      side.hidden = !vertical;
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
      if (v) renderOutputs(v.outputs);
      render();
    }

    let busy = false;
    async function picture() {
      if (!vertical || !vertical.sceneUuid || busy) return;
      busy = true;
      try {
        const r = await obs.call('GetSourceScreenshot', { sourceUuid: vertical.sceneUuid, imageFormat: 'jpg', imageCompressionQuality: 70, imageHeight: 640 });
        if (r.imageData) {
          img.src = r.imageData;
          img.hidden = false;
          waiting.hidden = true;
        }
      } catch {
        // the next round asks again
      } finally {
        busy = false;
      }
    }

    obs.on('ctd:ProgramSceneChanged', (d) => {
      if (d.canvas !== 'vertical') return;
      if (d.sceneUuid) {
        vertical = { scene: d.scene, sceneUuid: d.sceneUuid };
        render();
      } else load(); // the list changed (or the canvas went away): take the new state
    });
    obs.on('ctd:OutputStateChanged', (d) => d.canvas === 'vertical' && load());
    obs.onConnect(load);
    obs.every(5000, load);
    obs.every(500, picture);
  },
};
