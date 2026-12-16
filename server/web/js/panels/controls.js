// Controls dock: streaming, recording, replay buffer, Studio Mode, live timers (OBS "Controls" + status bar).
import { h, ensureCss, fmt, owner, attempt, confirmDialog, openPanel, toast } from './_w7.js';

const OUT_STATES = {
  STARTING: 'starting',
  STOPPING: 'stopping',
  RECONNECTING: 'reconnecting',
  RECONNECTED: 'live',
};
const phase = (state) => {
  const m = /OBS_WEBSOCKET_OUTPUT_([A-Z]+)/.exec(state || '');
  return m ? OUT_STATES[m[1]] || '' : '';
};

export const panel = {
  id: 'controls',
  title: 'Controls',
  icon: 'controls',
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(obs);
    this._own = own;
    const s = {
      stream: { active: false, busy: '', bytes: null, at: 0, kbps: null, tc: '', skipped: 0, total: 0, congestion: 0 },
      record: { active: false, paused: false, busy: '', tc: '', bytes: 0 },
      replay: { supported: true, active: false, busy: '' },
      studio: false,
      streamTarget: '',
    };

    const chip = (cls, icon, text) => h('span', { class: `w7-chip ${cls}`, 'data-chip': cls }, h('span', { class: 'w7-ico', 'aria-hidden': 'true' }, icon), text);
    const liveChip = h('span', { class: 'w7-chip off', 'data-chip': 'live' });
    const recChip = h('span', { class: 'w7-chip off', 'data-chip': 'rec' });
    const replayChip = h('span', { class: 'w7-chip off', 'data-chip': 'replay', hidden: true });
    const indicators = h('div', { class: 'w7-chips', role: 'status', 'aria-live': 'polite' }, liveChip, recChip, replayChip);

    const stat = (key, label) => {
      const v = h('span', { class: 'w7-val', 'data-stat': key }, '—');
      return [h('div', { class: 'w7-stat' }, h('span', { class: 'w7-lbl' }, label), v), v];
    };
    const [sStream, vStream] = stat('stream-time', 'Stream time');
    const [sRec, vRec] = stat('record-time', 'Record time');
    const [sRate, vRate] = stat('bitrate', 'Bitrate');
    const [sDrop, vDrop] = stat('dropped', 'Dropped frames');
    const [sCong, vCong] = stat('congestion', 'Congestion');
    const timers = h('div', { class: 'w7-stats' }, sStream, sRec, sRate, sDrop, sCong);

    const bStream = h('button', { type: 'button', class: 'w7-btn big', 'data-act': 'stream', onclick: () => onStream() }, 'Start Streaming');
    const bRecord = h('button', { type: 'button', class: 'w7-btn big', 'data-act': 'record', onclick: () => onRecord() }, 'Start Recording');
    const bPause = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'pause', hidden: true, onclick: () => onPause() }, 'Pause Recording');
    const bReplay = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'replay', onclick: () => onReplay() }, 'Start Replay Buffer');
    const bSave = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'save-replay', hidden: true, onclick: () => onSaveReplay() }, 'Save Replay');
    const bStudio = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'studio', 'aria-pressed': 'false', onclick: () => onStudio() }, 'Studio Mode');
    const bSettings = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'settings', onclick: () => openPanel(ctx, 'settings') }, 'Settings');
    const buttons = h('div', {}, h('div', { class: 'w7-buttons main' }, bStream, bRecord), h('div', { class: 'w7-buttons' }, bPause, bReplay, bSave, bStudio, bSettings));

    el.replaceChildren(h('div', { class: 'w7 w7-controls' }, indicators, timers, buttons));

    // ---------------------------------------------------------------- actions
    async function onStream() {
      if (s.stream.busy) return;
      if (s.stream.active) {
        const ok = await confirmDialog({
          title: 'Stop streaming?',
          body: 'Your audience will see the stream end. Hold the button to confirm.',
          confirmLabel: 'Stop streaming',
          danger: true,
          mode: 'hold',
          word: 'STOP',
        });
        if (!ok) return;
        s.stream.busy = 'stopping';
        render();
        await attempt(ctx, () => obs.call('StopStream'), 'Stop streaming');
      } else {
        const ok = await confirmDialog({
          title: 'Start streaming?',
          body: s.streamTarget ? `This goes live on ${s.streamTarget}.` : 'This goes live on your stream service.',
          confirmLabel: 'Go live',
          mode: 'simple',
        });
        if (!ok) return;
        s.stream.busy = 'starting';
        render();
        await attempt(ctx, () => obs.call('StartStream'), 'Start streaming');
      }
      s.stream.busy = '';
      refresh();
    }

    async function onRecord() {
      if (s.record.busy) return;
      if (s.record.active) {
        const ok = await confirmDialog({ title: 'Stop recording?', body: 'The file is saved when the recording stops.', confirmLabel: 'Stop recording', danger: true });
        if (!ok) return;
        s.record.busy = 'stopping';
        render();
        const r = await attempt(ctx, () => obs.call('StopRecord'), 'Stop recording');
        if (r && r.outputPath) toast(ctx, `Recording saved: ${r.outputPath.split(/[\\/]/).pop()}`);
      } else {
        s.record.busy = 'starting';
        render();
        await attempt(ctx, () => obs.call('StartRecord'), 'Start recording');
      }
      s.record.busy = '';
      refresh();
    }

    async function onPause() {
      await attempt(ctx, () => obs.call(s.record.paused ? 'ResumeRecord' : 'PauseRecord'), s.record.paused ? 'Resume recording' : 'Pause recording');
      refresh();
    }
    async function onReplay() {
      await attempt(ctx, () => obs.call(s.replay.active ? 'StopReplayBuffer' : 'StartReplayBuffer'), 'Replay Buffer');
      refresh();
    }
    async function onSaveReplay() {
      const ok = await attempt(ctx, () => obs.call('SaveReplayBuffer'), 'Save replay');
      if (ok) toast(ctx, 'Replay saved');
    }
    async function onStudio() {
      await attempt(ctx, () => obs.call('SetStudioModeEnabled', { studioModeEnabled: !s.studio }), 'Studio Mode');
      refresh();
    }

    // ---------------------------------------------------------------- state
    async function refresh() {
      const [st, rec, rep, studio] = await Promise.all([
        obs.call('GetStreamStatus').catch(() => null),
        obs.call('GetRecordStatus').catch(() => null),
        obs.call('GetReplayBufferStatus').catch(() => null),
        obs.call('GetStudioModeEnabled').catch(() => null),
      ]);
      const now = performance.now();
      if (st) {
        const x = s.stream;
        x.active = !!st.outputActive;
        x.tc = st.outputTimecode;
        x.skipped = st.outputSkippedFrames || 0;
        x.total = st.outputTotalFrames || 0;
        x.congestion = st.outputCongestion || 0;
        if (x.active && x.bytes !== null && now > x.at) x.kbps = Math.max(0, ((st.outputBytes - x.bytes) * 8) / (now - x.at));
        if (!x.active) x.kbps = null;
        x.bytes = x.active ? st.outputBytes || 0 : null;
        x.at = now;
        if (st.outputReconnecting) x.busy = 'reconnecting';
        else if (x.busy === 'reconnecting') x.busy = '';
        if (x.active && x.busy === 'starting') x.busy = '';
        if (!x.active && x.busy === 'stopping') x.busy = '';
      }
      if (rec) Object.assign(s.record, { active: !!rec.outputActive, paused: !!rec.outputPaused, tc: rec.outputTimecode, bytes: rec.outputBytes || 0 });
      s.replay.supported = !!rep;
      if (rep) s.replay.active = !!rep.outputActive;
      if (studio) s.studio = !!studio.studioModeEnabled;
      render();
    }

    async function loadTarget() {
      try {
        const r = await obs.call('GetStreamServiceSettings');
        // the service's name ("Twitch"), never the server address or the key
        const name = String((r.streamServiceSettings || {}).service || '').trim();
        s.streamTarget = name && !/[/:@]/.test(name) ? name : r.streamServiceType === 'rtmp_custom' ? 'your custom server' : '';
      } catch {
        s.streamTarget = '';
      }
    }

    function render() {
      const { stream: st, record: rc, replay: rp } = s;
      const streamWord = st.busy === 'reconnecting' ? 'RECONNECTING' : st.busy === 'starting' ? 'STARTING' : st.busy === 'stopping' ? 'STOPPING' : st.active ? 'LIVE' : 'OFF AIR';
      setChip(liveChip, st.active || st.busy ? (st.busy === 'reconnecting' ? 'warn' : 'live') : 'off', st.busy === 'reconnecting' ? '↻' : st.active ? '●' : '○', streamWord, st.active && !st.busy ? fmt.timecode(st.tc) : '');
      const recWord = rc.busy === 'starting' ? 'STARTING' : rc.busy === 'stopping' ? 'STOPPING' : rc.paused ? 'PAUSED' : rc.active ? 'REC' : 'NOT RECORDING';
      setChip(recChip, rc.active ? (rc.paused ? 'warn' : 'rec') : 'off', rc.paused ? '❚❚' : rc.active ? '⬤' : '○', recWord, rc.active && !rc.busy ? fmt.timecode(rc.tc) : '');
      replayChip.hidden = !(rp.supported && rp.active);
      if (!replayChip.hidden) setChip(replayChip, 'replay', '◯', 'REPLAY');

      vStream.textContent = st.active ? fmt.timecode(st.tc) : '00:00:00';
      vRec.textContent = rc.active ? fmt.timecode(rc.tc) + (rc.paused ? ' paused' : '') : '00:00:00';
      vRate.textContent = st.active && st.kbps !== null ? fmt.kbps(st.kbps) : '0 kb/s';
      const dropPct = fmt.pct(st.skipped, st.total);
      vDrop.textContent = `${dropPct.toFixed(1)}% (${st.skipped}/${st.total})`;
      vDrop.className = `w7-val ${dropPct >= 5 ? 'bad' : dropPct >= 1 ? 'warn' : ''}`;
      const c = st.congestion;
      vCong.textContent = !st.active ? '—' : c < 0.05 ? 'None' : c < 0.3 ? `Low ${Math.round(c * 100)}%` : c < 0.7 ? `Medium ${Math.round(c * 100)}%` : `High ${Math.round(c * 100)}%`;
      vCong.className = `w7-val ${st.active && c >= 0.7 ? 'bad' : st.active && c >= 0.3 ? 'warn' : ''}`;

      bStream.textContent = st.busy === 'starting' ? 'Starting…' : st.busy === 'stopping' ? 'Stopping…' : st.active ? 'Stop Streaming' : 'Start Streaming';
      bStream.classList.toggle('live', st.active);
      bStream.disabled = !!st.busy && st.busy !== 'reconnecting';
      bRecord.textContent = rc.busy === 'starting' ? 'Starting…' : rc.busy === 'stopping' ? 'Stopping…' : rc.active ? 'Stop Recording' : 'Start Recording';
      bRecord.classList.toggle('rec', rc.active);
      bRecord.disabled = !!rc.busy;
      bPause.hidden = !rc.active;
      bPause.textContent = rc.paused ? 'Resume Recording' : 'Pause Recording';
      bReplay.hidden = !rp.supported;
      bReplay.textContent = rp.active ? 'Stop Replay Buffer' : 'Start Replay Buffer';
      bSave.hidden = !(rp.supported && rp.active);
      bStudio.setAttribute('aria-pressed', String(s.studio));
      bStudio.classList.toggle('on', s.studio);
      bStudio.textContent = s.studio ? 'Studio Mode: On' : 'Studio Mode';
    }

    function setChip(node, cls, icon, text, tc = '') {
      node.className = `w7-chip ${cls}`;
      node.replaceChildren(...[h('span', { class: 'w7-ico', 'aria-hidden': 'true' }, icon), text, tc ? h('span', { class: 'w7-tc' }, tc) : null].filter(Boolean));
    }

    for (const ev of ['StreamStateChanged', 'RecordStateChanged', 'ReplayBufferStateChanged', 'StudioModeStateChanged']) {
      own.on(ev, (d) => {
        if (ev === 'StreamStateChanged') {
          const p = phase(d.outputState);
          if (p === 'starting' || p === 'stopping' || p === 'reconnecting') s.stream.busy = p;
        }
        refresh();
      });
    }
    own.on('ReplayBufferSaved', () => toast(ctx, 'Replay saved'));
    loadTarget();
    own.every(1000, refresh);
  },
  unmount() {
    this._own?.stop();
  },
};
