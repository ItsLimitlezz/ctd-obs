// Preview editor (lane W1): edit the layout on the Preview picture as in OBS. Click a source to select it, drag to
// move, drag a handle to scale (Shift frees the aspect ratio on corners), Alt-drag a handle to crop, arrow keys nudge.
// A red selection box like OBS's is drawn over the screenshot, in canvas coordinates (GetVideoSettings) from
// GetSceneItemList's transforms. Set calls are throttled while dragging; the last one is always sent.
//
//   const editor = attachPreviewEditor(imgElement, ctx, { scene: () => 'Scene name' });   // editor.detach()
// Without `scene`, it edits the scene the Scenes dock selected (Preview in Studio Mode, Program otherwise).

import { h, icon, store, lifetime, attempt, throttle, toast, loadCss } from '../panels/w1-kit.js';
import { localBox, corners, contains, fromLocalBox, rotate, aabb, setTransform, croppedSize, openTransformDialog } from '../panels/transform.js';

const SNAP_KEY = 'ctd-obs-web.snap';
const HANDLE_PX = 12; // on screen
const SNAP_PX = 10;
const SVG = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};
const readSnap = () => {
  try {
    return localStorage.getItem(SNAP_KEY) !== '0';
  } catch {
    return true;
  }
};

// handles: corners clockwise from top-left, then the edge middles (top, right, bottom, left)
const HANDLES = [
  { x: 0, y: 0, cur: 'nwse' }, { x: 1, y: 0, cur: 'nesw' }, { x: 1, y: 1, cur: 'nwse' }, { x: 0, y: 1, cur: 'nesw' },
  { x: 0.5, y: 0, cur: 'ns' }, { x: 1, y: 0.5, cur: 'ew' }, { x: 0.5, y: 1, cur: 'ns' }, { x: 0, y: 0.5, cur: 'ew' },
];

export function attachPreviewEditor(img, ctx, opts = {}) {
  loadCss('../../css/ui/preview-editor.css');
  const { obs } = ctx;
  const st = store(ctx);
  const life = lifetime(ctx);
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const s = {
    canvas: { w: 1920, h: 1080 },
    items: [], // top first, with .t (transform)
    snap: readSnap(),
    editing: opts.editing ?? !coarse, // on a phone, editing is switched on first so the page still scrolls
    drag: null,
    hover: null,
  };
  const sceneName = () => (opts.scene ? opts.scene() : st.get('w1.scene')) || '';
  const selected = () => {
    const sel = st.get('w1.item');
    if (!sel || sel.sceneName !== sceneName()) return null;
    return s.items.find((it) => it.sceneItemId === sel.sceneItemId) || null;
  };

  const host = img.parentElement;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const svg = svgEl('svg', { class: 'w1-pe-svg', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const overlay = h('div', {
    class: 'w1-pe-overlay', tabindex: '0', role: 'application',
    'aria-label': 'Layout editor: click a source to select it, drag to move, arrow keys nudge',
  });
  overlay.append(svg);
  const live = h('span', { class: 'w1-pe-live', hidden: true, title: 'Editing Program: changes are on air' }, icon('live'), h('span', { class: 'long' }, 'Editing Program: changes are on air'), h('span', { class: 'short' }, 'On air'));
  const snapBtn = h('button', { type: 'button', class: 'w1-pe-btn', 'aria-pressed': String(s.snap), title: 'Snap to the canvas edges and centre' }, icon('magnet'), h('span', {}, 'Snapping'));
  const editBtn = h('button', { type: 'button', class: 'w1-pe-btn', 'aria-pressed': String(s.editing), title: 'Edit the layout on the picture' }, icon('transform'), h('span', {}, 'Edit layout'));
  const bar = h('div', { class: 'w1-pe-bar' }, live, editBtn, snapBtn);
  host.append(overlay, bar);

  snapBtn.addEventListener('click', () => {
    s.snap = !s.snap;
    snapBtn.setAttribute('aria-pressed', String(s.snap));
    try {
      localStorage.setItem(SNAP_KEY, s.snap ? '1' : '0');
    } catch {
      /* per-viewer convenience only */
    }
  });
  editBtn.addEventListener('click', () => {
    s.editing = !s.editing;
    editBtn.setAttribute('aria-pressed', String(s.editing));
    layout();
  });

  // ------------------------------------------------------------ placing the overlay on the picture

  const layout = () => {
    const ir = img.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    if (!ir.width || !ir.height) return;
    // the picture keeps the canvas's aspect ratio inside the <img> box (object-fit: contain)
    const ar = s.canvas.w / s.canvas.h;
    let w = ir.width;
    let hh = ir.width / ar;
    if (hh > ir.height) {
      hh = ir.height;
      w = ir.height * ar;
    }
    const left = ir.left - hr.left + host.scrollLeft + (ir.width - w) / 2 + host.clientLeft * 0;
    const top = ir.top - hr.top + host.scrollTop + (ir.height - hh) / 2;
    Object.assign(overlay.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${hh}px` });
    overlay.classList.toggle('editing', s.editing);
    svg.setAttribute('viewBox', `0 0 ${s.canvas.w} ${s.canvas.h}`);
    draw();
  };
  const ro = new ResizeObserver(layout);
  ro.observe(img);
  ro.observe(host);
  img.addEventListener('load', layout);
  window.addEventListener('resize', layout);
  const px = () => s.canvas.w / Math.max(1, overlay.clientWidth); // canvas units per screen pixel

  // ------------------------------------------------------------ data

  let seq = 0;
  const load = async () => {
    const scene = sceneName();
    live.hidden = !scene || scene !== st.get('w1.program') || !s.editing;
    if (!scene) {
      s.items = [];
      return draw();
    }
    const n = ++seq;
    const edits = s.edits || 0;
    let r;
    try {
      r = await obs.call('GetSceneItemList', { sceneName: scene });
    } catch {
      return;
    }
    // a local edit since the request left wins over this (older) answer
    if (n !== seq || !life.alive || s.drag || (s.edits || 0) !== edits) return;
    s.items = [...(r.sceneItems || [])]
      .sort((a, b) => b.sceneItemIndex - a.sceneItemIndex)
      .map((it) => ({ ...it, t: it.sceneItemTransform || {} }));
    draw();
  };
  const loadCanvas = async () => {
    const v = await attempt(ctx, 'Canvas', () => obs.call('GetVideoSettings'));
    if (v && v.baseWidth && v.baseHeight) s.canvas = { w: v.baseWidth, h: v.baseHeight };
    layout();
  };

  // ------------------------------------------------------------ drawing

  const draw = () => {
    const k = px();
    const nodes = [];
    if (s.hover && s.hover !== selected() && s.editing) {
      nodes.push(svgEl('polygon', { class: 'w1-pe-hover', points: corners(s.hover.t).map((p) => `${p.x},${p.y}`).join(' ') }));
    }
    const sel = selected();
    if (sel) {
      const c = corners(sel.t);
      nodes.push(svgEl('polygon', { class: `w1-pe-box ${sel.sceneItemLocked ? 'locked' : ''}`, points: c.map((p) => `${p.x},${p.y}`).join(' ') }));
      if (!sel.sceneItemLocked && s.editing) {
        const size = HANDLE_PX * k;
        handlePoints(sel.t).forEach((p, i) => {
          nodes.push(svgEl('rect', {
            class: 'w1-pe-handle', 'data-handle': i, x: p.x - size / 2, y: p.y - size / 2, width: size, height: size,
          }));
        });
      }
      if (s.drag && s.drag.kind === 'crop') {
        nodes.push(svgEl('polygon', { class: 'w1-pe-crop', points: c.map((p) => `${p.x},${p.y}`).join(' ') }));
      }
    }
    if (s.drag && s.drag.guides) {
      for (const g of s.drag.guides) {
        nodes.push(svgEl('line', g.axis === 'x'
          ? { class: 'w1-pe-guide', x1: g.at, x2: g.at, y1: 0, y2: s.canvas.h }
          : { class: 'w1-pe-guide', y1: g.at, y2: g.at, x1: 0, x2: s.canvas.w }));
      }
    }
    svg.replaceChildren(...nodes);
    overlay.dataset.selected = sel ? sel.sourceName : '';
  };
  const handlePoints = (t) => {
    const b = localBox(t);
    return HANDLES.map((hd) => {
      const p = rotate(b.left + (b.right - b.left) * hd.x, b.top + (b.bottom - b.top) * hd.y, t.rotation || 0);
      return { x: (t.positionX || 0) + p.x, y: (t.positionY || 0) + p.y };
    });
  };

  // ------------------------------------------------------------ pointer editing

  const toCanvas = (e) => {
    const r = overlay.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * s.canvas.w, y: ((e.clientY - r.top) / r.height) * s.canvas.h };
  };
  const hit = (p) => s.items.find((it) => it.sceneItemEnabled && contains(it.t, p.x, p.y)) || null;
  const handleAt = (sel, p) => {
    if (!sel || sel.sceneItemLocked) return -1;
    const r = (HANDLE_PX * px()) / 1.2 + 2 * px();
    return handlePoints(sel.t).findIndex((q) => Math.abs(q.x - p.x) <= r && Math.abs(q.y - p.y) <= r);
  };
  const choose = (it) => {
    st.set('w1.item', it ? { sceneName: sceneName(), sceneItemId: it.sceneItemId, sourceName: it.sourceName, locked: !!it.sceneItemLocked, rootScene: sceneName() } : null);
    draw();
  };

  const send = throttle((scene, it, t) => {
    setTransform(obs, scene, it.sceneItemId, t).catch((err) => toast(ctx, `Transform: ${err.message}`, true));
  }, 60);

  overlay.addEventListener('pointerdown', (e) => {
    if (!s.editing || e.button > 0) return;
    const p = toCanvas(e);
    const sel = selected();
    const hIdx = handleAt(sel, p);
    let target = sel;
    let kind = 'move';
    if (hIdx >= 0) {
      kind = e.altKey ? 'crop' : 'scale';
      if (kind === 'crop' && sel.t.boundsType && sel.t.boundsType !== 'OBS_BOUNDS_NONE') {
        toast(ctx, 'Alt-drag crops sources without a bounding box; use Edit Transform for this one.', true);
        kind = 'scale';
      }
    } else {
      target = sel && contains(sel.t, p.x, p.y) ? sel : hit(p);
      if (target !== sel) choose(target);
      if (!target) return;
    }
    overlay.focus({ preventScroll: true });
    if (target.sceneItemLocked) return;
    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    s.drag = { kind, handle: hIdx, it: target, t0: { ...target.t }, p0: p, id: e.pointerId, scene: sceneName(), moved: false };
  });

  overlay.addEventListener('pointermove', (e) => {
    const p = toCanvas(e);
    if (!s.drag) {
      if (!s.editing) return;
      const sel = selected();
      const hIdx = handleAt(sel, p);
      overlay.style.cursor = hIdx >= 0 ? `${HANDLES[hIdx].cur}-resize` : '';
      const hov = hit(p);
      if (hov !== s.hover) {
        s.hover = hov;
        draw();
      }
      return;
    }
    if (e.pointerId !== s.drag.id) return;
    const d = s.drag;
    if (!d.moved && Math.hypot(p.x - d.p0.x, p.y - d.p0.y) < 2 * px()) return;
    d.moved = true;
    let t;
    if (d.kind === 'move') t = moveTo(d, p);
    else t = resize(d, p, e.shiftKey, d.kind === 'crop');
    d.it.t = t;
    s.edits = (s.edits || 0) + 1;
      s.localUntil = Date.now() + 700; // late events from older Set calls don't undo this edit
    draw();
    send(d.scene, d.it, t);
  });

  const end = (e, commit = true) => {
    const d = s.drag;
    if (!d || (e && e.pointerId !== d.id)) return;
    s.drag = null;
    if (commit && d.moved) {
      send.flush();
    } else if (!commit) {
      send.cancel();
      d.it.t = d.t0;
      setTransform(obs, d.scene, d.it.sceneItemId, d.t0).catch(() => {});
    }
    draw();
    if (d.moved) {
      st.set('w1.transformTick', Date.now());
      setTimeout(load, 120);
    }
  };
  overlay.addEventListener('pointerup', (e) => end(e, true));
  overlay.addEventListener('pointercancel', (e) => end(e, false));
  overlay.addEventListener('pointerleave', () => {
    if (s.hover && !s.drag) {
      s.hover = null;
      draw();
    }
  });
  overlay.addEventListener('dblclick', (e) => {
    const it = hit(toCanvas(e));
    if (it && s.editing) openTransformDialog(ctx, sceneName(), it.sceneItemId, it.sourceName);
  });

  // moving, with snapping to the canvas edges and centre
  const moveTo = (d, p) => {
    const t = { ...d.t0, positionX: d.t0.positionX + (p.x - d.p0.x), positionY: d.t0.positionY + (p.y - d.p0.y) };
    d.guides = [];
    if (!s.snap) return t;
    const tol = SNAP_PX * px();
    const b = aabb(t);
    const snapAxis = (lo, hi, size, axis) => {
      const mid = (lo + hi) / 2;
      const cands = [
        [lo, 0], [hi, size], [mid, size / 2], [lo, size / 2], [hi, size / 2],
      ];
      let best = null;
      for (const [edge, target] of cands) {
        const delta = target - edge;
        if (Math.abs(delta) <= tol && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: target };
      }
      if (best) {
        d.guides.push({ axis, at: best.at });
        return best.delta;
      }
      return 0;
    };
    t.positionX += snapAxis(b.left, b.right, s.canvas.w, 'x');
    t.positionY += snapAxis(b.top, b.bottom, s.canvas.h, 'y');
    return t;
  };

  // scaling (or cropping) from a handle, in the item's own frame so rotated sources behave
  const resize = (d, p, free, crop) => {
    const t0 = d.t0;
    const b0 = localBox(t0);
    const q = rotate(p.x - t0.positionX, p.y - t0.positionY, -(t0.rotation || 0));
    const hd = HANDLES[d.handle];
    const box = { ...b0 };
    const min = 1;
    if (hd.x === 0) box.left = Math.min(q.x, b0.right - min);
    if (hd.x === 1) box.right = Math.max(q.x, b0.left + min);
    if (hd.y === 0) box.top = Math.min(q.y, b0.bottom - min);
    if (hd.y === 1) box.bottom = Math.max(q.y, b0.top + min);
    if (crop) return cropFrom(t0, b0, box);
    const corner = hd.x !== 0.5 && hd.y !== 0.5;
    if (corner && !free) {
      // keep the aspect ratio: follow the larger change
      const w0 = b0.right - b0.left;
      const h0 = b0.bottom - b0.top;
      const k = Math.max((box.right - box.left) / w0, (box.bottom - box.top) / h0);
      const w = w0 * k;
      const hh = h0 * k;
      if (hd.x === 0) box.left = box.right - w;
      else box.right = box.left + w;
      if (hd.y === 0) box.top = box.bottom - hh;
      else box.bottom = box.top + hh;
    }
    return fromLocalBox(t0, box, 'scale');
  };
  const cropFrom = (t0, b0, box) => {
    const sx = Math.abs(t0.scaleX || 1);
    const sy = Math.abs(t0.scaleY || 1);
    const c = { cropLeft: t0.cropLeft || 0, cropRight: t0.cropRight || 0, cropTop: t0.cropTop || 0, cropBottom: t0.cropBottom || 0 };
    const sw = t0.sourceWidth || 0;
    const sh = t0.sourceHeight || 0;
    const clamp = (v, other, size) => Math.max(0, Math.min(Math.round(v), size - other - 1));
    c.cropLeft = clamp(c.cropLeft + (box.left - b0.left) / sx, c.cropRight, sw);
    c.cropRight = clamp(c.cropRight - (box.right - b0.right) / sx, c.cropLeft, sw);
    c.cropTop = clamp(c.cropTop + (box.top - b0.top) / sy, c.cropBottom, sh);
    c.cropBottom = clamp(c.cropBottom - (box.bottom - b0.bottom) / sy, c.cropTop, sh);
    // the box the clamped crop really gives, so the picture stays where it is
    const real = {
      left: b0.left + (c.cropLeft - (t0.cropLeft || 0)) * sx,
      right: b0.right - (c.cropRight - (t0.cropRight || 0)) * sx,
      top: b0.top + (c.cropTop - (t0.cropTop || 0)) * sy,
      bottom: b0.bottom - (c.cropBottom - (t0.cropBottom || 0)) * sy,
    };
    void croppedSize;
    return fromLocalBox({ ...t0, ...c }, real, 'crop');
  };

  // ------------------------------------------------------------ keyboard

  overlay.addEventListener('keydown', (e) => {
    const sel = selected();
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key] && sel && !sel.sceneItemLocked && s.editing) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      sel.t = { ...sel.t, positionX: (sel.t.positionX || 0) + dx, positionY: (sel.t.positionY || 0) + dy };
      s.edits = (s.edits || 0) + 1;
      s.localUntil = Date.now() + 700; // late events from older Set calls don't undo this edit
      draw();
      send(sceneName(), sel, sel.t);
      clearTimeout(s.nudgeTimer);
      s.nudgeTimer = setTimeout(() => {
        send.flush();
        st.set('w1.transformTick', Date.now());
      }, 300);
    } else if (e.key === 'Escape') {
      if (s.drag) end(null, false);
      else choose(null);
    } else if (e.key === 'Tab' && !e.shiftKey && e.ctrlKey) {
      // Ctrl+Tab: next source
      e.preventDefault();
      const i = s.items.indexOf(sel);
      choose(s.items[(i + 1) % Math.max(1, s.items.length)] || null);
    }
  });

  // ------------------------------------------------------------ keeping up

  life.add(st.on('w1.scene', () => {
    s.items = [];
    load();
  }));
  life.add(st.on('w1.program', load));
  life.add(st.on('w1.item', draw));
  life.add(st.on('w1.transformTick', () => setTimeout(load, Math.max(60, (s.localUntil || 0) - Date.now()))));
  for (const ev of ['SceneItemCreated', 'SceneItemRemoved', 'SceneItemListReindexed', 'SceneItemEnableStateChanged', 'SceneItemLockStateChanged']) life.on(ev, load);
  life.on('SceneItemTransformChanged', (d) => {
    if (s.drag || d.sceneName !== sceneName() || Date.now() < (s.localUntil || 0)) return;
    const it = s.items.find((x) => x.sceneItemId === d.sceneItemId);
    if (it) {
      it.t = d.sceneItemTransform;
      draw();
    }
  });
  // transforms change from elsewhere too (other operators, OBS itself): a light poll while nobody drags
  const poll = setInterval(() => !s.drag && !document.hidden && load(), 1500);
  loadCanvas().then(load);

  return {
    element: overlay,
    refresh: load,
    detach() {
      clearInterval(poll);
      ro.disconnect();
      window.removeEventListener('resize', layout);
      life.end();
      overlay.remove();
      bar.remove();
    },
  };
}
