// The top bar: wordmark, connection, CPU/FPS, on-air status, Start/Stop streaming and recording (with confirms),
// shortcuts and sign-out. Going live and stopping always ask first; nothing here can cut the show by accident.

import * as ui from '../ui/index.js';
import { t } from '../core/i18n.js';
import { timecode, fmtBytes } from '../core/format.js';
import { toggleStream, toggleRecord, streamWords } from '../core/outputs.js';

const $ = (id) => document.getElementById(id);
const { h } = ui;

function outputButton(id, iconName, label) {
  const lbl = h('span', { class: 'btn-label' }, label);
  const el = h('button', { type: 'button', id, class: 'btn btn-output' }, ui.icon(iconName), lbl);
  return {
    el,
    set(text, cls) {
      lbl.textContent = text;
      el.classList.toggle('is-on', !!cls);
    },
  };
}

export function mountTopbar({ obs, store, auth, help }) {
  const stream = outputButton('stream-btn', 'live', t('Start streaming'));
  const record = outputButton('record-btn', 'rec', t('Start recording'));
  const onair = h('div', { id: 'onair', class: 'onair', 'aria-live': 'polite' });
  const signout = ui.iconButton({ id: 'signout-btn', icon: 'signout', label: t('Sign out') });
  const helpBtn = ui.iconButton({ id: 'help-btn', icon: 'keyboard', label: t('Keyboard shortcuts (?)'), onclick: help });
  $('outputs').replaceChildren(onair, stream.el, record.el, helpBtn, signout);
  signout.addEventListener('click', () => auth.signOut());
  store.on('supervised', (s) => (signout.hidden = !!s));

  const ctx = { obs, store, ui, t };
  stream.el.addEventListener('click', () => toggleStream(ctx));
  record.el.addEventListener('click', () => toggleRecord(ctx));

  const renderOnair = () => {
    const s = store.get('stream') || {};
    const r = store.get('record') || {};
    // Relay Max: on air is Relay's word; the engine sends to it all the time
    document.body.classList.toggle('on-air', store.get('supervised') ? !!store.get('relayLive') : !!s.active);
    // connection lost: what we last knew may be stale, so say "unknown" instead of counting on
    if (store.get('connection') !== 'connected' && store.get('signedIn')) {
      onair.replaceChildren(...[
        s.active ? ui.statusPill('unknown', `${streamWords(store, t).chip} ?`, { id: 'live-pill', 'data-tip': t('Status unknown: reconnecting') }) : null,
        r.active ? ui.statusPill('unknown', `${t('REC')} ?`, { id: 'rec-pill', 'data-tip': t('Status unknown: reconnecting') }) : null,
      ].filter(Boolean));
      return;
    }
    onair.replaceChildren(...[
      s.active ? ui.statusPill(s.reconnecting ? 'warn' : 'live', s.reconnecting ? t('RECONNECTING') : `${streamWords(store, t).chip} ${timecode(s.timecode)}`, { id: 'live-pill' }) : null,
      r.active ? ui.statusPill(r.paused ? 'paused' : 'rec', `${r.paused ? t('PAUSED') : t('REC')} ${timecode(r.timecode)}`, { id: 'rec-pill', 'data-tip': fmtBytes(r.bytes) }) : null,
    ].filter(Boolean));
  };
  store.on('connection', () => renderOnair());
  const renderStream = () => {
    const s = store.get('stream') || {};
    const w = streamWords(store, t);
    stream.set(s.active ? w.stop : w.start, s.active);
    renderOnair();
  };
  store.on('stream', renderStream);
  store.on('supervised', renderStream, { now: false });
  store.on('relayLive', renderOnair, { now: false });
  store.on('record', (r) => {
    record.set(r.active ? t('Stop recording') : t('Start recording'), r.active);
    renderOnair();
  });

  const CONN = { connected: ['ok', t('Connected')], connecting: ['info', t('Connecting')], reconnecting: ['warn', t('Reconnecting')], offline: ['idle', t('Offline')] };
  store.on('connection', (c) => {
    const [kind, word] = CONN[c] || CONN.offline;
    $('conn').replaceChildren(ui.statusPill(kind, word));
  });

  store.on('stats', (s) => {
    const lagged = s.renderSkippedFrames || 0;
    const missed = s.outputSkippedFrames || 0;
    const st = store.get('stream') || {};
    $('stats').replaceChildren(...[
      h('span', { class: 'stat', 'data-tip': t('RAM {mb} MB', { mb: Math.round(s.memoryUsage || 0) }) }, ui.icon('cpu', { size: 16 }), `CPU ${(s.cpuUsage || 0).toFixed(1)}%`),
      h('span', { class: 'stat' }, `${(s.activeFps || 0).toFixed(1)} fps`),
      lagged ? h('span', { class: 'stat bad' }, ui.icon('warn', { size: 16 }), t('render lag {n}', { n: lagged })) : null,
      missed ? h('span', { class: 'stat bad' }, ui.icon('warn', { size: 16 }), t('encode lag {n}', { n: missed })) : null,
      st.active ? h('span', { class: ['stat', st.skipped && 'bad'] }, `${Math.round(st.kbps || 0)} kb/s · ${t('dropped')} ${st.skipped}/${st.total}`) : null,
    ].filter(Boolean));
  });
}
