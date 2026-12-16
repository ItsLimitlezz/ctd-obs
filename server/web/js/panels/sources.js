// Sources dock (lane W1): the sources of the selected scene, with OBS's editing: add (new or existing, by type),
// rename, remove (with a confirm), duplicate / reference, show/hide, lock, reorder (drag or buttons), groups (expand,
// and group/ungroup through the CTD plugin), copy/paste with transform, copy/paste filters, blending, scale filtering,
// Properties, Filters and Transform, from a context menu that mirrors OBS's.

import {
  h, icon, store, lifetime, attempt, toast, dialog, confirm, prompt, menu, onContextMenu, sortable,
  capabilities, vendor, uniqueName, loadCss,
} from './w1-kit.js';
import { transformMenu, openTransformDialog, getTransform, setTransform, writable } from './transform.js';

// source types that mean nothing on a headless server (no desktop, no speakers) are never offered
const HEADLESS_HIDDEN = /^(xshm_input|xcomposite_input|pipewire-.*capture|monitor_capture|window_capture|game_capture|display_capture|screen_capture|.*output_capture|sck_audio_capture|wasapi_process_output_capture|virtualcam)/;
const KIND_NAMES = {
  image_source: 'Image',
  color_source: 'Color Source',
  color_source_v2: 'Color Source',
  color_source_v3: 'Color Source',
  text_ft2_source: 'Text',
  text_ft2_source_v2: 'Text',
  text_gdiplus: 'Text',
  text_gdiplus_v2: 'Text',
  text_gdiplus_v3: 'Text',
  ffmpeg_source: 'Media Source',
  vlc_source: 'VLC Video Source',
  slideshow: 'Image Slide Show',
  slideshow_v2: 'Image Slide Show',
  browser_source: 'Browser',
  ndi_source: 'NDI™ Source',
  pulse_input_capture: 'Audio Input Capture (PulseAudio)',
  alsa_input_capture: 'Audio Input Capture (ALSA)',
  jack_output_capture: 'JACK Input Client',
  v4l2_input: 'Video Capture Device (V4L2)',
  'decklink-input': 'Blackmagic Device',
  ctd_live_source: 'CTD Live Feed',
  ctd_relay_feed: 'CTD Relay Feed',
  ffmpeg_srt_source: 'SRT Source',
};
export function kindName(kind) {
  if (!kind) return 'Source';
  if (KIND_NAMES[kind]) return KIND_NAMES[kind];
  return kind.replace(/_v\d+$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
const BLEND_MODES = [
  ['OBS_BLEND_NORMAL', 'Normal'], ['OBS_BLEND_ADDITIVE', 'Additive'], ['OBS_BLEND_SUBTRACT', 'Subtract'],
  ['OBS_BLEND_SCREEN', 'Screen'], ['OBS_BLEND_MULTIPLY', 'Multiply'], ['OBS_BLEND_LIGHTEN', 'Lighten'],
  ['OBS_BLEND_DARKEN', 'Darken'],
];
const SCALE_FILTERS = [
  ['disable', 'Disable'], ['point', 'Point'], ['bicubic', 'Bicubic'], ['bilinear', 'Bilinear'], ['lanczos', 'Lanczos'], ['area', 'Area'],
];
const isScene = (it) => it.sourceType === 'OBS_SOURCE_TYPE_SCENE' && !it.isGroup;

// Properties: lane W6's form when it is there, a plain settings editor until then
async function openProperties(ctx, sourceName) {
  try {
    const mod = await import('../ui/properties-form.js');
    const fn = mod.openPropertiesDialog || mod.openProperties || (mod.default && mod.default.open);
    if (typeof fn === 'function') return fn(ctx, sourceName);
  } catch {
    /* not landed yet */
  }
  return propertiesStub(ctx, sourceName);
}
async function propertiesStub(ctx, inputName) {
  const cur = await attempt(ctx, 'Properties', () => ctx.obs.call('GetInputSettings', { inputName }));
  if (!cur) return;
  const kind = cur.inputKind;
  const def = await ctx.obs.call('GetInputDefaultSettings', { inputKind: kind }).then((x) => x.defaultInputSettings || {}).catch(() => ({}));
  const settings = { ...def, ...(cur.inputSettings || {}) };
  const rows = [];
  const fields = new Map();
  for (const [k, v] of Object.entries(settings)) {
    if (v !== null && typeof v === 'object') continue; // nested settings wait for the full Properties form
    let input;
    if (typeof v === 'boolean') input = h('input', { type: 'checkbox', checked: v, name: k });
    else if (typeof v === 'number') input = h('input', { type: 'number', class: 'w1-input num', value: String(v), step: 'any', name: k });
    else input = h('input', { type: /key|password|token|secret/i.test(k) ? 'password' : 'text', class: 'w1-input', value: String(v ?? ''), name: k, autocomplete: 'off' });
    fields.set(k, { input, type: typeof v });
    rows.push(typeof v === 'boolean'
      ? h('label', { class: 'w1-check' }, input, h('span', {}, k))
      : h('label', { class: 'w1-field' }, h('span', {}, k), input));
  }
  const body = h('div', { class: 'w1-form w1-props' },
    h('p', { class: 'w1-dim' }, `${kindName(kind)} · basic settings. The full Properties window comes with the Properties form.`),
    rows.length ? rows : h('p', { class: 'w1-empty' }, 'This source has no simple settings.'));
  const v = await dialog({ title: `Properties for “${inputName}”`, body, wide: true, buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'OK', value: 'ok', kind: 'primary' }] });
  if (v !== 'ok') return;
  const out = {};
  for (const [k, f] of fields) {
    const val = f.type === 'boolean' ? f.input.checked : f.type === 'number' ? Number(f.input.value) : f.input.value;
    if (val !== settings[k]) out[k] = val;
  }
  if (Object.keys(out).length) await attempt(ctx, 'Properties', () => ctx.obs.call('SetInputSettings', { inputName, inputSettings: out, overlay: true }));
}

// Filters: lane W2's panel, when it is there
let filtersMod;
async function filtersOpener() {
  if (filtersMod === undefined) {
    filtersMod = await import('./filters.js').catch(() => null);
  }
  const fn = filtersMod && (filtersMod.openFilters || filtersMod.openFiltersDialog);
  return typeof fn === 'function' ? fn : null;
}

export const panel = {
  id: 'sources',
  title: 'Sources',
  icon: 'folder',
  mount(el, ctx) {
    loadCss('../../css/panels/sources.css');
    const { obs } = ctx;
    const st = store(ctx);
    const life = lifetime(ctx);
    this._life = life;
    const s = {
      scene: '',
      items: [], // top first; group items carry .children (top first) once expanded
      expanded: new Set(), // group names
      selection: new Set(), // keys "scene\u0000id" of the selected rows
      caps: {},
      kinds: null,
      filters: null,
    };
    const key = (sceneName, id) => `${sceneName}\u0000${id}`;

    const title = h('span', { class: 'w1-scene-label' });
    const list = h('ul', { class: 'w1-list w1-sources', role: 'tree', 'aria-label': 'Sources', 'aria-multiselectable': 'true' });
    const empty = h('div', { class: 'w1-empty', hidden: true });
    const tool = (name, label, fn, hidden = false) =>
      h('button', { type: 'button', class: 'w1-tool', title: label, 'aria-label': label, hidden, onclick: fn }, icon(name));
    const addBtn = tool('plus', 'Add source', () => openAddMenu(addBtn));
    addBtn.setAttribute('aria-haspopup', 'menu');
    const removeBtn = tool('minus', 'Remove source', () => current() && removeItem(current()));
    const propsBtn = tool('gear', 'Properties', () => current() && !isScene(current()) && !current().isGroup && openProperties(ctx, current().sourceName));
    const upBtn = tool('up', 'Move source up', () => current() && moveBy(current(), -1));
    const downBtn = tool('down', 'Move source down', () => current() && moveBy(current(), 1));
    const moreBtn = tool('more', 'More source actions', () => current() && menu(itemMenu(current()), moreBtn));
    moreBtn.setAttribute('aria-haspopup', 'menu');
    el.replaceChildren(h('div', { class: 'w1-dock w1-sources-dock' },
      h('div', { class: 'w1-dock-sub' }, title),
      list, empty,
      h('div', { class: 'w1-toolbar', role: 'toolbar', 'aria-label': 'Source actions' }, addBtn, removeBtn, propsBtn, upBtn, downBtn, moreBtn)));

    // ------------------------------------------------------------ loading

    const fetchItems = async (sceneName, isGroup = false) => {
      const r = await obs.call(isGroup ? 'GetGroupSceneItemList' : 'GetSceneItemList', { sceneName });
      return [...(r.sceneItems || [])].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex).map((it) => ({ ...it, parent: sceneName }));
    };
    let loadSeq = 0;
    const load = async () => {
      const sceneName = st.get('w1.scene') || '';
      const seq = ++loadSeq;
      if (sceneName !== s.scene) {
        s.selection.clear();
        s.scene = sceneName;
      }
      title.textContent = sceneName ? `Scene: ${sceneName}` : '';
      if (!sceneName) {
        s.items = [];
        return render();
      }
      const items = await attempt(ctx, 'Sources', () => fetchItems(sceneName));
      if (!items || seq !== loadSeq || !life.alive) return;
      for (const it of items) {
        if (it.isGroup && s.expanded.has(it.sourceName)) it.children = await fetchItems(it.sourceName, true).catch(() => []);
      }
      if (seq !== loadSeq) return;
      s.items = items;
      // forget selected rows that are gone
      const keys = new Set(flat().map((it) => key(it.parent, it.sceneItemId)));
      for (const k of [...s.selection]) if (!keys.has(k)) s.selection.delete(k);
      render();
    };
    const flat = () => s.items.flatMap((it) => [it, ...(it.children || [])]);
    const current = () => {
      const sel = st.get('w1.item');
      if (!sel) return null;
      return flat().find((it) => it.parent === sel.sceneName && it.sceneItemId === sel.sceneItemId) || null;
    };
    const siblings = (it) => (it.parent === s.scene ? s.items : (s.items.find((g) => g.sourceName === it.parent) || {}).children || []);

    // ------------------------------------------------------------ rendering

    const select = (it, { additive = false } = {}) => {
      if (!it) {
        s.selection.clear();
        st.set('w1.item', null);
        return render();
      }
      const k = key(it.parent, it.sceneItemId);
      if (additive) {
        if (s.selection.has(k)) s.selection.delete(k);
        else s.selection.add(k);
      } else {
        s.selection.clear();
        s.selection.add(k);
      }
      st.set('w1.item', { sceneName: it.parent, sceneItemId: it.sceneItemId, sourceName: it.sourceName, locked: !!it.sceneItemLocked, rootScene: s.scene });
      render();
    };

    const row = (it, depth) => {
      const k = key(it.parent, it.sceneItemId);
      const selected = s.selection.has(k);
      const visible = !!it.sceneItemEnabled;
      const locked = !!it.sceneItemLocked;
      const expanded = it.isGroup && s.expanded.has(it.sourceName);
      const typeLabel = it.isGroup ? 'Group' : isScene(it) ? 'Scene' : kindName(it.inputKind);
      const li = h(
        'li',
        {
          class: `w1-row ${selected ? 'selected' : ''} ${visible ? '' : 'is-hidden'} ${locked ? 'is-locked' : ''} depth-${depth}`,
          role: 'treeitem',
          'aria-level': String(depth + 1),
          'aria-selected': String(selected),
          'aria-expanded': it.isGroup ? String(expanded) : null,
          tabindex: selected || (!s.selection.size && it === s.items[0]) ? '0' : '-1',
          'data-source': it.sourceName,
          'data-item': String(it.sceneItemId),
          'data-sortable': '',
          onclick: (e) => !e.target.closest('button') && select(it, { additive: e.ctrlKey || e.metaKey || e.shiftKey }),
          ondblclick: (e) => !e.target.closest('button') && !it.isGroup && !isScene(it) && openProperties(ctx, it.sourceName),
          onkeydown: (e) => rowKeys(e, it),
        },
        h('span', { class: 'w1-grip', title: 'Drag to reorder', 'aria-hidden': 'true' }, icon('grip')),
        it.isGroup
          ? h('button', { type: 'button', class: 'w1-expander', 'aria-label': `${expanded ? 'Collapse' : 'Expand'} group ${it.sourceName}`, onclick: (e) => {
            e.stopPropagation();
            if (expanded) s.expanded.delete(it.sourceName);
            else s.expanded.add(it.sourceName);
            load();
          } }, icon(expanded ? 'chevronDown' : 'chevron'))
          : null,
        h('span', { class: 'w1-name-wrap' },
          h('span', { class: 'w1-name' }, it.sourceName),
          h('span', { class: 'w1-kind' }, typeLabel)),
        visible ? null : h('span', { class: 'w1-badge muted' }, icon('eyeOff'), h('span', {}, 'Hidden')),
        h('button', {
          type: 'button', class: `w1-toggle eye ${visible ? 'on' : ''}`, 'aria-pressed': String(visible),
          title: visible ? 'Visible: click to hide' : 'Hidden: click to show', 'aria-label': `Visible: ${it.sourceName}`,
          onclick: (e) => {
            e.stopPropagation();
            setVisible(it, !visible);
          },
        }, icon(visible ? 'eye' : 'eyeOff')),
        h('button', {
          type: 'button', class: `w1-toggle lock ${locked ? 'on' : ''}`, 'aria-pressed': String(locked),
          title: locked ? 'Locked: click to unlock' : 'Unlocked: click to lock', 'aria-label': `Locked: ${it.sourceName}`,
          onclick: (e) => {
            e.stopPropagation();
            setLocked(it, !locked);
          },
        }, icon(locked ? 'lock' : 'unlock')),
        h('button', {
          type: 'button', class: 'w1-row-more', title: `Actions for ${it.sourceName}`, 'aria-label': `Actions for ${it.sourceName}`, 'aria-haspopup': 'menu',
          onclick: (e) => {
            e.stopPropagation();
            if (!s.selection.has(k)) select(it);
            menu(itemMenu(it), e.currentTarget);
          },
        }, icon('more')),
      );
      onContextMenu(li, (at) => {
        if (!s.selection.has(k)) select(it);
        menu(itemMenu(it), at);
      });
      return li;
    };

    const render = () => {
      // rows are rebuilt: keep keyboard focus on the same row (or the selected one after a click)
      const fa = document.activeElement;
      const hadFocus = list.contains(fa);
      const focusKey = hadFocus && fa.closest('.w1-row') ? `${fa.closest('.w1-row').dataset.item}|${fa.closest('.w1-row').dataset.source}` : null;
      const rows = [];
      for (const it of s.items) {
        rows.push(row(it, 0));
        if (it.children && s.expanded.has(it.sourceName)) {
          if (!it.children.length) rows.push(h('li', { class: 'w1-row-note depth-1' }, 'Empty group'));
          for (const c of it.children) rows.push(row(c, 1));
        }
      }
      list.replaceChildren(...rows);
      if (hadFocus) {
        const sel = current();
        const r = (focusKey && [...list.querySelectorAll('.w1-row')].find((x) => `${x.dataset.item}|${x.dataset.source}` === focusKey))
          || (sel && list.querySelector(`.w1-row[data-item="${sel.sceneItemId}"]`));
        if (r) {
          list.querySelectorAll('.w1-row').forEach((x) => (x.tabIndex = -1));
          r.tabIndex = 0;
          r.focus({ preventScroll: true });
        }
      }
      empty.hidden = !!s.items.length;
      if (!s.scene) empty.replaceChildren(h('p', {}, 'Pick a scene to see its sources.'));
      else empty.replaceChildren(h('p', {}, 'No sources in this scene yet.'), h('button', { type: 'button', class: 'w1-btn primary', onclick: (e) => openAddMenu(e.currentTarget) }, icon('plus'), ' Add source'));
      const cur = current();
      const sib = cur ? siblings(cur) : [];
      const i = cur ? sib.indexOf(cur) : -1;
      addBtn.disabled = !s.scene;
      removeBtn.disabled = !cur;
      propsBtn.disabled = !cur || cur.isGroup || isScene(cur);
      upBtn.disabled = !cur || i <= 0;
      downBtn.disabled = !cur || i < 0 || i >= sib.length - 1;
      moreBtn.disabled = !cur;
    };

    const rowKeys = (e, it) => {
      if (e.target.closest('button')) return;
      const rows = [...list.querySelectorAll('.w1-row')];
      const i = rows.indexOf(e.currentTarget);
      const focus = (r) => {
        if (!r) return;
        rows.forEach((x) => (x.tabIndex = -1));
        r.tabIndex = 0;
        r.focus();
      };
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.altKey) return moveBy(it, e.key === 'ArrowDown' ? 1 : -1);
        focus(rows[i + (e.key === 'ArrowDown' ? 1 : -1)]);
      } else if (e.key === ' ') {
        e.preventDefault();
        select(it, { additive: e.ctrlKey || e.metaKey });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        select(it);
        if (!it.isGroup && !isScene(it)) openProperties(ctx, it.sourceName);
      } else if (e.key === 'ArrowRight' && it.isGroup && !s.expanded.has(it.sourceName)) {
        s.expanded.add(it.sourceName);
        load();
      } else if (e.key === 'ArrowLeft' && it.isGroup && s.expanded.has(it.sourceName)) {
        s.expanded.delete(it.sourceName);
        load();
      } else if (e.key === 'F2') {
        e.preventDefault();
        renameItem(it);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        removeItem(it);
      } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault();
        select(it);
        menu(itemMenu(it), e.currentTarget);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        copyItem(it);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
        paste('reference');
      }
    };

    // ------------------------------------------------------------ actions

    const setVisible = (it, on) =>
      attempt(ctx, on ? 'Show' : 'Hide', async () => {
        await obs.call('SetSceneItemEnabled', { sceneName: it.parent, sceneItemId: it.sceneItemId, sceneItemEnabled: on });
        it.sceneItemEnabled = on;
        render();
      });
    const setLocked = (it, on) =>
      attempt(ctx, on ? 'Lock' : 'Unlock', async () => {
        await obs.call('SetSceneItemLocked', { sceneName: it.parent, sceneItemId: it.sceneItemId, sceneItemLocked: on });
        it.sceneItemLocked = on;
        const sel = st.get('w1.item');
        if (sel && sel.sceneItemId === it.sceneItemId && sel.sceneName === it.parent) st.set('w1.item', { ...sel, locked: on });
        render();
      });

    const moveTo = async (it, to) => {
      const sib = siblings(it);
      const from = sib.indexOf(it);
      if (from < 0 || to < 0 || to >= sib.length || to === from) return;
      // the list is top first; OBS's index 0 is the bottom
      await attempt(ctx, 'Reorder', () => obs.call('SetSceneItemIndex', { sceneName: it.parent, sceneItemId: it.sceneItemId, sceneItemIndex: sib.length - 1 - to }));
      await load();
    };
    const moveBy = (it, by) => moveTo(it, siblings(it).indexOf(it) + by);
    sortable(list, {
      onMove: (from, to) => {
        // drag works within one level (a scene, or one group's sources)
        const rows = [...list.querySelectorAll('.w1-row')];
        const a = rowItem(rows[from]);
        const b = rowItem(rows[to]);
        if (!a || !b) return;
        if (a.parent !== b.parent) return toast(ctx, 'Drag within the same scene or group; use Group/Ungroup to move between them.', true);
        moveTo(a, siblings(a).indexOf(b));
      },
    });
    const rowItem = (r) => r && flat().find((it) => String(it.sceneItemId) === r.dataset.item && it.sourceName === r.dataset.source);

    const allSourceNames = async () => {
      const [i, sc, g] = await Promise.all([
        obs.call('GetInputList').catch(() => ({ inputs: [] })),
        obs.call('GetSceneList').catch(() => ({ scenes: [] })),
        obs.call('GetGroupList').catch(() => ({ groups: [] })),
      ]);
      return [...(i.inputs || []).map((x) => x.inputName), ...(sc.scenes || []).map((x) => x.sceneName), ...(g.groups || [])];
    };

    const renameItem = async (it) => {
      const names = await allSourceNames();
      const next = await prompt({
        title: 'Rename source', label: 'Name', value: it.sourceName, action: 'Rename',
        validate: (v) => (v !== it.sourceName && names.includes(v) ? 'Another source already has that name.' : ''),
      });
      if (!next || next === it.sourceName) return;
      await attempt(ctx, 'Rename', () =>
        it.sourceType === 'OBS_SOURCE_TYPE_SCENE'
          ? obs.call('SetSceneName', { sceneName: it.sourceName, newSceneName: next })
          : obs.call('SetInputName', { inputName: it.sourceName, newInputName: next }));
      if (it.isGroup && s.expanded.delete(it.sourceName)) s.expanded.add(next);
      await load();
    };

    const removeItem = async (it) => {
      const where = it.parent === s.scene ? `“${s.scene}”` : `the group “${it.parent}”`;
      const live = st.get('w1.program') === s.scene;
      const yes = await confirm({
        title: 'Remove source?',
        text: `Remove “${it.sourceName}” from ${where}?${live ? ' This scene is on Program: it disappears from the show at once.' : ''} The source stays in other scenes that use it.`,
        action: 'Remove',
      });
      if (!yes) return;
      await attempt(ctx, 'Remove', () => obs.call('RemoveSceneItem', { sceneName: it.parent, sceneItemId: it.sceneItemId }));
      const sel = st.get('w1.item');
      if (sel && sel.sceneItemId === it.sceneItemId && sel.sceneName === it.parent) st.set('w1.item', null);
      await load();
    };

    // copies a source's filters onto another source (OBS's Copy Filters / Paste Filters)
    const copyFiltersTo = async (from, to) => {
      const r = await obs.call('GetSourceFilterList', { sourceName: from });
      const have = await obs.call('GetSourceFilterList', { sourceName: to }).then((x) => (x.filters || []).map((f) => f.filterName)).catch(() => []);
      let n = 0;
      for (const f of r.filters || []) {
        const filterName = uniqueName(f.filterName, have);
        have.push(filterName);
        await obs.call('CreateSourceFilter', { sourceName: to, filterName, filterKind: f.filterKind, filterSettings: f.filterSettings || {} });
        if (f.filterEnabled === false) await obs.call('SetSourceFilterEnabled', { sourceName: to, filterName, filterEnabled: false });
        n++;
      }
      return n;
    };

    // a new, independent copy of an input in a scene: settings, filters, transform (OBS's Paste (Duplicate))
    const duplicateInput = async (src, targetScene, transform) => {
      const names = await allSourceNames();
      const settings = await obs.call('GetInputSettings', { inputName: src.sourceName });
      const inputName = uniqueName(src.sourceName, names);
      const r = await obs.call('CreateInput', {
        sceneName: targetScene, inputName, inputKind: settings.inputKind || src.inputKind, inputSettings: settings.inputSettings || {},
        sceneItemEnabled: src.sceneItemEnabled !== false,
      });
      if (transform) await setTransform(obs, targetScene, r.sceneItemId, transform);
      await copyFiltersTo(src.sourceName, inputName).catch(() => 0);
      return { inputName, sceneItemId: r.sceneItemId };
    };

    const duplicateItem = async (it) => {
      if (it.isGroup) return toast(ctx, "obs-websocket can't duplicate a group.", true);
      await attempt(ctx, 'Duplicate', async () => {
        const t = await getTransform(obs, it.parent, it.sceneItemId);
        if (isScene(it)) {
          const r = await obs.call('DuplicateSceneItem', { sceneName: it.parent, sceneItemId: it.sceneItemId });
          await setTransform(obs, it.parent, r.sceneItemId, t);
        } else await duplicateInput(it, it.parent, t);
      });
      await load();
    };
    const referenceItem = async (it) => {
      if (it.isGroup) return toast(ctx, "obs-websocket can't add a group to a scene twice.", true);
      await attempt(ctx, 'Add reference', () => obs.call('DuplicateSceneItem', { sceneName: it.parent, sceneItemId: it.sceneItemId }));
      await load();
    };

    const copyItem = async (it) => {
      const t = await attempt(ctx, 'Copy', () => getTransform(obs, it.parent, it.sceneItemId));
      if (!t) return;
      st.set('w1.clipboard', {
        sourceName: it.sourceName, sourceType: it.sourceType, inputKind: it.inputKind, isGroup: !!it.isGroup,
        sceneItemEnabled: it.sceneItemEnabled, transform: writable(t),
      });
      toast(ctx, `Copied “${it.sourceName}”`);
      render();
    };
    // pastes into the selected scene, keeping the copied transform
    const paste = async (how) => {
      const clip = st.get('w1.clipboard');
      if (!clip || !s.scene) return;
      if (clip.isGroup) return toast(ctx, "obs-websocket can't add a group to a second scene.", true);
      if (clip.sourceType === 'OBS_SOURCE_TYPE_SCENE' && clip.sourceName === s.scene) return toast(ctx, "A scene can't be pasted into itself.", true);
      await attempt(ctx, how === 'duplicate' ? 'Paste (Duplicate)' : 'Paste (Reference)', async () => {
        if (how === 'duplicate' && clip.sourceType !== 'OBS_SOURCE_TYPE_SCENE') {
          await duplicateInput(clip, s.scene, clip.transform);
        } else {
          const r = await obs.call('CreateSceneItem', { sceneName: s.scene, sourceName: clip.sourceName, sceneItemEnabled: clip.sceneItemEnabled !== false });
          await setTransform(obs, s.scene, r.sceneItemId, clip.transform);
        }
      });
      await load();
    };

    const groupSelected = async () => {
      const sel = flat().filter((it) => s.selection.has(key(it.parent, it.sceneItemId)) && it.parent === s.scene && !it.isGroup);
      if (!sel.length) return toast(ctx, 'Select sources of this scene first (Ctrl or Shift + click).', true);
      const names = await allSourceNames();
      const groupName = await prompt({ title: 'Group selected sources', label: 'Group name', value: uniqueName('Group', names), action: 'Group',
        validate: (v) => (names.includes(v) ? 'Another source already has that name.' : '') });
      if (!groupName) return;
      await attempt(ctx, 'Group', () => vendor(obs, 'GroupSceneItems', { sceneName: s.scene, sceneItemIds: sel.map((x) => x.sceneItemId), groupName }));
      s.expanded.add(groupName);
      await load();
    };
    const ungroup = async (it) => {
      await attempt(ctx, 'Ungroup', () => vendor(obs, 'UngroupSceneItem', { sceneName: it.parent, sceneItemId: it.sceneItemId }));
      s.expanded.delete(it.sourceName);
      await load();
    };

    // ------------------------------------------------------------ adding sources

    const loadKinds = async () => {
      if (s.kinds) return s.kinds;
      const r = await attempt(ctx, 'Source types', () => obs.call('GetInputKindList', { unversioned: false }));
      const kinds = ((r && r.inputKinds) || []).filter((k) => !HEADLESS_HIDDEN.test(k));
      // one entry per name (the newest version of a kind wins)
      const byName = new Map();
      for (const k of kinds) byName.set(kindName(k), k);
      s.kinds = [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, kind]) => ({ label, kind }));
      return s.kinds;
    };
    const openAddMenu = async (at) => menu(addMenuItems(await loadKinds()), at);
    const addMenuItems = (kinds) => [
      ...kinds.map((k) => ({ label: k.label, id: `add-${k.kind}`, action: () => addSource({ kind: k.kind, label: k.label }) })),
      'sep',
      { label: 'Scene', id: 'add-scene', action: () => addSource({ scene: true, label: 'Scene' }) },
      s.caps.groups ? { label: 'Group', id: 'add-group', action: () => addGroup() } : null,
    ];

    const addGroup = async () => {
      const names = await allSourceNames();
      const groupName = await prompt({ title: 'Add group', label: 'Group name', value: uniqueName('Group', names), action: 'Add', validate: (v) => (names.includes(v) ? 'Another source already has that name.' : '') });
      if (!groupName) return;
      await attempt(ctx, 'Add group', () => vendor(obs, 'GroupSceneItems', { sceneName: s.scene, sceneItemIds: [], groupName }));
      await load();
    };

    // OBS's "Create new / Add existing" window for a source type
    const addSource = async ({ kind, scene, label }) => {
      const sceneName = s.scene;
      const [names, existing] = await Promise.all([
        allSourceNames(),
        scene
          ? obs.call('GetSceneList').then((r) => (r.scenes || []).map((x) => x.sceneName).filter((n) => n !== sceneName)).catch(() => [])
          : obs.call('GetInputList', { inputKind: kind }).then((r) => (r.inputs || []).filter((x) => x.inputKind === kind).map((x) => x.inputName)).catch(() => []),
      ]);
      const uid = Math.random().toString(36).slice(2, 7);
      const newRadio = h('input', { type: 'radio', name: `w1-add-${uid}`, value: 'new', checked: !scene });
      const oldRadio = h('input', { type: 'radio', name: `w1-add-${uid}`, value: 'existing', checked: !!scene, disabled: !existing.length });
      const nameInput = h('input', { type: 'text', class: 'w1-input', value: uniqueName(label, names), 'aria-label': 'New source name', autocomplete: 'off', spellcheck: 'false' });
      const pick = h('select', { class: 'w1-input', size: String(Math.min(6, Math.max(2, existing.length))), 'aria-label': 'Existing source' },
        ...existing.map((n, i) => h('option', { value: n, selected: i === 0 }, n)));
      const visible = h('input', { type: 'checkbox', checked: true });
      const err = h('p', { class: 'w1-error', role: 'alert' });
      const sync = () => {
        nameInput.disabled = !newRadio.checked;
        pick.disabled = !oldRadio.checked;
      };
      newRadio.addEventListener('change', sync);
      oldRadio.addEventListener('change', sync);
      sync();
      const body = h('div', { class: 'w1-form w1-add-source' },
        scene ? null : h('label', { class: 'w1-check' }, newRadio, h('span', {}, 'Create new')),
        scene ? null : h('div', { class: 'w1-indent' }, nameInput),
        h('label', { class: 'w1-check' }, oldRadio, h('span', {}, existing.length ? 'Add existing' : scene ? 'No other scenes to add' : `Add existing (no ${label} sources yet)`)),
        existing.length ? h('div', { class: 'w1-indent' }, pick) : null,
        h('label', { class: 'w1-check' }, visible, h('span', {}, 'Make source visible')),
        err);
      const v = await dialog({
        title: `Add ${label}`, body,
        buttons: [{ label: 'Cancel', value: null, kind: 'ghost' }, { label: 'Add', value: 'add', kind: 'primary' }],
        onOpen: ({ box, close }) => {
          nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), box.querySelector('[data-value="add"]').click()));
          box.querySelector('[data-value="add"]').addEventListener('click', (e) => {
            if (newRadio.checked && !scene) {
              const n = nameInput.value.trim();
              const problem = !n ? 'Type a name.' : names.includes(n) ? 'Another source already has that name.' : '';
              if (problem) {
                err.textContent = problem;
                e.stopImmediatePropagation();
              }
            }
          }, true);
          void close;
        },
      });
      if (v !== 'add') return;
      const enabled = visible.checked;
      let created = null;
      if (oldRadio.checked && pick.value) {
        created = await attempt(ctx, 'Add source', () => obs.call('CreateSceneItem', { sceneName, sourceName: pick.value, sceneItemEnabled: enabled }));
      } else if (!scene) {
        const inputName = nameInput.value.trim();
        created = await attempt(ctx, 'Add source', () => obs.call('CreateInput', { sceneName, inputName, inputKind: kind, inputSettings: {}, sceneItemEnabled: enabled }));
        if (created) {
          await load();
          const it = flat().find((x) => x.sceneItemId === created.sceneItemId && x.parent === sceneName);
          if (it) select(it);
          openProperties(ctx, inputName); // as OBS does: a new source opens its Properties
          return;
        }
      }
      await load();
      if (created) {
        const it = flat().find((x) => x.sceneItemId === created.sceneItemId && x.parent === sceneName);
        if (it) select(it);
      }
    };

    // ------------------------------------------------------------ the context menu (OBS's order)

    const itemMenu = (it) => {
      const sib = siblings(it);
      const i = sib.indexOf(it);
      const clip = st.get('w1.clipboard');
      const filterClip = st.get('w1.filtersClipboard');
      const isInput = !it.isGroup && !isScene(it);
      const multi = [...s.selection].length > 1;
      return [
        { label: 'Add', id: 'add', items: s.kinds ? addMenuItems(s.kinds) : [{ label: 'Loading…', disabled: true }] },
        'sep',
        { label: 'Copy', id: 'copy', action: () => copyItem(it) },
        { label: 'Paste (Reference)', id: 'paste-reference', disabled: !clip, action: () => paste('reference') },
        { label: 'Paste (Duplicate)', id: 'paste-duplicate', disabled: !clip || clip.sourceType === 'OBS_SOURCE_TYPE_SCENE', action: () => paste('duplicate') },
        { label: 'Duplicate', id: 'duplicate', disabled: !!it.isGroup, action: () => duplicateItem(it) },
        { label: 'Add reference', id: 'reference', disabled: !!it.isGroup, title: 'Another copy of the same source in this scene', action: () => referenceItem(it) },
        'sep',
        { label: 'Copy Filters', id: 'copy-filters', action: () => {
          st.set('w1.filtersClipboard', it.sourceName);
          toast(ctx, `Filters of “${it.sourceName}” copied`);
        } },
        { label: 'Paste Filters', id: 'paste-filters', disabled: !filterClip || filterClip === it.sourceName, action: async () => {
          const n = await attempt(ctx, 'Paste Filters', () => copyFiltersTo(filterClip, it.sourceName));
          if (n !== undefined) toast(ctx, `${n} filter${n === 1 ? '' : 's'} pasted on “${it.sourceName}”`);
        } },
        'sep',
        { label: 'Rename…', id: 'rename', action: () => renameItem(it) },
        { label: 'Remove…', id: 'remove', danger: true, action: () => removeItem(it) },
        'sep',
        { label: 'Order', id: 'order', items: [
          { label: 'Move up', id: 'move-up', disabled: i <= 0, action: () => moveBy(it, -1) },
          { label: 'Move down', id: 'move-down', disabled: i >= sib.length - 1, action: () => moveBy(it, 1) },
          { label: 'Move to top', id: 'move-top', disabled: i <= 0, action: () => moveTo(it, 0) },
          { label: 'Move to bottom', id: 'move-bottom', disabled: i >= sib.length - 1, action: () => moveTo(it, sib.length - 1) },
        ] },
        { label: 'Transform', id: 'transform', items: transformMenu(ctx, it.parent, it.sceneItemId, { locked: !!it.sceneItemLocked })
          .map((x) => (x && x.id === 'edit-transform' ? { ...x, action: () => openTransformDialog(ctx, it.parent, it.sceneItemId, it.sourceName) } : x)) },
        'sep',
        { label: 'Visible', id: 'visible', checked: !!it.sceneItemEnabled, action: () => setVisible(it, !it.sceneItemEnabled) },
        { label: 'Lock', id: 'lock', checked: !!it.sceneItemLocked, action: () => setLocked(it, !it.sceneItemLocked) },
        s.caps.groups ? 'sep' : null,
        s.caps.groups && !it.isGroup && it.parent === s.scene ? { label: multi ? 'Group selected items…' : 'Group…', id: 'group', action: () => groupSelected() } : null,
        s.caps.groups && it.isGroup ? { label: 'Ungroup', id: 'ungroup', action: () => ungroup(it) } : null,
        'sep',
        s.caps.scaleFilter ? { label: 'Scale filtering', id: 'scale-filtering', items: SCALE_FILTERS.map(([v, l]) => ({
          label: l, id: `scale-${v}`, checked: (it.scaleFilter || 'disable') === v,
          action: () => attempt(ctx, 'Scale filtering', async () => {
            await vendor(obs, 'SetSceneItemScaleFilter', { sceneName: it.parent, sceneItemId: it.sceneItemId, scaleFilter: v });
            it.scaleFilter = v;
          }),
        })) } : null,
        { label: 'Blending mode', id: 'blending', items: BLEND_MODES.map(([v, l]) => ({
          label: l, id: `blend-${v}`, checked: (it.sceneItemBlendMode || 'OBS_BLEND_NORMAL') === v,
          action: () => attempt(ctx, 'Blending mode', async () => {
            await obs.call('SetSceneItemBlendMode', { sceneName: it.parent, sceneItemId: it.sceneItemId, sceneItemBlendMode: v });
            it.sceneItemBlendMode = v;
          }),
        })) },
        'sep',
        s.filters ? { label: 'Filters…', id: 'filters', action: () => s.filters(ctx, it.sourceName) } : null,
        isInput ? { label: 'Properties…', id: 'properties', action: () => openProperties(ctx, it.sourceName) } : null,
      ];
    };

    // ------------------------------------------------------------ events

    life.add(st.on('w1.scene', load));
    life.add(st.on('w1.item', () => render()));
    for (const e of ['SceneItemCreated', 'SceneItemRemoved', 'SceneItemListReindexed', 'InputNameChanged', 'SceneNameChanged']) life.on(e, load);
    life.on('SceneItemEnableStateChanged', (d) => {
      const it = flat().find((x) => x.parent === d.sceneName && x.sceneItemId === d.sceneItemId);
      if (it) {
        it.sceneItemEnabled = d.sceneItemEnabled;
        render();
      }
    });
    life.on('SceneItemLockStateChanged', (d) => {
      const it = flat().find((x) => x.parent === d.sceneName && x.sceneItemId === d.sceneItemId);
      if (it) {
        it.sceneItemLocked = d.sceneItemLocked;
        render();
      }
    });
    capabilities(obs).then((c) => {
      s.caps = c || {};
      if (life.alive) render();
    });
    filtersOpener().then((fn) => (s.filters = fn));
    loadKinds();
    load();
  },
  unmount() {
    if (this._life) this._life.end();
  },
};
