// Controls dock, like OBS's: Start/Stop Streaming and Recording (the same confirms as the top bar), Pause, Replay Buffer,
// Studio Mode, Settings, and the live timers. State comes from the shared store (js/core/obs-state.js).
import { h, ensureCss, fmt, attempt, toast, toggleStream, toggleRecord, savedSetting } from './_w7.js';

export const panel = {
  id: 'controls',
  title: 'Controls',
  icon: 'controls',
  area: 'dock',
  order: 50,
  grow: 0.8,
  mount(el, ctx) {
    ensureCss();
    const { obs, store, ui, t } = ctx;
    const supported = { replay: true };

    const status = h('div', { class: 'w7-chips', role: 'status', 'aria-live': 'polite', 'data-role': 'indicators' });
    const stat = (key, label) => {
      const v = h('span', { class: 'w7-val', 'data-stat': key }, '—');
      return [h('div', { class: 'w7-stat' }, h('span', { class: 'w7-lbl' }, label), v), v];
    };
    const [sStream, vStream] = stat('stream-time', t('Stream time'));
    const [sRec, vRec] = stat('record-time', t('Record time'));
    const [sRate, vRate] = stat('bitrate', t('Bitrate'));
    const [sDrop, vDrop] = stat('dropped', t('Dropped frames'));
    const [sCong, vCong] = stat('congestion', t('Congestion'));
    const timers = h('div', { class: 'w7-stats' }, sStream, sRec, sRate, sDrop, sCong);

    const btn = (attrs, label, onclick) => h('button', { type: 'button', class: 'btn btn-secondary w7-out', ...attrs, onclick }, label);
    const bStream = btn({ id: 'dock-stream-btn', 'data-act': 'stream' }, t('Start Streaming'), () => toggleStream(ctx));
    const bRecord = btn({ id: 'dock-record-btn', 'data-act': 'record' }, t('Start Recording'), () => toggleRecord(ctx));
    const studio = ui.toggle({ id: 'studio-mode', label: t('Studio Mode'),
      onchange: (on) => attempt(ctx, () => obs.call('SetStudioModeEnabled', { studioModeEnabled: on }), t('Studio Mode')) });
    const bPause = ui.button({ id: 'pause-btn', label: t('Pause Recording'), icon: 'pause',
      onclick: () => attempt(ctx, () => obs.call((store.get('record') || {}).paused ? 'ResumeRecord' : 'PauseRecord'), t('Pause')) });
    const bReplay = ui.button({ id: 'replay-toggle', label: t('Start Replay Buffer'), icon: 'replay',
      onclick: () => attempt(ctx, () => obs.call((store.get('replay') || {}).active ? 'StopReplayBuffer' : 'StartReplayBuffer'), t('Replay Buffer')) });
    const bSave = ui.button({ id: 'replay-btn', label: t('Save Replay'), icon: 'replay',
      onclick: () => attempt(ctx, () => obs.call('SaveReplayBuffer'), t('Save Replay')).then((r) => r && toast(ctx, t('Replay saved'))) });
    const bSettings = ui.button({ id: 'settings-btn', label: t('Settings'), icon: 'settings', variant: 'ghost', onclick: () => ctx.open && ctx.open('settings') });
    bPause.hidden = true;
    bSave.hidden = true;
    bSettings.hidden = !ctx.open;

    el.append(h('div', { class: 'w7 w7-controls' }, status, timers,
      h('div', { class: 'w7-buttons main' }, bStream, bRecord),
      h('div', { class: 'w7-buttons' }, studio, bPause, bReplay, bSave, bSettings)));

    function render() {
      const s = store.get('stream') || {};
      const r = store.get('record') || {};
      const rp = store.get('replay') || {};
      status.replaceChildren(...[
        s.active ? ui.statusPill(s.reconnecting ? 'warn' : 'live', s.reconnecting ? t('RECONNECTING') : `${t('LIVE')} ${fmt.timecode(s.timecode)}`, { 'data-chip': 'live' })
          : ui.statusPill('idle', t('OFF AIR'), { 'data-chip': 'live' }),
        r.active ? ui.statusPill(r.paused ? 'paused' : 'rec', `${r.paused ? t('PAUSED') : t('REC')} ${fmt.timecode(r.timecode)}`, { 'data-chip': 'rec' })
          : ui.statusPill('idle', t('NOT RECORDING'), { 'data-chip': 'rec' }),
        rp.active ? ui.statusPill('info', t('REPLAY'), { 'data-chip': 'replay' }) : null,
      ].filter(Boolean));

      vStream.textContent = s.active ? fmt.timecode(s.timecode) : '00:00:00';
      vRec.textContent = r.active ? fmt.timecode(r.timecode) + (r.paused ? ` ${t('paused')}` : '') : '00:00:00';
      vRate.textContent = s.active ? fmt.kbps(s.kbps || 0) : '0 kb/s';
      const dropPct = fmt.pct(s.skipped || 0, s.total || 0);
      vDrop.textContent = `${dropPct.toFixed(1)}% (${s.skipped || 0}/${s.total || 0})`;
      vDrop.className = `w7-val ${dropPct >= 5 ? 'bad' : dropPct >= 1 ? 'warn' : ''}`;
      const c = s.congestion || 0;
      vCong.textContent = !s.active ? '—' : c < 0.05 ? t('None') : `${c < 0.3 ? t('Low') : c < 0.7 ? t('Medium') : t('High')} ${Math.round(c * 100)}%`;
      vCong.className = `w7-val ${s.active && c >= 0.7 ? 'bad' : s.active && c >= 0.3 ? 'warn' : ''}`;

      bStream.textContent = s.active ? t('Stop Streaming') : t('Start Streaming');
      bStream.classList.toggle('is-on', !!s.active);
      bRecord.textContent = r.active ? t('Stop Recording') : t('Start Recording');
      bRecord.classList.toggle('is-on', !!r.active);
      bPause.hidden = !r.active;
      bPause.querySelector('.btn-label').textContent = r.paused ? t('Resume Recording') : t('Pause Recording');
      bReplay.querySelector('.btn-label').textContent = rp.active ? t('Stop Replay Buffer') : t('Start Replay Buffer');
      bReplay.hidden = !supported.replay;
      bSave.hidden = !(supported.replay && rp.active);
    }
    for (const key of ['stream', 'record', 'replay']) store.on(key, render);
    store.on('studio', (on) => (studio.querySelector('input').checked = !!on));
    render();

    // a server without a replay buffer: no dead button
    obs.onConnect(async () => {
      supported.replay = !!(await obs.call('GetReplayBufferStatus').catch(() => null));
      render();
    });
    obs.on('ReplayBufferSaved', () => toast(ctx, t('Replay saved')));

    // Studio Mode setting: with "swap" off, the scene that just went to Program stays in Preview
    obs.on('CurrentProgramSceneChanged', (d) => {
      if (!store.get('studio') || savedSetting('swap', true) || d.sceneName !== store.get('preview')) return;
      setTimeout(() => attempt(ctx, () => obs.call('SetCurrentPreviewScene', { sceneName: d.sceneName }), t('Preview')), 150);
    });

    // Studio Mode setting: a double-click on a scene in the Scenes dock goes straight to Program
    const onDbl = (e) => {
      const row = e.target.closest && e.target.closest('#scenes [data-scene]');
      if (!row || !store.get('studio') || !savedSetting('dblProgram', true)) return;
      attempt(ctx, () => obs.call('SetCurrentProgramScene', { sceneName: row.dataset.scene }), t('Program'));
    };
    document.addEventListener('dblclick', onDbl);
    this._off = () => document.removeEventListener('dblclick', onDbl);
  },
  unmount() {
    this._off?.();
  },
};
