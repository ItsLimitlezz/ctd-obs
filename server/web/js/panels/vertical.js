// Vertical (lane W10): the vertical (9:16) canvas's picture, whether its stream is on air, and its encoder settings
// (W6's properties form, once the shell has it). No vertical scene switching: the vertical canvas follows the
// landscape scene (Juan, 2026-12-16), so nothing here can switch it.
// Data: GetProgramScenes (the "vertical" entry: scene, sceneUuid, streaming, outputs); obs-websocket's
// GetSourceScreenshot by sourceUuid (never by name: names are per canvas); events ProgramSceneChanged and
// OutputStateChanged with canvas "vertical".
// On/off (Relay Pro Max): the canvas's own switch (js/core/vertical-canvas.js). Off, the picture reads "Vertical is off"
// (Relay makes the vertical from the landscape meanwhile); the scenes and sources stay editable. Switching it on
// without a graphics card asks first. An older canvas without the switch shows none.

import { VERTICAL_OUTPUT } from './outputs-relay.js';
import {
  getVerticalEnabled, setVerticalEnabled, onVerticalEnabled, fetchRenderer, isVerticalOnAir, SOFTWARE_WARNING, ON_AIR_WARNING,
} from '../core/vertical-canvas.js';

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
  mount(el, { obs, store, ui, t }) {
    const T = (s) => t(s);
    const { h } = ui;
    const name = h('span', { id: 'vertical-name', class: 'monitor-scene' });
    // no broken-image frame: the picture shows once the first screenshot arrives, "No picture yet" until then
    const img = h('img', { id: 'vertical-img', alt: t('Vertical canvas picture'), hidden: true });
    const waiting = h('p', { class: 'ctd-screen-empty dim', id: 'vertical-waiting' }, t('No picture yet'));
    const offText = h('p', { class: 'ctd-screen-empty', id: 'vertical-off', hidden: true }, t('Vertical is off'));
    const monitor = h('figure', { class: 'monitor monitor-vertical', id: 'vertical-monitor', hidden: true },
      h('figcaption', {}, ui.statusPill('program', t('VERTICAL')), name), h('div', { class: 'screen screen-vertical' }, img, waiting, offText));
    const stateBox = h('div', { class: 'row', id: 'vertical-outputs' });
    // encoder settings open the shared properties form (W6); hidden until the shell has one (never a broken control)
    const encoder = typeof ui.openProperties === 'function'
      ? ui.button({ id: 'vertical-encoder', icon: 'settings', label: t('Encoder settings'),
        onclick: () => ui.openProperties({ kind: 'output', outputName, title: t('Vertical encoder settings') }) })
      : null;
    // the canvas's on/off switch (hidden for an older canvas that can't say)
    const sw = ui.toggle({ id: 'vertical-enabled', label: t('Vertical canvas') });
    const swInput = sw.querySelector('input');
    const swHint = h('p', { class: 'dim note', id: 'vertical-enabled-hint' });
    const swBox = h('div', { class: 'field ctd-vertical-switch', id: 'vertical-switch', hidden: true }, sw, swHint);
    const side = h('div', { class: 'stack ctd-vertical-side', id: 'vertical-side', hidden: true },
      swBox,
      h('p', { class: 'dim', id: 'vertical-help' }, t('The vertical canvas follows the landscape scene, so there are no vertical scenes to pick here.')),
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

    // null: the canvas can't say (older canvas): behave as on, no switch
    let enabled = null;
    let supervised = !!(store && store.get('supervised'));
    store?.on('supervised', (sup) => {
      supervised = !!sup;
      render();
    }, { now: false });
    const isOff = () => enabled === false;
    const render = () => {
      const shown = !!vertical || isOff();
      monitor.hidden = !shown;
      side.hidden = !shown;
      none.hidden = shown;
      name.textContent = vertical && !isOff() ? vertical.scene : '';
      // Relay Max: the on/off switch and its warning move to Relay's Settings › Video (supervised only)
      swBox.hidden = enabled === null || supervised;
      swInput.checked = enabled === true;
      swHint.textContent = isOff()
        ? T('Off: Relay makes the vertical from the landscape picture. Scenes and sources stay editable.')
        : T('On: this server makes the 9:16 picture itself.');
      offText.hidden = !isOff();
      if (isOff()) {
        img.hidden = true;
        waiting.hidden = true;
      } else if (img.hidden) waiting.hidden = false;
      monitor.classList.toggle('is-off', isOff());
      stateBox.closest('.field').hidden = isOff();
    };

    async function loadEnabled() {
      const e = await getVerticalEnabled(obs);
      if (switching) return; // the switch shows its busy state until the canvas answers
      enabled = e;
      render();
    }

    // busy while the canvas switches (off stops its outputs first: up to ~10 s), so nobody clicks twice; it ends when
    // set_enabled answers or enabled_changed arrives, whichever comes first (or after 20 s, then it asks again)
    let switching = false;
    let busyTimer = 0;
    function setBusy(on, target) {
      switching = on;
      clearTimeout(busyTimer);
      swInput.disabled = on;
      swBox.setAttribute('aria-busy', String(on));
      swBox.classList.toggle('is-busy', on);
      if (on) {
        swHint.replaceChildren(h('span', { class: 'ctd-spinner', 'aria-hidden': 'true' }),
          target ? T('Switching on…') : T('Switching off… (the vertical outputs stop first, which can take a few seconds)'));
        busyTimer = setTimeout(() => {
          setBusy(false);
          loadEnabled();
        }, 20000);
      } else render();
    }
    async function switchTo(on) {
      if (switching) return;
      swInput.checked = enabled === true; // stays as it is until the canvas says otherwise
      if (on) {
        const renderer = await fetchRenderer(obs);
        if (renderer === 'software') {
          const ok = await ui.confirm({ title: T('Turn the vertical on?'), text: SOFTWARE_WARNING, confirmLabel: T('Turn on') });
          if (!ok) return;
        }
      } else if (await isVerticalOnAir(obs)) {
        // nothing cuts the show by accident: switching off while on air asks first (any renderer, desktop too);
        // "Keep it on" has the focus, so Enter or Space never switches it off
        const ok = await ui.confirm({ title: T('Switch the vertical off?'), text: T(ON_AIR_WARNING),
          confirmLabel: T('Switch off'), cancelLabel: T('Keep it on'), danger: true });
        if (!ok) return;
      }
      setBusy(true, on);
      const r = await setVerticalEnabled(obs, on);
      if (!r.success) {
        setBusy(false);
        ui.toast(`${T('Vertical canvas')}: ${r.error || T("it didn't switch")}`, 'error');
        return loadEnabled();
      }
      if (switching) {
        enabled = on;
        setBusy(false);
        load();
      }
    }
    swInput.addEventListener('change', () => switchTo(swInput.checked));
    onVerticalEnabled(obs, (on) => {
      enabled = on;
      if (switching) setBusy(false);
      else render();
      load();
    });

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
      if (!vertical || !vertical.sceneUuid || busy || isOff()) return;
      busy = true;
      try {
        const r = await obs.call('GetSourceScreenshot', { sourceUuid: vertical.sceneUuid, imageFormat: 'jpg', imageCompressionQuality: 70, imageHeight: 640 });
        if (r.imageData && !isOff()) {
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
    obs.onConnect(loadEnabled);
    obs.every(5000, loadEnabled);
    obs.every(5000, load);
    obs.every(500, picture);
  },
};
