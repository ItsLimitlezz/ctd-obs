// Outputs: the CTD outputs (landscape, vertical) and every other OBS output, with their state (GetOutputList / GetOutputStatus).
import { h, ensureCss, fmt, owner } from './_w7.js';

const isCtd = (o) => /ctd|vertical|landscape/i.test(o.outputName) || /ctd/i.test(o.outputKind || '');

function stateOf(o, st) {
  if (st && st.outputReconnecting) return { cls: 'warn', icon: '↻', text: 'RECONNECTING' };
  if (o.outputActive || (st && st.outputActive)) return { cls: 'live', icon: '●', text: 'ACTIVE' };
  return { cls: 'off', icon: '○', text: 'IDLE' };
}

export const panel = {
  id: 'outputs',
  title: 'Outputs',
  icon: 'signal',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; going live and recording are Relay's
  when: (store) => !store.get('supervised'),
  order: 65,
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(ctx);
    const ctdList = h('ul', { class: 'w7-outputs', 'data-role': 'ctd-outputs' });
    const otherList = h('ul', { class: 'w7-outputs', 'data-role': 'other-outputs' });
    const otherBox = h('details', { class: 'w7-more' }, h('summary', {}, 'Other outputs'), otherList);
    const empty = h('p', { class: 'w7-dim', hidden: true }, 'OBS reports no outputs yet.');
    el.replaceChildren(h('div', { class: 'w7 w7-outputspanel' }, h('h3', { class: 'w7-sub' }, 'CTD outputs'), ctdList, empty, otherBox));

    const card = (o, st) => {
      const state = stateOf(o, st);
      const size = o.outputWidth && o.outputHeight ? `${o.outputWidth}×${o.outputHeight}` : '';
      const bits = [size, o.outputKind || '', st && st.outputActive ? `${fmt.timecode(st.outputTimecode)}` : '', st && st.outputActive ? `${st.outputSkippedFrames || 0} dropped` : '']
        .filter(Boolean);
      return h('li', { class: `w7-output ${state.cls}`, 'data-output': o.outputName },
        h('span', { class: 'w7-output-name' }, o.outputName),
        h('span', { class: `w7-chip ${state.cls}` }, h('span', { class: 'w7-ico', 'aria-hidden': 'true' }, state.icon), state.text),
        h('span', { class: 'w7-dim w7-output-meta' }, bits.join(' · ')));
    };

    async function load() {
      const { outputs = [] } = await obs.call('GetOutputList');
      const full = await Promise.all(outputs.map(async (o) => [o, await obs.call('GetOutputStatus', { outputName: o.outputName }).catch(() => null)]));
      const ctd = full.filter(([o]) => isCtd(o));
      const other = full.filter(([o]) => !isCtd(o));
      ctdList.replaceChildren(...ctd.map(([o, st]) => card(o, st)));
      otherList.replaceChildren(...other.map(([o, st]) => card(o, st)));
      ctdList.hidden = !ctd.length;
      otherBox.hidden = !other.length;
      empty.hidden = outputs.length > 0;
      el.querySelector('.w7-sub').hidden = !ctd.length;
    }
    for (const ev of ['StreamStateChanged', 'RecordStateChanged', 'ReplayBufferStateChanged', 'VirtualcamStateChanged']) own.on(ev, () => load().catch(() => {}));
    own.every(2000, load);
  },
};
