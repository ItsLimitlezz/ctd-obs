// Scene Transitions dock: the current transition and its duration.

export const panel = {
  id: 'transitions',
  title: 'Scene Transitions',
  shortTitle: 'Transitions',
  icon: 'transition',
  area: 'dock',
  order: 40,
  grow: 0.8,
  mount(el, { obs, ui, t }) {
    const { h } = ui;
    const select = ui.select({ id: 'transition-select', label: t('Transition'),
      onchange: (v) => ui.attempt(() => obs.call('SetCurrentSceneTransition', { transitionName: v }), t('Transition')) });
    const duration = ui.numberInput({ id: 'transition-duration', label: t('Duration'), min: 0, max: 20000, step: 50, unit: 'ms',
      onchange: (v) => ui.attempt(() => obs.call('SetCurrentSceneTransitionDuration', { transitionDuration: v }), t('Duration')) });
    const durationInput = duration.querySelector ? duration.querySelector('input') || duration : duration;
    el.append(h('div', { class: 'stack' },
      ui.field({ label: t('Transition'), control: select }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'transition-duration' }, t('Duration')), duration)));

    async function load() {
      const r = await ui.attempt(() => obs.call('GetSceneTransitionList'), t('Transitions'));
      if (!r) return;
      ui.setOptions(select, (r.transitions || []).map((x) => x.transitionName), r.currentSceneTransitionName);
      const cur = await ui.attempt(() => obs.call('GetCurrentSceneTransition'), t('Transition'));
      if (cur && cur.transitionDuration !== undefined && cur.transitionDuration !== null) durationInput.value = cur.transitionDuration;
      durationInput.disabled = !!(cur && cur.transitionFixed);
    }
    obs.on('CurrentSceneTransitionChanged', load);
    obs.on('CurrentSceneTransitionDurationChanged', (d) => (durationInput.value = d.transitionDuration));
    obs.onConnect(load);
  },
};
