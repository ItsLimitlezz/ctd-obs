// Outputs to Relay (lane W10): in Relay Pro Max (supervised), OBS's landscape and vertical streams go to this server's
// Relay, not to platforms. A card inside the CTD Relay drawer (managed mode only) says so and shows each one's state,
// bitrate and dropped frames. W7 owns the generic Outputs/Stats; this is only the Relay view.
// Data:
//   landscape: the shared store key `stream` {active, reconnecting, kbps, skipped, total} (js/core/obs-state.js)
//   vertical:  obs-websocket GetOutputStatus {outputName: 'vertical_canvas_stream'}, bitrate between two polls
// The plugin has no send-status request (ctd-obs-plugin #80, docs/supervised.md): obs-websocket's own output status is
// the source. SendStreamToRelay (points the outputs at the profile's loopback SRT targets) is Relay Pro's job, not ours.

import { fetchSupervisedState, supervisedView } from '../core/supervised-state.js';
import { getVerticalEnabled, onVerticalEnabled } from '../core/vertical-canvas.js';

export const VERTICAL_OUTPUT = 'vertical_canvas_stream'; // Aitum Vertical's stream output in CTD OBS

export function kbpsText(kbps) {
  if (!Number.isFinite(kbps) || kbps <= 0) return '0 kb/s';
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mb/s` : `${Math.round(kbps)} kb/s`;
}

// returns { el }; subscriptions go through ctx, so they end when the drawer closes
export function mountOutputsToRelay(ctx) {
  const { obs, store, ui, t } = ctx;
  const { h } = ui;

  const row = (key, label) => h('li', { class: 'ctd-row ctd-out-row', 'data-out': key },
    h('div', { class: 'row' }, h('strong', {}, label), h('span', { class: 'ctd-out-state' }, ui.statusPill('idle', t('Off air')))),
    h('p', { class: 'dim note ctd-out-detail', hidden: true }),
    h('dl', { class: 'ctd-stats' },
      h('div', {}, h('dt', {}, t('Bitrate')), h('dd', { class: 'num', 'data-stat': 'bitrate' }, '—')),
      h('div', {}, h('dt', {}, t('Dropped')), h('dd', { class: 'num', 'data-stat': 'dropped' }, '—'))));
  const land = row('landscape', t('Landscape (16:9)'));
  const vert = row('vertical', t('Vertical (9:16)'));
  const el = h('section', { class: 'card stack ctd-outputs', id: 'relay-outputs', 'aria-labelledby': 'relay-outputs-title' },
    h('h3', { class: 'section-title', id: 'relay-outputs-title' }, t('Outputs to Relay')),
    h('div', { class: 'row' }, ui.statusPill('ok', t("Going to this server's Relay"), { id: 'outrelay-head' })),
    h('p', { class: 'dim' }, t("On this server, both pictures go to this server's Relay, not straight to platforms. Relay sends them on to your destinations; set those up in Relay.")),
    h('ul', { class: 'ctd-list' }, land, vert));

  // s: {active, reconnecting, kbps (null while measuring), skipped, total}
  // the plugin's GetSupervisedState, when it has it (W0, js/core/supervised-state.js): its state wins over ours
  let supervised = null;
  let vertOff = false; // the vertical canvas switched off (js/core/vertical-canvas.js): Relay makes it from the landscape
  function showState(r, sup, s) {
    const detail = r.querySelector('.ctd-out-detail');
    if (r === vert && vertOff) {
      r.querySelector('.ctd-out-state').replaceChildren(ui.statusPill('idle', t('Vertical is off'), { 'data-state': 'off' }));
      detail.textContent = t('Relay makes the vertical from the landscape picture.');
      detail.hidden = false;
      return;
    }
    if (sup) {
      const v = supervisedView(sup, t);
      r.querySelector('.ctd-out-state').replaceChildren(ui.statusPill(v.kind, v.word, { 'data-state': sup.state }));
      detail.textContent = v.detail;
      detail.hidden = !v.detail;
      return;
    }
    detail.hidden = true;
    // the same words and colours as GetSupervisedState's view, so a stream going out looks the same either way
    const kind = s.reconnecting ? 'warn' : s.active ? 'live' : 'idle';
    const word = s.reconnecting ? t('Reconnecting') : s.active ? t('Sending') : t('Off air');
    r.querySelector('.ctd-out-state').replaceChildren(ui.statusPill(kind, word, { 'data-state': s.active ? 'live' : 'stopped' }));
  }
  function show(r, s) {
    showState(r, supervised && supervised[r.dataset.out], s);
    r.querySelector('[data-stat="bitrate"]').textContent = s.active ? (s.kbps == null ? '…' : kbpsText(s.kbps)) : '—';
    const pct = s.total ? ((s.skipped / s.total) * 100).toFixed(1) : '0.0';
    const dropped = r.querySelector('[data-stat="dropped"]');
    dropped.textContent = s.active || s.total ? `${s.skipped} (${pct}%)` : '—';
    dropped.classList.toggle('ctd-warn-text', s.total > 0 && s.skipped / s.total > 0.01);
  }

  let landKbps = null;
  let lastLand = null;
  store.on('stream', (s) => {
    if (!s) return;
    // obs-state measures kbps between its own polls; the first reading after going live is 0
    landKbps = s.active && lastLand && lastLand.active ? s.kbps : null;
    lastLand = s;
    show(land, { active: s.active, reconnecting: s.reconnecting, kbps: landKbps, skipped: s.skipped || 0, total: s.total || 0 });
  });

  let lastVert = null;
  let vertMissing = false;
  async function loadVertical() {
    try {
      const s = await obs.call('GetOutputStatus', { outputName: VERTICAL_OUTPUT });
      vertMissing = false;
      const now = performance.now();
      let kbps = null;
      if (s.outputActive && lastVert && s.outputBytes >= lastVert.bytes && now > lastVert.at)
        kbps = ((s.outputBytes - lastVert.bytes) * 8) / (now - lastVert.at);
      lastVert = s.outputActive ? { bytes: s.outputBytes || 0, at: now } : null;
      show(vert, { active: !!s.outputActive, reconnecting: !!s.outputReconnecting, kbps,
        skipped: s.outputSkippedFrames || 0, total: s.outputTotalFrames || 0 });
    } catch {
      // not made yet (never ran since OBS started), or no vertical canvas: say which
      if (vertMissing) return;
      vertMissing = true;
      lastVert = null;
      let has = false;
      try {
        has = ((await obs.vendor('GetProgramScenes')).scenes || []).some((c) => c.canvas === 'vertical');
      } catch {
        // no plugin
      }
      if (vertOff || (supervised && supervised.vertical)) showState(vert, supervised && supervised.vertical, {});
      else vert.querySelector('.ctd-out-state').replaceChildren(ui.statusPill('idle', has ? t('Off air') : t('No vertical canvas')));
    }
  }

  let lastLandShown = { active: false, reconnecting: false, skipped: 0, total: 0, kbps: null };
  async function loadSupervised() {
    vertOff = (await getVerticalEnabled(obs)) === false;
    supervised = await fetchSupervisedState(obs);
    const s = store.get('stream') || {};
    lastLandShown = { active: !!s.active, reconnecting: !!s.reconnecting, kbps: landKbps, skipped: s.skipped || 0, total: s.total || 0 };
    showState(land, supervised && supervised.landscape, lastLandShown);
    if (supervised && supervised.vertical) showState(vert, supervised.vertical, {});
  }

  obs.onConnect(loadVertical);
  obs.every(1000, loadVertical);
  obs.onConnect(loadSupervised);
  obs.every(2000, loadSupervised);
  obs.on('ctd:OutputStateChanged', (d) => d.canvas === 'vertical' && loadVertical());
  onVerticalEnabled(obs, (on) => {
    vertOff = !on;
    showState(vert, supervised && supervised.vertical, {});
    loadVertical();
  });
  return { el };
}

// Its own nav panel in Relay Pro Max (config.json supervised): hidden everywhere else (panel.when). Where only the
// plugin says managed (no config.json), the CTD Relay drawer shows the same card instead.
export const panel = {
  id: 'outputs-relay',
  title: 'Outputs to Relay',
  shortTitle: 'Outputs',
  icon: 'signal',
  area: 'nav',
  order: 65,
  // shown only when supervised, and Relay Max hides it there too (ONE-APP.md: Relay owns the link and the destinations).
  // Kept registered: the CTD Relay drawer's managed-mode card (standalone, plugin says managed) still opens it.
  when: () => false,
  mount(el, ctx) {
    const { el: card } = mountOutputsToRelay(ctx);
    // the drawer already says "Outputs to Relay": the card's own heading only labels it for assistive tech here
    card.querySelector('.section-title').classList.add('sr-only');
    el.append(ctx.ui.h('div', { class: 'stack ctd-panel', id: 'outputs-relay' }, card));
  },
};
