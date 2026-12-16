// Edit Transform (OBS's Edit → Transform → Edit Transform…) for CTD OBS Web.
//   openTransform(ctx, sceneName, sceneItemId)   the dialog (W1's Sources context menu calls this)
//   transformMenuItems(ctx, sceneName, ids)      Reset / Fit / Stretch / Centre / Flip / Rotate / Copy / Paste, for menus
//   applyTransformAction(ctx, sceneName, ids, action)
// Everything goes through GetSceneItemTransform / SetSceneItemTransform; the canvas size comes from GetVideoSettings.
// Editing a scene that is on Program asks first: it changes the show.

import * as g from '../ui/geometry.js';
import {
  getCanvas, getTransform, createSetter, watchLive, LIVE_CONFIRM, copyTransform, pastedTransform, tr, notify,
  ensureStyles, readSelection, listen, askConfirm, storeOf, SELECTION_KEY,
} from '../ui/scene-transforms.js';

const ALIGNMENTS = [
  ['Top left', g.ALIGN.TOP | g.ALIGN.LEFT], ['Top', g.ALIGN.TOP], ['Top right', g.ALIGN.TOP | g.ALIGN.RIGHT],
  ['Left', g.ALIGN.LEFT], ['Centre', g.ALIGN.CENTER], ['Right', g.ALIGN.RIGHT],
  ['Bottom left', g.ALIGN.BOTTOM | g.ALIGN.LEFT], ['Bottom', g.ALIGN.BOTTOM], ['Bottom right', g.ALIGN.BOTTOM | g.ALIGN.RIGHT],
];
const BOUNDS_LABELS = {
  OBS_BOUNDS_NONE: 'No bounds',
  OBS_BOUNDS_STRETCH: 'Stretch to bounds',
  OBS_BOUNDS_SCALE_INNER: 'Scale to inner bounds',
  OBS_BOUNDS_SCALE_OUTER: 'Scale to outer bounds',
  OBS_BOUNDS_SCALE_TO_WIDTH: 'Scale to width of bounds',
  OBS_BOUNDS_SCALE_TO_HEIGHT: 'Scale to height of bounds',
  OBS_BOUNDS_MAX_ONLY: 'Maximum size only',
};

export const ACTIONS = [
  { id: 'reset', label: 'Reset transform' },
  { id: 'fit', label: 'Fit to screen' },
  { id: 'stretch', label: 'Stretch to screen' },
  { id: 'centre', label: 'Centre to screen' },
  { id: 'centre-h', label: 'Centre horizontally' },
  { id: 'centre-v', label: 'Centre vertically' },
  { id: 'flip-h', label: 'Flip horizontal' },
  { id: 'flip-v', label: 'Flip vertical' },
  { id: 'rot-cw', label: 'Rotate 90° clockwise' },
  { id: 'rot-ccw', label: 'Rotate 90° anticlockwise' },
  { id: 'rot-180', label: 'Rotate 180°' },
  { id: 'copy', label: 'Copy transform' },
  { id: 'paste', label: 'Paste transform' },
];

// the transform an action gives; null for copy (nothing to write)
export function actionResult(action, t, canvas) {
  switch (action) {
    case 'reset': return g.reset(t);
    case 'fit': return g.fitToScreen(t, canvas);
    case 'stretch': return g.stretchToScreen(t, canvas);
    case 'centre': return g.centreOnScreen(t, canvas, 'both');
    case 'centre-h': return g.centreOnScreen(t, canvas, 'h');
    case 'centre-v': return g.centreOnScreen(t, canvas, 'v');
    case 'flip-h': return g.flip(t, 'h');
    case 'flip-v': return g.flip(t, 'v');
    case 'rot-cw': return g.rotateBy(t, 90);
    case 'rot-ccw': return g.rotateBy(t, -90);
    case 'rot-180': return g.rotateBy(t, 180);
    case 'paste': {
      const p = pastedTransform();
      return p ? { ...g.normalise(t), ...p } : null;
    }
    default: return null;
  }
}

// one-shot live guard for actions run outside the dialog/editor
async function liveOk(ctx, sceneName) {
  try {
    const p = await ctx.obs.call('GetCurrentProgramScene');
    const program = p.currentProgramSceneName ?? p.sceneName;
    if (program !== sceneName) return true;
  } catch {
    return true;
  }
  return askConfirm(ctx, LIVE_CONFIRM);
}

export async function applyTransformAction(ctx, sceneName, ids, action) {
  ids = [].concat(ids);
  try {
    if (action === 'copy') {
      copyTransform(await getTransform(ctx.obs, sceneName, ids[0]));
      notify(ctx, tr(ctx, 'Transform copied'), false);
      return;
    }
    if (action === 'paste' && !pastedTransform()) return notify(ctx, tr(ctx, 'Copy a transform first'));
    if (!(await liveOk(ctx, sceneName))) return;
    const canvas = await getCanvas(ctx.obs);
    for (const id of ids) {
      const t = await getTransform(ctx.obs, sceneName, id);
      const next = actionResult(action, t, canvas);
      if (next) await ctx.obs.call('SetSceneItemTransform', { sceneName, sceneItemId: id, sceneItemTransform: g.writable(next) });
    }
  } catch (err) {
    notify(ctx, `${tr(ctx, 'Transform')}: ${err.message}`);
  }
}

export function transformMenuItems(ctx, sceneName, ids) {
  return [
    { id: 'edit', label: tr(ctx, 'Edit transform…'), run: () => openTransform(ctx, sceneName, [].concat(ids)[0]) },
    ...ACTIONS.map((a) => ({
      id: a.id,
      label: tr(ctx, a.label),
      disabled: a.id === 'paste' && !pastedTransform(),
      run: () => applyTransformAction(ctx, sceneName, ids, a.id),
    })),
  ];
}

// ------------------------------------------------------------ the dialog

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

let open = null; // one dialog at a time

export async function openTransform(ctx, sceneName, sceneItemId) {
  if (open) open.close();
  ensureStyles();
  const { obs } = ctx;
  const T = (s) => tr(ctx, s);
  let t;
  let canvas;
  let sourceName = '';
  try {
    [t, canvas] = await Promise.all([getTransform(obs, sceneName, sceneItemId), getCanvas(obs)]);
    const list = await obs.call('GetSceneItemList', { sceneName }).catch(() => ({ sceneItems: [] }));
    sourceName = (list.sceneItems || []).find((i) => i.sceneItemId === sceneItemId)?.sourceName || '';
  } catch (err) {
    notify(ctx, `${T('Edit transform')}: ${err.message}`);
    return null;
  }
  const original = { ...t };
  const setter = createSetter(obs, { onError: (err) => notify(ctx, `${T('Transform')}: ${err.message}`) });
  const live = watchLive(obs, () => renderLive());
  let liveAllowed = false;

  const num = (id, label, { step = 1, min, max, unit } = {}) =>
    el('label', { class: 'tf-field' }, el('span', {}, T(label)),
      el('span', { class: 'tf-input' },
        el('input', { type: 'number', class: 'input input-number', id: `tf-${id}`, 'data-k': id, step, min, max, inputmode: 'decimal' }),
        unit ? el('span', { class: 'tf-unit', 'aria-hidden': 'true' }, unit) : null));
  const select = (id, label, options) =>
    el('label', { class: 'tf-field tf-stack' }, el('span', {}, T(label)),
      el('select', { class: 'select', id: `tf-${id}`, 'data-k': id }, options.map(([text, value]) => el('option', { value: String(value) }, T(text)))));

  // W0's switch (44 px) where there is one
  const cropToggle = () => {
    if (ctx.ui && typeof ctx.ui.toggle === 'function') {
      const lbl = ctx.ui.toggle({ id: 'tf-cropToBounds', label: T('Crop to bounding box') });
      lbl.querySelector('input').dataset.k = 'cropToBounds';
      return lbl;
    }
    return el('label', { class: 'tf-check' }, el('input', { type: 'checkbox', id: 'tf-cropToBounds', 'data-k': 'cropToBounds' }), T('Crop to bounding box'));
  };
  const liveBar = el('div', { class: 'tf-live', role: 'alert', hidden: true },
    el('span', {}, T('This scene is on Program: changes show on the stream.')),
    el('button', { type: 'button', class: 'btn btn-danger tf-btn tf-danger', id: 'tf-edit-live', onclick: async () => {
      if (await askConfirm(ctx, LIVE_CONFIRM)) {
        liveAllowed = true;
        renderLive();
      }
    } }, T('Edit live')));

  const actionBtn = (a) => el('button', { type: 'button', class: 'btn btn-secondary tf-btn', 'data-action': a.id, onclick: () => runAction(a.id) }, T(a.label));
  const form = el('form', { class: 'tf-form', method: 'dialog', onsubmit: (e) => e.preventDefault() },
    el('fieldset', { class: 'tf-group' }, el('legend', {}, T('Position and size')),
      num('positionX', 'Position X', { step: 1, unit: 'px' }), num('positionY', 'Position Y', { step: 1, unit: 'px' }),
      num('rotation', 'Rotation', { step: 0.5, unit: '°' }),
      num('width', 'Width', { step: 1, min: 1, unit: 'px' }), num('height', 'Height', { step: 1, min: 1, unit: 'px' }),
      num('scaleX', 'Scale X', { step: 0.01, unit: '×' }), num('scaleY', 'Scale Y', { step: 0.01, unit: '×' }),
      select('alignment', 'Positional alignment', ALIGNMENTS)),
    el('fieldset', { class: 'tf-group' }, el('legend', {}, T('Bounding box')),
      select('boundsType', 'Bounding box type', g.BOUNDS.map((b) => [BOUNDS_LABELS[b], b])),
      select('boundsAlignment', 'Alignment in bounding box', ALIGNMENTS),
      num('boundsWidth', 'Bounds width', { step: 1, min: 1, unit: 'px' }), num('boundsHeight', 'Bounds height', { step: 1, min: 1, unit: 'px' }),
      cropToggle()),
    el('fieldset', { class: 'tf-group' }, el('legend', {}, T('Crop')),
      num('cropLeft', 'Left', { min: 0, unit: 'px' }), num('cropTop', 'Top', { min: 0, unit: 'px' }),
      num('cropRight', 'Right', { min: 0, unit: 'px' }), num('cropBottom', 'Bottom', { min: 0, unit: 'px' })),
    el('div', { class: 'tf-actions', role: 'group', 'aria-label': T('Quick actions') }, ACTIONS.map(actionBtn)));

  const revertBtn = el('button', { type: 'button', class: 'btn btn-secondary tf-btn', id: 'tf-revert', onclick: () => commit(original) }, T('Revert'));
  const doneBtn = el('button', { type: 'button', class: 'btn btn-primary tf-btn tf-primary', id: 'tf-done', onclick: () => close() }, T('Done'));
  const body = el('div', { class: 'tf-body', 'data-scene': sceneName, 'data-item': String(sceneItemId) },
    el('p', { class: 'tf-sub' }, sourceName, el('span', { class: 'tf-canvas' }, ` · ${T('Canvas')} ${canvas.width}×${canvas.height}`)),
    liveBar, form);

  // W0's ui.modal (focus trap, Escape, scrim); a native <dialog> where there is none
  let dlg;
  let closeLayer;
  if (ctx.ui && typeof ctx.ui.modal === 'function') {
    const m = ctx.ui.modal({ title: T('Edit transform'), body, actions: [revertBtn, doneBtn], size: 'lg', onclose: () => close() });
    dlg = m.el;
    closeLayer = () => m.close(true);
  } else {
    dlg = el('dialog', { 'aria-labelledby': 'tf-title' },
      el('header', { class: 'tf-head' },
        el('h2', { id: 'tf-title' }, T('Edit transform')),
        el('button', { type: 'button', class: 'btn btn-icon btn-ghost tf-btn tf-icon', 'aria-label': T('Close'), onclick: () => close() }, '✕')),
      body, el('footer', { class: 'tf-foot' }, revertBtn, doneBtn));
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    document.body.append(dlg);
    dlg.showModal();
    closeLayer = () => {
      if (dlg.open) dlg.close();
      dlg.remove();
    };
  }
  dlg.classList.add('tf-dialog');

  const field = (k) => dlg.querySelector(`[data-k="${k}"]`);
  const round = (v, d = 2) => String(Math.round(v * 10 ** d) / 10 ** d);
  function fill() {
    const { w, h } = g.croppedSize(t);
    const vals = {
      positionX: round(t.positionX), positionY: round(t.positionY), rotation: round(t.rotation),
      width: round(w * Math.abs(t.scaleX), 0), height: round(h * Math.abs(t.scaleY), 0),
      scaleX: round(t.scaleX, 3), scaleY: round(t.scaleY, 3), alignment: String(t.alignment), boundsType: t.boundsType,
      boundsAlignment: String(t.boundsAlignment), boundsWidth: round(t.boundsWidth, 0), boundsHeight: round(t.boundsHeight, 0),
      cropLeft: t.cropLeft, cropTop: t.cropTop, cropRight: t.cropRight, cropBottom: t.cropBottom,
    };
    for (const [k, v] of Object.entries(vals)) {
      const f = field(k);
      if (f && f !== document.activeElement) f.value = v;
    }
    field('cropToBounds').checked = !!t.cropToBounds;
    const bounds = g.hasBounds(t);
    for (const k of ['boundsAlignment', 'boundsWidth', 'boundsHeight', 'cropToBounds']) field(k).disabled = !bounds || !editable();
    for (const k of ['width', 'height', 'scaleX', 'scaleY']) field(k).disabled = bounds || !editable();
  }
  const editable = () => liveAllowed || !live.isLive(sceneName);
  function renderLive() {
    const locked = !editable();
    liveBar.hidden = !live.isLive(sceneName) || liveAllowed;
    for (const f of form.querySelectorAll('input, select, button')) f.disabled = locked;
    revertBtn.disabled = locked;
    if (!locked) fill();
  }

  function commit(next) {
    if (!editable()) return;
    t = g.normalise({ ...t, ...next });
    fill();
    setter.queue(sceneName, sceneItemId, t);
  }

  function onInput(e) {
    const k = e.target.dataset.k;
    if (!k) return;
    if (e.target.type === 'checkbox') return commit({ [k]: e.target.checked });
    if (e.target.tagName === 'SELECT') {
      const v = k === 'boundsType' ? e.target.value : Number(e.target.value);
      const next = { [k]: v };
      // turning bounds on: start from what's on screen, like OBS
      if (k === 'boundsType' && v !== 'OBS_BOUNDS_NONE' && !g.hasBounds(t)) {
        const { w, h } = g.croppedSize(t);
        next.boundsWidth = Math.max(1, Math.round(w * Math.abs(t.scaleX)));
        next.boundsHeight = Math.max(1, Math.round(h * Math.abs(t.scaleY)));
      }
      return commit(next);
    }
    const v = parseFloat(e.target.value);
    if (!Number.isFinite(v)) return;
    const { w, h } = g.croppedSize(t);
    if (k === 'width') return w && v > 0 && commit({ scaleX: Math.sign(t.scaleX || 1) * (v / w) });
    if (k === 'height') return h && v > 0 && commit({ scaleY: Math.sign(t.scaleY || 1) * (v / h) });
    if (k.startsWith('crop')) {
      const across = k === 'cropLeft' || k === 'cropRight';
      const other = { cropLeft: 'cropRight', cropRight: 'cropLeft', cropTop: 'cropBottom', cropBottom: 'cropTop' }[k];
      const max = (across ? t.sourceWidth : t.sourceHeight) - t[other] - 1;
      return commit({ [k]: Math.max(0, Math.min(Math.round(v), Math.max(0, max))) });
    }
    if ((k === 'scaleX' || k === 'scaleY') && v === 0) return;
    commit({ [k]: v });
  }
  form.addEventListener('input', onInput);
  form.addEventListener('change', onInput);

  async function runAction(id) {
    if (id === 'copy') {
      copyTransform(t);
      notify(ctx, T('Transform copied'), false);
      return;
    }
    if (id === 'paste' && !pastedTransform()) return notify(ctx, T('Copy a transform first'));
    const next = actionResult(id, t, canvas);
    if (next) commit(next);
  }

  // someone else (or the preview editor) moved it
  const onChanged = (d) => {
    if (d.sceneName !== sceneName || d.sceneItemId !== sceneItemId || setter.pending(sceneName, sceneItemId)) return;
    t = g.normalise({ ...t, ...d.sceneItemTransform });
    fill();
  };
  const onRemoved = (d) => {
    if (d.sceneName === sceneName && d.sceneItemId === sceneItemId) close();
  };
  const offs = [listen(obs, 'SceneItemTransformChanged', onChanged), listen(obs, 'SceneItemRemoved', onRemoved)];

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    offs.forEach((off) => off());
    live.stop();
    closeLayer();
    if (open && open.dlg === dlg) open = null;
    await setter.flush();
  }

  fill();
  renderLive();
  if (!field('positionX').disabled) field('positionX').focus();
  open = { dlg, close };
  return open;
}

// a nav panel too: quick actions on whatever is selected (on the preview or in Sources)
export const panel = {
  id: 'transform',
  title: 'Transform',
  icon: 'transform',
  area: 'nav',
  order: 25,
  mount(elm, ctx) {
    ensureStyles();
    const T = (s) => tr(ctx, s);
    elm.classList.add('tf-panel');
    const which = el('p', { class: 'tf-hint', 'aria-live': 'polite' });
    const buttons = [
      el('button', { type: 'button', class: 'btn btn-primary tf-btn', 'data-action': 'edit', onclick: () => run('edit') }, T('Edit transform…')),
      ...ACTIONS.map((a) => el('button', { type: 'button', class: 'btn btn-secondary tf-btn', 'data-action': a.id, onclick: () => run(a.id) }, T(a.label))),
    ];
    elm.replaceChildren(which, el('div', { class: 'tf-actions' }, buttons));
    const show = () => {
      const sel = readSelection(ctx);
      const n = sel.sceneItemIds.length;
      which.textContent = n ? `${sel.sceneName} · ${n === 1 ? T('1 source selected') : `${n} ${T('sources selected')}`}`
        : T('Select a source on the preview or in Sources.');
      for (const b of buttons) b.disabled = !n || (b.dataset.action === 'edit' && n !== 1);
    };
    storeOf(ctx).subscribe(SELECTION_KEY, show);
    show();
    async function run(id) {
      const sel = readSelection(ctx);
      if (!sel.sceneName || !sel.sceneItemIds.length) return notify(ctx, T('Select a source first'));
      if (id === 'edit') openTransform(ctx, sel.sceneName, sel.sceneItemIds[0]);
      else applyTransformAction(ctx, sel.sceneName, sel.sceneItemIds, id);
    }
  },
};
