// Unit tests for js/ui/geometry.js (node --test test/geometry.test.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../js/ui/geometry.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const T = (o = {}) => g.normalise({ sourceWidth: 1920, sourceHeight: 1080, ...o });
const canvas = { width: 1920, height: 1080 };
const H = Object.fromEntries(g.HANDLES.map((h) => [h.id, h]));

test('box of a plain item: source size × scale, from its top-left', () => {
  const t = T({ positionX: 100, positionY: 50, scaleX: 0.5, scaleY: 0.5 });
  const b = g.aabb(t);
  near(b.left, 100); near(b.top, 50); near(b.right, 1060); near(b.bottom, 590);
});

test('alignment moves the box round its position', () => {
  const b = g.aabb(T({ positionX: 960, positionY: 540, alignment: g.ALIGN.CENTER, scaleX: 0.5, scaleY: 0.5 }));
  near(b.left, 480); near(b.top, 270);
  const br = g.aabb(T({ positionX: 1920, positionY: 1080, alignment: g.ALIGN.RIGHT | g.ALIGN.BOTTOM, scaleX: 0.5, scaleY: 0.5 }));
  near(br.left, 960); near(br.top, 540);
});

test('crop shrinks the box; bounds replace it', () => {
  const c = g.aabb(T({ cropLeft: 100, cropRight: 20, cropTop: 80 }));
  near(c.w, 1800); near(c.h, 1000);
  const b = g.aabb(T({ boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 640, boundsHeight: 360, scaleX: 3 }));
  near(b.w, 640); near(b.h, 360);
});

test('rotation turns the box about its position', () => {
  const t = T({ rotation: 90, sourceWidth: 200, sourceHeight: 100 });
  const c = g.corners(t);
  near(c[1].x, 0); near(c[1].y, 200); // top-right goes below the position
  const b = g.aabb(t);
  near(b.left, -100); near(b.right, 0); near(b.bottom, 200);
});

test('flipped items extend the other way', () => {
  const b = g.aabb(T({ positionX: 500, scaleX: -0.25, scaleY: 0.25 }));
  near(b.left, 20); near(b.right, 500);
});

test('toUnit undoes toCanvas', () => {
  const t = T({ positionX: 300, positionY: 200, rotation: 33, scaleX: -0.4, scaleY: 0.7, alignment: g.ALIGN.CENTER, cropLeft: 40 });
  const p = g.toCanvas(t, 0.3, 0.8);
  const u = g.toUnit(t, p.x, p.y);
  near(u.u, 0.3); near(u.v, 0.8);
});

test('hit test: top-most visible item wins; hidden ones are skipped', () => {
  const items = [
    { sceneItemId: 1, sceneItemIndex: 0, sceneItemEnabled: true, transform: T() },
    { sceneItemId: 2, sceneItemIndex: 1, sceneItemEnabled: true, transform: T({ positionX: 100, positionY: 100, scaleX: 0.25, scaleY: 0.25 }) },
    { sceneItemId: 3, sceneItemIndex: 2, sceneItemEnabled: false, transform: T() },
  ];
  assert.equal(g.hitTest(items, 150, 150).sceneItemId, 2);
  assert.equal(g.hitTest(items, 1000, 900).sceneItemId, 1);
  assert.equal(g.hitTest(items, 2000, 900), null);
  // rotated: a point inside its aabb but outside the box misses
  const r = [{ sceneItemId: 4, sceneItemIndex: 0, transform: T({ positionX: 500, positionY: 500, alignment: 0, rotation: 45, sourceWidth: 200, sourceHeight: 200 }) }];
  assert.equal(g.hitTest(r, 500, 500).sceneItemId, 4);
  assert.equal(g.hitTest(r, 420, 420), null);
  assert.equal(g.hitTest(r, 420, 420, 40).sceneItemId, 4, 'slop for fingers');
});

test('handleAt finds the nearest handle', () => {
  const t = T({ scaleX: 0.5, scaleY: 0.5 });
  assert.equal(g.handleAt(t, 958, 542, 10).id, 'br');
  assert.equal(g.handleAt(t, 480, 2, 10).id, 't');
  assert.equal(g.handleAt(t, 300, 300, 10), null);
});

test('scale from the bottom-right corner keeps aspect and the top-left still', () => {
  const t = T({ positionX: 100, positionY: 100, scaleX: 0.5, scaleY: 0.5 });
  const s = g.scaleTo(t, H.br, 100 + 1920, 100 + 300); // x says 1.0, y says ~0.28: x moved more
  near(s.scaleX, 1); near(s.scaleY, 1);
  near(s.positionX, 100); near(s.positionY, 100);
});

test('free scale (shift) changes each axis', () => {
  const t = T({ scaleX: 0.5, scaleY: 0.5 });
  const s = g.scaleTo(t, H.br, 1920, 270, { keepAspect: false });
  near(s.scaleX, 1); near(s.scaleY, 0.25);
});

test('scale from the top-left keeps the bottom-right still', () => {
  const t = T({ positionX: 100, positionY: 100, scaleX: 0.5, scaleY: 0.5 });
  const before = g.toCanvas(t, 1, 1);
  const s = g.scaleTo(t, H.tl, 580, 370);
  const after = g.toCanvas(s, 1, 1);
  near(after.x, before.x); near(after.y, before.y);
  near(s.scaleX, 0.25); near(s.positionX, 580);
});

test('edge handle with aspect: other axis grows about its middle', () => {
  const t = T({ scaleX: 0.5, scaleY: 0.5 });
  const s = g.scaleTo(t, H.r, 1920, 0);
  near(s.scaleX, 1); near(s.scaleY, 1);
  near(g.centreOf(s).y, g.centreOf(t).y);
  near(g.aabb(s).left, 0);
});

test('scale on a rotated, centred item keeps the opposite corner', () => {
  const t = T({ positionX: 960, positionY: 540, alignment: 0, rotation: 30, scaleX: 0.3, scaleY: 0.3 });
  const fixed = g.toCanvas(t, 0, 0);
  const target = g.toCanvas(T({ ...t, scaleX: 0.6, scaleY: 0.6, positionX: t.positionX, positionY: t.positionY }), 1, 1);
  const s = g.scaleTo(t, H.br, target.x + 5, target.y - 3);
  const fixed2 = g.toCanvas(s, 0, 0);
  near(fixed2.x, fixed.x, 1e-6); near(fixed2.y, fixed.y, 1e-6);
  assert.ok(s.scaleX > 0.3 && Math.abs(s.scaleX - s.scaleY) < 1e-9);
});

test('scale never flips or collapses', () => {
  const t = T({ scaleX: 0.5, scaleY: 0.5 });
  const s = g.scaleTo(t, H.br, -500, -500);
  assert.ok(s.scaleX > 0 && s.scaleY > 0);
  assert.ok(g.aabb(s).w >= 0.99);
});

test('scale with bounds changes the bounds box, not the scale', () => {
  const t = T({ boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsWidth: 640, boundsHeight: 360 });
  const s = g.scaleTo(t, H.br, 1280, 720);
  near(s.boundsWidth, 1280); near(s.boundsHeight, 720); near(s.scaleX, 1);
});

test('crop from the left: picture stays put, the left edge moves in', () => {
  const t = T({ positionX: 100, positionY: 100, scaleX: 0.5, scaleY: 0.5 });
  const rightBefore = g.aabb(t).right;
  const c = g.cropTo(t, H.l, 200, 300); // 100 canvas px in = 200 source px
  assert.equal(c.cropLeft, 200);
  near(g.aabb(c).left, 200); near(g.aabb(c).right, rightBefore);
});

test('crop from the bottom-right, and back out to zero', () => {
  const t = T({ scaleX: 0.5, scaleY: 0.5 });
  const c = g.cropTo(t, H.br, 860, 490);
  assert.equal(c.cropRight, 200); assert.equal(c.cropBottom, 100);
  near(c.positionX, 0); near(c.positionY, 0);
  const back = g.cropTo(c, H.br, 2000, 2000);
  assert.equal(back.cropRight, 0); assert.equal(back.cropBottom, 0);
});

test('crop on a flipped item crops the source side under the handle', () => {
  const t = T({ positionX: 960, scaleX: -0.5, scaleY: 0.5 }); // unit u=0 is drawn on the right, at x=960
  const c = g.cropTo(t, H.l, 910, 0);
  assert.equal(c.cropLeft, 100);
  near(g.aabb(c).right, 910);
});

test('crop never leaves less than a pixel', () => {
  const c = g.cropTo(T(), H.r, -5000, 0);
  assert.equal(c.cropRight, 1919);
});

test('snap a moving box to canvas centre and edges', () => {
  const targets = g.snapTargets(canvas);
  const box = g.aabb(T({ positionX: 485, positionY: 3, scaleX: 0.5, scaleY: 0.5 })); // centre x 965
  const s = g.snapBox(box, targets, 8);
  near(s.dx, -5); near(s.dy, -3);
  assert.equal(s.guides.x, 960); assert.equal(s.guides.y, 0);
  const far = g.snapBox(g.aabb(T({ positionX: 300, positionY: 300, scaleX: 0.1, scaleY: 0.1 })), targets, 8);
  assert.equal(far.dx, 0); assert.equal(far.guides.x, null);
});

test('snap to another source\'s edge', () => {
  const other = g.aabb(T({ positionX: 1000, positionY: 600, scaleX: 0.25, scaleY: 0.25 }));
  const targets = g.snapTargets(canvas, [other]);
  const box = g.aabb(T({ positionX: 1004 - 480, positionY: 200, scaleX: 0.25, scaleY: 0.25 })); // right = 1004
  const s = g.snapBox(box, targets, 6);
  near(s.dx, -4); assert.equal(s.guides.x, 1000);
});

test('group move snaps as one', () => {
  const a = T({ positionX: 7, positionY: 400, scaleX: 0.1, scaleY: 0.1 });
  const b = T({ positionX: 300, positionY: 420, scaleX: 0.1, scaleY: 0.1 });
  const { transforms, guides } = g.moveGroup([a, b], 0, 0, { targets: g.snapTargets(canvas), threshold: 10 });
  near(transforms[0].positionX, 0); near(transforms[1].positionX, 293); assert.equal(guides.x, 0);
});

test('fit, stretch, centre, reset', () => {
  const t = T({ positionX: 77, rotation: 12, scaleX: 0.3, scaleY: 0.3, sourceWidth: 1280, sourceHeight: 720 });
  const f = g.fitToScreen(t, canvas);
  assert.equal(f.boundsType, 'OBS_BOUNDS_SCALE_INNER'); assert.equal(f.boundsWidth, 1920); assert.equal(f.rotation, 0);
  assert.equal(g.stretchToScreen(t, canvas).boundsType, 'OBS_BOUNDS_STRETCH');
  const c = g.centreOnScreen(t, canvas);
  const cc = g.aabb(c);
  near(cc.cx, 960); near(cc.cy, 540);
  const ch = g.aabb(g.centreOnScreen(t, canvas, 'h'));
  near(ch.cx, 960); near(ch.cy, g.aabb(t).cy);
  const r = g.reset({ ...t, cropLeft: 9, boundsType: 'OBS_BOUNDS_STRETCH' });
  assert.equal(r.scaleX, 1); assert.equal(r.cropLeft, 0); assert.equal(r.boundsType, 'OBS_BOUNDS_NONE'); assert.equal(r.positionX, 0);
});

test('flip and rotate keep the centre', () => {
  const t = T({ positionX: 100, positionY: 100, scaleX: 0.5, scaleY: 0.5 });
  const c0 = g.centreOf(t);
  const f = g.flip(t, 'h');
  assert.equal(f.scaleX, -0.5);
  near(g.centreOf(f).x, c0.x); near(g.centreOf(f).y, c0.y);
  near(g.aabb(f).left, g.aabb(t).left);
  const r = g.rotateBy(t, 90);
  assert.equal(r.rotation, 90);
  near(g.centreOf(r).x, c0.x); near(g.centreOf(r).y, c0.y);
  assert.equal(g.rotateBy(t, -90).rotation, 270);
  assert.equal(g.rotateBy(g.rotateBy(t, 180), 180).rotation, 0);
});

test('writable drops read-only fields and keeps bounds legal', () => {
  const w = g.writable(T({ width: 5, height: 5, boundsWidth: 0 }));
  assert.equal(w.sourceWidth, undefined); assert.equal(w.width, undefined); assert.equal(w.boundsWidth, 1);
});

test('groups: a source inside maps through the group onto the canvas, and back', () => {
  // a 1000×500 group at (100, 100), scaled ×0.5
  const grp = T({ positionX: 100, positionY: 100, scaleX: 0.5, scaleY: 0.5, sourceWidth: 1000, sourceHeight: 500 });
  const p = g.groupToCanvas(grp, 200, 100);
  near(p.x, 200); near(p.y, 150);
  const back = g.canvasToGroup(grp, p.x, p.y);
  near(back.x, 200); near(back.y, 100);
  // rotated 90°: group x runs down the canvas
  const rot = T({ positionX: 500, positionY: 100, rotation: 90, sourceWidth: 1000, sourceHeight: 500 });
  const q = g.groupToCanvas(rot, 100, 0);
  near(q.x, 500); near(q.y, 200);
  const d = g.deltaInGroup(grp, 10, -20);
  near(d.x, 20); near(d.y, -40);
  const r = g.deltaInGroup(rot, 0, 30);
  near(r.x, 30); near(r.y, 0, 1e-9);
});

test('groups: boxOfPoints', () => {
  const b = g.boxOfPoints([{ x: 3, y: 9 }, { x: -1, y: 4 }, { x: 7, y: 5 }]);
  assert.equal(b.left, -1); assert.equal(b.right, 7); assert.equal(b.top, 4); assert.equal(b.bottom, 9); assert.equal(b.cx, 3);
});
