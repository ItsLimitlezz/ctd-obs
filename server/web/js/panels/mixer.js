// Audio Mixer dock: one strip per input with audio (meter, mute, volume in dB from -60 to 0).

import { fmtDb } from '../core/format.js';

export const panel = {
  id: 'mixer',
  title: 'Audio Mixer',
  shortTitle: 'Mixer',
  icon: 'mixer',
  area: 'dock',
  order: 30,
  grow: 1.6,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const box = h('div', { id: 'mixer', class: 'mixer' });
    el.append(box);
    let strips = new Map();

    async function load() {
      const r = await ui.attempt(() => obs.call('GetInputList'), t('Audio'));
      if (!r) return;
      const results = await Promise.all((r.inputs || []).map(async (input) => {
        try {
          const [vol, mute] = await Promise.all([
            obs.call('GetInputVolume', { inputName: input.inputName }),
            obs.call('GetInputMute', { inputName: input.inputName }),
          ]);
          return { input, vol, mute };
        } catch {
          return null; // no audio
        }
      }));
      strips = new Map();
      const els = [];
      for (const res of results.filter(Boolean)) {
        const s = strip(res.input.inputName);
        s.setVolume(res.vol.inputVolumeDb);
        s.setMuted(res.mute.inputMuted);
        strips.set(res.input.inputName, s);
        els.push(s.el);
      }
      box.replaceChildren(...(els.length ? els : [ui.empty({ icon: 'volume', title: t('No audio sources') })]));
    }

    function strip(name) {
      const m = ui.meter({ label: t('{name} level', { name }) });
      const db = h('span', { class: 'db' });
      const slider = ui.slider({ label: t('{name} volume', { name }), min: -60, max: 0, step: 0.5,
        oninput: () => {
          const v = Number(slider.value);
          db.textContent = fmtDb(v);
          obs.call('SetInputVolume', { inputName: name, inputVolumeDb: v <= -60 ? -100 : v }).catch(() => {});
        } });
      const muteLabel = h('span', { class: 'btn-label' }, t('Mute'));
      const muteIcon = h('span', { class: 'mute-icon' }, ui.icon('volume'));
      const mute = h('button', { type: 'button', class: 'btn btn-sm btn-secondary mute', 'aria-label': t('Mute {name}', { name }),
        onclick: () => ui.attempt(() => obs.call('ToggleInputMute', { inputName: name }), t('Mute')) }, muteIcon, muteLabel);
      const el = h('div', { class: 'strip', 'data-input': name },
        h('div', { class: 'strip-head' }, h('span', { class: 'name', title: name }, name), db),
        m.el, h('div', { class: 'strip-controls' }, mute, slider));
      return {
        el,
        setVolume(v) {
          slider.value = String(Math.max(-60, Math.min(0, v)));
          db.textContent = fmtDb(v);
        },
        setMuted(muted) {
          mute.classList.toggle('on', !!muted);
          mute.setAttribute('aria-pressed', String(!!muted));
          muteLabel.textContent = muted ? t('Muted') : t('Mute');
          muteIcon.replaceChildren(ui.icon(muted ? 'volume-off' : 'volume'));
          el.classList.toggle('muted', !!muted);
        },
        setLevel: m.set,
      };
    }

    for (const e of ['InputCreated', 'InputRemoved', 'InputNameChanged']) obs.on(e, load);
    obs.on('InputVolumeChanged', (d) => strips.get(d.inputName)?.setVolume(d.inputVolumeDb));
    obs.on('InputMuteStateChanged', (d) => strips.get(d.inputName)?.setMuted(d.inputMuted));
    obs.on('InputVolumeMeters', (d) => {
      for (const input of d.inputs || []) strips.get(input.inputName)?.setLevel(input.inputLevelsMul || []);
    });
    obs.onConnect(load);
  },
};
