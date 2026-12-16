// CTD OBS Web: the Properties dialog around properties-form.js. A modal on desktop, a full-screen sheet on a phone.
// Defaults / Cancel (puts the opening settings back) / OK, and a live preview thumbnail for sources.
//
// For other lanes:
//   openSourceProperties(ctx, sourceName)                 Sources dock, context menus (W1)
//   openFilterProperties(ctx, sourceName, filterName)     Filters dialog (W2); or mountFilterProperties(el, …) inline
//   openTransitionProperties(ctx, transitionName)         Scene Transitions
//   openPropertiesDialog(ctx, target, opts)               anything else (encoders, services: W4)
//   mountPropertiesForm(el, ctx, target, opts)            the form alone, inline in a page (settings, filters)

import { createPropertiesForm, ensureStyles, h } from './properties-form.js';

const trFor = (ctx) => (s) => {
  const out = ctx && ctx.t ? ctx.t(s) : s;
  return typeof out === 'string' && out ? out : s;
};

function errorText(err) {
  return (err && err.message) || String(err);
}

/**
 * The form alone, inside `el`. Resolves with the form controller once loaded.
 * opts: { onError(err), onChange(schema), scroller }
 */
export async function mountPropertiesForm(el, ctx, target, opts = {}) {
  const tr = trFor(ctx);
  const form = createPropertiesForm(ctx.obs, target, { t: ctx.t, scroller: opts.scroller || el, ...opts });
  el.replaceChildren(h('p', { class: 'pf-loading', role: 'status', text: tr('Loading properties…') }));
  try {
    await form.load();
    el.replaceChildren(form.el);
  } catch (err) {
    el.replaceChildren(h('p', { class: 'pf-info pf-info-error', role: 'alert', text: `${tr("Couldn't load the properties")}: ${errorText(err)}` }));
    throw err;
  }
  return form;
}

/**
 * Opens a Properties dialog. Resolves 'ok' or 'cancel' when it closes.
 *   target  the object (see createPropertiesForm)
 *   opts    { title, subtitle, previewSource (a source name for the live thumbnail), onClose(result) }
 */
export function openPropertiesDialog(ctx, target, opts = {}) {
  ensureStyles();
  const tr = trFor(ctx);
  const obs = ctx.obs;
  const titleId = `pfd-title-${Math.random().toString(36).slice(2)}`;
  const errorBox = h('p', { class: 'pf-error', role: 'alert', hidden: true });
  const formHost = h('div', { class: 'pf-form-host' });
  const body = h('div', { class: 'pf-body', tabindex: '-1' });
  const busy = new Set();

  const showError = (err) => {
    errorBox.textContent = errorText(err);
    errorBox.hidden = false;
    if (ctx.ui && typeof ctx.ui.toast === 'function') ctx.ui.toast(errorText(err), { bad: true });
  };

  let preview = null;
  let previewTimer = null;
  if (opts.previewSource) {
    const img = h('img', { alt: `${tr('Preview of')} ${opts.previewSource}`, decoding: 'async' });
    preview = h('figure', { class: 'pf-preview' }, img);
    const refresh = async () => {
      if (document.hidden || !dlg.open) return;
      try {
        const r = await obs.call('GetSourceScreenshot', { sourceName: opts.previewSource, imageFormat: 'jpg', imageWidth: 480, imageCompressionQuality: 70 });
        if (r.imageData) img.src = r.imageData;
        preview.classList.remove('pf-preview-none');
      } catch {
        preview.classList.add('pf-preview-none'); // audio-only sources have no picture
      }
    };
    previewTimer = setInterval(refresh, 1000);
    queueMicrotask(refresh);
  }

  const btnDefaults = h('button', { type: 'button', class: 'pf-button', text: tr('Defaults'), dataset: { action: 'defaults' } });
  const btnCancel = h('button', { type: 'button', class: 'pf-button', text: tr('Cancel'), dataset: { action: 'cancel' } });
  const btnOk = h('button', { type: 'button', class: 'pf-button pf-primary', text: tr('OK'), dataset: { action: 'ok' } });
  const title = opts.title || tr('Properties');

  const dlg = h('dialog', { class: 'pf-dialog pf-props', 'aria-labelledby': titleId },
    h('div', { class: 'pf-stripe', 'aria-hidden': 'true' }),
    h('header', { class: 'pf-head' },
      h('div', { class: 'pf-head-text' },
        h('h2', { id: titleId, class: 'pf-title', text: title }),
        opts.subtitle ? h('p', { class: 'pf-subtitle', text: opts.subtitle }) : null),
      h('button', { type: 'button', class: 'pf-icon pf-close', 'aria-label': tr('Cancel and close'), text: '✕', dataset: { action: 'close' } })),
    errorBox,
    body,
    h('footer', { class: 'pf-foot' }, btnDefaults, h('span', { class: 'pf-spacer' }), btnCancel, btnOk));

  const form = createPropertiesForm(obs, target, { t: ctx.t, scroller: body, onError: showError });
  let closing = false;

  const setBusy = (on) => {
    for (const b of [btnDefaults, btnCancel, btnOk]) b.disabled = on;
  };

  let resolveDone;
  const done = new Promise((r) => {
    resolveDone = r;
  });

  async function close(result) {
    if (closing) return;
    closing = true;
    setBusy(true);
    try {
      if (result === 'ok') await form.settle();
      else await form.revert();
    } catch (err) {
      // Couldn't put the old settings back: say so and stay open, so nothing changes behind the user's back.
      closing = false;
      setBusy(false);
      showError(err);
      return;
    }
    clearInterval(previewTimer);
    form.destroy();
    dlg.close();
    dlg.remove();
    if (opts.onClose) opts.onClose(result);
    resolveDone(result);
  }

  dlg.addEventListener('cancel', (e) => {
    e.preventDefault(); // Esc = Cancel, with the revert
    close('cancel');
  });
  dlg.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action || !dlg.contains(e.target)) return;
    if (action === 'ok') close('ok');
    else if (action === 'cancel' || action === 'close') close('cancel');
    else if (action === 'defaults') {
      if (busy.has('defaults')) return;
      busy.add('defaults');
      try {
        errorBox.hidden = true;
        await form.resetDefaults();
      } catch (err) {
        showError(err);
      } finally {
        busy.delete('defaults');
      }
    }
  });

  // the thumbnail scrolls with the form, so a phone keeps its height for the controls
  body.append(...(preview ? [preview] : []), formHost);
  formHost.append(h('p', { class: 'pf-loading', role: 'status', text: tr('Loading properties…') }));
  document.body.append(dlg);
  dlg.showModal();
  btnDefaults.disabled = true;
  btnOk.disabled = true;
  form.load().then(
    () => {
      formHost.replaceChildren(form.el);
      btnDefaults.disabled = false;
      btnOk.disabled = false;
      const first = form.el.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])');
      if (first && window.matchMedia('(pointer: fine)').matches) first.focus();
      else body.focus();
    },
    (err) => {
      formHost.replaceChildren(h('p', { class: 'pf-info pf-info-error', role: 'alert', text: `${tr("Couldn't load the properties")}: ${errorText(err)}` }));
    },
  );

  done.form = form;
  done.dialog = dlg;
  return done;
}

export function openSourceProperties(ctx, sourceName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { kind: 'source', sourceName }, {
    title: `${tr('Properties for')} '${sourceName}'`,
    previewSource: opts.preview === false ? undefined : sourceName,
    ...opts,
  });
}

export function openFilterProperties(ctx, sourceName, filterName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { kind: 'filter', sourceName, filterName }, {
    title: `${tr('Filter')}: ${filterName}`,
    subtitle: `${tr('on')} ${sourceName}`,
    previewSource: opts.preview === false ? undefined : sourceName,
    ...opts,
  });
}

export function mountFilterProperties(el, ctx, sourceName, filterName, opts = {}) {
  return mountPropertiesForm(el, ctx, { kind: 'filter', sourceName, filterName }, opts);
}

export function openTransitionProperties(ctx, transitionName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { kind: 'transition', transitionName }, {
    title: `${tr('Transition properties')}: ${transitionName}`,
    ...opts,
  });
}

export function openEncoderProperties(ctx, target, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { kind: 'encoder', ...target }, { title: tr('Encoder settings'), ...opts });
}

export function openServiceProperties(ctx, target = {}, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { kind: 'service', ...target }, { title: tr('Stream service'), ...opts });
}
