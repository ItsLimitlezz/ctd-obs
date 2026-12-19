// Stats: OBS's Stats window (CPU, memory, disk, FPS, render time, skipped and missed frames, per-output bitrate).
import { h, ensureCss, fmt, owner } from './_w7.js';

// ok / warn / bad: always a word and a mark as well as a colour
const LEVELS = { ok: ['✓', 'OK'], warn: ['!', 'High'], bad: ['✕', 'Very high'] };
const level = (v, warn, bad) => (v >= bad ? 'bad' : v >= warn ? 'warn' : 'ok');

export const panel = {
  id: 'stats',
  title: 'Stats',
  icon: 'cpu',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; Relay's Settings › Health and logs has them
  when: (store) => !store.get('supervised'),
  order: 60,
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(ctx);
    const prev = new Map(); // output -> { bytes, at }

    const rows = new Map();
    const row = (key, label, hint) => {
      const value = h('td', { class: 'w7-num', 'data-stat': key }, '—');
      const flag = h('td', { class: 'w7-flag' });
      const tr = h('tr', { 'data-row': key }, h('th', { scope: 'row', title: hint || '' }, label), value, flag);
      rows.set(key, { value, flag });
      return tr;
    };
    const system = h('tbody', {},
      row('cpu', 'CPU usage'), row('memory', 'Memory usage'), row('disk', 'Disk space available'),
      row('fps', 'Frames per second'), row('render', 'Average time to render frame'));
    const frames = h('tbody', {},
      row('encoder', 'Skipped frames due to encoding lag', 'The encoder could not keep up'),
      row('missed', 'Missed frames due to rendering lag', 'OBS could not render a frame in time'),
      row('network', 'Dropped frames (network)', 'Frames the stream could not send'));
    const outputsBody = h('tbody', { 'data-role': 'output-rows', role: 'rowgroup' });
    const table = (caption, body) => h('table', { class: 'w7-table' }, h('caption', {}, caption), h('thead', { class: 'w7-sr' }, h('tr', {}, h('th', {}, 'Measure'), h('th', {}, 'Value'), h('th', {}, 'Status'))), body);
    const updated = h('p', { class: 'w7-dim', 'data-role': 'updated' }, 'Waiting for the first reading…');
    // A server without a GPU renders in software (Mesa llvmpipe): say so in words, with the GL renderer's name as
    // its tooltip and for screen readers. Only when the plugin says "software" (GetSupervisedState.renderer,
    // ctd-obs-plugin #87); nothing for "gpu", or when the field or the request is missing (older plugin, desktop).
    const rendererName = h('span', { class: 'w7-sr' });
    const renderNote = h('p', { class: 'w7-render', role: 'note', 'data-role': 'renderer', hidden: true },
      h('span', { class: 'w7-render-ico', 'aria-hidden': 'true' }, '!'),
      h('span', { class: 'w7-render-text' }, h('strong', {}, 'Software rendering (no GPU)'), rendererName,
        h('span', { class: 'w7-render-hint' }, 'A 720p camera is the supported setup without a graphics card.')));
    // GetSupervisedState, every tick: the renderer, and whether the vertical output is off (Relay makes the vertical,
    // plugin #88); null without the request (an older plugin, or a desktop CTD OBS)
    async function supervisedState() {
      try {
        const r = await obs.vendor('GetSupervisedState');
        return r && typeof r === 'object' ? r : null;
      } catch {
        return null;
      }
    }
    function renderer(r) {
      const software = !!r && r.renderer === 'software';
      const name = software && typeof r.rendererName === 'string' ? r.rendererName.trim().slice(0, 200) : '';
      renderNote.hidden = !software;
      rendererName.textContent = name ? ` (${name})` : '';
      if (name) {
        renderNote.title = name;
        renderNote.dataset.tip = name;
      } else {
        renderNote.removeAttribute('title');
        delete renderNote.dataset.tip;
      }
    }
    el.replaceChildren(h('div', { class: 'w7 w7-statspanel' }, renderNote, table('System', system), table('Frames', frames),
      // on a phone each output stacks (css/lanes/w7.css): explicit roles keep it a table for screen readers
      // (w7-outtable, not w7-outputs: that's the Outputs panel's list, a grid, which broke this table's columns)
      h('table', { class: 'w7-table w7-outtable', role: 'table' }, h('caption', {}, 'Outputs'),
        h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, h('th', { role: 'columnheader' }, 'Output'),
          h('th', { role: 'columnheader', class: 'w7-num' }, 'Bitrate'), h('th', { role: 'columnheader', class: 'w7-num' }, 'Dropped'))), outputsBody), updated));

    const set = (key, text, lvl) => {
      const r = rows.get(key);
      r.value.textContent = text;
      r.flag.replaceChildren(lvl ? h('span', { class: `w7-lvl ${lvl}` }, h('span', { 'aria-hidden': 'true' }, `${LEVELS[lvl][0]} `), LEVELS[lvl][1]) : '');
    };

    async function tick() {
      const sup = await supervisedState();
      renderer(sup);
      const verticalOff = !!(sup && sup.outputs && sup.outputs.vertical && sup.outputs.vertical.state === 'off');
      const [stats, stream, list] = await Promise.all([
        obs.call('GetStats'),
        obs.call('GetStreamStatus').catch(() => null),
        obs.call('GetOutputList').catch(() => null),
      ]);
      set('cpu', `${(stats.cpuUsage || 0).toFixed(1)}%`, level(stats.cpuUsage || 0, 70, 90));
      set('memory', fmt.mb(stats.memoryUsage));
      set('disk', stats.availableDiskSpace !== undefined ? fmt.mb(stats.availableDiskSpace) : '—',
        stats.availableDiskSpace !== undefined ? (stats.availableDiskSpace < 1024 ? 'bad' : stats.availableDiskSpace < 5120 ? 'warn' : 'ok') : '');
      set('fps', `${(stats.activeFps || 0).toFixed(2)} fps`);
      set('render', `${(stats.averageFrameRenderTime || 0).toFixed(1)} ms`, level(stats.averageFrameRenderTime || 0, 20, 33));
      const encP = fmt.pct(stats.outputSkippedFrames || 0, stats.outputTotalFrames || 0);
      set('encoder', `${stats.outputSkippedFrames || 0} / ${stats.outputTotalFrames || 0} (${encP.toFixed(1)}%)`, level(encP, 1, 5));
      const rndP = fmt.pct(stats.renderSkippedFrames || 0, stats.renderTotalFrames || 0);
      set('missed', `${stats.renderSkippedFrames || 0} / ${stats.renderTotalFrames || 0} (${rndP.toFixed(1)}%)`, level(rndP, 1, 5));
      if (stream && stream.outputActive) {
        const netP = fmt.pct(stream.outputSkippedFrames || 0, stream.outputTotalFrames || 0);
        set('network', `${stream.outputSkippedFrames || 0} / ${stream.outputTotalFrames || 0} (${netP.toFixed(1)}%)`, level(netP, 1, 5));
      } else {
        set('network', 'Not streaming');
      }

      const outs = (list && list.outputs) || [];
      const now = performance.now();
      // the vertical output while it's off: no numbers, the reason in words
      const isVertical = (name) => /vertical/i.test(name);
      const offRow = (name) => h('tr', { 'data-output': name, 'data-off': '', role: 'row' },
        h('th', { scope: 'row', role: 'rowheader' }, name),
        h('td', { colspan: 2, class: 'w7-dim w7-off', role: 'cell' }, 'Off (Relay makes the vertical)'));
      const lines = await Promise.all(outs.map(async (o) => {
        if (verticalOff && isVertical(o.outputName)) {
          prev.delete(o.outputName);
          return offRow(o.outputName);
        }
        let st = null;
        if (o.outputActive) st = await obs.call('GetOutputStatus', { outputName: o.outputName }).catch(() => null);
        let kbps = null;
        const last = prev.get(o.outputName);
        if (st && last && now > last.at) kbps = Math.max(0, ((st.outputBytes - last.bytes) * 8) / (now - last.at));
        if (st) prev.set(o.outputName, { bytes: st.outputBytes || 0, at: now });
        else prev.delete(o.outputName);
        return h('tr', { 'data-output': o.outputName, role: 'row' },
          h('th', { scope: 'row', role: 'rowheader' }, o.outputName),
          h('td', { class: 'w7-num', role: 'cell', 'data-label': 'Bitrate' }, st ? (kbps === null ? '…' : fmt.kbps(kbps)) : 'Inactive'),
          h('td', { class: 'w7-num', role: 'cell', 'data-label': 'Dropped' }, st ? `${st.outputSkippedFrames || 0} / ${st.outputTotalFrames || 0}` : '—'));
      }));
      if (verticalOff && !outs.some((o) => isVertical(o.outputName))) lines.push(offRow('Vertical'));
      outputsBody.replaceChildren(...(lines.length ? lines : [h('tr', { role: 'row' }, h('td', { colspan: 3, class: 'w7-dim', role: 'cell' }, 'No outputs reported'))]));
      updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
    }
    own.every(2000, tick);
  },
};
