// Controls dock, like OBS's: Studio Mode, pause/resume recording, save replay, Settings.
// Start/stop streaming and recording live in the top bar, where they're always in reach.

export const panel = {
  id: 'controls',
  title: 'Controls',
  icon: 'controls',
  area: 'dock',
  order: 50,
  grow: 0.8,
  mount(el, { obs, store, ui, t, open }) {
    const { h } = ui;
    const studio = ui.toggle({ id: 'studio-mode', label: t('Studio Mode'),
      onchange: (on) => ui.attempt(() => obs.call('SetStudioModeEnabled', { studioModeEnabled: on }), t('Studio Mode')) });
    const pause = ui.button({ id: 'pause-btn', label: t('Pause recording'), icon: 'pause',
      onclick: () => ui.attempt(() => obs.call((store.get('record') || {}).paused ? 'ResumeRecord' : 'PauseRecord'), t('Pause')) });
    const replay = ui.button({ id: 'replay-btn', label: t('Save replay'), icon: 'replay',
      onclick: () => ui.attempt(() => obs.call('SaveReplayBuffer'), t('Save replay')).then((r) => r && ui.toast(t('Replay saved'), 'ok')) });
    const settings = ui.button({ label: t('Settings'), icon: 'settings', variant: 'ghost', onclick: () => open && open('settings') });
    pause.hidden = true;
    replay.hidden = true;
    el.append(h('div', { class: 'stack' }, studio, pause, replay, open ? settings : null));

    store.on('studio', (on) => (studio.querySelector('input').checked = !!on));
    store.on('record', (r) => {
      pause.hidden = !r.active;
      pause.querySelector('.btn-label').textContent = r.paused ? t('Resume') : t('Pause');
      pause.replaceChild(ui.icon(r.paused ? 'play' : 'pause'), pause.querySelector('svg'));
    });
    store.on('replay', (r) => (replay.hidden = !r.active));
  },
};
