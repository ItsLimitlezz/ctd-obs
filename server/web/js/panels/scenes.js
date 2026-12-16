// Scenes dock: OBS's scene list, top scene first. A click puts the scene on Program, or on Preview in
// Studio Mode (as in OBS). Right-click / long-press for the scene's menu.

import { filterMenuItems } from './filters.js';

export const panel = {
  id: 'scenes',
  title: 'Scenes',
  icon: 'scenes',
  area: 'dock',
  order: 10,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const pick = (name) => (store.get('studio')
      ? ui.attempt(() => obs.call('SetCurrentPreviewScene', { sceneName: name }), t('Preview'))
      : ui.attempt(() => obs.call('SetCurrentProgramScene', { sceneName: name }), t('Program')));

    const scenes = ui.list({
      id: 'scenes',
      label: t('Scenes'),
      key: (s) => s.sceneName,
      empty: ui.empty({ icon: 'scenes', title: t('No scenes') }),
      rowAttrs: (s) => ({
        'data-scene': s.sceneName,
        class: [s.sceneName === store.get('program') && 'program', s.sceneName === store.get('preview') && store.get('studio') && 'preview'].filter(Boolean).join(' '),
        'aria-current': s.sceneName === store.get('program') ? 'true' : undefined,
      }),
      render: (s) => [
        h('span', { class: 'name' }, s.sceneName),
        s.sceneName === store.get('program') ? ui.statusPill('program', t('PROGRAM')) : null,
        store.get('studio') && s.sceneName === store.get('preview') ? ui.statusPill('preview', t('PREVIEW')) : null,
      ],
      onActivate: (s) => pick(s.sceneName),
      menu: (s) => [
        store.get('studio')
          ? { label: t('Send to Preview'), icon: 'eye', onselect: () => pick(s.sceneName) }
          : { label: t('Switch to this scene'), icon: 'program', onselect: () => pick(s.sceneName) },
        '-',
        ...filterMenuItems(ctx, { sourceName: s.sceneName, sourceType: 'scene' }),
      ],
    });
    // while live outside Studio Mode a click cuts straight to Program: say so (dismissible, remembered per browser)
    const HINT_KEY = 'ctd-obs-web.hint.live-click';
    const dismissed = () => {
      try {
        return localStorage.getItem(HINT_KEY) === '1';
      } catch {
        return false;
      }
    };
    const hint = h('div', { class: 'hint', id: 'scenes-live-hint', role: 'note', hidden: true },
      ui.icon('warn', { size: 16 }),
      h('span', {}, t('Live: a click goes straight to Program. Turn on Studio Mode to prepare scenes first.')),
      ui.iconButton({ icon: 'close', label: t('Dismiss'), class: 'btn-sm', onclick: () => {
        try {
          localStorage.setItem(HINT_KEY, '1');
        } catch {
          // private mode: hidden for now only
        }
        hint.hidden = true;
      } }));
    const renderHint = () => {
      const live = (store.get('stream') || {}).active || (store.get('record') || {}).active;
      hint.hidden = !(live && !store.get('studio') && !dismissed());
    };
    for (const k of ['stream', 'record', 'studio']) store.on(k, renderHint);
    el.append(hint, scenes.el);
    const render = () => scenes.update(store.get('scenes') || []);
    for (const k of ['scenes', 'program', 'preview', 'studio']) store.on(k, render);
  },
};
