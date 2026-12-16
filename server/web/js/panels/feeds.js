// Feeds and sync: CTD Live / CTD Relay Feed sources (state, picture, decoder, reconnect) and sync groups.

export const panel = {
  id: 'feeds',
  title: 'Feeds',
  icon: 'feeds',
  area: 'nav',
  order: 70,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const feedsBox = h('div', { id: 'feeds' }, ui.skeleton());
    const syncBox = h('div', { id: 'sync', class: 'stack' });
    el.append(h('div', { class: 'stack' }, h('h3', { class: 'section-title' }, t('Feeds')), feedsBox, h('h3', { class: 'section-title' }, t('Sync')), syncBox));
    const KIND = { LIVE: 'ok', 'NO SIGNAL': 'error', CONNECTING: 'warn', locked: 'ok', waiting: 'warn' };

    async function loadFeeds() {
      let r;
      try {
        r = await obs.vendor('GetFeeds');
      } catch {
        feedsBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No feeds'), text: t('This CTD OBS has no CTD plugin.') }));
        return;
      }
      const feeds = r.feeds || [];
      if (!feeds.length) feedsBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No CTD Live or CTD Relay Feed sources.') }));
      else feedsBox.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
        h('thead', {}, h('tr', {}, ...[t('Source'), t('State'), t('Picture'), t('Decoder'), ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, ...feeds.map((f) => h('tr', { 'data-feed': f.sourceName },
          h('td', {}, f.sourceName),
          h('td', { class: `state-${f.state}` }, ui.statusPill(KIND[f.state] || 'idle', f.state)),
          h('td', { class: 'num' }, f.width ? `${f.width}×${f.height} ${Number(f.fps || 0).toFixed(2)}` : ''),
          h('td', {}, f.decoder || ''),
          h('td', {}, ui.button({ size: 'sm', label: t('Reconnect'), icon: 'refresh',
            onclick: () => ui.attempt(() => obs.vendor('ReconnectFeed', { sourceName: f.sourceName }), t('Reconnect')) }))))))));
      loadSync();
    }

    async function loadSync() {
      let r;
      try {
        r = await obs.vendor('GetSyncGroups');
      } catch {
        return;
      }
      const groups = r.groups || [];
      if (!groups.length) return syncBox.replaceChildren(ui.empty({ icon: 'feeds', title: t('No sync groups') }));
      syncBox.replaceChildren(...groups.map((g) => {
        const pending = (g.members || []).filter((m) => m.pendingDelayMs !== undefined).length;
        return h('div', { class: 'card stack', 'data-group': g.name },
          h('div', { class: 'row' }, h('strong', {}, t('Sync group {name}', { name: g.name })),
            h('span', { class: 'dim' }, g.autoSync ? t('auto-sync') : g.live ? t('live: changes wait') : ''),
            h('span', { class: 'spacer' }),
            ui.button({ size: 'sm', label: t('Sync all ({n})', { n: pending }), disabled: !pending,
              onclick: () => ui.attempt(() => obs.vendor('SyncGroupNow', { group: g.name }), t('Sync all')) })),
          h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('tbody', {}, ...(g.members || []).map((m) => h('tr', {},
            h('td', {}, m.sourceName, m.reference ? ` ${t('(reference)')}` : ''),
            h('td', { class: `state-${m.state}` }, m.state || ''),
            h('td', { class: 'num' }, m.timecode || ''),
            h('td', { class: 'num' }, `${Math.round(m.delayMs || 0)} ms`),
            h('td', {}, m.kind === 'local'
              ? h('span', { class: 'row' }, ui.iconButton({ icon: 'minus', label: t('Earlier by a frame'), onclick: () => nudge(m, -1) }),
                h('span', { class: 'num' }, `${m.nudgeMs || 0}`),
                ui.iconButton({ icon: 'plus', label: t('Later by a frame'), onclick: () => nudge(m, 1) }))
              : '')))))));
      }));
    }

    function nudge(member, dir) {
      const step = 1000 / 30; // about a frame; the plugin clamps to ±5000 ms
      const next = Math.round((member.nudgeMs || 0) + dir * step);
      ui.attempt(() => obs.vendor('NudgeSyncSource', { sourceName: member.sourceName, nudgeMs: next }), t('Nudge')).then(loadSync);
    }

    obs.on('ctd:FeedStateChanged', loadFeeds);
    obs.on('ctd:SyncStatusChanged', loadSync);
    obs.onConnect(loadFeeds);
    obs.every(2000, loadFeeds);
  },
};
