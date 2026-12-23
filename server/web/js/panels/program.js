import { editMonitors } from '../ui/preview-editor.js';
import { streamWords } from '../core/outputs.js';

let monitors = null;

// Program / Preview monitors (the centre of the shell). Studio Mode: Preview | Transition | Program;
// otherwise a single Program. Pictures are GetSourceScreenshot JPEGs, refreshed ~3 times a second.

export const panel = {
  id: 'program',
  title: 'Program',
  icon: 'program',
  area: 'center',
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const previewName = h('span', { id: 'preview-name', class: 'monitor-scene' });
    const programName = h('span', { id: 'program-name', class: 'monitor-scene' });
    const previewImg = h('img', { id: 'preview-img', alt: t('Preview') });
    const programImg = h('img', { id: 'program-img', alt: t('Program') });
    const previewPill = h('span', { class: 'monitor-pill' }, ui.statusPill('preview', t('PREVIEW')));
    const programPill = h('span', { class: 'monitor-pill' });
    const preview = h('figure', { class: 'monitor monitor-preview', id: 'preview-monitor', hidden: true },
      h('figcaption', {}, previewPill, previewName), h('div', { class: 'screen' }, previewImg));
    const transitionBtn = ui.button({ id: 'transition-btn', label: t('Transition'), variant: 'primary', icon: 'transition',
      onclick: () => ui.attempt(() => obs.call('TriggerStudioModeTransition'), t('Transition')) });
    transitionBtn.hidden = true;
    const middle = h('div', { class: 'transition-col', id: 'transition-box' }, transitionBtn);
    const program = h('figure', { class: 'monitor monitor-program' },
      h('figcaption', {}, programPill, programName), h('div', { class: 'screen' }, programImg));
    const wrap = h('section', { class: 'monitors', 'aria-label': t('Monitors') }, preview, middle, program);
    el.append(wrap);

    // Relay Max: the engine sends to Relay all the time, so that isn't "on air". The pill says PROGRAM, calm until
    // Relay says the show is live, and only speaks up when Relay isn't getting the picture.
    const supervisedPill = () => {
      const s = store.get('stream');
      if (s && s.active && s.reconnecting) return ui.statusPill('warn', t('RECONNECTING'));
      if (s && s.active === false) return ui.statusPill('warn', t('NOT SENDING'));
      return ui.statusPill(store.get('relayLive') ? 'live' : 'program', t('PROGRAM'));
    };
    const renderProgramPill = () => {
      if (store.get('supervised')) {
        programPill.replaceChildren(supervisedPill());
        return;
      }
      const live = (store.get('stream') || {}).active;
      programPill.replaceChildren(live ? ui.statusPill('live', streamWords(store, t).chip) : ui.statusPill('program', t('PROGRAM')));
    };
    for (const k of ['stream', 'supervised', 'relayLive']) store.on(k, renderProgramPill);
    store.on('program', (name) => (programName.textContent = name || ''));
    store.on('preview', (name) => (previewName.textContent = name || ''));
    store.on('studio', (on) => {
      preview.hidden = !on;
      transitionBtn.hidden = !on;
      middle.hidden = !on;
      wrap.classList.toggle('studio', !!on);
    });

    const inFlight = new Set();
    async function screenshot(img, request) {
      if (inFlight.has(img.id)) return;
      inFlight.add(img.id);
      try {
        const r = await obs.call('GetSourceScreenshot', { imageFormat: 'jpg', imageCompressionQuality: 70, ...request });
        if (r.imageData) img.src = r.imageData;
      } catch {
        // a scene switch can race a screenshot; the next round asks again
      } finally {
        inFlight.delete(img.id);
      }
    }
    const refresh = () => {
      const p = store.get('program');
      const v = store.get('preview');
      if (p) screenshot(programImg, { sourceName: p, imageWidth: 640 });
      if (store.get('studio') && v) screenshot(previewImg, { sourceName: v, imageWidth: 640 });
    };
    obs.every(300, refresh);
    // lane W9: the red box on the picture of the scene being edited (Preview in Studio Mode, else Program, read-only
    // unless "Edit live")
    monitors = editMonitors(ctx, wrap);
  },
  unmount() {
    monitors?.destroy();
    monitors = null;
  },
};
