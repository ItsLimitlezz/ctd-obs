// Feeds and sync (lane W10), like the desktop Feeds dock: CTD Live / CTD Relay Feed sources with their state and
// Reconnect, then sync groups with Sync all and per-source nudges, plus timecode sync state (CTD OBS F6).
// Vendor requests: GetFeeds, ReconnectFeed, GetSyncGroups, SyncGroupNow, NudgeSyncSource;
// events FeedStateChanged, SyncStatusChanged.

import { words } from '../core/words.js';

const FEED_STATE = {
  LIVE: ['ok', 'Receiving'], // a feed arriving, not on air: "Live" is kept for what goes out (W8 B-9)
  CONNECTING: ['warn', 'Connecting'],
  RECONNECTING: ['warn', 'Reconnecting'],
  STALLED: ['error', 'Stalled'],
  'NO SIGNAL': ['error', 'No signal'],
  DISCONNECTED: ['idle', 'Not in a live scene'],
  STOPPED: ['idle', 'Stopped'],
};

const MEMBER_STATE = {
  locked: ['ok', 'Locked'],
  measuring: ['warn', 'Measuring'],
  adjusting: ['warn', 'Adjusting'],
  'no-timecode': ['idle', 'No timecode'],
  freewheel: ['error', 'Lost timecode'],
  'at-max': ['error', 'Needs more delay'],
};

// why a member isn't measured, in plain words (F6 `reason`)
const REASON = {
  'by-hand': 'Its delay is set by hand.',
  'timecode-off': 'Timecode is turned off for this source.',
  'no-timecode': 'No timecode is coming in.',
  'relay-sees-none': 'CTD Relay sees no timecode in this feed.',
  'relay-sees-sei': 'CTD Relay sees timecode in the video, but this source reads it from audio.',
  'feed-offline': 'The feed is offline.',
};

const FRAME_MS = 1000 / 30; // a nudge step: about a frame; the plugin clamps to ±5000 ms

export const panel = {
  id: 'feeds',
  title: 'Feeds',
  icon: 'feeds',
  area: 'nav',
  order: 70,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const feedsBox = h('div', { id: 'feeds', 'aria-live': 'polite' }, ui.skeleton());
    const syncBox = h('div', { id: 'sync', class: 'stack' });
    el.append(h('div', { class: 'stack ctd-panel' },
      h('h3', { class: 'section-title' }, t('Feeds')), feedsBox,
      h('h3', { class: 'section-title' }, t('Sync groups')), syncBox));
    let feedSig = null;
    let syncSig = null;

    // ---- feeds
    function renderFeeds(feeds) {
      if (!feeds.length) {
        feedsBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No feeds yet'),
          text: t('Add a CTD Live or CTD Relay Feed source to a scene and it shows here.') }));
        return;
      }
      feedsBox.replaceChildren(h('ul', { class: 'ctd-list' }, feeds.map((f) => {
        const [kind, word] = FEED_STATE[f.state] || ['idle', f.state || 'Unknown'];
        const meta = [
          f.width ? `${f.width}×${f.height} · ${Number(f.fps || 0).toFixed(2)} fps` : '',
          f.decoder || '',
          f.latencyMs ? t('{ms} ms latency', { ms: Math.round(f.latencyMs) }) : '',
          f.timecode ? `TC ${f.timecode}${f.timecodeLocked === false ? ` ${t('(not locked)')}` : ''}` : '',
        ].filter(Boolean);
        return h('li', { class: 'ctd-row', 'data-feed': f.sourceName },
          h('div', { class: 'ctd-row-main' },
            h('div', { class: 'row' }, h('strong', { class: 'ctd-name' }, f.sourceName),
              ui.statusPill(kind, t(word), { 'data-state': f.state })),
            meta.length ? h('div', { class: 'ctd-meta' }, meta.map((m) => h('span', { class: /\d/.test(m) ? 'num' : '' }, m))) : null),
          ui.button({ label: t('Reconnect'), icon: 'refresh', attrs: { 'aria-label': t('Reconnect {name}', { name: f.sourceName }) },
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              await ui.attempt(() => obs.vendor('ReconnectFeed', { sourceName: f.sourceName }), t('Reconnect'));
              ui.toast(t('Reconnecting {name}', { name: f.sourceName }), 'info');
              refresh(true);
            } }));
      })));
    }

    // ---- sync groups
    function renderSync(groups) {
      if (!groups.length) {
        syncBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No sync groups'),
          text: t("Put feeds in a sync group (in a source's CTD settings) to line them up by timecode.") }));
        return;
      }
      syncBox.replaceChildren(
        h('p', { class: 'dim' }, t('Sync groups line feeds up by timecode. While you are live, new delays wait for Sync all, so nothing jumps on air.')),
        ...groups.map(groupCard));
    }

    function groupCard(g) {
      const members = g.members || [];
      const pending = typeof g.pending === 'number' ? g.pending : members.filter((m) => m.pendingDelayMs !== undefined).length;
      const mode = g.autoSync ? t('Auto sync') : g.live ? t('Live: changes wait for Sync all') : t('Changes apply at once');
      return h('div', { class: 'card stack', 'data-group': g.name },
        h('div', { class: 'row' }, h('strong', { class: 'ctd-name' }, g.name), ui.badge(mode), h('span', { class: 'spacer' }),
          ui.button({ variant: pending ? 'primary' : 'secondary', disabled: !pending, attrs: { 'data-sync-all': g.name },
            label: pending ? t('Sync all ({n})', { n: pending }) : t('In sync'),
            onclick: async () => {
              const r = await ui.attempt(() => obs.vendor('SyncGroupNow', { group: g.name }), t('Sync all'));
              if (r && r.ok === false) ui.toast(r.error, 'error');
              else if (r) ui.toast(t('Synced {name}', { name: g.name }), 'ok');
              refresh(true);
            } })),
        h('ul', { class: 'ctd-list' }, members.map(memberRow)));
    }

    function memberRow(m) {
      const [kind, word] = MEMBER_STATE[m.state] || (m.kind === 'local' ? ['idle', 'By hand'] : ['idle', m.state || '—']);
      const reason = REASON[m.reason] || '';
      return h('li', { class: 'ctd-row', 'data-member': m.sourceName },
        h('div', { class: 'ctd-row-main' },
          h('div', { class: 'row' }, h('strong', { class: 'ctd-name' }, m.sourceName),
            m.reference ? ui.badge(t('Reference'), 'accent') : null,
            ui.statusPill(kind, t(word), { 'data-state': m.state || '' })),
          h('div', { class: 'ctd-meta' },
            m.timecode ? h('span', { class: 'num' }, `TC ${m.timecode}`) : null,
            h('span', { class: 'num' }, t('Delay {ms} ms', { ms: Math.round(m.delayMs || 0) })),
            m.pendingDelayMs !== undefined ? h('span', { class: 'num ctd-warn-text' }, t('→ {ms} ms waiting', { ms: Math.round(m.pendingDelayMs) })) : null,
            reason ? h('span', {}, t(reason)) : null)),
        m.kind === 'local' ? nudger(m) : null);
    }

    function nudger(m) {
      const value = Math.round(m.nudgeMs || 0);
      const send = async (dir) => {
        const next = Math.max(-5000, Math.min(5000, Math.round(value + dir * FRAME_MS)));
        const r = await ui.attempt(() => obs.vendor('NudgeSyncSource', { sourceName: m.sourceName, nudgeMs: next }), t('Nudge'));
        if (r && r.ok === false) ui.toast(r.error, 'error');
        refresh(true);
      };
      return h('div', { class: 'ctd-nudge', role: 'group', 'aria-label': t('Nudge {name}', { name: m.sourceName }) },
        ui.iconButton({ icon: 'minus', variant: 'secondary', label: t('{name}: one frame earlier', { name: m.sourceName }), attrs: { 'data-nudge': '-1' }, onclick: () => send(-1) }),
        h('output', { class: 'num ctd-nudge-value', 'aria-live': 'polite' }, `${value > 0 ? '+' : ''}${value} ms`),
        ui.iconButton({ icon: 'plus', variant: 'secondary', label: t('{name}: one frame later', { name: m.sourceName }), attrs: { 'data-nudge': '1' }, onclick: () => send(1) }),
        m.atLimit ? h('span', { class: 'ctd-warn-text' }, t('At the limit (±5 s)')) : null);
    }

    // ---- data
    async function refresh(force = false) {
      try {
        const r = await obs.vendor('GetFeeds');
        const sig = JSON.stringify(r.feeds || []);
        if (force || sig !== feedSig) {
          feedSig = sig;
          renderFeeds(r.feeds || []);
        }
      } catch {
        if (feedSig !== 'missing') {
          feedSig = 'missing';
          feedsBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No feeds'), text: words.noPlugin() }));
        }
      }
      try {
        const r = await obs.vendor('GetSyncGroups');
        const sig = JSON.stringify(r.groups || []);
        if (force || sig !== syncSig) {
          syncSig = sig;
          renderSync(r.groups || []);
        }
      } catch {
        if (syncSig !== 'missing') {
          syncSig = 'missing';
          syncBox.replaceChildren();
        }
      }
    }

    obs.on('ctd:FeedStateChanged', () => refresh());
    obs.on('ctd:SyncStatusChanged', () => refresh());
    obs.onConnect(() => refresh(true));
    obs.every(2000, () => refresh());
  },
};
