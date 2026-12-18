// CTD Relay (lane W10): whether this OBS is paired with CTD Relay, pairing it, and this OBS's profile.
// Vendor requests as shipped in ctd-obs-plugin #76 (docs/ctd/headless.md): GetRelayStatus, SetRelayServer,
// StartRelayPairing, SetRelayProfile, DisconnectRelay. There is no "cancel a pairing" (an unapproved code just runs out
// in Relay; a re-pair keeps the old token until the new code is approved) and no status event, so GetRelayStatus is
// polled every 2 s while pairing and every 5 s otherwise.
//
// Relay Pro Max (supervised): store.supervised (config.json) or GetRelayStatus managed: true. OBS is already linked to
// this server's Relay: "Linked to this server's Relay", the profile read-only, and the outputs going to that Relay.
// No changing request is sent there (the plugin refuses them: "managed by Relay Pro").
//
// No token ever reaches the page. The pairing code is shown only while pairing, never logged or put in a toast, and
// leaves the DOM when pairing ends; data-private lets screenshot tooling mask it.

import { mountOutputsToRelay } from './outputs-relay.js';

const LINK = {
  disconnected: ['idle', 'Not paired'],
  pairing: ['warn', 'Waiting for approval'],
  connected: ['ok', 'Paired'],
  error: ['error', 'Problem'],
};

export const panel = {
  id: 'relay',
  title: 'CTD Relay',
  icon: 'relay',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; Relay owns the link and the pairing
  when: (store) => !store.get('supervised'),
  order: 60,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const box = h('div', { id: 'relay', class: 'stack ctd-panel' }, ui.skeleton());
    el.append(box);
    let status = null;
    let sig = '';
    let mode = ''; // 'pair' | 'managed' | 'missing'
    let busy = false;
    let outputs = null; // the Outputs to Relay card, in managed mode (kept across redraws)

    const managed = () => !!(store.get('supervised') || (status && status.managed));
    const typing = () => {
      const a = document.activeElement;
      return !!(a && box.contains(a) && /^(INPUT|SELECT)$/.test(a.tagName));
    };
    const linkPill = (kind, text, link) => ui.statusPill(kind, text, { id: 'relay-link', 'data-link': link });

    // ---- Relay Pro Max: linked by the server itself, read-only
    function managedView() {
      const s = status;
      const linked = s.link === 'connected';
      const p = (s.profiles || []).find((x) => x.id === s.profileId);
      // supervised: Outputs to Relay is its own panel; managed only (no config.json): the card goes here
      const supervised = !!store.get('supervised');
      if (!supervised && !outputs) outputs = mountOutputsToRelay(ctx);
      return [
        h('div', { class: 'row' }, linked
          ? linkPill('ok', t("Linked to this server's Relay"), s.link)
          : linkPill(s.link === 'error' ? 'error' : 'warn', t("Linking to this server's Relay…"), s.link)),
        h('p', { class: 'dim' }, t("This OBS runs inside Relay Pro Max, so it's already linked to this server's Relay. There's nothing to pair.")),
        linked ? h('div', { class: 'field' },
          h('span', { class: 'field-label', id: 'relay-profile-label' }, t("This OBS's profile")),
          h('output', { class: 'ctd-readonly', id: 'relay-profile-name', 'aria-labelledby': 'relay-profile-label' },
            p ? `${p.name}${p.live ? ` · ${t('live')}` : ''}` : t('Not chosen yet')),
          h('span', { class: 'field-hint' }, t('Relay Pro picks this profile. Change it in Relay Pro.'))) : null,
        !linked && s.message ? h('p', { class: 'dim', id: 'relay-message' }, s.message) : null,
        supervised
          ? ui.button({ id: 'relay-open-outputs', icon: 'signal', label: t('Outputs to Relay'), onclick: () => (ctx.openPanel || ctx.open)('outputs-relay') })
          : outputs.el,
      ];
    }

    // ---- standalone: pair with any CTD Relay
    function pairView() {
      const s = status;
      const [kind, word] = LINK[s.link] || LINK.error;
      const rows = [h('div', { class: 'row' }, linkPill(kind, t(word), s.link),
        s.server && s.link !== 'disconnected' ? h('span', { class: 'num dim', id: 'relay-server-shown' }, s.server) : null)];
      if (s.message && s.link !== 'connected') rows.push(h('p', { class: 'dim', id: 'relay-message' }, s.message));
      if (s.pairingPending) rows.push(pairingBox());
      else if (s.link === 'connected') {
        rows.push(profilePicker(),
          h('div', { class: 'row' },
            ui.button({ id: 'relay-repair', icon: 'link', label: t('Re-pair'), onclick: repair }),
            ui.button({ id: 'relay-disconnect', variant: 'danger', label: t('Unpair'), onclick: unpair })),
          h('p', { class: 'note dim' }, t('Re-pair if CTD Relay was reset or this OBS was removed there. Unpair forgets this CTD Relay.')));
      } else rows.push(addressForm());
      return rows;
    }

    function addressForm() {
      const input = ui.textInput({ id: 'relay-server', label: t('CTD Relay address'), value: status.server || '',
        placeholder: 'relay.example.com', autocomplete: 'off' });
      input.setAttribute('inputmode', 'url');
      return h('form', { class: 'stack', onsubmit: (e) => {
        e.preventDefault();
        pair(input.value.trim());
      } },
      ui.field({ label: t('CTD Relay address'), control: input,
        hint: t('The address you open CTD Relay at, like relay.example.com or relay.example.com:30080. Pairing gives you a code to approve in CTD Relay.') }),
      h('div', { class: 'row' }, ui.button({ id: 'relay-pair', type: 'submit', variant: 'primary', icon: 'link',
        label: status.link === 'error' ? t('Try again') : t('Pair') })));
    }

    function pairingBox() {
      const s = status;
      const repairing = s.link === 'connected'; // the old token keeps working until the new code is approved
      return h('div', { class: 'stack', id: 'relay-pairing' },
        h('p', { class: 'ctd-step' }, t('Approve this code in CTD Relay:')),
        h('output', { class: 'code ctd-code', id: 'relay-code', 'data-private': 'true', 'aria-label': t('Pairing code') }, s.pairingCode || '…'),
        s.approveUrl && /^https?:\/\//i.test(s.approveUrl)
          ? h('a', { class: 'btn btn-primary ctd-approve', id: 'relay-approve', href: s.approveUrl, target: '_blank', rel: 'noopener noreferrer' },
            ui.icon('link'), h('span', { class: 'btn-label' }, t('Open CTD Relay to approve')))
          : null,
        h('p', { class: 'note dim' }, repairing
          ? t('This updates by itself once the code is approved. Until then, the current pairing keeps working.')
          : t('This updates by itself once the code is approved. A code nobody approves runs out on its own.')),
        h('div', { class: 'row' },
          ui.button({ id: 'relay-newcode', icon: 'refresh', label: t('Get a new code'), onclick: () => run('StartRelayPairing', {}, t('New code')) }),
          repairing
            ? ui.button({ id: 'relay-disconnect', variant: 'danger', label: t('Unpair'), onclick: unpair })
            : ui.button({ id: 'relay-disconnect', variant: 'ghost', label: t('Disconnect'), onclick: () => run('DisconnectRelay', {}, t('Disconnected')) })));
    }

    function profilePicker() {
      const s = status;
      const profiles = s.profiles || [];
      if (!profiles.length) return h('p', { class: 'dim', id: 'relay-noprofiles' }, t('CTD Relay has no profiles yet. Make one in CTD Relay, then pick it here.'));
      const select = ui.select({ id: 'relay-profile', label: t("This OBS's profile"), disabled: !!s.profileLocked, value: s.profileId || '',
        options: [{ value: '', label: t('Choose a profile…'), disabled: true },
          ...profiles.map((p) => ({ value: p.id, label: `${p.name}${p.live ? ` · ${t('live')}` : p.status ? ` · ${p.status}` : ''}` }))],
        onchange: (v) => v && run('SetRelayProfile', { profileId: v }, t('Profile chosen')) });
      return ui.field({ label: t("This OBS's profile"), control: select, hint: s.profileLocked
        ? t('This pairing is for one profile only, so it is set in CTD Relay.')
        : t('The CTD Relay profile this OBS streams with: its destinations, titles and feeds.') });
    }

    // ---- actions
    async function run(type, data, done) {
      if (busy || managed()) return false; // never a changing request in managed mode
      busy = true;
      try {
        const r = await obs.vendor(type, data);
        if (r && r.ok === false) {
          ui.toast(r.error || t('{type} failed', { type }), 'error');
          return false;
        }
        if (done) ui.toast(done, 'ok');
        return true;
      } catch (err) {
        ui.toast(`${type}: ${err.message}`, 'error');
        return false;
      } finally {
        busy = false;
        load(true);
      }
    }

    async function pair(address) {
      if (!address) {
        ui.toast(t("Type CTD Relay's address first"), 'error');
        box.querySelector('#relay-server')?.focus();
        return;
      }
      if (address !== (status.server || '') && !(await run('SetRelayServer', { server: address }))) return;
      await run('StartRelayPairing', {}, t('Pairing started'));
    }

    async function repair() {
      if (await ui.confirm({ title: t('Pair with CTD Relay again?'), text: t('You will approve a new code in CTD Relay. The current pairing keeps working until then.'), confirmLabel: t('Re-pair') }))
        run('StartRelayPairing', {}, t('Pairing started'));
    }

    async function unpair() {
      if (await ui.confirm({ title: t('Unpair from CTD Relay?'), text: t('This OBS stops using its CTD Relay profile until you pair again.'), confirmLabel: t('Unpair'), danger: true }))
        run('DisconnectRelay', {}, t('Unpaired'));
    }

    // ---- data
    let pollMs = 0;
    let stopPoll = null;
    function poll(ms) {
      if (ms === pollMs) return;
      if (stopPoll) stopPoll();
      pollMs = ms;
      stopPoll = obs.every(ms, () => load());
    }

    async function load(force = false) {
      let s;
      try {
        s = await obs.vendor('GetRelayStatus');
      } catch {
        if (mode !== 'missing') {
          mode = 'missing';
          sig = '';
          box.replaceChildren(ui.empty({ icon: 'relay', title: t('No CTD Relay connection to manage'), text: t('This CTD OBS has no CTD Relay plugin.') }));
        }
        return;
      }
      const next = JSON.stringify(s);
      poll(s.pairingPending || s.link === 'pairing' ? 2000 : 5000);
      if (!force && next === sig) return;
      // don't redraw under someone typing the address or choosing a profile, unless the link itself changed
      if (!force && typing() && status && status.link === s.link) return;
      sig = next;
      status = s;
      mode = managed() ? 'managed' : 'pair';
      box.replaceChildren(...(mode === 'managed' ? managedView() : pairView()).filter(Boolean));
    }

    obs.onConnect(() => load(true));
    store.on('supervised', () => status && load(true));
    poll(5000);
  },
  unmount() {
    // ctx subscriptions (polls, store) are undone by the shell; the pairing code went with the drawer's DOM
  },
};
