// Settings (a drawer, like OBS's Settings window). Today: Stream. Output, Audio, Video and Advanced come as
// their own tabs (docs/ctd/web-ui.md → "Settings tabs"); a tab only appears once it fully works.

export const panel = {
  id: 'settings',
  title: 'Settings',
  icon: 'settings',
  area: 'nav',
  order: 10,
  mount(el, ctx) {
    const { ui, t } = ctx;
    const tabs = ui.tabs({ label: t('Settings'), tabs: [{ id: 'settings-stream', label: t('Stream'), render: (box) => streamTab(box, ctx) }] });
    el.append(tabs.el);
  },
};

function streamTab(box, { obs, store, ui, t }) {
  const { h } = ui;
  async function load() {
    const r = await ui.attempt(() => obs.call('GetStreamServiceSettings'), t('Stream settings'));
    if (!r) return;
    const settings = r.streamServiceSettings || {};
    const custom = r.streamServiceType === 'rtmp_custom' || r.streamServiceType === 'whip_custom';
    const rows = [h('dl', { class: 'kv' }, h('dt', {}, t('Service')), h('dd', {}, settings.service || r.streamServiceType || ''))];
    if (custom) {
      const server = ui.textInput({ id: 'stream-server', label: t('Server'), value: settings.server || '', placeholder: 'rtmp://…' });
      const key = ui.secretInput({ id: 'stream-key', label: t('Stream key'), value: settings.key || '' });
      rows.push(
        ui.field({ label: t('Server'), control: server }),
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'stream-key' }, t('Stream key')), key.el,
          h('span', { class: 'field-hint' }, t('Kept secret: never shown in logs or screenshots.'))),
        h('div', { class: 'row' }, ui.button({ id: 'stream-save', label: t('Save'), variant: 'primary', onclick: async () => {
          if ((store.get('stream') || {}).active) return ui.toast(t('Stop streaming before changing where it goes'), 'error');
          const ok = await ui.attempt(() => obs.call('SetStreamServiceSettings', {
            streamServiceType: r.streamServiceType,
            streamServiceSettings: { ...settings, server: server.value.trim(), key: key.input.value.trim() },
          }), t('Save'));
          if (ok) ui.toast(t('Stream settings saved'), 'ok');
        } })));
    } else {
      rows.push(h('p', { class: 'dim' }, t('Set by the service (for CTD Relay, pick the profile in CTD Relay).')),
        ui.button({ label: t('Use a custom server'), onclick: async () => {
          if ((store.get('stream') || {}).active) return ui.toast(t('Stop streaming first'), 'error');
          if (!(await ui.confirm({ title: t('Use a custom server?'), text: t('Stream to a custom server instead of the service.'), confirmLabel: t('Use a custom server') }))) return;
          await ui.attempt(() => obs.call('SetStreamServiceSettings', { streamServiceType: 'rtmp_custom', streamServiceSettings: { server: '', key: '' } }), t('Custom server'));
          load();
        } }));
    }
    box.replaceChildren(h('div', { id: 'stream-settings', class: 'stack' }, rows));
  }
  box.append(ui.skeleton());
  obs.onConnect(load);
}
