// Outputs to Relay (lane W10): in Relay Pro Max (supervised), OBS's landscape and vertical streams go to this server's
// Relay, not to platforms. A card inside the CTD Relay drawer (managed mode only) says so and shows each one's state,
// bitrate and dropped frames. W7 owns the generic Outputs/Stats; this is only the Relay view.
// Data:
//   landscape: the shared store key `stream` {active, reconnecting, kbps, skipped, total} (js/core/obs-state.js)
//   vertical:  obs-websocket GetOutputStatus {outputName: 'vertical_canvas_stream'}, bitrate between two polls
//   the plugin's supervised Send status (loopback SRT into the profile's own inputs), coming in ctd-obs-plugin
//   lucia/supervised-mode, name to be confirmed in its docs/supervised.md: asked once, read-only fallback above.

export const VERTICAL_OUTPUT = 'vertical_canvas_stream'; // Aitum Vertical's stream output in CTD OBS
export const SEND_STATUS_REQUEST = 'GetRelaySendStatus';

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
  function show(r, s) {
    const kind = s.reconnecting ? 'warn' : s.active ? 'ok' : 'idle';
    const word = s.reconnecting ? t('Reconnecting') : s.active ? t('Live to Relay') : t('Off air');
    r.querySelector('.ctd-out-state').replaceChildren(ui.statusPill(kind, word, { 'data-state': s.active ? 'live' : 'stopped' }));
    r.querySelector('[data-stat="bitrate"]').textContent = s.active ? (s.kbps == null ? '…' : kbpsText(s.kbps)) : '—';
    const pct = s.total ? ((s.skipped / s.total) * 100).toFixed(1) : '0.0';
    const dropped = r.querySelector('[data-stat="dropped"]');
    dropped.textContent = s.active || s.total ? `${s.skipped} (${pct}%)` : '—';
    dropped.classList.toggle('ctd-warn-text', s.total > 0 && s.skipped / s.total > 0.01);
  }

  let usingSend = false;
  let landKbps = null;
  let lastLand = null;
  store.on('stream', (s) => {
    if (usingSend || !s) return;
    // obs-state measures kbps between its own polls; the first reading after going live is 0
    landKbps = s.active && lastLand && lastLand.active ? s.kbps : null;
    lastLand = s;
    show(land, { active: s.active, reconnecting: s.reconnecting, kbps: landKbps, skipped: s.skipped || 0, total: s.total || 0 });
  });

  let lastVert = null;
  let vertMissing = false;
  async function loadVertical() {
    if (usingSend) return;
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
      vert.querySelector('.ctd-out-state').replaceChildren(ui.statusPill('idle', has ? t('Off air') : t('No vertical canvas')));
    }
  }

  // the plugin's Send status, once; until it exists, the fallbacks above
  obs.vendor(SEND_STATUS_REQUEST).then((r) => {
    if (!r || r.ok === false || !(r.landscape || r.vertical)) return;
    usingSend = true;
    const conv = (o) => ({ active: !!o.outputActive, reconnecting: !!o.outputReconnecting, kbps: o.kbps ?? null,
      skipped: o.outputSkippedFrames || 0, total: o.outputTotalFrames || 0 });
    if (r.landscape) show(land, conv(r.landscape));
    if (r.vertical) show(vert, conv(r.vertical));
  }, () => {});

  obs.onConnect(loadVertical);
  obs.every(1000, loadVertical);
  obs.on('ctd:OutputStateChanged', (d) => d.canvas === 'vertical' && loadVertical());
  return { el };
}
