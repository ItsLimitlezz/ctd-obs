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
  // inside a group: a visible way back out (touch has no Escape)
  const outBtn = document.createElement('button');
  outBtn.type = 'button';
  outBtn.className = 'btn btn-secondary pe-out';
  outBtn.setAttribute('aria-keyshortcuts', 'Escape');
  outBtn.hidden = true;
  toolbar.append(liveChip, outBtn, status, snapBox.label, liveBox.label, editBtn);
  const screen = img.closest('.screen') && host.parentElement === img.closest('.screen') ? host.parentElement : host;
  // Under the picture; in Relay Max on a wide window in the caption's row over it, so the picture gets that room.
  const caption = screen.parentElement?.querySelector(':scope > figcaption');
  const wide = matchMedia('(min-width: 721px)');
  const oneRow = () => !!(caption && wide.matches && storeOf(ctx).get('supervised'));
  const placeToolbar = () => {
    if (oneRow()) caption.append(toolbar);
    else screen.after(toolbar);
  };
  placeToolbar();
  wide.addEventListener('change', placeToolbar);
  const unsubPlace = storeOf(ctx).subscribe('supervised', placeToolbar);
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
    items: [], // the scene's own items, from loadSceneItems (a group's children in item.childItems)
    all: [], // items + every group's children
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
  // Items are keyed by scene and id: a source inside a group belongs to the group (its sceneName is the group's name,
  // as obs-websocket expects) and its transform is in the group's space. st.all = the scene's items + groups' children.
  const keyOf = (scene, id) => `${scene}\u0000${id}`;
  const byKey = (k) => st.all.find((i) => i.key === k);
  const find = (scene, id) => byKey(keyOf(scene, id));
  const selectedItems = () => [...st.selected].map(byKey).filter(Boolean);
  const movable = () => selectedItems().filter((i) => !i.sceneItemLocked && i.transform && (!i.parent || i.parent.transform));
  const isOurScene = (name) => name === st.scene || st.items.some((i) => i.isGroup && i.sourceName === name);
  // between the canvas and an item's own space (the group's, for a source inside a group)
  const toLocal = (item, p) => (item.parent ? g.canvasToGroup(item.parent.transform, p.x, p.y) || p : p);
  const fromLocal = (item, p) => (item.parent ? g.groupToCanvas(item.parent.transform, p.x, p.y) : p);
  const localDelta = (item, dx, dy) => (item.parent ? g.deltaInGroup(item.parent.transform, dx, dy) : { x: dx, y: dy });
  const canvasCorners = (item) => g.corners(item.transform).map((p) => fromLocal(item, p));
  const canvasBox = (item) => g.boxOfPoints(canvasCorners(item));
  const groupScale = (item) => (item.parent ? Math.abs(item.parent.transform.scaleX) || 1 : 1);
  const containsAt = (item, p, slop = 0) => {
    const l = toLocal(item, p);
    return g.contains(item.transform, l.x, l.y, slop / groupScale(item));
  };
  // the top-most visible source under p: inside `group` (a group item) if given, else at the scene's top level
  function hitAt(p, slop, group = null) {
    const list = group ? group.childItems : st.items;
    return [...list].filter((i) => i.sceneItemEnabled !== false && i.transform)
      .sort((a, b) => b.sceneItemIndex - a.sceneItemIndex).find((i) => containsAt(i, p, slop)) || null;
  }
  // the group whose sources are being worked on (a source inside it is selected), else null
  const openGroup = () => selectedItems().find((i) => i.parent)?.parent || null;
  function handleAtItem(item, p, radius) {
    let best = null;
    for (const hd of g.HANDLES) {
      const q = fromLocal(item, g.toCanvas(item.transform, hd.u, hd.v));
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d <= radius && (!best || d < best.d)) best = { ...hd, d };
    }
    return best;
  }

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
      const keep = (i, scene) => {
        const old = find(scene, i.sceneItemId);
        const item = { ...i, scene, key: keyOf(scene, i.sceneItemId), parent: null };
        if (old && setter.pending(scene, i.sceneItemId)) item.transform = old.transform;
        return item;
      };
      const all = [];
      st.items = items.map((i) => {
        const item = keep(i, st.scene);
        all.push(item);
        item.childItems = (i.children || []).map((c) => {
          const child = keep(c, i.sourceName);
          child.parent = item;
          all.push(child);
          return child;
        });
        delete item.children;
        return item;
      });
      st.all = all;
      for (const k of [...st.selected]) if (!byKey(k)) st.selected.delete(k);
      // a selection made inside a group before its items were loaded (Sources list)
      if (!st.selected.size) {
        const sel = readSelection(ctx);
        if (isOurScene(sel.sceneName)) st.selected = new Set(sel.sceneItemIds.map((id) => keyOf(sel.sceneName, id)).filter(byKey));
      }
      renderUi();
    } catch (err) {
      if (seq === st.loadSeq) status.textContent = `${T('Preview editor')}: ${err.message}`;
    }
  }

  // ---- OBS events
  const on = (type, fn) => listen(obs, type, fn);
  const offs = [
    on('SceneItemTransformChanged', (d) => {
      const item = find(d.sceneName, d.sceneItemId);
      if (!item || setter.pending(d.sceneName, d.sceneItemId) || (st.drag && st.selected.has(item.key))) return;
      item.transform = g.normalise({ ...item.transform, ...d.sceneItemTransform });
      draw();
    }),
    on('SceneItemLockStateChanged', (d) => {
      const item = find(d.sceneName, d.sceneItemId);
      if (item) {
        item.sceneItemLocked = d.sceneItemLocked;
        renderUi();
      }
    }),
    on('SceneItemEnableStateChanged', (d) => {
      const item = find(d.sceneName, d.sceneItemId);
      if (item) {
        item.sceneItemEnabled = d.sceneItemEnabled;
        draw();
      }
    }),
    ...['SceneItemCreated', 'SceneItemRemoved', 'SceneItemListReindexed'].map((e) =>
      on(e, (d) => isOurScene(d.sceneName) && load())),
    on('SceneNameChanged', (d) => {
      if (d.oldSceneName === st.scene) setScene(d.sceneName);
    }),
    on('@connected', () => load()),
  ];
  const unsubSel = store.subscribe(SELECTION_KEY, () => {
    const sel = readSelection(ctx);
    if (!isOurScene(sel.sceneName)) return;
    const keys = sel.sceneItemIds.map((id) => keyOf(sel.sceneName, id));
    if (keys.length === st.selected.size && keys.every((k) => st.selected.has(k))) return;
    st.selected = new Set(keys);
    renderUi();
  });
  {
    const sel = readSelection(ctx);
    if (sel.sceneName === st.scene) st.selected = new Set(sel.sceneItemIds.map((id) => keyOf(st.scene, id)));
  }

  // items: all from one scene (the scene, or one group); the selection is shared as { sceneName, sceneItemIds }
  function select(items) {
    st.selected = new Set(items.map((i) => i.key));
    writeSelection(ctx, items[0]?.scene || st.scene, items.map((i) => i.sceneItemId));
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
    const hover = st.hover !== null && !st.selected.has(st.hover) ? byKey(st.hover) : null;
    if (hover && hover.transform) {
      c.strokeStyle = BOX;
      c.globalAlpha = 0.55;
      c.lineWidth = 1 * dpr;
      poly(canvasCorners(hover));
      c.stroke();
      c.globalAlpha = 1;
    }
    // the group being worked in: a dashed outline round it
    const grp = openGroup();
    if (grp && grp.transform) {
      c.strokeStyle = BOX;
      c.globalAlpha = 0.6;
      c.lineWidth = 1 * dpr;
      c.setLineDash([3 * dpr, 3 * dpr]);
      poly(g.corners(grp.transform));
      c.stroke();
      c.setLineDash([]);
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
      poly(canvasCorners(item));
      c.stroke();
      c.setLineDash([]);
      if (!locked && editable()) {
        const hs = (one ? HANDLE_PX : HANDLE_PX - 2) * dpr;
        for (const hd of g.HANDLES) {
          const [x, y] = P(fromLocal(item, g.toCanvas(item.transform, hd.u, hd.v)));
          c.fillStyle = ACCENT;
          c.fillRect(x - hs / 2, y - hs / 2, hs, hs);
          c.strokeStyle = VOID;
          c.lineWidth = 1 * dpr;
          c.strokeRect(x - hs / 2, y - hs / 2, hs, hs);
        }
      }
      // name tag
      const label = `${locked ? '🔒 ' : ''}${item.parent ? `${item.parent.sourceName} › ` : ''}${item.sourceName}`;
      c.font = `${12 * dpr}px ${tok('--font-body', 'sans-serif')}`;
      const tw = c.measureText(label).width + 8 * dpr;
      const box = canvasBox(item);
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
    const grpOpen = openGroup();
    outBtn.hidden = !grpOpen;
    if (grpOpen) {
      outBtn.textContent = `↑ ${grpOpen.sourceName}`;
      outBtn.title = T('Leave the group (Esc)');
      outBtn.setAttribute('aria-label', `${T('Leave the group')}: ${grpOpen.sourceName}`);
    }
    status.classList.toggle('pe-warn', isLive);
    // in one row the sentence is for screen readers; everyone else has it on the switch it is about
    const readOnly = isLive && !st.editLive;
    status.classList.toggle('pe-readonly', readOnly);
    if (readOnly) liveBox.label.title = T('On Program: read-only. Turn on Edit live to change the show.');
    else liveBox.label.removeAttribute('title');
    overlay.dataset.editable = String(canEdit);
    overlay.dataset.selected = sel.map((i) => i.sceneItemId).join(',');
    overlay.dataset.selectedScene = sel.length ? sel[0].scene : '';
    // prose in the body font; position and size in --font-num (.pe-num)
    let text;
    let nums = '';
    if (!st.scene) text = '';
    else if (isLive && !st.editLive) text = T('On Program: read-only. Turn on Edit live to change the show.');
    else if (!sel.length) text = isLive ? T('Editing the live picture.') : T('Click a source to select it.');
    else if (sel.length === 1) {
      const b = sel[0].transform ? canvasBox(sel[0]) : null;
      text = `${sel[0].parent ? `${sel[0].parent.sourceName} › ` : ''}${sel[0].sourceName}${sel[0].sceneItemLocked ? ` · ${T('locked')}` : ''}`;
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
  async function reconcile(keys) {
    const scene = st.scene;
    const items = keys.map(byKey).filter(Boolean);
    // OBS refits a group round what's inside it, so read the group back too
    for (const p of new Set(items.map((i) => i.parent).filter(Boolean))) items.push(p);
    await Promise.all(items.map(async (item) => {
      const t = await getTransform(obs, item.scene, item.sceneItemId).catch(() => null);
      if (t && scene === st.scene && !setter.pending(item.scene, item.sceneItemId) && !st.drag) item.transform = t;
    }));
    renderUi();
  }
  const settle = () => {
    const keys = [...st.selected];
    setter.flush().then(() => reconcile(keys));
  };
  function apply(key, t) {
    const item = byKey(key);
    if (!item) return;
    item.transform = t;
    setter.queue(item.scene, item.sceneItemId, t);
  }

  function snapping(e) {
    return st.snap && !(e && (e.ctrlKey || e.metaKey));
  }
  function targets() {
    const others = st.items.filter((i) => !st.selected.has(i.key) && i.sceneItemEnabled !== false && i.transform)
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
      const p = toCanvasPt(e);
      const grp = openGroup();
      const hit = (grp && hitAt(p, 0, grp)) || hitAt(p, 0);
      if (hit) select([hit]);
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
      const hd = handleAtItem(sel[0], p, radius);
      if (hd) {
        st.drag = { mode: e.altKey ? 'crop' : 'scale', key: sel[0].key, hd, start: sel[0].transform, p0: p };
        e.preventDefault();
        return;
      }
    }
    const slop = e.pointerType === 'mouse' ? 0 : TOUCH_SLOP * f.k;
    // the top-most source, like OBS (a click on a group picks the group); while working inside a group, a click on
    // another of its sources picks that one. Pressing on something already selected drags the whole selection.
    const grp = openGroup();
    const hit = (grp && hitAt(p, slop, grp)) || hitAt(p, slop);
    if (!hit) {
      if (!e.shiftKey) select([]);
      return;
    }
    if (e.shiftKey) {
      // one scene (or one group) at a time
      const same = selectedItems().filter((i) => i.scene === hit.scene);
      select(st.selected.has(hit.key) ? same.filter((i) => i.key !== hit.key) : [...same, hit]);
      return;
    }
    if (!st.selected.has(hit.key)) select([hit]);
    const items = movable();
    if (!items.length) return; // locked
    st.drag = { mode: 'move', p0: p, starts: new Map(items.map((i) => [i.key, i.transform])), moved: false };
    overlay.classList.add('pe-move');
    e.preventDefault();
  });

  overlay.addEventListener('pointermove', (e) => {
    if (st.pointers.has(e.pointerId)) st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = toCanvasPt(e);
    const d = st.drag;
    if (!d) {
      if (e.pointerType === 'mouse') {
        const grp = openGroup();
        const hit = (grp && hitAt(p, 0, grp)) || hitAt(p, 0);
        const id = hit ? hit.key : null;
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
      const keys = [...d.starts.keys()];
      // inside a group, the move is in the group's space (and canvas guides don't apply)
      const first = byKey(keys[0]);
      const inGroup = !!(first && first.parent);
      const dl = first ? localDelta(first, p.x - d.p0.x, p.y - d.p0.y) : { x: 0, y: 0 };
      const { transforms, guides } = g.moveGroup([...d.starts.values()], dl.x, dl.y, {
        targets: threshold && !inGroup ? targets() : null, threshold,
      });
      st.guides = guides;
      keys.forEach((k, n) => apply(k, transforms[n]));
      d.moved = true;
    } else {
      const item = byKey(d.key);
      let q = p;
      st.guides = { x: null, y: null };
      if (threshold && item && !item.parent && d.start.rotation % 90 === 0) {
        const s = g.snapPoint(p, targets(), threshold);
        q = s;
        st.guides = s.guides;
      }
      if (item) q = toLocal(item, q);
      const next = d.mode === 'crop'
        ? g.cropTo(d.start, d.hd, q.x, q.y)
        : g.scaleTo(d.start, d.hd, q.x, q.y, { keepAspect: !e.shiftKey });
      apply(d.key, next);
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
  // double-click: into a group (selects the source under the pointer inside it), else Edit transform
  overlay.addEventListener('dblclick', (e) => {
    const sel = selectedItems();
    if (sel.length !== 1) return;
    if (sel[0].isGroup) {
      const child = hitAt(toCanvasPt(e), e.pointerType === 'mouse' ? 0 : TOUCH_SLOP * frame().k, sel[0]);
      if (child) return select([child]);
    }
    if (editable()) openTransform(ctx, sel[0].scene, sel[0].sceneItemId);
  });

  function handleCursor(p) {
    const sel = movable();
    if (st.selected.size !== 1 || sel.length !== 1) return '';
    const hd = handleAtItem(sel[0], p, HANDLE_PX * frame().k);
    if (!hd) return containsAt(sel[0], p) ? 'move' : '';
    // direction on screen, after flip, rotation and the group's transform
    const c = fromLocal(sel[0], g.centreOf(sel[0].transform));
    const q = fromLocal(sel[0], g.toCanvas(sel[0].transform, hd.u, hd.v));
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
    st.drag = { mode: 'pinch', d0: pinchDist(), starts: new Map(items.map((i) => [i.key, i.transform])) };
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
      for (const item of movable()) {
        const dl = localDelta(item, ...dir);
        apply(item.key, g.move(item.transform, dl.x, dl.y));
      }
      renderUi();
      return;
    }
    if (e.key === 'Escape' && st.selected.size) {
      // inside a group, Escape steps out to the group; then it clears the selection
      e.preventDefault();
      const grp = openGroup();
      select(grp ? [grp] : []);
    } else if (e.key === 'Enter') {
      const sel = selectedItems();
      if (sel.length === 1 && editable()) {
        e.preventDefault();
        openTransform(ctx, sel[0].scene, sel[0].sceneItemId);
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
  outBtn.addEventListener('click', () => {
    const grp = openGroup();
    if (grp) select([grp]);
    overlay.focus({ preventScroll: true });
  });
  editBtn.addEventListener('click', () => {
    const sel = selectedItems();
    if (sel.length === 1) openTransform(ctx, sel[0].scene, sel[0].sceneItemId);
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
    st.selected = new Set(sel.sceneName === st.scene ? sel.sceneItemIds.map((id) => keyOf(st.scene, id)) : []);
    st.items = [];
    st.all = [];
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
      unsubPlace();
      wide.removeEventListener('change', placeToolbar);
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
