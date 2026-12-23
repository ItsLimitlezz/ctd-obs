// Sources dock: the items of the scene being edited (Preview in Studio Mode, else Program), top first.
// Editing (lane W1), as in OBS: add (by type: new or existing), rename, remove (confirmed), duplicate, add reference,
// show/hide, lock, reorder (drag, buttons, Alt+↑/↓, menu), groups (expand; group/ungroup with the CTD plugin),
// copy/paste with transform, copy/paste filters, blending mode, scale filtering, multi-select (Ctrl/Shift+click),
// and the entry points to Properties (W6), Filters (W2) and Transform (W9). The right-click menu follows OBS's order.

import { promptName, subMenu, uniqueName, capabilities, vendorCall, optionalModule, NEEDS_PLUGIN } from './scene-tools.js';
import { overlayMenuItem, watchAddOverlay } from './overlay-sources.js';
import { chooseCamera, RELAY_FEED_KIND } from './relay-feed-choice.js';
import { overlaysOn as overlaysShown, OVERLAY_KIND } from '../core/relay-overlays.js';
import { isSupervised, sourceLabels } from '../core/words.js';

// source types that mean nothing on a headless server (no desktop, no speakers): shown greyed out, never created
const NOT_ON_SERVER = /^(xshm_input|xcomposite_input|pipewire-.*capture|monitor_capture|window_capture|game_capture|display_capture|screen_capture|.*output_capture|sck_audio_capture|wasapi_process_output_capture|virtualcam)/;
const KIND_NAMES = {
  image_source: 'Image', color_source: 'Color Source', color_source_v2: 'Color Source', color_source_v3: 'Color Source',
  text_ft2_source: 'Text', text_ft2_source_v2: 'Text', text_gdiplus: 'Text', text_gdiplus_v2: 'Text', text_gdiplus_v3: 'Text',
  ffmpeg_source: 'Media Source', vlc_source: 'VLC Video Source', slideshow: 'Image Slide Show', slideshow_v2: 'Image Slide Show',
  browser_source: 'Browser', ndi_source: 'NDI™ Source', pulse_input_capture: 'Audio Input Capture (PulseAudio)',
  alsa_input_capture: 'Audio Input Capture (ALSA)', jack_output_capture: 'JACK Input Client',
  v4l2_input: 'Video Capture Device (V4L2)', 'decklink-input': 'Blackmagic Device',
  // the CTD plugin's sources, by the names its own Properties and OBS's menus give them (data/locale/en-US.ini)
  ctd_live_source: 'CTD Live Source', ctd_live_audio_source: 'CTD Live Audio', ctd_relay_feed_source: 'CTD Relay Feed',
  // Relay Max: one of the app's own overlays, drawn by the engine itself (core/relay-overlays.js, OVERLAY_KIND)
  ctd_overlay_source: 'Overlay',
  pulse_output_capture: 'Audio Output Capture (PulseAudio)', xshm_input: 'Screen Capture (XSHM)',
  xshm_input_v2: 'Screen Capture (XSHM)', 'pipewire-screen-capture-source': 'Screen Capture (PipeWire)',
};
// Capture devices (a camera on /dev/video*, a sound card, JACK, a Blackmagic card): they only work when a device is
// passed into the server's container. Where each goes in the Add menu:
//   supervised (Relay Max): cameras come through Relay, not through /dev → all of them under "More ▸"
//   standalone: on the main list, as before, unless the engine says it has no such device. Only ALSA and PulseAudio
//     can be asked safely (their device list, by kind). V4L2 can't: asking its list by kind ended OBS on engines
//     before the plugin's check, so it is never asked and stays on the main list. JACK has no list to ask and was
//     greyed out before: it is under "More ▸", where it can now be added.
// value: the property that lists the kind's devices (asked in standalone), or null (never asked)
const DEVICE_KINDS = { v4l2_input: null, 'decklink-input': null, jack_output_capture: null,
  alsa_input_capture: 'device_id', pulse_input_capture: 'device_id' };
const ALWAYS_MORE = ['jack_output_capture'];
const NO_DEVICE = ['', 'default', '__custom__']; // list entries that aren't a device
const baseKind = (kind) => kind.replace(/_v\d+$/, '');
const isDeviceKind = (kind) => Object.prototype.hasOwnProperty.call(DEVICE_KINDS, baseKind(kind));
export function kindName(kind) {
  if (!kind) return 'Source';
  if (kind === RELAY_FEED_KIND && isSupervised()) return 'Camera'; // Relay Max calls its feeds cameras
  return KIND_NAMES[kind] || kind.replace(/_v\d+$/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
const BLEND_MODES = [
  ['OBS_BLEND_NORMAL', 'Normal'], ['OBS_BLEND_ADDITIVE', 'Additive'], ['OBS_BLEND_SUBTRACT', 'Subtract'],
  ['OBS_BLEND_SCREEN', 'Screen'], ['OBS_BLEND_MULTIPLY', 'Multiply'], ['OBS_BLEND_LIGHTEN', 'Lighten'], ['OBS_BLEND_DARKEN', 'Darken'],
];
const BLEND_METHODS = [['default', 'Default'], ['srgb_off', 'SRGB off']];
// OBS's colour tags (its "Set Color" menu; OBS shows unnamed swatches, here they get names for screen readers):
// preset 0 = none, 1 = custom (#rrggbb), 2–9 = the eight presets (drawn with W0's tokens here)
const COLOR_PRESETS = [[2, 'Red'], [3, 'Orange'], [4, 'Yellow'], [5, 'Green'], [6, 'Cyan'], [7, 'Blue'], [8, 'Purple'], [9, 'Grey']];
// W5's Get/SetSourceDeinterlace (async video sources only)
const DEINTERLACE_MODES = [['disable', 'Disable'], ['discard', 'Discard'], ['retro', 'Retro'], ['blend', 'Blend'], ['blend_2x', 'Blend 2x'],
  ['linear', 'Linear'], ['linear_2x', 'Linear 2x'], ['yadif', 'Yadif'], ['yadif_2x', 'Yadif 2x']];
const FIELD_ORDERS = [['top', 'Top field first'], ['bottom', 'Bottom field first']];
const SCALE_FILTERS = [['disable', 'Disable'], ['point', 'Point'], ['bicubic', 'Bicubic'], ['bilinear', 'Bilinear'], ['lanczos', 'Lanczos'], ['area', 'Area']];
const isScene = (i) => i.sourceType === 'OBS_SOURCE_TYPE_SCENE' && !i.isGroup;
const isInput = (i) => !i.isGroup && !isScene(i);
const CLIP = 'w1.sourceClipboard';
const FILTER_CLIP = 'w1.filtersClipboard';

export const panel = {
  id: 'sources',
  title: 'Sources',
  icon: 'sources',
  area: 'dock',
  order: 20,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const sourcesScene = () => (store.get('studio') && store.get('preview') ? store.get('preview') : store.get('program'));
    const sceneLabel = h('span', { id: 'sources-scene', class: 'dock-sub' });
    el.closest('.dock')?.querySelector('.dock-head')?.append(sceneLabel);
    let sceneName = '';
    let caps = {};
    let kinds = null;
    const expanded = new Set(); // group names
    let selection = []; // keys of the selected rows
    const mods = { props: null, filters: null, transform: null };
    // a row's key; W0's list also reads it out as the menu's name ("Camera 1 #2 actions"), so it stays readable
    const keyOf = (sceneName, id) => `${sceneName} #${id}`;
    const key = (i) => keyOf(i.parent, i.sceneItemId);
    const options = new Map(); // key -> W5's scene item options (scaleFilter, blendingMethod, …)
    const opt = (i) => options.get(key(i)) || {};
    const setOption = (i, change, what) => ui.attempt(async () => {
      await vendorCall(obs, 'SetSceneItemOptions', { sceneName: i.parent, sceneItemId: i.sceneItemId, ...change });
      options.set(key(i), { ...opt(i), ...change });
      paint();
    }, what);

    // colour tag: preset 2–9, or a custom colour (OBS's "Custom color…")
    const tagOf = (i) => opt(i).colorTag || { preset: 0 };
    async function customColor(i) {
      const cur = tagOf(i);
      const input = h('input', { type: 'color', class: 'w1-color', 'aria-label': t('Colour') });
      // start from the tag's colour, else the brand cyan (read from the token, so no colour is written down here)
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      input.value = cur.preset === 1 && /^#[0-9a-f]{6}$/i.test(cur.color || '') ? cur.color : (/^#[0-9a-f]{6}$/i.test(accent) ? accent : input.value);
      let go = false;
      const m = ui.modal({
        title: t('Custom Color for “{name}”', { name: i.sourceName }),
        body: h('div', { class: 'w1-form' }, ui.field({ label: t('Colour'), control: input })),
        actions: [ui.button({ label: t('Cancel'), onclick: () => m.close(false) }),
          ui.button({ label: t('Set colour'), variant: 'primary', attrs: { 'data-save': '' }, onclick: () => { go = true; m.close(true); } })],
        size: 'sm',
        onclose: () => go && setOption(i, { colorTag: { preset: 1, color: input.value.toLowerCase() } }, t('Colour')),
      });
    }
    const colorItems = (i) => [
      { label: t('None'), checked: !tagOf(i).preset, onselect: () => setOption(i, { colorTag: { preset: 0 } }, t('Colour')) },
      ...COLOR_PRESETS.map(([p, l]) => ({ label: t(l), checked: tagOf(i).preset === p, onselect: () => setOption(i, { colorTag: { preset: p } }, t('Colour')) })),
      '-',
      { label: t('Custom Color…'), checked: tagOf(i).preset === 1, onselect: () => customColor(i) },
    ];

    // show / hide transitions (OBS's "Show Transition" / "Hide Transition"): a transition kind and a duration
    let transitionKinds = null;
    async function itemTransition(i, which) {
      const field = which === 'show' ? 'showTransition' : 'hideTransition';
      if (!transitionKinds) {
        const r = await ui.attempt(() => obs.call('GetTransitionKindList'), t('Transitions'));
        if (!r) return;
        // stingers do nothing without their settings (a video file), which this dialog doesn't set: left out
        transitionKinds = (r.transitionKinds || []).filter((k) => !/stinger/.test(k));
      }
      const cur = opt(i)[field] || null;
      const label = (k) => k.replace(/_transition$/, '').replace(/^obs_/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const sel = ui.select({ label: t('Transition'), value: (cur && cur.kind) || '', options: [
        { value: '', label: t('None') }, ...transitionKinds.map((k) => ({ value: k, label: label(k) })),
      ] });
      sel.name = 'kind';
      const dur = h('input', { class: 'input input-number', type: 'number', name: 'duration', min: '0', max: '20000', step: '50',
        value: String((cur && cur.duration) ?? 300), inputmode: 'numeric' });
      const sync = () => (dur.disabled = !sel.value);
      sel.addEventListener('change', sync);
      sync();
      let go = false;
      const m = ui.modal({
        title: which === 'show' ? t('Show transition: {name}', { name: i.sourceName }) : t('Hide transition: {name}', { name: i.sourceName }),
        body: h('div', { class: 'w1-form' },
          h('p', { class: 'w1-hint' }, which === 'show' ? t('Plays when this source is shown.') : t('Plays when this source is hidden.')),
          ui.field({ label: t('Transition'), control: sel }),
          ui.field({ label: t('Duration (ms)'), control: dur })),
        actions: [ui.button({ label: t('Cancel'), onclick: () => m.close(false) }),
          ui.button({ label: t('Save'), variant: 'primary', attrs: { 'data-save': '' }, onclick: () => { go = true; m.close(true); } })],
        size: 'sm',
        onclose: () => {
          if (!go) return;
          const d = Math.max(0, Math.min(20000, Number(dur.value) || 0));
          // the plugin ignores null ("not given"): { kind: '' } is how a transition is removed (Lucia's review of #117)
          setOption(i, { [field]: sel.value ? { kind: sel.value, duration: d } : { kind: '' } }, which === 'show' ? t('Show transition') : t('Hide transition'));
        },
      });
    }

    // deinterlacing belongs to the source (async video only): ask first, then offer the modes
    async function deinterlaceMenu(i, anchor, parent) {
      let cur;
      try {
        cur = await vendorCall(obs, 'GetSourceDeinterlace', { sourceName: i.sourceName });
      } catch {
        ui.toast(t('Deinterlacing is for video capture and media sources only.'), 'info');
        return;
      }
      const set = (change) => ui.attempt(() => vendorCall(obs, 'SetSourceDeinterlace', { sourceName: i.sourceName, ...change }), t('Deinterlacing'));
      const r = anchor.getBoundingClientRect();
      ui.openMenu([
        { label: `‹ ${parent.label}`, onselect: () => ui.openMenu(parent.items().filter(Boolean), { x: r.left + 48, y: r.top + 8, back: anchor, label: parent.label }) },
        '-',
        ...DEINTERLACE_MODES.map(([v, l]) => ({ label: t(l), checked: (cur.mode || 'disable') === v, onselect: () => set({ mode: v }) })),
        '-',
        ...FIELD_ORDERS.map(([v, l]) => ({ label: t(l), checked: (cur.fieldOrder || 'top') === v, disabled: (cur.mode || 'disable') === 'disable', onselect: () => set({ fieldOrder: v }) })),
      ], { x: Math.min(r.left + 48, window.innerWidth - 8), y: Math.max(8, Math.min(r.top + 8, window.innerHeight - 8)), back: anchor, label: t('Deinterlacing') });
    }

    // ------------------------------------------------------------ actions

    const setEnabled = (i, on) => ui.attempt(() => obs.call('SetSceneItemEnabled',
      { sceneName: i.parent, sceneItemId: i.sceneItemId, sceneItemEnabled: on }), t('Visibility'));
    const setLocked = (i, on) => ui.attempt(() => obs.call('SetSceneItemLocked',
      { sceneName: i.parent, sceneItemId: i.sceneItemId, sceneItemLocked: on }), t('Lock'));
    const siblings = (i) => list.items.filter((x) => x.parent === i.parent);
    // shown top-first; OBS's sceneItemIndex counts from the bottom
    const moveTo = (i, shownIndex) => {
      const sib = siblings(i);
      const n = sib.length;
      const index = Math.max(0, Math.min(n - 1, n - 1 - shownIndex));
      return ui.attempt(() => obs.call('SetSceneItemIndex', { sceneName: i.parent, sceneItemId: i.sceneItemId, sceneItemIndex: index }),
        t('Order')).then(load);
    };

    async function allSourceNames() {
      const [i, s, g] = await Promise.all([
        obs.call('GetInputList').catch(() => ({ inputs: [] })),
        obs.call('GetSceneList').catch(() => ({ scenes: [] })),
        obs.call('GetGroupList').catch(() => ({ groups: [] })),
      ]);
      return [...(i.inputs || []).map((x) => x.inputName), ...(s.scenes || []).map((x) => x.sceneName), ...(g.groups || [])];
    }
    const takenMsg = (names, except) => (v) => (v !== except && names.includes(v) ? t('Another source already has that name.') : '');

    async function renameItem(i) {
      const names = await allSourceNames();
      const next = await promptName(ui, t, { title: t('Rename source'), label: t('Name'), value: i.sourceName, action: t('Rename'),
        validate: takenMsg(names, i.sourceName) });
      if (!next || next === i.sourceName) return;
      await ui.attempt(() => (i.sourceType === 'OBS_SOURCE_TYPE_SCENE'
        ? obs.call('SetSceneName', { sceneName: i.sourceName, newSceneName: next })
        : obs.call('SetInputName', { inputName: i.sourceName, newInputName: next })), t('Rename'));
      if (i.isGroup && expanded.delete(i.sourceName)) expanded.add(next);
      load();
    }

    async function removeItem(i) {
      const onAir = sceneName === store.get('program') && i.sceneItemEnabled;
      const where = i.parent === sceneName ? `“${sceneName}”` : t('the group “{g}”', { g: i.parent });
      const yes = await ui.confirm({
        title: t('Remove source?'),
        text: `${t('Remove “{name}” from {where}?', { name: i.sourceName, where })} ${onAir ? t('This scene is on Program: it leaves the show at once.') : ''} ${t('The source stays in other scenes that use it.')}`,
        confirmLabel: t('Remove'),
        danger: true,
      });
      if (!yes) return;
      await ui.attempt(() => obs.call('RemoveSceneItem', { sceneName: i.parent, sceneItemId: i.sceneItemId }), t('Remove'));
      selection = selection.filter((k) => k !== key(i));
      publishSelection();
      load();
    }

    const getTransform = (scene, id) => obs.call('GetSceneItemTransform', { sceneName: scene, sceneItemId: id })
      .then((r) => r.sceneItemTransform || {});
    const WRITABLE = ['positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType', 'boundsAlignment',
      'boundsWidth', 'boundsHeight', 'cropLeft', 'cropRight', 'cropTop', 'cropBottom', 'cropToBounds'];
    const writable = (tr) => Object.fromEntries(WRITABLE.filter((k) => tr[k] !== undefined && tr[k] !== null).map((k) => [k, tr[k]]));
    const setTransform = (scene, id, tr) => obs.call('SetSceneItemTransform', { sceneName: scene, sceneItemId: id, sceneItemTransform: writable(tr) });

    // OBS's Copy Filters / Paste Filters: W2's when it's there (one clipboard with the Filters window)
    async function copyFilters(i) {
      if (mods.filters && mods.filters.copyFilters) {
        const n = await ui.attempt(() => mods.filters.copyFilters(ctx, { sourceName: i.sourceName }), t('Copy Filters'));
        if (n !== undefined) ui.toast(t('{n} filter(s) of “{name}” copied', { n, name: i.sourceName }), 'ok');
        return;
      }
      store.set(FILTER_CLIP, i.sourceName);
      ui.toast(t('Filters of “{name}” copied', { name: i.sourceName }), 'ok');
    }
    const hasFilterClip = () => (mods.filters && mods.filters.hasCopiedFilters ? mods.filters.hasCopiedFilters(ctx) : !!store.get(FILTER_CLIP));
    async function copyFiltersBetween(from, to) {
      const r = await obs.call('GetSourceFilterList', { sourceName: from });
      const have = await obs.call('GetSourceFilterList', { sourceName: to }).then((x) => (x.filters || []).map((f) => f.filterName), () => []);
      let n = 0;
      for (const f of [...(r.filters || [])].sort((a, b) => a.filterIndex - b.filterIndex)) {
        const filterName = uniqueName(f.filterName, have);
        have.push(filterName);
        await obs.call('CreateSourceFilter', { sourceName: to, filterName, filterKind: f.filterKind, filterSettings: f.filterSettings || {} });
        if (f.filterEnabled === false) await obs.call('SetSourceFilterEnabled', { sourceName: to, filterName, filterEnabled: false });
        n++;
      }
      return n;
    }
    async function pasteFilters(i) {
      if (mods.filters && mods.filters.pasteFilters) {
        await ui.attempt(() => mods.filters.pasteFilters(ctx, { sourceName: i.sourceName, sourceType: isInput(i) ? 'input' : 'scene' }), t('Paste Filters'));
        return;
      }
      const n = await ui.attempt(() => copyFiltersBetween(store.get(FILTER_CLIP), i.sourceName), t('Paste Filters'));
      if (n !== undefined) ui.toast(t('{n} filter(s) pasted on “{name}”', { n, name: i.sourceName }), 'ok');
    }

    // a new, independent copy of an input: settings, filters, transform (OBS's Paste (Duplicate))
    async function duplicateInput(src, targetScene, transform) {
      const names = await allSourceNames();
      const settings = await obs.call('GetInputSettings', { inputName: src.sourceName });
      const inputName = uniqueName(src.sourceName, names);
      const r = await obs.call('CreateInput', { sceneName: targetScene, inputName, inputKind: settings.inputKind || src.inputKind,
        inputSettings: settings.inputSettings || {}, sceneItemEnabled: src.sceneItemEnabled !== false });
      if (transform) await setTransform(targetScene, r.sceneItemId, transform);
      await copyFiltersBetween(src.sourceName, inputName).catch(() => 0);
      return r;
    }
    async function duplicateItem(i) {
      await ui.attempt(async () => {
        const tr = await getTransform(i.parent, i.sceneItemId);
        if (isScene(i)) {
          const r = await obs.call('DuplicateSceneItem', { sceneName: i.parent, sceneItemId: i.sceneItemId });
          await setTransform(i.parent, r.sceneItemId, tr);
        } else await duplicateInput(i, i.parent, tr);
      }, t('Duplicate'));
      load();
    }
    async function referenceItem(i) {
      await ui.attempt(() => obs.call('DuplicateSceneItem', { sceneName: i.parent, sceneItemId: i.sceneItemId }), t('Add reference'));
      load();
    }
    async function copyItem(i) {
      const tr = await ui.attempt(() => getTransform(i.parent, i.sceneItemId), t('Copy'));
      if (!tr) return;
      store.set(CLIP, { sourceName: i.sourceName, sourceType: i.sourceType, inputKind: i.inputKind, isGroup: !!i.isGroup,
        sceneItemEnabled: i.sceneItemEnabled, transform: writable(tr) });
      ui.toast(t('Copied “{name}”', { name: i.sourceName }), 'ok');
    }
    // into the scene being edited, keeping the copied transform
    async function paste(how) {
      const clip = store.get(CLIP);
      if (!clip || !sceneName) return;
      if (clip.isGroup) return ui.toast(t("obs-websocket can't add a group to a second scene."), 'error');
      if (clip.sourceType === 'OBS_SOURCE_TYPE_SCENE' && clip.sourceName === sceneName) return ui.toast(t("A scene can't be pasted into itself."), 'error');
      await ui.attempt(async () => {
        if (how === 'duplicate' && clip.sourceType !== 'OBS_SOURCE_TYPE_SCENE') await duplicateInput(clip, sceneName, clip.transform);
        else {
          const r = await obs.call('CreateSceneItem', { sceneName, sourceName: clip.sourceName, sceneItemEnabled: clip.sceneItemEnabled !== false });
          await setTransform(sceneName, r.sceneItemId, clip.transform);
        }
      }, how === 'duplicate' ? t('Paste (Duplicate)') : t('Paste (Reference)'));
      load();
    }

    async function groupSelected() {
      const picked = list.items.filter((x) => selection.includes(key(x)) && x.parent === sceneName && !x.isGroup);
      if (!picked.length) return ui.toast(t('Select sources of this scene first (Ctrl or Shift + click).'), 'error');
      const names = await allSourceNames();
      const groupName = await promptName(ui, t, { title: t('Group selected sources'), label: t('Group name'), value: uniqueName(t('Group'), names),
        action: t('Group'), validate: takenMsg(names) });
      if (!groupName) return;
      // W5's CreateGroup: ids as objects (obs-websocket drops plain numbers inside arrays on the way to a vendor)
      const ok = await ui.attempt(() => vendorCall(obs, 'CreateGroup', { sceneName, groupName, sceneItemIds: picked.map((x) => ({ sceneItemId: x.sceneItemId })) }), t('Group'));
      if (ok) expanded.add(groupName);
      load();
    }
    async function addGroup() {
      const names = await allSourceNames();
      const groupName = await promptName(ui, t, { title: t('Add group'), label: t('Group name'), value: uniqueName(t('Group'), names),
        action: t('Add'), validate: takenMsg(names) });
      if (groupName) await ui.attempt(() => vendorCall(obs, 'CreateGroup', { sceneName, groupName, sceneItemIds: [] }), t('Add group'));
      load();
    }
    async function ungroup(i) {
      await ui.attempt(() => vendorCall(obs, 'UngroupSceneItem', { sceneName: i.parent, sceneItemId: i.sceneItemId }), t('Ungroup'));
      expanded.delete(i.sourceName);
      load();
    }

    const propsFn = () => ui.openSourceProperties || (mods.props && mods.props.openSourceProperties) || null;
    const openProperties = (i) => propsFn() && propsFn()(ctx, i.sourceName);
    const openTransform = (i) => mods.transform && mods.transform.openTransform && mods.transform.openTransform(ctx, i.parent, i.sceneItemId);

    // ------------------------------------------------------------ adding sources

    async function loadKinds() {
      if (kinds) return kinds;
      const r = await ui.attempt(() => obs.call('GetInputKindList', { unversioned: false }), t('Source types'));
      const byName = new Map();
      for (const k of (r && r.inputKinds) || []) byName.set(kindName(k), k); // the newest version of a kind wins
      kinds = [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, kind]) => (
        { label, kind, device: isDeviceKind(kind), server: isDeviceKind(kind) || !NOT_ON_SERVER.test(kind), overlay: baseKind(kind) === OVERLAY_KIND }));
      return kinds;
    }
    // standalone: which askable device kinds have no device (DEVICE_KINDS). Asked when the engine connects and again
    // each time the Add menu opens (a device may have been plugged in); a failed or missing answer changes nothing.
    const noDevice = new Set();
    function askDevices() {
      if (store.get('supervised') || !kinds) return Promise.resolve();
      const askable = kinds.filter((k) => k.device && DEVICE_KINDS[baseKind(k.kind)]);
      return Promise.all(askable.map(async (k) => {
        const prop = DEVICE_KINDS[baseKind(k.kind)];
        const r = await obs.vendor('GetPropertiesSchema', { target: 'input', kind: k.kind }).catch(() => null);
        const list = r && r.ok !== false && Array.isArray(r.properties) ? r.properties.find((p) => p && p.name === prop && p.type === 'list') : null;
        if (!list) return; // can't tell: it stays where it was
        const has = (list.items || []).some((it) => it && it.enabled !== false && !NO_DEVICE.includes(String(it.value ?? '')));
        if (has) noDevice.delete(k.kind);
        else noDevice.add(k.kind);
      })).then(() => undefined, () => undefined);
    }
    // under "More ▸" (true) or on the main list
    const inMore = (k) => k.device && (!!store.get('supervised') || ALWAYS_MORE.includes(baseKind(k.kind)) || noDevice.has(k.kind));
    // after Relay added one of its overlays: show it (the list reloads on OBS's event too) and select it
    const overlayAdded = async (r) => {
      await load();
      const row = r.source && list.items.find((x) => x.sourceName === r.source && x.parent === sceneName);
      if (row) select(row);
    };
    // anchor and parent: where a submenu opens, and the menu it goes back to (the row menu's "Add ▸")
    const addItems = (ks, anchor, parent = null) => [
      // Relay Max: the overlays made in this app come first; one click adds one (panels/overlay-sources.js)
      overlayMenuItem(ctx, { anchor, parent, scene: () => sceneName, added: overlayAdded }),
      // The engine's own Overlay kind is that same entry: an overlay is added by name and Relay makes the source,
      // so the kind is never listed a second time (and never under Browser). Only where Relay offers no overlays
      // here does the kind stand in that place by itself; its Properties list the overlays then.
      ...(overlaysShown() ? [] : ks.filter((k) => k.overlay).map(kindItem)),
      overlaysShown() || ks.some((k) => k.overlay) ? '-' : null,
      ...ks.filter((k) => k.server && !k.overlay && !inMore(k)).map(kindItem),
      '-',
      { label: t('Scene'), icon: 'scenes', onselect: () => addSource({ scene: true, label: t('Scene') }) },
      caps.groups ? { label: t('Group'), onselect: addGroup } : { label: `${t('Group')} (${t(NEEDS_PLUGIN)})`, disabled: true },
      ...moreItems(ks, anchor, parent),
    ];
    const kindItem = (k) => ({ label: k.label, onselect: () => addSource({ kind: k.kind, label: k.label }) });
    // "More ▸": the capture devices that aren't on the main list, then (standalone) what a server can't have at all,
    // greyed out as before. Relay Max leaves those out: there is nothing a person could do about them.
    function moreItems(ks, anchor, parent) {
      const devices = ks.filter((k) => k.server && inMore(k));
      const never = store.get('supervised') ? [] : ks.filter((k) => !k.server);
      if (!devices.length && !never.length) return [];
      const items = [
        ...(devices.length ? [{ label: t('Capture devices: only with a device passed to the server'), disabled: true }] : []),
        ...devices.map(kindItem),
        ...(devices.length && never.length ? ['-'] : []),
        ...never.map((k) => ({ label: `${k.label} (${t('not on a server')})`, disabled: true })),
      ];
      return ['-', anchor ? subMenu(ui, t('More'), items, anchor, {}, parent) : null];
    }
    async function openAddMenu(anchor) {
      const ks = await loadKinds();
      // a fresh look at the devices, but never a long wait for it: after 1.2 s the last answer is used
      await Promise.race([askDevices(), new Promise((ok) => setTimeout(ok, 1200))]);
      const r = anchor.getBoundingClientRect();
      const parent = { label: t('Add source'), items: () => addItems(ks, anchor, parent) };
      ui.openMenu(parent.items(), { x: r.left, y: r.top, back: anchor, label: parent.label });
    }

    // OBS's "Create new / Add existing" window for a source type
    async function addSource({ kind, scene, label }) {
      const target = sceneName;
      const [names, existing] = await Promise.all([
        allSourceNames(),
        scene
          ? obs.call('GetSceneList').then((r) => (r.scenes || []).map((x) => x.sceneName).filter((n) => n !== target), () => [])
          : obs.call('GetInputList', { inputKind: kind }).then((r) => (r.inputs || []).filter((x) => x.inputKind === kind).map((x) => x.inputName), () => []),
      ]);
      const group = ui.nextId('add');
      const radio = (value, checked, disabled) => h('input', { type: 'radio', name: group, value, checked, disabled });
      const newRadio = radio('new', !scene, false);
      const oldRadio = radio('existing', !!scene, !existing.length);
      const nameInput = ui.textInput({ label: t('New source name'), value: uniqueName(label, names), autocomplete: 'off' });
      const pickList = ui.select({ label: t('Existing source'), options: existing, value: existing[0] });
      pickList.size = Math.min(6, Math.max(2, existing.length));
      const visible = h('input', { type: 'checkbox', checked: true });
      const err = h('p', { class: 'field-error', role: 'alert' });
      const sync = () => {
        nameInput.disabled = !newRadio.checked;
        pickList.disabled = !oldRadio.checked;
      };
      newRadio.addEventListener('change', sync);
      oldRadio.addEventListener('change', sync);
      sync();
      let go = false;
      const submit = () => {
        if (newRadio.checked && !scene) {
          const n = nameInput.value.trim();
          const problem = !n ? t('Type a name.') : names.includes(n) ? t('Another source already has that name.') : '';
          err.textContent = problem;
          if (problem) return;
        }
        go = true;
        m.close(true);
      };
      nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), submit()));
      const m = ui.modal({
        title: t('Add {kind}', { kind: label }),
        body: h('div', { class: 'w1-form w1-add-source' },
          scene ? null : h('label', { class: 'w1-choice' }, newRadio, h('span', {}, t('Create new'))),
          scene ? null : h('div', { class: 'w1-indent' }, nameInput),
          h('label', { class: 'w1-choice' }, oldRadio, h('span', {}, existing.length ? t('Add existing')
            : scene ? t('No other scenes to add') : t('Add existing (no {kind} sources yet)', { kind: label }))),
          existing.length ? h('div', { class: 'w1-indent' }, pickList) : null,
          h('label', { class: 'w1-choice' }, visible, h('span', {}, t('Make source visible'))),
          err),
        actions: [
          ui.button({ label: t('Cancel'), onclick: () => m.close(false) }),
          ui.button({ label: t('Add'), variant: 'primary', attrs: { 'data-add': '' }, onclick: submit }),
        ],
        onclose: async () => {
          if (!go) return;
          const enabled = visible.checked;
          let created;
          if (oldRadio.checked && pickList.value) {
            created = await ui.attempt(() => obs.call('CreateSceneItem', { sceneName: target, sourceName: pickList.value, sceneItemEnabled: enabled }), t('Add source'));
          } else if (!scene) {
            const inputName = nameInput.value.trim();
            created = await ui.attempt(() => obs.call('CreateInput', { sceneName: target, inputName, inputKind: kind, inputSettings: {}, sceneItemEnabled: enabled }), t('Add source'));
            if (created && propsFn()) propsFn()(ctx, inputName); // as OBS does
          }
          await load();
          if (created) select({ parent: target, sceneItemId: created.sceneItemId });
        },
      });
    }

    // ------------------------------------------------------------ selection (shared with the Preview editor, W9)

    function publishSelection() {
      const sel = list.items.filter((x) => selection.includes(key(x)));
      const first = sel[0];
      store.set('selectedSceneItem', first
        ? { sceneName: first.parent, sceneItemIds: sel.filter((x) => x.parent === first.parent).map((x) => x.sceneItemId), sceneItemId: first.sceneItemId }
        : null);
    }
    function select(i, additive = false) {
      const k = key(i);
      if (additive) selection = selection.includes(k) ? selection.filter((x) => x !== k) : [...selection, k];
      else selection = [k];
      publishSelection();
      paint();
    }
    // the Preview editor selects too: follow it
    store.on('selectedSceneItem', (v) => {
      if (!v) {
        if (selection.length) {
          selection = [];
          paint();
        }
        return;
      }
      const ids = v.sceneItemIds || (v.sceneItemId !== undefined ? [v.sceneItemId] : []);
      const next = ids.map((id) => keyOf(v.sceneName, id));
      if (next.join('|') !== selection.join('|')) {
        selection = next;
        paint();
      }
    }, { now: false });
    const current = () => list.items.find((x) => key(x) === selection[0]) || null;

    // ------------------------------------------------------------ the menu (OBS's order)

    const rowOf = (i) => [...list.el.children].find((li) => li.dataset.key === key(i)) || list.el;
    function itemMenu(i) {
      if (!selection.includes(key(i))) select(i);
      const sib = siblings(i);
      const at = sib.indexOf(i);
      const last = sib.length - 1;
      const row = rowOf(i);
      const clip = store.get(CLIP);
      const multi = selection.length > 1;
      const parent = { label: t('Source actions'), items: () => itemMenu(i) };
      // W2's filterMenuItems (Filters, Copy Filters, Paste Filters) once filters.js has landed; W1's copy until then
      const filterItems = mods.filters && mods.filters.filterMenuItems
        ? mods.filters.filterMenuItems(ctx, { sourceName: i.sourceName, sourceType: isInput(i) ? 'input' : 'scene' })
        : [
          { label: t('Copy Filters'), onselect: () => copyFilters(i) },
          { label: t('Paste Filters'), disabled: !hasFilterClip(), onselect: () => pasteFilters(i) },
        ];
      const order = [
        { label: t('Move Up'), icon: 'up', disabled: at <= 0, onselect: () => moveTo(i, at - 1) },
        { label: t('Move Down'), icon: 'down', disabled: at >= last, onselect: () => moveTo(i, at + 1) },
        { label: t('Move to Top'), disabled: at <= 0, onselect: () => moveTo(i, 0) },
        { label: t('Move to Bottom'), disabled: at >= last, onselect: () => moveTo(i, last) },
      ];
      const transform = mods.transform && mods.transform.transformMenuItems
        ? mods.transform.transformMenuItems(ctx, i.parent, [i.sceneItemId]).map((x) => ({ label: x.label, disabled: x.disabled || (i.sceneItemLocked && x.id !== 'copy' && x.id !== 'edit'), onselect: x.run }))
        : null;
      return [
        kinds ? subMenu(ui, t('Add'), addItems(kinds, row, parent), row, { icon: 'plus' }, parent) : { label: t('Add'), icon: 'plus', onselect: () => openAddMenu(row) },
        '-',
        { label: t('Copy'), onselect: () => copyItem(i) },
        { label: t('Paste (Reference)'), disabled: !clip, onselect: () => paste('reference') },
        { label: t('Paste (Duplicate)'), disabled: !clip || clip.sourceType === 'OBS_SOURCE_TYPE_SCENE', onselect: () => paste('duplicate') },
        { label: t('Duplicate'), disabled: !!i.isGroup, onselect: () => duplicateItem(i) },
        { label: t('Add reference'), disabled: !!i.isGroup, onselect: () => referenceItem(i) },
        '-',
        ...filterItems.filter((x) => x.label !== t('Filters')),
        '-',
        { label: t('Rename…'), onselect: () => renameItem(i) },
        { label: t('Remove…'), icon: 'trash', danger: true, onselect: () => removeItem(i) },
        '-',
        subMenu(ui, t('Order'), order, row, {}, parent),
        transform ? subMenu(ui, t('Transform'), transform, row, {}, parent) : null,
        '-',
        { label: t('Visible'), checked: !!i.sceneItemEnabled, onselect: () => setEnabled(i, !i.sceneItemEnabled) },
        { label: t('Lock'), checked: !!i.sceneItemLocked, onselect: () => setLocked(i, !i.sceneItemLocked) },
        '-',
        !i.isGroup && i.parent === sceneName
          ? (caps.groups ? { label: multi ? t('Group selected items…') : t('Group…'), onselect: groupSelected } : { label: `${t('Group…')} (${t(NEEDS_PLUGIN)})`, disabled: true })
          : null,
        i.isGroup ? (caps.groups ? { label: t('Ungroup'), onselect: () => ungroup(i) } : { label: `${t('Ungroup')} (${t(NEEDS_PLUGIN)})`, disabled: true }) : null,
        caps.options
          ? subMenu(ui, t('Scale filtering'), SCALE_FILTERS.map(([v, l]) => ({ label: t(l), checked: (opt(i).scaleFilter || 'disable') === v,
            onselect: () => setOption(i, { scaleFilter: v }, t('Scale filtering')) })), row, {}, parent)
          : { label: `${t('Scale filtering')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        caps.options
          ? subMenu(ui, t('Blending method'), BLEND_METHODS.map(([v, l]) => ({ label: t(l), checked: (opt(i).blendingMethod || 'default') === v,
            onselect: () => setOption(i, { blendingMethod: v }, t('Blending method')) })), row, {}, parent)
          : { label: `${t('Blending method')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        caps.options
          ? subMenu(ui, t('Set Color'), colorItems(i), row, {}, parent)
          : { label: `${t('Set Color')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        caps.options
          ? { label: t('Show transition…'), onselect: () => itemTransition(i, 'show') }
          : { label: `${t('Show transition…')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        caps.options
          ? { label: t('Hide transition…'), onselect: () => itemTransition(i, 'hide') }
          : { label: `${t('Hide transition…')} (${t(NEEDS_PLUGIN)})`, disabled: true },
        isInput(i)
          ? (caps.deinterlace
            ? { label: `${t('Deinterlacing')} ▸`, onselect: () => deinterlaceMenu(i, row, parent) }
            : { label: `${t('Deinterlacing')} (${t(NEEDS_PLUGIN)})`, disabled: true })
          : null,
        subMenu(ui, t('Blending mode'), BLEND_MODES.map(([v, l]) => ({ label: t(l), checked: (i.sceneItemBlendMode || 'OBS_BLEND_NORMAL') === v,
          onselect: () => ui.attempt(() => obs.call('SetSceneItemBlendMode', { sceneName: i.parent, sceneItemId: i.sceneItemId, sceneItemBlendMode: v })
            .then(() => (i.sceneItemBlendMode = v)), t('Blending mode')) })), row, {}, parent),
        '-',
        ...filterItems.filter((x) => x.label === t('Filters')),
        isInput(i) && propsFn() ? { label: t('Properties…'), icon: 'settings', onselect: () => openProperties(i) } : null,
      ];
    }

    // ------------------------------------------------------------ the list

    // CTD Relay Feed sources that have no feed yet (Relay Max's first "Camera 1" while it waits): their row offers
    // "Choose camera". Filled in by load().
    const needsCamera = new Set(); // source names
    // Overlay sources (the engine's own kind): the overlay each one shows and what it is doing. Filled in by load().
    const overlayRows = new Map(); // source name → { name, state, text }
    let labels = new Map(); // source name → what its row says (core/words.js, sourceLabels). Filled in by paint().
    const words = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '');
    const kindLabel = (i) => {
      const shows = i.inputKind === OVERLAY_KIND ? overlayRows.get(i.sourceName) : null;
      // the overlay's name only where the source's own name doesn't say it already
      return shows && shows.name && !i.sourceName.includes(shows.name) ? `${t(kindName(i.inputKind))} · ${shows.name}` : t(kindName(i.inputKind));
    };
    // only what a person has to see to: a deleted overlay, one with a problem, a source with no overlay chosen
    const OVERLAY_PILLS = { removed: 'Deleted', problem: 'Problem', 'not-chosen': 'No overlay chosen' };
    const overlayPill = (i) => {
      const shows = i.inputKind === OVERLAY_KIND ? overlayRows.get(i.sourceName) : null;
      const label = shows && Object.prototype.hasOwnProperty.call(OVERLAY_PILLS, shows.state) ? OVERLAY_PILLS[shows.state] : '';
      return label ? ui.statusPill('warn', t(label), { title: shows.text || undefined, 'data-overlay-state': shows.state }) : null;
    };
    async function pickCamera(i, anchor) {
      const offered = await chooseCamera(ctx, i.sourceName, anchor, { onChosen: async () => {
        // an engine whose plugin doesn't show the source by itself after a choice: it was hidden while it waited
        if (!i.sceneItemEnabled) await obs.call('SetSceneItemEnabled', { sceneName: i.parent, sceneItemId: i.sceneItemId, sceneItemEnabled: true }).catch(() => {});
        await load();
      } });
      if (!offered) openProperties(i); // an older plugin: its Properties have the list
    }

    // the colour tag as a bar at the row's edge: presets through tokens (class), a custom colour from OBS's value
    function tagBar(i) {
      const tag = tagOf(i);
      if (!tag.preset) return null;
      const bar = h('span', { class: ['tag-bar', tag.preset >= 2 && `tag-${tag.preset}`], 'aria-hidden': 'true' });
      if (tag.preset === 1 && /^#[0-9a-f]{6}$/i.test(tag.color || '')) bar.style.setProperty('--w1-tag', tag.color);
      return bar;
    }

    const list = ui.list({
      id: 'sources',
      label: t('Sources'),
      key,
      empty: ui.empty({ icon: 'sources', title: t('No sources yet. Add one with +') }),
      rowAttrs: (i) => ({
        'data-source': i.sourceName,
        'data-item': String(i.sceneItemId),
        title: i.sourceName,
        'aria-current': selection.includes(key(i)) ? 'true' : undefined, // selected (an <li> can't carry aria-selected)
        class: [i.sceneItemEnabled ? '' : 'hidden-item', selection.includes(key(i)) && 'selected', i.depth && 'in-group'].filter(Boolean).join(' '),
        onclick: (e) => {
          if (e.target.closest('button, input, select, a, .drag-handle')) return;
          select(i, e.ctrlKey || e.metaKey || e.shiftKey);
        },
        ondblclick: (e) => !e.target.closest('button') && isInput(i) && openProperties(i),
        onkeydown: (e) => rowKeys(e, i),
      }),
      render: (i) => [
        i.isGroup ? ui.iconButton({ icon: expanded.has(i.sourceName) ? 'chevron-down' : 'chevron-right', class: 'btn-sm expander',
          label: expanded.has(i.sourceName) ? t('Collapse {name}', { name: i.sourceName }) : t('Expand {name}', { name: i.sourceName }),
          attrs: { 'aria-expanded': String(expanded.has(i.sourceName)) },
          onclick: () => {
            if (expanded.has(i.sourceName)) expanded.delete(i.sourceName);
            else expanded.add(i.sourceName);
            load();
          } }) : null,
        // the "Hidden" pill sits under the name, next to the type, so a narrow dock never squeezes the name away
        tagBar(i),
        h('span', { class: 'name-wrap' }, h('span', { class: 'name' }, labels.get(i.sourceName) || i.sourceName),
          h('span', { class: 'sub' }, h('span', { class: 'kind' }, i.isGroup ? t('Group') : isScene(i) ? t('Scene') : kindLabel(i)),
            i.sceneItemEnabled ? null : ui.statusPill('idle', t('Hidden')), overlayPill(i)),
          // a relay feed source with no camera yet: the one thing to do with it, on its own line under the name
          needsCamera.has(i.sourceName) ? ui.button({ label: t('Choose camera'), variant: 'primary', size: 'sm', class: 'choose-camera',
            attrs: { 'data-choose-camera': i.sourceName, 'aria-label': t('Choose camera for {name}', { name: i.sourceName }), 'aria-haspopup': 'menu' },
            onclick: (e) => pickCamera(i, e.currentTarget) }) : null),
        h('span', { class: 'row-actions' },
          ui.iconButton({ icon: i.sceneItemEnabled ? 'eye' : 'eye-off', class: `eye ${i.sceneItemEnabled ? 'on' : ''}`,
            label: i.sceneItemEnabled ? t('Hide {name}', { name: i.sourceName }) : t('Show {name}', { name: i.sourceName }),
            pressed: i.sceneItemEnabled, onclick: () => setEnabled(i, !i.sceneItemEnabled) }),
          ui.iconButton({ icon: i.sceneItemLocked ? 'lock' : 'unlock', class: `lock ${i.sceneItemLocked ? 'on' : ''}`,
            label: i.sceneItemLocked ? t('Unlock {name}', { name: i.sourceName }) : t('Lock {name}', { name: i.sourceName }),
            pressed: !!i.sceneItemLocked, onclick: () => setLocked(i, !i.sceneItemLocked) }),
          ui.iconButton({ icon: 'more', class: 'row-more', label: t('Actions for {name}', { name: i.sourceName }), attrs: { 'aria-haspopup': 'menu' },
            onclick: (e) => {
              const r = e.currentTarget.getBoundingClientRect();
              ui.openMenu(itemMenu(i), { x: r.left, y: r.bottom, back: e.currentTarget, label: t('Source actions') });
            } })),
      ],
      onReorder: (i, from, to) => {
        // within one level only (the scene, or one group)
        const target = list.items[to];
        if (!target || target.parent !== i.parent) {
          ui.toast(t('Drag within the same scene or group; use Group/Ungroup to move between them.'), 'error');
          return paint();
        }
        return moveTo(i, siblings(i).indexOf(target));
      },
      menu: itemMenu,
    });

    function rowKeys(e, i) {
      if (e.target !== e.currentTarget) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter') {
        e.preventDefault();
        select(i);
        if (isInput(i)) openProperties(i);
      } else if (e.key === ' ') {
        e.preventDefault();
        select(i, mod);
      } else if (e.key === 'F2') {
        e.preventDefault();
        renameItem(i);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        removeItem(i);
      } else if (mod && e.key === 'c') copyItem(i);
      else if (mod && e.key === 'v') paste('reference');
      else if (i.isGroup && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey) {
        const open = e.key === 'ArrowRight';
        if (open !== expanded.has(i.sourceName)) {
          if (open) expanded.add(i.sourceName);
          else expanded.delete(i.sourceName);
          load();
        }
      }
    }

    // ------------------------------------------------------------ toolbar

    const tb = (icon, label, onclick, attrs = {}) => ui.iconButton({ icon, label, onclick, class: 'btn-sm', attrs });
    const addBtn = tb('plus', t('Add source'), (e) => openAddMenu(e.currentTarget), { 'aria-haspopup': 'menu', 'data-act': 'add' });
    const removeBtn = tb('minus', t('Remove source'), () => current() && removeItem(current()), { 'data-act': 'remove' });
    const propsBtn = tb('settings', t('Properties'), () => current() && openProperties(current()), { 'data-act': 'properties' });
    const upBtn = tb('up', t('Move source up'), () => current() && moveTo(current(), siblings(current()).indexOf(current()) - 1), { 'data-act': 'up' });
    const downBtn = tb('down', t('Move source down'), () => current() && moveTo(current(), siblings(current()).indexOf(current()) + 1), { 'data-act': 'down' });
    const moreBtn = tb('more', t('More source actions'), (e) => {
      if (!current()) return;
      const r = e.currentTarget.getBoundingClientRect();
      ui.openMenu(itemMenu(current()), { x: r.left, y: r.top - 8, back: e.currentTarget, label: t('Source actions') });
    }, { 'aria-haspopup': 'menu', 'data-act': 'more' });
    const toolbar = h('div', { class: 'dock-toolbar', role: 'toolbar', 'aria-label': t('Source actions') }, addBtn, removeBtn, propsBtn, upBtn, downBtn, moreBtn);
    el.append(list.el, toolbar);

    function paint() {
      labels = sourceLabels(list.items.map((i) => ({ name: i.sourceName, relayFeed: i.inputKind === RELAY_FEED_KIND })));
      list.update(list.items);
      const cur = current();
      const sib = cur ? siblings(cur) : [];
      const at = cur ? sib.indexOf(cur) : -1;
      addBtn.disabled = !sceneName;
      removeBtn.disabled = !cur;
      propsBtn.hidden = !propsFn();
      propsBtn.disabled = !cur || !isInput(cur);
      upBtn.disabled = !cur || at <= 0;
      downBtn.disabled = !cur || at < 0 || at >= sib.length - 1;
      moreBtn.disabled = !cur;
    }

    // ------------------------------------------------------------ loading

    const fetchItems = async (scene, group = false, depth = 0) => {
      const r = await obs.call(group ? 'GetGroupSceneItemList' : 'GetSceneItemList', { sceneName: scene });
      return [...(r.sceneItems || [])].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex).map((x) => ({ ...x, parent: scene, depth }));
    };
    let seq = 0;
    async function load() {
      const scene = sourcesScene() || '';
      if (scene !== sceneName) {
        selection = [];
        sceneName = scene;
        publishSelection();
      }
      sceneLabel.textContent = sceneName;
      if (!sceneName) {
        list.update([]);
        return paint();
      }
      const n = ++seq;
      const top = await ui.attempt(() => fetchItems(sceneName), t('Sources'));
      if (!top || n !== seq || scene !== sourcesScene()) return;
      const rows = [];
      for (const it of top) {
        rows.push(it);
        if (it.isGroup && expanded.has(it.sourceName)) rows.push(...await fetchItems(it.sourceName, true, 1).catch(() => []));
      }
      if (n !== seq) return;
      if (caps.optionsList) {
        for (const scene of new Set(rows.map((x) => x.parent))) {
          const r = await obs.vendor('GetSceneItemOptionsList', { sceneName: scene }).catch(() => null);
          for (const o of (r && r.items) || []) options.set(keyOf(scene, o.sceneItemId), o);
        }
      }
      if (n !== seq) return;
      // relay feed sources without a feed (an explicit empty "feed": a new source's default is a feed already)
      const waiting = new Set();
      for (const name of new Set(rows.filter((x) => x.inputKind === RELAY_FEED_KIND).map((x) => x.sourceName))) {
        const r = await obs.call('GetInputSettings', { inputName: name }).catch(() => null);
        const set = r && r.inputSettings;
        if (set && Object.prototype.hasOwnProperty.call(set, 'feed') && !set.feed) waiting.add(name);
      }
      if (n !== seq) return;
      // Overlay sources: the engine says which overlay and how it is doing; one that can't say (an engine without
      // the request) still has the overlay's name in its settings
      const shows = new Map();
      for (const name of new Set(rows.filter((x) => x.inputKind === OVERLAY_KIND).map((x) => x.sourceName))) {
        const said = await obs.vendor('GetOverlayState', { sourceName: name }).catch(() => null);
        if (said && said.ok !== false && typeof said.state === 'string') {
          shows.set(name, { name: words(said.name, 120), state: said.state, text: words(said.text, 300) });
        } else {
          const r = await obs.call('GetInputSettings', { inputName: name }).catch(() => null);
          shows.set(name, { name: words(r && r.inputSettings && r.inputSettings.overlay_name, 120), state: '', text: '' });
        }
      }
      if (n !== seq) return;
      needsCamera.clear();
      for (const name of waiting) needsCamera.add(name);
      overlayRows.clear();
      for (const [name, said] of shows) overlayRows.set(name, said);
      list.update(rows);
      const keys = new Set(rows.map(key));
      const kept = selection.filter((k) => keys.has(k));
      if (kept.length !== selection.length) {
        selection = kept;
        publishSelection();
      }
      paint();
    }
    for (const k of ['program', 'preview', 'studio']) store.on(k, load, { now: false });
    for (const e of ['SceneItemEnableStateChanged', 'SceneItemLockStateChanged', 'SceneItemCreated', 'SceneItemRemoved',
      'SceneItemListReindexed', 'InputNameChanged', 'SceneNameChanged']) obs.on(e, load);
    // a feed chosen elsewhere (the engine filling the waiting camera, the Feeds panel, another browser)
    obs.on('InputSettingsChanged', (d) => d && (needsCamera.has(d.inputName) || overlayRows.has(d.inputName)) && load());
    // an overlay was deleted, came back, got a problem (the engine's own Overlay sources)
    obs.on('ctd:OverlayStateChanged', (d) => d && overlayRows.has(d.sourceName) && load());
    obs.onConnect(() => {
      load();
      capabilities(obs).then((c) => {
        caps = c || {};
        load(); // options (scale filtering, blending method) come with the list once the plugin has them
      });
      loadKinds().then(askDevices);
    });
    // Relay Max: "#add-overlay=<id>" (Relay's Overlays page links here) asks which scene, then adds it
    watchAddOverlay(ctx, { scenes: () => (store.get('scenes') || []).map((x) => x.sceneName), current: () => sceneName, added: overlayAdded });
    // the other lanes' modules, when they have landed
    optionalModule('../ui/properties-dialog.js').then((m) => { mods.props = m; paint(); });
    optionalModule('./filters.js').then((m) => { mods.filters = m; });
    optionalModule('./transform.js').then((m) => { mods.transform = m; });
  },
};
