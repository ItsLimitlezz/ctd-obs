// Transform (lane W1): OBS's Edit Transform dialog, its Reset / Fit / Stretch / Center / Flip / Rotate actions, and a
// Transform dock for the selected source. The geometry here is shared with the Preview editor (js/ui/preview-editor.js).

import { h, icon, store, lifetime, attempt, toast, dialog, loadCss, throttle } from './w1-kit.js';

// obs_align bits and obs_bounds_type, as obs-websocket names them
export const ALIGN = { CENTER: 0, LEFT: 1, RIGHT: 2, TOP: 4, BOTTOM: 8 };
export const ALIGNMENTS = [
  ['Top left', 5], ['Top', 4], ['Top right', 6],
  ['Left', 1], ['Center', 0], ['Right', 2],
  ['Bottom left', 9], ['Bottom', 8], ['Bottom right', 10],
];
export const BOUNDS = [
  ['OBS_BOUNDS_NONE', 'No bounds'],
  ['OBS_BOUNDS_STRETCH', 'Stretch to bounds'],
  ['OBS_BOUNDS_SCALE_INNER', 'Scale to inner bounds'],
  ['OBS_BOUNDS_SCALE_OUTER', 'Scale to outer bounds'],
  ['OBS_BOUNDS_SCALE_TO_WIDTH', 'Scale to width of bounds'],
  ['OBS_BOUNDS_SCALE_TO_HEIGHT', 'Scale to height of bounds'],
  ['OBS_BOUNDS_MAX_ONLY', 'Maximum size only'],
];
// the fields SetSceneItemTransform takes (width/height/sourceWidth/sourceHeight are read-only)
export const WRITABLE = [
  'positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType', 'boundsAlignment',
  'boundsWidth', 'boundsHeight', 'cropLeft', 'cropRight', 'cropTop', 'cropBottom', 'cropToBounds',
];
export function writable(t) {
  const out = {};
  for (const k of WRITABLE) if (t[k] !== undefined && t[k] !== null) out[k] = t[k];
  return out;
}

// ---------------------------------------------------------------- geometry (canvas pixels)

const hasBounds = (t) => t.boundsType && t.boundsType !== 'OBS_BOUNDS_NONE';
// the unscaled, cropped picture size
export function croppedSize(t) {
  return {
    w: Math.max(0, (t.sourceWidth || 0) - (t.cropLeft || 0) - (t.cropRight || 0)),
    h: Math.max(0, (t.sourceHeight || 0) - (t.cropTop || 0) - (t.cropBottom || 0)),
  };
}
// the box OBS draws (the bounding box when there is one), in the item's own frame relative to its position:
// { left, top, right, bottom } before rotation
export function localBox(t) {
  let w;
  let hh;
  if (hasBounds(t)) {
    w = t.boundsWidth || 0;
    hh = t.boundsHeight || 0;
  } else {
    const c = croppedSize(t);
    w = Math.abs(c.w * (t.scaleX ?? 1));
    hh = Math.abs(c.h * (t.scaleY ?? 1));
  }
  const a = t.alignment ?? ALIGN.LEFT | ALIGN.TOP;
  const left = a & ALIGN.LEFT ? 0 : a & ALIGN.RIGHT ? -w : -w / 2;
  const top = a & ALIGN.TOP ? 0 : a & ALIGN.BOTTOM ? -hh : -hh / 2;
  return { left, top, right: left + w, bottom: top + hh };
}
export function rotate(x, y, deg) {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: x * c - y * s, y: x * s + y * c };
}
// the four corners on the canvas, clockwise from the item's top-left
export function corners(t) {
  const b = localBox(t);
  const px = t.positionX || 0;
  const py = t.positionY || 0;
  return [
    [b.left, b.top], [b.right, b.top], [b.right, b.bottom], [b.left, b.bottom],
  ].map(([x, y]) => {
    const p = rotate(x, y, t.rotation || 0);
    return { x: px + p.x, y: py + p.y };
  });
}
export function aabb(t) {
  const c = corners(t);
  const xs = c.map((p) => p.x);
  const ys = c.map((p) => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
export function contains(t, x, y) {
  const b = localBox(t);
  const p = rotate(x - (t.positionX || 0), y - (t.positionY || 0), -(t.rotation || 0));
  const minX = Math.min(b.left, b.right);
  const maxX = Math.max(b.left, b.right);
  const minY = Math.min(b.top, b.bottom);
  const maxY = Math.max(b.top, b.bottom);
  return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
}

// a new local box (same frame as localBox) becomes a transform: the position moves so the alignment point follows,
// and either the scale (or bounds) or the crop changes to fill it
export function fromLocalBox(t, box, mode = 'scale') {
  const next = { ...t };
  const a = t.alignment ?? ALIGN.LEFT | ALIGN.TOP;
  const w = box.right - box.left;
  const hh = box.bottom - box.top;
  if (mode === 'scale') {
    if (hasBounds(t)) {
      next.boundsWidth = Math.max(1, w);
      next.boundsHeight = Math.max(1, hh);
    } else {
      const c = croppedSize(t);
      const sx = Math.sign(t.scaleX ?? 1) || 1;
      const sy = Math.sign(t.scaleY ?? 1) || 1;
      if (c.w) next.scaleX = sx * Math.max(0.0001, w / c.w);
      if (c.h) next.scaleY = sy * Math.max(0.0001, hh / c.h);
    }
  }
  const ax = a & ALIGN.LEFT ? box.left : a & ALIGN.RIGHT ? box.right : (box.left + box.right) / 2;
  const ay = a & ALIGN.TOP ? box.top : a & ALIGN.BOTTOM ? box.bottom : (box.top + box.bottom) / 2;
  const p = rotate(ax, ay, t.rotation || 0);
  next.positionX = (t.positionX || 0) + p.x;
  next.positionY = (t.positionY || 0) + p.y;
  return next;
}

// ---------------------------------------------------------------- OBS's Transform menu

export async function canvasSize(obs) {
  const v = await obs.call('GetVideoSettings');
  return { w: v.baseWidth || 1920, h: v.baseHeight || 1080 };
}

// each returns the transform to set (from the current one and the canvas size)
export const ACTIONS = {
  reset: (t) => ({
    ...t, positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: 5, boundsType: 'OBS_BOUNDS_NONE',
    boundsAlignment: 0, boundsWidth: t.sourceWidth || 1, boundsHeight: t.sourceHeight || 1,
    cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0,
  }),
  fit: (t, cv) => ({
    ...t, rotation: 0, alignment: 5, positionX: 0, positionY: 0, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0,
    boundsWidth: cv.w, boundsHeight: cv.h,
  }),
  stretch: (t, cv) => ({
    ...t, rotation: 0, alignment: 5, positionX: 0, positionY: 0, boundsType: 'OBS_BOUNDS_STRETCH', boundsAlignment: 0,
    boundsWidth: cv.w, boundsHeight: cv.h,
  }),
  center: (t, cv) => centerOn(t, cv, true, true),
  centerV: (t, cv) => centerOn(t, cv, false, true),
  centerH: (t, cv) => centerOn(t, cv, true, false),
  flipH: (t) => (hasBounds(t) ? { ...t, scaleX: -(t.scaleX ?? 1) } : flipKeepingPlace(t, 'x')),
  flipV: (t) => (hasBounds(t) ? { ...t, scaleY: -(t.scaleY ?? 1) } : flipKeepingPlace(t, 'y')),
  rotCW: (t) => rotateKeepingCenter(t, 90),
  rotCCW: (t) => rotateKeepingCenter(t, -90),
  rot180: (t) => rotateKeepingCenter(t, 180),
};
function centerOn(t, cv, x, y) {
  const b = aabb(t);
  const dx = x ? cv.w / 2 - (b.left + b.right) / 2 : 0;
  const dy = y ? cv.h / 2 - (b.top + b.bottom) / 2 : 0;
  return { ...t, positionX: (t.positionX || 0) + dx, positionY: (t.positionY || 0) + dy };
}
function flipKeepingPlace(t, axis) {
  // OBS flips around the item's centre
  const before = aabb(t);
  const next = axis === 'x' ? { ...t, scaleX: -(t.scaleX ?? 1) } : { ...t, scaleY: -(t.scaleY ?? 1) };
  const after = aabb(next);
  next.positionX = (next.positionX || 0) + ((before.left + before.right) - (after.left + after.right)) / 2;
  next.positionY = (next.positionY || 0) + ((before.top + before.bottom) - (after.top + after.bottom)) / 2;
  return next;
}
function rotateKeepingCenter(t, by) {
  const before = aabb(t);
  const next = { ...t, rotation: (((t.rotation || 0) + by) % 360 + 360) % 360 };
  const after = aabb(next);
  next.positionX = (next.positionX || 0) + ((before.left + before.right) - (after.left + after.right)) / 2;
  next.positionY = (next.positionY || 0) + ((before.top + before.bottom) - (after.top + after.bottom)) / 2;
  return next;
}

export async function getTransform(obs, sceneName, sceneItemId) {
  const r = await obs.call('GetSceneItemTransform', { sceneName, sceneItemId });
  return r.sceneItemTransform || {};
}
export async function setTransform(obs, sceneName, sceneItemId, t) {
  await obs.call('SetSceneItemTransform', { sceneName, sceneItemId, sceneItemTransform: writable(t) });
}
export async function applyAction(ctx, sceneName, sceneItemId, name) {
  return attempt(ctx, 'Transform', async () => {
    const t = await getTransform(ctx.obs, sceneName, sceneItemId);
    const cv = await canvasSize(ctx.obs);
    const next = ACTIONS[name](t, cv);
    await setTransform(ctx.obs, sceneName, sceneItemId, next);
    store(ctx).set('w1.transformTick', Date.now());
    return next;
  });
}

// "Transform" submenu items, as in OBS's source context menu
export function transformMenu(ctx, sceneName, sceneItemId, { locked = false } = {}) {
  const act = (name) => () => applyAction(ctx, sceneName, sceneItemId, name);
  const clip = store(ctx);
  return [
    { label: 'Edit Transform…', id: 'edit-transform', action: () => openTransformDialog(ctx, sceneName, sceneItemId) },
    'sep',
    { label: 'Copy Transform', id: 'copy-transform', action: async () => {
      const t = await attempt(ctx, 'Copy Transform', () => getTransform(ctx.obs, sceneName, sceneItemId));
      if (t) {
        clip.set('w1.transformClipboard', writable(t));
        toast(ctx, 'Transform copied');
      }
    } },
    { label: 'Paste Transform', id: 'paste-transform', disabled: locked || !clip.get('w1.transformClipboard'), action: () =>
      attempt(ctx, 'Paste Transform', async () => {
        await setTransform(ctx.obs, sceneName, sceneItemId, clip.get('w1.transformClipboard'));
        clip.set('w1.transformTick', Date.now());
      }) },
    { label: 'Reset Transform', id: 'reset', disabled: locked, action: act('reset') },
    'sep',
    { label: 'Rotate 90° clockwise', id: 'rotCW', disabled: locked, action: act('rotCW') },
    { label: 'Rotate 90° counter-clockwise', id: 'rotCCW', disabled: locked, action: act('rotCCW') },
    { label: 'Rotate 180°', id: 'rot180', disabled: locked, action: act('rot180') },
    'sep',
    { label: 'Flip horizontal', id: 'flipH', disabled: locked, action: act('flipH') },
    { label: 'Flip vertical', id: 'flipV', disabled: locked, action: act('flipV') },
    'sep',
    { label: 'Fit to screen', id: 'fit', disabled: locked, action: act('fit') },
    { label: 'Stretch to screen', id: 'stretch', disabled: locked, action: act('stretch') },
    { label: 'Center to screen', id: 'center', disabled: locked, action: act('center') },
    { label: 'Center vertically', id: 'centerV', disabled: locked, action: act('centerV') },
    { label: 'Center horizontally', id: 'centerH', disabled: locked, action: act('centerH') },
  ];
}

// ---------------------------------------------------------------- the form (dialog and dock share it)

const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;

// builds the Edit Transform fields; onChange(next transform) on every edit
function transformForm(t0, onChange) {
  let t = { ...t0 };
  const ids = `w1t${Math.random().toString(36).slice(2, 7)}`;
  const field = (key, label, attrs = {}) => {
    const input = h('input', { type: 'number', step: attrs.step || '1', class: 'w1-input num', name: key, id: `${ids}-${key}`, ...attrs });
    return { input, el: h('label', { class: 'w1-field', for: `${ids}-${key}` }, h('span', {}, label), input) };
  };
  const alignSelect = (name, label) => {
    const s = h('select', { class: 'w1-input', name, 'aria-label': label }, ALIGNMENTS.map(([l, v]) => h('option', { value: String(v) }, l)));
    return { input: s, el: h('label', { class: 'w1-field' }, h('span', {}, label), s) };
  };
  const posX = field('positionX', 'Position X', { step: '1' });
  const posY = field('positionY', 'Position Y', { step: '1' });
  const rot = field('rotation', 'Rotation (°)', { step: '0.1' });
  const sizeW = field('width', 'Width', { step: '1', min: '0' });
  const sizeH = field('height', 'Height', { step: '1', min: '0' });
  const align = alignSelect('alignment', 'Positional alignment');
  const btype = h('select', { class: 'w1-input', name: 'boundsType', 'aria-label': 'Bounding box type' }, BOUNDS.map(([v, l]) => h('option', { value: v }, l)));
  const bAlign = alignSelect('boundsAlignment', 'Alignment in bounding box');
  const bW = field('boundsWidth', 'Bounding box width', { min: '1' });
  const bH = field('boundsHeight', 'Bounding box height', { min: '1' });
  const cropToBounds = h('input', { type: 'checkbox', name: 'cropToBounds' });
  const crops = ['cropLeft', 'cropRight', 'cropTop', 'cropBottom'].map((k, i) => field(k, ['Crop left', 'Crop right', 'Crop top', 'Crop bottom'][i], { min: '0' }));
  const boundsOnly = h('div', { class: 'w1-grid' }, bAlign.el, bW.el, bH.el,
    h('label', { class: 'w1-check' }, cropToBounds, h('span', {}, 'Crop to bounding box')));

  const fill = () => {
    posX.input.value = round(num(t.positionX), 1);
    posY.input.value = round(num(t.positionY), 1);
    rot.input.value = round(num(t.rotation), 2);
    const c = croppedSize(t);
    sizeW.input.value = round(Math.abs(c.w * num(t.scaleX, 1)), 1);
    sizeH.input.value = round(Math.abs(c.h * num(t.scaleY, 1)), 1);
    align.input.value = String(t.alignment ?? 5);
    btype.value = t.boundsType || 'OBS_BOUNDS_NONE';
    bAlign.input.value = String(t.boundsAlignment ?? 0);
    bW.input.value = round(num(t.boundsWidth), 1);
    bH.input.value = round(num(t.boundsHeight), 1);
    cropToBounds.checked = !!t.cropToBounds;
    crops.forEach((f) => (f.input.value = Math.round(num(t[f.input.name]))));
    const nb = !hasBounds(t);
    boundsOnly.hidden = nb;
    sizeW.input.disabled = !nb;
    sizeH.input.disabled = !nb;
    sizeW.el.title = nb ? '' : 'The bounding box sets the size';
  };
  const read = (e) => {
    const n = e && e.target && e.target.name;
    t.positionX = num(posX.input.value);
    t.positionY = num(posY.input.value);
    t.rotation = num(rot.input.value);
    t.alignment = Number(align.input.value);
    t.boundsType = btype.value;
    t.boundsAlignment = Number(bAlign.input.value);
    t.boundsWidth = Math.max(1, num(bW.input.value, 1));
    t.boundsHeight = Math.max(1, num(bH.input.value, 1));
    t.cropToBounds = cropToBounds.checked;
    for (const f of crops) t[f.input.name] = Math.max(0, Math.round(num(f.input.value)));
    const c = croppedSize(t);
    if (n === 'width' && c.w) t.scaleX = (Math.sign(t.scaleX || 1) || 1) * Math.max(0.0001, num(sizeW.input.value) / c.w);
    if (n === 'height' && c.h) t.scaleY = (Math.sign(t.scaleY || 1) || 1) * Math.max(0.0001, num(sizeH.input.value) / c.h);
    if (n === 'boundsType' && hasBounds(t) && !(t0.boundsWidth > 1)) {
      const b = localBox({ ...t, boundsType: 'OBS_BOUNDS_NONE' });
      t.boundsWidth = Math.max(1, b.right - b.left);
      t.boundsHeight = Math.max(1, b.bottom - b.top);
    }
    if (n === 'boundsType' || n?.startsWith('crop')) fill();
    else {
      const nb = !hasBounds(t);
      boundsOnly.hidden = nb;
    }
    onChange({ ...t });
  };
  const root = h(
    'div',
    { class: 'w1-transform-form', oninput: read, onchange: read },
    h('fieldset', { class: 'w1-set' }, h('legend', {}, 'Position and size'),
      h('div', { class: 'w1-grid' }, posX.el, posY.el, rot.el, sizeW.el, sizeH.el, align.el)),
    h('fieldset', { class: 'w1-set' }, h('legend', {}, 'Bounding box'),
      h('label', { class: 'w1-field' }, h('span', {}, 'Bounding box type'), btype), boundsOnly),
    h('fieldset', { class: 'w1-set' }, h('legend', {}, 'Crop'), h('div', { class: 'w1-grid' }, crops.map((f) => f.el))),
  );
  fill();
  return {
    el: root,
    set(next) {
      if (root.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return; // don't fight the typist
      t = { ...next };
      fill();
    },
    get: () => ({ ...t }),
  };
}

// the Edit Transform dialog: edits apply live (throttled); Cancel puts the old transform back, like OBS
export async function openTransformDialog(ctx, sceneName, sceneItemId, sourceName = '') {
  loadCss('../../css/panels/transform.css');
  const t0 = await attempt(ctx, 'Edit Transform', () => getTransform(ctx.obs, sceneName, sceneItemId));
  if (!t0) return;
  const cv = await attempt(ctx, 'Canvas', () => canvasSize(ctx.obs));
  const push = throttle((t) => attempt(ctx, 'Transform', () => setTransform(ctx.obs, sceneName, sceneItemId, t)), 80);
  const form = transformForm(t0, (t) => push(t));
  const quick = h('div', { class: 'w1-quick' },
    ...[['Reset', 'reset'], ['Fit', 'fit'], ['Stretch', 'stretch'], ['Center', 'center'], ['Flip H', 'flipH'], ['Flip V', 'flipV']].map(([l, a]) =>
      h('button', { type: 'button', class: 'w1-btn', 'data-quick': a, onclick: () => {
        const next = ACTIONS[a](form.get(), cv || { w: 1920, h: 1080 });
        form.set(next);
        push(next);
        push.flush();
      } }, l)));
  const v = await dialog({
    title: sourceName ? `Edit Transform: ${sourceName}` : 'Edit Transform',
    body: h('div', {}, quick, form.el),
    wide: true,
    className: 'w1-transform-dialog',
    buttons: [
      { label: 'Cancel', value: 'cancel', kind: 'ghost' },
      { label: 'Close', value: 'ok', kind: 'primary' },
    ],
  });
  push.flush();
  if (v === 'cancel' || v === null) {
    push.cancel();
    await attempt(ctx, 'Transform', () => setTransform(ctx.obs, sceneName, sceneItemId, t0));
  }
  store(ctx).set('w1.transformTick', Date.now());
}

// ---------------------------------------------------------------- the dock

export const panel = {
  id: 'transform',
  title: 'Transform',
  icon: 'transform',
  mount(el, ctx) {
    loadCss('../../css/panels/transform.css');
    const st = store(ctx);
    const life = lifetime(ctx);
    let current = null; // { sceneName, sceneItemId, sourceName, locked }
    let form = null;
    const push = throttle((sel, t) => attempt(ctx, 'Transform', () => setTransform(ctx.obs, sel.sceneName, sel.sceneItemId, t)), 80);
    const root = h('div', { class: 'w1-dock w1-transform-dock' });
    el.replaceChildren(root);

    const render = async () => {
      const sel = st.get('w1.item');
      if (!sel) {
        current = null;
        form = null;
        root.replaceChildren(h('p', { class: 'w1-empty' }, 'Select a source in the Sources dock or on the preview to edit its transform.'));
        return;
      }
      const t = await attempt(ctx, 'Transform', () => getTransform(ctx.obs, sel.sceneName, sel.sceneItemId));
      if (!life.alive || !t) return;
      const same = current && current.sceneName === sel.sceneName && current.sceneItemId === sel.sceneItemId;
      if (same && form) {
        form.set(t);
        return;
      }
      current = sel;
      form = transformForm(t, (next) => !sel.locked && push(sel, next));
      const lockedNote = sel.locked ? h('p', { class: 'w1-note' }, icon('lock'), ' Locked: unlock it in Sources to edit.') : null;
      if (sel.locked) for (const i of form.el.querySelectorAll('input, select')) i.disabled = true;
      root.replaceChildren(...[
        h('div', { class: 'w1-transform-head' }, h('strong', { class: 'w1-name' }, sel.sourceName || ''),
          h('button', { type: 'button', class: 'w1-btn small', onclick: () => openTransformDialog(ctx, sel.sceneName, sel.sceneItemId, sel.sourceName) }, 'Edit Transform…')),
        lockedNote,
        h('div', { class: 'w1-quick' },
          ...[['Reset', 'reset'], ['Fit', 'fit'], ['Stretch', 'stretch'], ['Center', 'center'], ['Flip H', 'flipH'], ['Flip V', 'flipV']].map(([l, a]) =>
            h('button', { type: 'button', class: 'w1-btn small', 'data-quick': a, disabled: !!sel.locked, onclick: async () => {
              const next = await applyAction(ctx, sel.sceneName, sel.sceneItemId, a);
              if (next && form) form.set(next);
            } }, l))),
        form.el,
      ].filter(Boolean));
    };
    life.add(st.on('w1.item', render));
    life.add(st.on('w1.transformTick', render));
    life.on('SceneItemTransformChanged', (d) => {
      if (current && d.sceneItemId === current.sceneItemId && d.sceneName === current.sceneName && form) form.set(d.sceneItemTransform);
    });
    render();
    this._life = life;
  },
  unmount() {
    if (this._life) this._life.end();
  },
};
