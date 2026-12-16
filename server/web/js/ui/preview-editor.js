// Interactive preview editor for CTD OBS Web: OBS's red box on the preview/program picture.
//   const ed = createPreviewEditor(ctx, img, { sceneName })   // img: the screenshot <img>
//   ed.setScene(name); ed.destroy();
// Click selects the top-most source under the pointer (shift-click adds); drag moves; the 8 handles scale (keeps the
// aspect ratio, shift scales freely); alt-drag on a handle crops; arrow keys nudge 1 px (shift: 10 px); Enter opens Edit
// transform. Snaps to the canvas edges and centre and to other sources (toggle; hold Ctrl to skip once). Touch: drag,
// and pinch to scale. Locked sources select but don't move. Writes are throttled (15/s) and drawn straight away; OBS's
// SceneItemTransformChanged brings the real values back.
// A scene on Program is read-only unless the operator turns on "Edit live" (it asks): editing it changes the show.

import * as g from './geometry.js';
import {
  getCanvas, getTransform, loadSceneItems, createSetter, watchLive, LIVE_CONFIRM, readSelection, writeSelection, storeOf,
  SELECTION_KEY, tr, notify, ensureStyles, listen, askConfirm,
} from './scene-transforms.js';
import { openTransform } from '../panels/transform.js';

const HANDLE_PX = 9; // drawn size, CSS px
const HANDLE_HIT = 22; // half of a 44 px target
const SNAP_PX = 8; // snapping distance, CSS px
const TOUCH_SLOP = 12;

export function createPreviewEditor(ctx, img, { sceneName = '', rate = 15 } = {}) {
  ensureStyles();
  const { obs } = ctx;
  const T = (s) => tr(ctx, s);
  const store = storeOf(ctx);

  // ---- DOM: a canvas over the picture, a toolbar under it
  const host = document.createElement('div');
  host.className = 'pe-host';
  img.before(host);
  host.append(img);
  const overlay = document.createElement('canvas');
  overlay.className = 'pe-overlay';
  overlay.tabIndex = 0;
  overlay.setAttribute('role', 'application');
  overlay.setAttribute('aria-roledescription', T('preview editor'));
  overlay.setAttribute('aria-label', T('Preview editor. Click a source to select it, drag to move, arrow keys nudge, Enter edits the transform.'));
  host.insertBefore(overlay, img.nextSibling);
  const toolbar = document.createElement('div');
  toolbar.className = 'pe-toolbar';
  const status = document.createElement('span');
  status.className = 'pe-status';
  status.setAttribute('aria-live', 'polite');
  const snapBox = labelled(T('Snap'), 'pe-snap');
  const liveBox = labelled(T('Edit live'), 'pe-live');
  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'btn btn-secondary pe-edit';
  editBtn.textContent = T('Edit transform…');
  // shown for as long as edits go straight to air, whatever is selected (W8: the confirm can't be the only cue)
  const liveChip = ctx.ui && typeof ctx.ui.statusPill === 'function'
    ? ctx.ui.statusPill('live', T('Editing Program (live)'))
    : Object.assign(document.createElement('span'), { textContent: T('Editing Program (live)') });
  liveChip.classList.add('pe-live-chip');
  liveChip.setAttribute('role', 'status');
  liveChip.hidden = true;
  toolbar.append(liveChip, status, snapBox.label, liveBox.label, editBtn);
  (img.closest('.screen') && host.parentElement === img.closest('.screen') ? host.parentElement : host).after(toolbar);
  function labelled(text, cls) {
    // W0's switch where there is one (44 px target); a plain checkbox otherwise
    if (ctx.ui && typeof ctx.ui.toggle === 'function') {
      const label = ctx.ui.toggle({ label: text });
      label.classList.add(cls);
      return { label, input: label.querySelector('input') };
    }
    const label = document.createElement('label');
    label.className = cls;
    const input = document.createElement('input');
    input.type = 'checkbox';
    label.append(input, document.createTextNode(text));
    return { label, input };
  }

  // ---- state
  const st = {
    scene: sceneName,
    canvas: { width: 1920, height: 1080 },
    items: [], // from loadSceneItems
    selected: new Set(),
    hover: null,
    guides: { x: null, y: null },
    drag: null,
    pointers: new Map(),
    snap: readPref('snap', true),
    editLive: false,
    loadSeq: 0,
  };
  snapBox.input.checked = st.snap;
  const setter = createSetter(obs, { rate, onError: (err) => notify(ctx, `${T('Transform')}: ${err.message}`) });
  const live = watchLive(obs, () => {
    if (!live.isLive(st.scene)) st.editLive = false;
    renderUi();
  });

  function readPref(k, def) {
    try {
      const v = localStorage.getItem(`ctd-obs-web.editor.${k}`);
      return v === null ? def : v === '1';
    } catch {
      return def;
    }
  }
  function writePref(k, v) {
    try {
      localStorage.setItem(`ctd-obs-web.editor.${k}`, v ? '1' : '0');
    } catch {
      // private mode
    }
  }

  const editable = () => !!st.scene && (!live.isLive(st.scene) || st.editLive);
  const byId = (id) => st.items.find((i) => i.sceneItemId === id);
  const selectedItems = () => [...st.selected].map(byId).filter(Boolean);
  const movable = () => selectedItems().filter((i) => !i.sceneItemLocked && i.transform);

  // ---- geometry between CSS px on the overlay and canvas px
  function frame() {
    const r = overlay.getBoundingClientRect();
    const aspect = st.canvas.width / st.canvas.height;
    let w = r.width;
    let h = w / aspect;
    if (h > r.height) {
      h = r.height;
      w = h * aspect;
    }
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, w, h, k: st.canvas.width / (w || 1), rect: r };
  }
  function toCanvasPt(e) {
    const f = frame();
    return { x: (e.clientX - f.left) * f.k, y: (e.clientY - f.top) * f.k };
  }

  // ---- loading
  async function load() {
    const seq = ++st.loadSeq;
    if (!st.scene) {
      st.items = [];
      draw();
      return;
    }
    try {
      const [canvas, items] = await Promise.all([getCanvas(obs), loadSceneItems(obs, st.scene)]);
      if (seq !== st.loadSeq) return;
      st.canvas = canvas;
      // keep optimistic transforms of items still being written
      st.items = items.map((i) => {
        const old = byId(i.sceneItemId);
        return old && setter.pending(st.scene, i.sceneItemId) ? { ...i, transform: old.transform } : i;
      });
      for (const id of [...st.selected]) if (!byId(id)) st.selected.delete(id);
      renderUi();
    } catch (err) {
      if (seq === st.loadSeq) status.textContent = `${T('Preview editor')}: ${err.message}`;
    }
  }

  // ---- OBS events
  const on = (type, fn) => listen(obs, type, fn);
  const offs = [
    on('SceneItemTransformChanged', (d) => {
      if (d.sceneName !== st.scene) return;
      const item = byId(d.sceneItemId);
      if (!item || setter.pending(st.scene, d.sceneItemId) || (st.drag && st.selected.has(d.sceneItemId))) return;
      item.transform = g.normalise({ ...item.transform, ...d.sceneItemTransform });
      draw();
    }),
    on('SceneItemLockStateChanged', (d) => {
      const item = d.sceneName === st.scene && byId(d.sceneItemId);
      if (item) {
        item.sceneItemLocked = d.sceneItemLocked;
        renderUi();
      }
    }),
    on('SceneItemEnableStateChanged', (d) => {
      const item = d.sceneName === st.scene && byId(d.sceneItemId);
      if (item) {
        item.sceneItemEnabled = d.sceneItemEnabled;
        draw();
      }
    }),
    ...['SceneItemCreated', 'SceneItemRemoved', 'SceneItemListReindexed'].map((e) =>
      on(e, (d) => d.sceneName === st.scene && load())),
    on('SceneNameChanged', (d) => {
      if (d.oldSceneName === st.scene) setScene(d.sceneName);
    }),
    on('@connected', () => load()),
  ];
  const unsubSel = store.subscribe(SELECTION_KEY, () => {
    const sel = readSelection(ctx);
    if (sel.sceneName !== st.scene) return;
    const same = sel.sceneItemIds.length === st.selected.size && sel.sceneItemIds.every((id) => st.selected.has(id));
    if (same) return;
    st.selected = new Set(sel.sceneItemIds);
    renderUi();
  });
  {
    const sel = readSelection(ctx);
    if (sel.sceneName === st.scene) st.selected = new Set(sel.sceneItemIds);
  }

  function select(ids) {
    st.selected = new Set(ids);
    writeSelection(ctx, st.scene, [...st.selected]);
    renderUi();
  }

  // ---- drawing
  let raf = 0;
  function draw() {
    if (!raf) raf = requestAnimationFrame(paint);
  }
  function paint() {
    raf = 0;
    const f = frame();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(f.rect.width * dpr);
    const H = Math.round(f.rect.height * dpr);
    if (overlay.width !== W || overlay.height !== H) {
      overlay.width = W;
      overlay.height = H;
    }
    const c = overlay.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, H);
    // canvas px → device px
    const s = dpr / f.k;
    const ox = (f.left - f.rect.left) * dpr;
    const oy = (f.top - f.rect.top) * dpr;
    const P = (p) => [ox + p.x * s, oy + p.y * s];
    const poly = (pts) => {
      c.beginPath();
      pts.forEach((p, n) => (n ? c.lineTo(...P(p)) : c.moveTo(...P(p))));
      c.closePath();
    };
    // colours from the design tokens: box --danger (OBS's red), handles and guides --accent
    const cs = getComputedStyle(overlay);
    const tok = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    const BOX = tok('--danger', 'red');
    const ACCENT = tok('--accent', 'cyan');
    const INK = tok('--text', 'white');
    const VOID = tok('--bg', 'black');
    c.lineWidth = 1 * dpr;
    c.strokeStyle = ACCENT;
    c.setLineDash([6 * dpr, 4 * dpr]);
    if (st.guides.x !== null) {
      c.beginPath();
      c.moveTo(...P({ x: st.guides.x, y: 0 }));
      c.lineTo(...P({ x: st.guides.x, y: st.canvas.height }));
      c.stroke();
    }
    if (st.guides.y !== null) {
      c.beginPath();
      c.moveTo(...P({ x: 0, y: st.guides.y }));
      c.lineTo(...P({ x: st.canvas.width, y: st.guides.y }));
      c.stroke();
    }
    c.setLineDash([]);
    // hover
    const hover = st.hover !== null && !st.selected.has(st.hover) ? byId(st.hover) : null;
    if (hover && hover.transform) {
      c.strokeStyle = BOX;
      c.globalAlpha = 0.55;
      c.lineWidth = 1 * dpr;
      poly(g.corners(hover.transform));
      c.stroke();
      c.globalAlpha = 1;
    }
    // selection: red box, 8 handles (none when locked or read-only)
    const one = st.selected.size === 1;
    for (const item of selectedItems()) {
      if (!item.transform) continue;
      const locked = item.sceneItemLocked;
      c.strokeStyle = BOX;
      c.lineWidth = 2 * dpr;
      if (locked) c.setLineDash([5 * dpr, 4 * dpr]);
      poly(g.corners(item.transform));
      c.stroke();
      c.setLineDash([]);
      if (!locked && editable()) {
        const hs = (one ? HANDLE_PX : HANDLE_PX - 2) * dpr;
        for (const hd of g.HANDLES) {
          const [x, y] = P(g.toCanvas(item.transform, hd.u, hd.v));
          c.fillStyle = ACCENT;
          c.fillRect(x - hs / 2, y - hs / 2, hs, hs);
          c.strokeStyle = VOID;
          c.lineWidth = 1 * dpr;
          c.strokeRect(x - hs / 2, y - hs / 2, hs, hs);
        }
      }
      // name tag
      const label = `${locked ? '🔒 ' : ''}${item.sourceName}`;
      c.font = `${12 * dpr}px ${tok('--font-body', 'sans-serif')}`;
      const tw = c.measureText(label).width + 8 * dpr;
      const box = g.aabb(item.transform);
      const lx = Math.min(Math.max(0, ox + box.left * s), W - tw);
      const ly = Math.max(0, oy + box.top * s - 18 * dpr);
      c.fillStyle = VOID;
      c.globalAlpha = 0.85;
      c.fillRect(lx, ly, tw, 18 * dpr);
      c.globalAlpha = 1;
      c.fillStyle = INK;
      c.fillText(label, lx + 4 * dpr, ly + 13 * dpr);
    }
  }

  function renderUi() {
    const isLive = live.isLive(st.scene);
    const canEdit = editable();
    overlay.classList.toggle('pe-off', !canEdit);
    const editingLive = isLive && st.editLive;
    liveChip.hidden = !editingLive;
    overlay.classList.toggle('pe-editing-live', editingLive);
    liveBox.label.hidden = !isLive;
    liveBox.input.checked = st.editLive;
    liveBox.label.classList.toggle('pe-live-on', st.editLive);
    const sel = selectedItems();
    editBtn.disabled = sel.length !== 1 || !canEdit;
    status.classList.toggle('pe-warn', isLive);
    overlay.dataset.editable = String(canEdit);
    overlay.dataset.selected = [...st.selected].join(',');
    // prose in the body font; position and size in --font-num (.pe-num)
    let text;
    let nums = '';
    if (!st.scene) text = '';
    else if (isLive && !st.editLive) text = T('On Program: read-only. Turn on Edit live to change the show.');
    else if (!sel.length) text = isLive ? T('Editing the live picture.') : T('Click a source to select it.');
    else if (sel.length === 1) {
      const t = sel[0].transform;
      const b = t ? g.aabb(t) : null;
      text = `${sel[0].sourceName}${sel[0].sceneItemLocked ? ` · ${T('locked')}` : ''}`;
      if (b) nums = `${Math.round(b.left)}, ${Math.round(b.top)} · ${Math.round(b.w)}×${Math.round(b.h)}`;
    } else text = `${sel.length} ${T('sources selected')}`;
    status.replaceChildren(document.createTextNode(text));
    if (nums) {
      const n = document.createElement('span');
      n.className = 'pe-num';
      n.textContent = nums;
      status.append(document.createTextNode(' · '), n);
    }
    draw();
  }

  // ---- writing
  // after our writes land, read back what OBS made of them (also covers sessions without the high-volume
  // SceneItemTransformChanged subscription)
  async function reconcile(ids) {
    const scene = st.scene;
    await Promise.all(ids.map(async (id) => {
      const t = await getTransform(obs, scene, id).catch(() => null);
      const item = byId(id);
      if (t && item && scene === st.scene && !setter.pending(scene, id) && !st.drag) item.transform = t;
    }));
    renderUi();
  }
  const settle = () => {
    const ids = [...st.selected];
    setter.flush().then(() => reconcile(ids));
  };
  function apply(id, t) {
    const item = byId(id);
    if (!item) return;
    item.transform = t;
    setter.queue(st.scene, id, t);
  }

  function snapping(e) {
    return st.snap && !(e && (e.ctrlKey || e.metaKey));
  }
  function targets() {
    const others = st.items.filter((i) => !st.selected.has(i.sceneItemId) && i.sceneItemEnabled !== false && i.transform)
      .map((i) => g.aabb(i.transform));
    return g.snapTargets(st.canvas, others);
  }

  // ---- pointer
  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    overlay.focus({ preventScroll: true });
    st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!editable()) {
      // read-only: still let people pick a source (it syncs with the Sources list)
      const hit = g.hitTest(st.items, ...Object.values(toCanvasPt(e)));
      if (hit) select([hit.sceneItemId]);
      return;
    }
    overlay.setPointerCapture?.(e.pointerId);
    if (st.pointers.size === 2) return startPinch();
    const p = toCanvasPt(e);
    const f = frame();
    const radius = (e.pointerType === 'mouse' ? HANDLE_PX : HANDLE_HIT) * f.k;
    // a handle of the single selected item
    const sel = movable();
    if (st.selected.size === 1 && sel.length === 1) {
      const hd = g.handleAt(sel[0].transform, p.x, p.y, radius);
      if (hd) {
        st.drag = { mode: e.altKey ? 'crop' : 'scale', id: sel[0].sceneItemId, hd, start: sel[0].transform, p0: p };
        e.preventDefault();
        return;
      }
    }
    const slop = e.pointerType === 'mouse' ? 0 : TOUCH_SLOP * f.k;
    // the top-most source, like OBS; pressing on one that's already selected drags the whole selection
    const hit = g.hitTest(st.items, p.x, p.y, slop);
    if (!hit) {
      if (!e.shiftKey) select([]);
      return;
    }
    if (e.shiftKey) {
      const ids = new Set(st.selected);
      if (ids.has(hit.sceneItemId)) ids.delete(hit.sceneItemId);
      else ids.add(hit.sceneItemId);
      select([...ids]);
      return;
    }
    if (!st.selected.has(hit.sceneItemId)) select([hit.sceneItemId]);
    const items = movable();
    if (!items.length) return; // locked
    st.drag = { mode: 'move', p0: p, starts: new Map(items.map((i) => [i.sceneItemId, i.transform])), moved: false };
    overlay.classList.add('pe-move');
    e.preventDefault();
  });

  overlay.addEventListener('pointermove', (e) => {
    if (st.pointers.has(e.pointerId)) st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = toCanvasPt(e);
    const d = st.drag;
    if (!d) {
      if (e.pointerType === 'mouse') {
        const hit = g.hitTest(st.items, p.x, p.y);
        const id = hit ? hit.sceneItemId : null;
        if (id !== st.hover) {
          st.hover = id;
          draw();
        }
        overlay.style.cursor = editable() ? handleCursor(p) : '';
      }
      return;
    }
    const f = frame();
    const threshold = snapping(e) ? SNAP_PX * f.k : 0;
    if (d.mode === 'pinch') return movePinch();
    if (d.mode === 'move') {
      const ids = [...d.starts.keys()];
      const { transforms, guides } = g.moveGroup([...d.starts.values()], p.x - d.p0.x, p.y - d.p0.y, {
        targets: threshold ? targets() : null, threshold,
      });
      st.guides = guides;
      ids.forEach((id, n) => apply(id, transforms[n]));
      d.moved = true;
    } else {
      let q = p;
      st.guides = { x: null, y: null };
      if (threshold && d.start.rotation % 90 === 0) {
        const s = g.snapPoint(p, targets(), threshold);
        q = s;
        st.guides = s.guides;
      }
      const next = d.mode === 'crop'
        ? g.cropTo(d.start, d.hd, q.x, q.y)
        : g.scaleTo(d.start, d.hd, q.x, q.y, { keepAspect: !e.shiftKey });
      apply(d.id, next);
    }
    renderUi();
  });

  function end(e) {
    st.pointers.delete(e.pointerId);
    if (!st.drag) return;
    if (st.drag.mode === 'pinch' && st.pointers.size === 1) {
      // back to a one-finger drag from where the remaining finger is
      st.drag = null;
    } else if (st.pointers.size === 0 || st.drag.mode !== 'pinch') st.drag = null;
    if (!st.drag) {
      st.guides = { x: null, y: null };
      overlay.classList.remove('pe-move');
      settle();
      renderUi();
    }
  }
  overlay.addEventListener('pointerup', end);
  overlay.addEventListener('pointercancel', end);
  overlay.addEventListener('lostpointercapture', (e) => st.pointers.has(e.pointerId) && end(e));
  overlay.addEventListener('pointerleave', () => {
    if (st.hover !== null) {
      st.hover = null;
      draw();
    }
  });
  overlay.addEventListener('dblclick', () => {
    const sel = selectedItems();
    if (sel.length === 1 && editable()) openTransform(ctx, st.scene, sel[0].sceneItemId);
  });

  function handleCursor(p) {
    const sel = movable();
    if (st.selected.size !== 1 || sel.length !== 1) return '';
    const hd = g.handleAt(sel[0].transform, p.x, p.y, HANDLE_PX * frame().k);
    if (!hd) return g.contains(sel[0].transform, p.x, p.y) ? 'move' : '';
    // direction on screen, after flip and rotation
    const c = g.centreOf(sel[0].transform);
    const q = g.toCanvas(sel[0].transform, hd.u, hd.v);
    const a = ((Math.atan2(q.y - c.y, q.x - c.x) * 180) / Math.PI + 360) % 180;
    return a < 22.5 || a >= 157.5 ? 'ew-resize' : a < 67.5 ? 'nwse-resize' : a < 112.5 ? 'ns-resize' : 'nesw-resize';
  }

  // ---- pinch (touch): scale the selection about its centre
  function pinchDist() {
    const [a, b] = [...st.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  }
  function startPinch() {
    const items = movable();
    if (!items.length) return;
    st.drag = { mode: 'pinch', d0: pinchDist(), starts: new Map(items.map((i) => [i.sceneItemId, i.transform])) };
  }
  function movePinch() {
    const d = st.drag;
    const k = Math.max(0.05, pinchDist() / d.d0);
    for (const [id, t0] of d.starts) {
      const c0 = g.centreOf(t0);
      const next = g.hasBounds(t0)
        ? { ...t0, boundsWidth: Math.max(1, t0.boundsWidth * k), boundsHeight: Math.max(1, t0.boundsHeight * k) }
        : { ...t0, scaleX: t0.scaleX * k, scaleY: t0.scaleY * k };
      const c1 = g.centreOf(next);
      apply(id, { ...next, positionX: next.positionX + c0.x - c1.x, positionY: next.positionY + c0.y - c1.y });
    }
    renderUi();
  }

  // ---- keyboard
  overlay.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    const dir = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (dir) {
      e.preventDefault();
      if (!editable()) return;
      for (const item of movable()) apply(item.sceneItemId, g.move(item.transform, ...dir));
      renderUi();
      return;
    }
    if (e.key === 'Escape' && st.selected.size) {
      e.preventDefault();
      select([]);
    } else if (e.key === 'Enter') {
      const sel = selectedItems();
      if (sel.length === 1 && editable()) {
        e.preventDefault();
        openTransform(ctx, st.scene, sel[0].sceneItemId);
      }
    }
  });
  overlay.addEventListener('keyup', (e) => e.key.startsWith('Arrow') && settle());

  // ---- toolbar
  snapBox.input.addEventListener('change', () => {
    st.snap = snapBox.input.checked;
    writePref('snap', st.snap);
  });
  liveBox.input.addEventListener('change', async () => {
    if (liveBox.input.checked) {
      liveBox.input.checked = false; // stays off until confirmed
      if (!(await askConfirm(ctx, LIVE_CONFIRM))) return;
      st.editLive = true;
    } else st.editLive = false;
    renderUi();
  });
  editBtn.addEventListener('click', () => {
    const sel = selectedItems();
    if (sel.length === 1) openTransform(ctx, st.scene, sel[0].sceneItemId);
  });

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(draw) : null;
  ro?.observe(overlay);
  img.addEventListener('load', draw);

  function setScene(name) {
    if (name === st.scene) return;
    st.scene = name || '';
    st.editLive = false;
    st.drag = null;
    const sel = readSelection(ctx);
    st.selected = new Set(sel.sceneName === st.scene ? sel.sceneItemIds : []);
    st.items = [];
    load();
    renderUi();
  }

  load();
  renderUi();

  return {
    setScene,
    refresh: load,
    get state() {
      return st;
    },
    destroy() {
      setter.flush();
      offs.forEach((off) => off());
      unsubSel();
      live.stop();
      ro?.disconnect();
      cancelAnimationFrame(raf);
      overlay.remove();
      toolbar.remove();
      host.before(img);
      host.remove();
    },
  };
}

// For the shell's Program panel (W0's js/panels/program.js): one editor on the picture of the scene being edited —
// Preview in Studio Mode, else Program (read-only unless "Edit live"). Reads W0's store keys studio / program / preview.
//   const monitors = editMonitors(ctx, el);  …  monitors.destroy();
export function editMonitors(ctx, root = document) {
  const store = storeOf(ctx);
  let ed = null;
  let img = null;
  const pick = () => {
    const studio = !!store.get('studio');
    const next = root.querySelector(studio ? '#preview-img' : '#program-img');
    const scene = (studio ? store.get('preview') : store.get('program')) || '';
    if (next !== img) {
      ed?.destroy();
      img = next;
      ed = img ? createPreviewEditor(ctx, img, { sceneName: scene }) : null;
    } else ed?.setScene(scene);
  };
  const offs = ['studio', 'program', 'preview'].map((k) => store.subscribe(k, pick));
  pick();
  return {
    get editor() {
      return ed;
    },
    destroy() {
      offs.forEach((off) => off());
      ed?.destroy();
    },
  };
}
