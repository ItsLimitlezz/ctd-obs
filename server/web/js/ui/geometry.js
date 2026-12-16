// Scene item geometry for CTD OBS Web (transform dialog and preview editor). Pure functions, no DOM:
// unit-tested in test/geometry.test.mjs.
//
// A transform is obs-websocket's SceneItemTransform: positionX/Y, rotation (degrees), scaleX/Y (negative = flipped),
// alignment (bitmask), boundsType/Width/Height/Alignment, cropLeft/Top/Right/Bottom, sourceWidth/Height.
// "Unit space" is the item's own box: (0,0) is the source's top-left, (1,1) its bottom-right, whatever the flip or
// rotation; OBS's matrix maps it onto the canvas like this:
//   canvas = position + R(rotation) · ((u − ax)·w·sx, (v − ay)·h·sy)
// where (ax, ay) is the alignment point inside the box and w, h, sx, sy come from boxOf().

export const ALIGN = { CENTER: 0, LEFT: 1, RIGHT: 2, TOP: 4, BOTTOM: 8 };
export const BOUNDS = [
  'OBS_BOUNDS_NONE',
  'OBS_BOUNDS_STRETCH',
  'OBS_BOUNDS_SCALE_INNER',
  'OBS_BOUNDS_SCALE_OUTER',
  'OBS_BOUNDS_SCALE_TO_WIDTH',
  'OBS_BOUNDS_SCALE_TO_HEIGHT',
  'OBS_BOUNDS_MAX_ONLY',
];
// what SetSceneItemTransform accepts (the rest of GetSceneItemTransform is read-only)
export const WRITABLE = [
  'positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment',
  'boundsType', 'boundsAlignment', 'boundsWidth', 'boundsHeight',
  'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'cropToBounds',
];
// the eight handles, in unit space; names are for the unflipped, unrotated item
export const HANDLES = [
  { id: 'tl', u: 0, v: 0 }, { id: 't', u: 0.5, v: 0 }, { id: 'tr', u: 1, v: 0 }, { id: 'r', u: 1, v: 0.5 },
  { id: 'br', u: 1, v: 1 }, { id: 'b', u: 0.5, v: 1 }, { id: 'bl', u: 0, v: 1 }, { id: 'l', u: 0, v: 0.5 },
];

const DEFAULTS = {
  positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: ALIGN.LEFT | ALIGN.TOP,
  boundsType: 'OBS_BOUNDS_NONE', boundsAlignment: 0, boundsWidth: 0, boundsHeight: 0,
  cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, sourceWidth: 0, sourceHeight: 0,
};
export const normalise = (t) => ({ ...DEFAULTS, ...(t || {}) });

export function writable(t) {
  const out = {};
  for (const k of WRITABLE) if (t[k] !== undefined) out[k] = t[k];
  // OBS refuses bounds under 1 px even when bounds are off
  if (out.boundsWidth !== undefined) out.boundsWidth = Math.max(1, out.boundsWidth);
  if (out.boundsHeight !== undefined) out.boundsHeight = Math.max(1, out.boundsHeight);
  return out;
}

const rad = (deg) => (deg * Math.PI) / 180;
const rot = (x, y, deg) => {
  const c = Math.cos(rad(deg));
  const s = Math.sin(rad(deg));
  return { x: x * c - y * s, y: x * s + y * c };
};

export function alignFrac(alignment) {
  const a = alignment | 0;
  return {
    ax: a & ALIGN.LEFT ? 0 : a & ALIGN.RIGHT ? 1 : 0.5,
    ay: a & ALIGN.TOP ? 0 : a & ALIGN.BOTTOM ? 1 : 0.5,
  };
}

export const hasBounds = (t) => !!t.boundsType && t.boundsType !== 'OBS_BOUNDS_NONE';

// the source's size after crop
export function croppedSize(t) {
  return {
    w: Math.max(0, (t.sourceWidth || 0) - (t.cropLeft || 0) - (t.cropRight || 0)),
    h: Math.max(0, (t.sourceHeight || 0) - (t.cropTop || 0) - (t.cropBottom || 0)),
  };
}

// the box OBS draws the red outline round: bounds if set (never flipped), else the cropped source, scaled
export function boxOf(t) {
  t = normalise(t);
  if (hasBounds(t)) return { w: t.boundsWidth, h: t.boundsHeight, sx: 1, sy: 1 };
  const { w, h } = croppedSize(t);
  return { w, h, sx: t.scaleX, sy: t.scaleY };
}

export function toCanvas(t, u, v) {
  t = normalise(t);
  const { w, h, sx, sy } = boxOf(t);
  const { ax, ay } = alignFrac(t.alignment);
  const p = rot((u - ax) * w * sx, (v - ay) * h * sy, t.rotation);
  return { x: t.positionX + p.x, y: t.positionY + p.y };
}

// canvas point → unit space; null for a zero-size item
export function toUnit(t, x, y) {
  t = normalise(t);
  const { w, h, sx, sy } = boxOf(t);
  if (!w || !h || !sx || !sy) return null;
  const { ax, ay } = alignFrac(t.alignment);
  const p = rot(x - t.positionX, y - t.positionY, -t.rotation);
  return { u: p.x / (w * sx) + ax, v: p.y / (h * sy) + ay };
}

export function corners(t) {
  return [toCanvas(t, 0, 0), toCanvas(t, 1, 0), toCanvas(t, 1, 1), toCanvas(t, 0, 1)];
}

export function aabb(t) {
  const c = corners(t);
  const xs = c.map((p) => p.x);
  const ys = c.map((p) => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2, w: right - left, h: bottom - top };
}

export function unionBox(boxes) {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.left));
  const top = Math.min(...boxes.map((b) => b.top));
  const right = Math.max(...boxes.map((b) => b.right));
  const bottom = Math.max(...boxes.map((b) => b.bottom));
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2, w: right - left, h: bottom - top };
}

// slop: extra margin in canvas px, for fingers
export function contains(t, x, y, slop = 0) {
  const p = toUnit(t, x, y);
  if (!p) return false;
  const { w, h, sx, sy } = boxOf(t);
  const mu = slop / Math.abs(w * sx);
  const mv = slop / Math.abs(h * sy);
  return p.u >= -mu && p.u <= 1 + mu && p.v >= -mv && p.v <= 1 + mv;
}

// items: [{ sceneItemId, sceneItemIndex, sceneItemEnabled, transform }]; the top-most visible item under (x, y)
export function hitTest(items, x, y, slop = 0) {
  const sorted = [...items].filter((i) => i.sceneItemEnabled !== false && i.transform)
    .sort((a, b) => b.sceneItemIndex - a.sceneItemIndex);
  return sorted.find((i) => contains(i.transform, x, y, slop)) || null;
}

// the handle (in canvas px) within radius of (x, y), or null
export function handleAt(t, x, y, radius) {
  let best = null;
  for (const hd of HANDLES) {
    const p = toCanvas(t, hd.u, hd.v);
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= radius && (!best || d < best.d)) best = { ...hd, d };
  }
  return best;
}

// ------------------------------------------------------------ snapping

// guides: the canvas edges and centre, plus other items' edges and centres
export function snapTargets(canvas, others = []) {
  const xs = [{ at: 0, kind: 'edge' }, { at: canvas.width / 2, kind: 'centre' }, { at: canvas.width, kind: 'edge' }];
  const ys = [{ at: 0, kind: 'edge' }, { at: canvas.height / 2, kind: 'centre' }, { at: canvas.height, kind: 'edge' }];
  for (const b of others) {
    xs.push({ at: b.left, kind: 'item' }, { at: b.cx, kind: 'item' }, { at: b.right, kind: 'item' });
    ys.push({ at: b.top, kind: 'item' }, { at: b.cy, kind: 'item' }, { at: b.bottom, kind: 'item' });
  }
  return { xs, ys };
}

function snapAxis(values, targets, threshold) {
  let best = null;
  for (const v of values) {
    for (const t of targets) {
      const d = t.at - v;
      if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t.at, kind: t.kind };
    }
  }
  return best;
}

// box: the moving selection's aabb after the raw move; returns the correction and the guide lines hit
export function snapBox(box, targets, threshold) {
  const sx = snapAxis([box.left, box.cx, box.right], targets.xs, threshold);
  const sy = snapAxis([box.top, box.cy, box.bottom], targets.ys, threshold);
  return { dx: sx ? sx.d : 0, dy: sy ? sy.d : 0, guides: { x: sx ? sx.at : null, y: sy ? sy.at : null } };
}

export function snapPoint(p, targets, threshold) {
  const sx = snapAxis([p.x], targets.xs, threshold);
  const sy = snapAxis([p.y], targets.ys, threshold);
  return { x: p.x + (sx ? sx.d : 0), y: p.y + (sy ? sy.d : 0), guides: { x: sx ? sx.at : null, y: sy ? sy.at : null } };
}

// ------------------------------------------------------------ edits (each returns a new transform)

export function move(t, dx, dy) {
  t = normalise(t);
  return { ...t, positionX: t.positionX + dx, positionY: t.positionY + dy };
}

// keep unit point (fu, fv) of `before` at the same canvas spot in `after`
function pin(before, after, fu, fv) {
  const a = toCanvas(before, fu, fv);
  const b = toCanvas(after, fu, fv);
  return { ...after, positionX: after.positionX + a.x - b.x, positionY: after.positionY + a.y - b.y };
}

// drag handle `hd` ({u, v}) to canvas point (x, y); the opposite side stays put.
// keepAspect: corners scale both axes by one factor; edges scale the other axis about its centre too.
export function scaleTo(t, hd, x, y, { keepAspect = true } = {}) {
  t = normalise(t);
  const { w, h, sx, sy } = boxOf(t);
  if (!w || !h) return t;
  const { ax, ay } = alignFrac(t.alignment);
  const fu = 1 - hd.u;
  const fv = 1 - hd.v;
  const L = rot(x - t.positionX, y - t.positionY, -t.rotation);
  const fixed = { x: (fu - ax) * w * sx, y: (fv - ay) * h * sy };
  const oldX = (hd.u - fu) * w * sx; // signed extent from the fixed side to the handle
  const oldY = (hd.v - fv) * h * sy;
  const minX = 1 / Math.abs(w * sx);
  const minY = 1 / Math.abs(h * sy);
  let kx = hd.u === 0.5 ? null : Math.max(minX, (L.x - fixed.x) / oldX);
  let ky = hd.v === 0.5 ? null : Math.max(minY, (L.y - fixed.y) / oldY);
  if (keepAspect) {
    if (kx === null) kx = ky;
    else if (ky === null) ky = kx;
    else if (Math.abs(kx - 1) >= Math.abs(ky - 1)) ky = kx;
    else kx = ky;
    kx = Math.max(kx, minX, minY);
    ky = kx;
  }
  kx = kx ?? 1;
  ky = ky ?? 1;
  const next = hasBounds(t)
    ? { ...t, boundsWidth: Math.max(1, t.boundsWidth * kx), boundsHeight: Math.max(1, t.boundsHeight * ky) }
    : { ...t, scaleX: t.scaleX * kx, scaleY: t.scaleY * ky };
  // edges with keepAspect grow the other axis about its middle
  return pin(t, next, hd.u === 0.5 ? 0.5 : fu, hd.v === 0.5 ? 0.5 : fv);
}

// alt-drag: crop the side(s) of handle `hd` to canvas point (x, y), in source pixels; the picture stays put
export function cropTo(t, hd, x, y) {
  t = normalise(t);
  const { w: cw, h: ch } = croppedSize(t);
  if (!cw || !ch) return t;
  const box = boxOf(t);
  const { ax, ay } = alignFrac(t.alignment);
  const L = rot(x - t.positionX, y - t.positionY, -t.rotation);
  // source pixels per local unit along each axis
  const px = hasBounds(t) ? box.w / cw : box.sx;
  const py = hasBounds(t) ? box.h / ch : box.sy;
  const next = { ...t };
  const sw = t.sourceWidth;
  const sh = t.sourceHeight;
  if (hd.u === 0 || hd.u === 1) {
    const edge = (hd.u - ax) * box.w * box.sx;
    const delta = (L.x - edge) / px; // source px, + means towards the source's right
    if (hd.u === 0) next.cropLeft = clamp(Math.round(t.cropLeft + delta), 0, sw - t.cropRight - 1);
    else next.cropRight = clamp(Math.round(t.cropRight - delta), 0, sw - t.cropLeft - 1);
  }
  if (hd.v === 0 || hd.v === 1) {
    const edge = (hd.v - ay) * box.h * box.sy;
    const delta = (L.y - edge) / py;
    if (hd.v === 0) next.cropTop = clamp(Math.round(t.cropTop + delta), 0, sh - t.cropBottom - 1);
    else next.cropBottom = clamp(Math.round(t.cropBottom - delta), 0, sh - t.cropTop - 1);
  }
  if (hasBounds(t)) return next; // the bounds box doesn't move
  // keep what's left of the picture where it was: pin the far side, measured in source pixels
  const before = toCanvas(t, hd.u === 0 ? 1 : 0, hd.v === 0 ? 1 : 0);
  const after = toCanvas(next, hd.u === 0 ? 1 : 0, hd.v === 0 ? 1 : 0);
  return { ...next, positionX: next.positionX + before.x - after.x, positionY: next.positionY + before.y - after.y };
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// the box's centre on the canvas
export function centreOf(t) {
  return toCanvas(t, 0.5, 0.5);
}

function keepCentre(before, after) {
  return pin(before, after, 0.5, 0.5);
}

export function reset(t) {
  t = normalise(t);
  return {
    ...t, positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, alignment: ALIGN.LEFT | ALIGN.TOP,
    boundsType: 'OBS_BOUNDS_NONE', boundsAlignment: 0, boundsWidth: Math.max(1, t.sourceWidth), boundsHeight: Math.max(1, t.sourceHeight),
    cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0,
  };
}

// OBS's Fit to screen (scale inner) and Stretch to screen: bounds the size of the canvas
export function fitToScreen(t, canvas, boundsType = 'OBS_BOUNDS_SCALE_INNER') {
  t = normalise(t);
  return {
    ...t, positionX: 0, positionY: 0, rotation: 0, scaleX: Math.abs(t.scaleX) || 1, scaleY: Math.abs(t.scaleY) || 1,
    alignment: ALIGN.LEFT | ALIGN.TOP, boundsType, boundsAlignment: ALIGN.CENTER,
    boundsWidth: canvas.width, boundsHeight: canvas.height,
  };
}
export const stretchToScreen = (t, canvas) => fitToScreen(t, canvas, 'OBS_BOUNDS_STRETCH');

// axis: 'h', 'v' or 'both'
export function centreOnScreen(t, canvas, axis = 'both') {
  t = normalise(t);
  const b = aabb(t);
  const dx = axis === 'v' ? 0 : canvas.width / 2 - b.cx;
  const dy = axis === 'h' ? 0 : canvas.height / 2 - b.cy;
  return move(t, dx, dy);
}

export function flip(t, axis) {
  t = normalise(t);
  return keepCentre(t, axis === 'h' ? { ...t, scaleX: -t.scaleX } : { ...t, scaleY: -t.scaleY });
}

export function rotateBy(t, deg) {
  t = normalise(t);
  let r = (t.rotation + deg) % 360;
  if (r < 0) r += 360;
  return keepCentre(t, { ...t, rotation: r });
}

// for nudge and drag: the moved transforms of several items, snapped as one group
export function moveGroup(transforms, dx, dy, { targets = null, threshold = 0 } = {}) {
  let moved = transforms.map((t) => move(t, dx, dy));
  let guides = { x: null, y: null };
  if (targets && threshold > 0) {
    const s = snapBox(unionBox(moved.map(aabb)), targets, threshold);
    moved = moved.map((t) => move(t, s.dx, s.dy));
    guides = s.guides;
  }
  return { transforms: moved, guides };
}

// ------------------------------------------------------------ groups
// A source inside a group has its transform in the group's own space: (0, 0) is the group's top-left and the group's
// sourceWidth × sourceHeight is its size. The group's transform then maps that space onto the canvas.

export function groupToCanvas(groupT, x, y) {
  const gt = normalise(groupT);
  const sw = gt.sourceWidth || 1;
  const sh = gt.sourceHeight || 1;
  return toCanvas(gt, x / sw, y / sh);
}

export function canvasToGroup(groupT, x, y) {
  const gt = normalise(groupT);
  const u = toUnit(gt, x, y);
  if (!u) return null;
  return { x: u.u * (gt.sourceWidth || 1), y: u.v * (gt.sourceHeight || 1) };
}

// a canvas-space delta (dx, dy) as a delta in the group's space (for moving and nudging what's inside)
export function deltaInGroup(groupT, dx, dy) {
  const a = canvasToGroup(groupT, 0, 0);
  const b = canvasToGroup(groupT, dx, dy);
  return a && b ? { x: b.x - a.x, y: b.y - a.y } : { x: dx, y: dy };
}

export function boxOfPoints(points) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2, w: right - left, h: bottom - top };
}
