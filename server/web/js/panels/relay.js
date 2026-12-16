// CTD Relay: pairing (address, code to approve in CTD Relay), link state and the Relay profile.
// The pairing code is shown on screen only; it never goes to a log, a URL or a toast.

export const panel = {
  id: 'relay',
  title: 'CTD Relay',
  icon: 'relay',
  area: 'nav',
  order: 60,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const box = h('div', { id: 'relay', class: 'stack' }, ui.skeleton());
    el.append(box);
    let busy = false;
    let editing = false;
    const KIND = { connected: 'ok', pairing: 'warn', error: 'error', disconnected: 'idle' };

    async function load() {
      if (busy || editing) return;
      let s;
      try {
        s = await obs.vendor('GetRelayStatus');
      } catch {
        box.replaceChildren(ui.empty({ icon: 'relay', title: t('No CTD Relay connection to manage'), text: t('This CTD OBS has no CTD Relay plugin.') }));
        return;
      }
      const address = ui.textInput({ id: 'relay-server', label: t("CTD Relay's address"), value: s.server || '', placeholder: 'relay.example:30080' });
      address.addEventListener('focus', () => (editing = true));
      address.addEventListener('blur', () => setTimeout(() => (editing = false), 200));
      const state = h('span', { id: 'relay-link', class: `state-${s.link}` }, s.link);
      const rows = [
        h('div', { class: 'row' }, ui.statusPill(KIND[s.link] || 'idle', ''), state),
        s.message ? h('p', { class: 'dim' }, s.message) : null,
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'relay-server' }, t("CTD Relay's address")),
          h('div', { class: 'row' }, address, ui.button({ id: 'relay-save', label: t('Save'),
            onclick: () => call('SetRelayServer', { server: address.value.trim() }, t('Address saved')) }))),
      ];
      if (s.pairingPending) {
        rows.push(h('p', {}, t('Approve this code in CTD Relay:')), h('div', { class: 'code', id: 'relay-code' }, s.pairingCode));
        if (s.approveUrl) rows.push(h('a', { href: s.approveUrl, target: '_blank', rel: 'noopener noreferrer', id: 'relay-approve', class: 'link' }, t('Open CTD Relay to approve')));
      }
      const buttons = h('div', { class: 'row' });
      if (s.link !== 'connected' || s.pairingPending)
        buttons.append(ui.button({ id: 'relay-pair', variant: 'primary', icon: 'link', label: s.pairingPending ? t('New code') : t('Pair'),
          onclick: () => call('StartRelayPairing', {}, t('Pairing started')) }));
      if (s.link === 'connected' || s.link === 'error')
        buttons.append(ui.button({ id: 'relay-disconnect', variant: 'danger', label: t('Disconnect'), onclick: async () => {
          if (await ui.confirm({ title: t('Forget this CTD Relay pairing?'), text: t('CTD OBS stops talking to CTD Relay until you pair again.'), confirmLabel: t('Disconnect'), danger: true }))
            call('DisconnectRelay', {}, t('Disconnected'));
        } }));
      rows.push(buttons);
      if (s.link === 'connected' && (s.profiles || []).length) {
        const select = ui.select({ id: 'relay-profile', label: t('Profile'), disabled: !!s.profileLocked, value: s.profileId,
          options: [{ value: '', label: t('Choose a profile…') }, ...s.profiles.map((p) => ({ value: p.id, label: `${p.name}${p.status ? ` (${p.status})` : ''}` }))],
          onchange: (v) => call('SetRelayProfile', { profileId: v }, t('Profile chosen')) });
        rows.push(ui.field({ label: t('Profile'), control: select }));
      }
      box.replaceChildren(...rows.filter(Boolean));
    }

    async function call(type, data, done) {
      busy = true;
      editing = false;
      try {
        const r = await obs.vendor(type, data);
        if (r.ok === false) ui.toast(r.error || t('{type} failed', { type }), 'error');
        else ui.toast(done, 'ok');
      } catch (err) {
        ui.toast(`${type}: ${err.message}`, 'error');
      } finally {
        busy = false;
        load();
      }
    }
    obs.onConnect(load);
    obs.every(2000, load);
  },
};
