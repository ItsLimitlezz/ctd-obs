// CTD OBS Web: the Properties dialog around properties-form.js, on the shell's modal (js/ui/overlay.js).
// A centred modal on desktop, a full-screen sheet on a phone. Defaults / Cancel (puts the opening settings back) / OK,
// and a live preview thumbnail for sources and filters.
//
// For other lanes (also on ctx.ui):
//   openSourceProperties(ctx, sourceName)                  Sources dock, context menus (W1)
//   openFilterProperties(ctx, sourceName, filterName)      a filter on its own (W2), or inline:
//   mountFilterProperties(el, ctx, sourceName, filterName) the form alone, in the Filters window's pane (W2)
//   openTransitionProperties(ctx, transitionName)          Scene Transitions ⚙
//   openEncoderProperties(ctx, { outputName, audioTrack }) / openServiceProperties(ctx, { name })   Settings (W4)
//   openPropertiesDialog(ctx, target, opts), mountPropertiesForm(el, ctx, target, opts)            anything else
// Each open… resolves 'ok' or 'cancel' when the dialog closes.

import { modal } from './overlay.js';
import { createPropertiesForm, ensureStyles, h } from './properties-form.js';
import { overlaysOn, overlayId, overlayName, SETTINGS_KEY, OVERLAY_KIND, OVERLAY_KIND_SETTINGS } from '../core/relay-overlays.js';

const trFor = (ctx) => (s, vars) => {
  const out = ctx && ctx.t ? ctx.t(s, vars) : s;
  return typeof out === 'string' && out ? out : s;
};
const errorText = (err) => (err && err.message) || String(err);
const toastError = (ctx, err) => {
  if (ctx.ui && typeof ctx.ui.toast === 'function') ctx.ui.toast(errorText(err), 'error');
};

/**
 * The form alone, inside `el`. Resolves with the form controller once loaded:
 *   { settle() on OK/Apply, revert() on Cancel, resetDefaults(), destroy(), schema, dirty }
 * opts: { onError(err), onChange(schema), scroller }
 */
export async function mountPropertiesForm(el, ctx, target, opts = {}) {
  const tr = trFor(ctx);
  const form = createPropertiesForm(ctx.obs, target, { t: ctx.t, scroller: opts.scroller || el, onError: (e) => toastError(ctx, e), ...opts });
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
 *   target  the selector (see createPropertiesForm), e.g. { target: 'input', sourceName }
 *   opts    { title, subtitle, previewSource (a source name for the live thumbnail), onClose(result),
 *             note (an element shown under the subtitle), adapt (see createPropertiesForm) }
 */
export function openPropertiesDialog(ctx, target, opts = {}) {
  ensureStyles();
  const tr = trFor(ctx);
  const errorBox = h('p', { class: 'pf-error', role: 'alert', hidden: true });
  const formHost = h('div', { class: 'pf-form-host' }, h('p', { class: 'pf-loading', role: 'status', text: tr('Loading properties…') }));
  const showError = (err) => {
    errorBox.textContent = errorText(err);
    errorBox.hidden = false;
  };

  let preview = null;
  let img = null;
  if (opts.previewSource) {
    img = h('img', { alt: `${tr('Preview of')} ${opts.previewSource}`, decoding: 'async' });
    preview = h('figure', { class: 'pf-preview' }, img);
  }
  const body = h('div', { class: 'pf-dialog-body' },
    opts.subtitle ? h('p', { class: 'pf-subtitle', text: opts.subtitle }) : null,
    opts.note || null, preview, errorBox, formHost);

  const btnDefaults = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('Defaults'), disabled: true, dataset: { action: 'defaults' } });
  const btnCancel = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('Cancel'), dataset: { action: 'cancel' } });
  const btnOk = h('button', { type: 'button', class: 'btn btn-primary', text: tr('OK'), disabled: true, dataset: { action: 'ok' } });

  let resolveDone;
  const done = new Promise((r) => {
    resolveDone = r;
  });
  let closingByUs = false;
  let finished = false;
  let previewTimer = null;
  let loaded = false;

  const finish = (result) => {
    if (finished) return;
    finished = true;
    clearInterval(previewTimer);
    form.destroy();
    if (opts.onClose) opts.onClose(result);
    resolveDone(result);
  };

  const m = modal({
    title: opts.title || tr('Properties'),
    body,
    size: 'lg',
    actions: [btnDefaults, h('span', { class: 'pf-spacer' }), btnCancel, btnOk],
    // Escape, ✕ or a click outside: Cancel, putting the opening settings back
    onclose: () => {
      if (closingByUs) return;
      form.revert().catch((err) => toastError(ctx, err));
      finish('cancel');
    },
  });
  m.el.classList.add('pf-props');
  m.el.prepend(h('div', { class: 'pf-stripe', 'aria-hidden': 'true' }));
  const scroller = m.el.querySelector('.modal-body') || body;

  const form = createPropertiesForm(ctx.obs, target, { t: ctx.t, scroller, onError: showError, adapt: opts.adapt });

  const setBusy = (on) => {
    for (const b of [btnDefaults, btnCancel, btnOk]) b.disabled = on || (!loaded && b !== btnCancel);
  };
  async function close(result) {
    if (closingByUs || finished) return;
    closingByUs = true;
    setBusy(true);
    errorBox.hidden = true;
    try {
      if (result === 'ok') await form.settle();
      else await form.revert();
    } catch (err) {
      // OBS refused: say so and stay open, so nothing changes behind the user's back
      closingByUs = false;
      setBusy(false);
      showError(err);
      return;
    }
    m.close(result === 'ok');
    finish(result);
  }

  btnOk.addEventListener('click', () => close('ok'));
  btnCancel.addEventListener('click', () => close('cancel'));
  btnDefaults.addEventListener('click', async () => {
    setBusy(true);
    errorBox.hidden = true;
    try {
      await form.resetDefaults();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  });

  if (img) {
    const refresh = async () => {
      if (document.hidden || finished) return;
      try {
        const r = await ctx.obs.call('GetSourceScreenshot', { sourceName: opts.previewSource, imageFormat: 'jpg', imageWidth: 480, imageCompressionQuality: 70 });
        if (r.imageData) img.src = r.imageData;
        preview.hidden = false;
      } catch {
        preview.hidden = true; // audio-only sources have no picture
      }
    };
    previewTimer = setInterval(refresh, 1000);
    refresh();
  }

  form.load().then(
    () => {
      loaded = true;
      formHost.replaceChildren(form.el);
      setBusy(false);
      const first = form.el.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
      if (first && matchMedia('(pointer: fine)').matches) first.focus({ preventScroll: true });
    },
    (err) => {
      formHost.replaceChildren(h('p', { class: 'pf-info pf-info-error', role: 'alert', text: `${tr("Couldn't load the properties")}: ${errorText(err)}` }));
    },
  );

  done.form = form;
  done.dialog = m.el;
  return done;
}

// Relay Max: a browser source that shows one of the app's own overlays (Relay marks its settings with
// relay_overlay_id and keeps its address right by itself). Its Properties say which overlay it is, leave the address
// fields out, and the Defaults button leaves the mark and the address alone. Nothing changes for any other source.
// The engine's own Overlay source (OVERLAY_KIND) has no address at all and says what it shows in its own status
// line: only Defaults is told to leave its choice of overlay alone.
const OVERLAY_ADDRESS = ['url', 'is_local_file', 'local_file'];
function overlayRules(tr) {
  const on = overlaysOn();
  const note = on ? h('p', { class: 'pf-subtitle', hidden: true, dataset: { overlayNote: '' } }) : undefined;
  let said;
  return {
    note,
    adapt: (schema) => {
      if (schema.kind === OVERLAY_KIND) {
        if (note) note.hidden = true;
        return { keep: OVERLAY_KIND_SETTINGS };
      }
      if (!on) return null;
      const id = overlayId(schema.settings && schema.settings[SETTINGS_KEY]);
      note.hidden = !id;
      if (!id) return null;
      if (said !== id) {
        said = id;
        const rest = tr('Its address is kept right for you, so there is none to edit here.');
        note.textContent = `${tr('This source shows an overlay made in this app.')} ${rest}`;
        overlayName(id).then((name) => {
          if (name && said === id) note.textContent = `${tr('This source shows the overlay “{name}”.', { name }).replace('{name}', name)} ${rest}`;
        });
      }
      return { hide: OVERLAY_ADDRESS, keep: [SETTINGS_KEY, ...OVERLAY_ADDRESS] };
    },
  };
}

export function openSourceProperties(ctx, sourceName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'input', sourceName }, {
    title: tr("Properties for '{name}'", { name: sourceName }).replace('{name}', sourceName),
    previewSource: opts.preview === false ? undefined : sourceName,
    ...overlayRules(tr),
    ...opts,
  });
}

export function openFilterProperties(ctx, sourceName, filterName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'filter', sourceName, filterName }, {
    title: `${tr('Filter')}: ${filterName}`,
    subtitle: `${tr('On')} ${sourceName}`,
    previewSource: opts.preview === false ? undefined : sourceName,
    ...opts,
  });
}

export function mountFilterProperties(el, ctx, sourceName, filterName, opts = {}) {
  return mountPropertiesForm(el, ctx, { target: 'filter', sourceName, filterName }, opts);
}

export function openTransitionProperties(ctx, transitionName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'transition', name: transitionName }, {
    title: `${tr('Transition properties')}: ${transitionName}`,
    ...opts,
  });
}

// selector: { outputName, audioTrack? } (the output's video encoder, or audio track 0–5)
export function openEncoderProperties(ctx, selector, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'encoder', ...selector }, { title: tr('Encoder settings'), ...opts });
}

// selector: { name } of a service, or {} for the current stream service
export function openServiceProperties(ctx, selector = {}, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'service', ...selector }, { title: tr('Stream service'), ...opts });
}

export function openOutputProperties(ctx, outputName, opts = {}) {
  const tr = trFor(ctx);
  return openPropertiesDialog(ctx, { target: 'output', name: outputName }, { title: `${tr('Output')}: ${outputName}`, ...opts });
}
