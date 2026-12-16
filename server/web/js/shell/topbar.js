// The top bar: wordmark, connection, CPU/FPS, on-air status, Start/Stop streaming and recording (with confirms),
// shortcuts and sign-out. Going live and stopping always ask first; nothing here can cut the show by accident.

import * as ui from '../ui/index.js';
import { t } from '../core/i18n.js';
import { timecode, fmtBytes } from '../core/format.js';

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

  let busy = false;
  const guard = (fn) => async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } finally {
      busy = false;
    }
  };

  stream.el.addEventListener('click', guard(async () => {
    const live = (store.get('stream') || {}).active;
    const ok = live
      ? await ui.confirm({ title: t('Stop streaming?'), text: t('Viewers lose the stream until you go live again.'), confirmLabel: t('Stop streaming'), danger: true })
      : await ui.confirm({ title: t('Go live?'), text: t('Start streaming Program to your stream service now.'), confirmLabel: t('Go live') });
    if (!ok) return;
    await ui.attempt(() => obs.call(live ? 'StopStream' : 'StartStream'), live ? t('Stop streaming') : t('Start streaming'));
  }));
  record.el.addEventListener('click', guard(async () => {
    const on = (store.get('record') || {}).active;
    if (on && !(await ui.confirm({ title: t('Stop recording?'), text: t('The recording file is closed.'), confirmLabel: t('Stop recording'), danger: true }))) return;
    await ui.attempt(() => obs.call(on ? 'StopRecord' : 'StartRecord'), on ? t('Stop recording') : t('Start recording'));
  }));

  const renderOnair = () => {
    const s = store.get('stream') || {};
    const r = store.get('record') || {};
    document.body.classList.toggle('on-air', !!s.active);
    // connection lost: what we last knew may be stale, so say "unknown" instead of counting on
    if (store.get('connection') !== 'connected' && store.get('signedIn')) {
      onair.replaceChildren(...[
        s.active ? ui.statusPill('unknown', `${t('LIVE')} ?`, { id: 'live-pill', 'data-tip': t('Status unknown: reconnecting') }) : null,
        r.active ? ui.statusPill('unknown', `${t('REC')} ?`, { id: 'rec-pill', 'data-tip': t('Status unknown: reconnecting') }) : null,
      ].filter(Boolean));
      return;
    }
    onair.replaceChildren(...[
      s.active ? ui.statusPill(s.reconnecting ? 'warn' : 'live', s.reconnecting ? t('RECONNECTING') : `${t('LIVE')} ${timecode(s.timecode)}`, { id: 'live-pill' }) : null,
      r.active ? ui.statusPill(r.paused ? 'paused' : 'rec', `${r.paused ? t('PAUSED') : t('REC')} ${timecode(r.timecode)}`, { id: 'rec-pill', 'data-tip': fmtBytes(r.bytes) }) : null,
    ].filter(Boolean));
  };
  store.on('connection', () => renderOnair());
  store.on('stream', (s) => {
    stream.set(s.active ? t('Stop streaming') : t('Start streaming'), s.active);
    renderOnair();
  });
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
