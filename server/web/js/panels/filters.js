// CTD OBS Web: the Filters window (lane W2), at parity with OBS's own.
//
// One window per source (an input or a scene), with OBS's two lists:
//   Audio/Video Filters  audio filters and async video filters (inputs only)
//   Effect Filters       video effect filters (sources with a picture, and scenes)
// Add (kind picker), rename in place, remove (asks first), on/off, reorder (drag, Alt+↑/↓, Move up/down),
// copy and paste, the filter's Properties (W6's form) and a live picture of the source with its filters.
//
// For other lanes (Sources, Scenes and Mixer context menus):
//   import { openFilters, copyFilters, pasteFilters, hasCopiedFilters } from './filters.js';
//   openFilters(ctx, { sourceName, sourceType: 'input' | 'scene' })
//   copyFilters(ctx, { sourceName })                       → how many were copied
//   pasteFilters(ctx, { sourceName, sourceType })          → { added, skipped }   (hasCopiedFilters(ctx) greys out Paste)
// or, without importing, with your panel's ctx in the event:
//   document.dispatchEvent(new CustomEvent('ctd:open-filters', { detail: { ctx, sourceName, sourceType } }))
//   'ctd:copy-filters' { ctx, sourceName }   'ctd:paste-filters' { ctx, sourceName, sourceType }   (a toast says what happened)
//
// Every bit of text from OBS goes in as text, never as HTML.

// the ui modules themselves, not ../ui/index.js: that re-exports js/ui/lanes/w2.js, which re-exports this file
import { h, append } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { button, iconButton } from '../ui/button.js';
import { field } from '../ui/form.js';
import { list } from '../ui/list.js';
import { openMenu, closeMenu } from '../ui/context-menu.js';
import { modal, confirm } from '../ui/overlay.js';
import { toast, attempt } from '../ui/toast.js';
import { statusPill, badge } from '../ui/badge.js';
import { empty, skeleton } from '../ui/empty.js';

const ui = { h, append, icon, button, iconButton, field, list, openMenu, closeMenu, modal, confirm, toast, attempt, statusPill, badge, empty, skeleton };
const FILTER_EVENTS = [
  'SourceFilterCreated', 'SourceFilterRemoved', 'SourceFilterNameChanged', 'SourceFilterListReindexed',
  'SourceFilterEnableStateChanged', 'SourceFilterSettingsChanged',
];
const PREVIEW_MS = 1000;
const SETTINGS_DEBOUNCE_MS = 150;
const NOT_ON_SERVER = 'Not available on a server: this filter needs a GPU or desktop features this server doesn\'t have.';
const phone = () => matchMedia('(max-width: 720px)').matches;

// ------------------------------------------------------------------ filter kinds
// obs-websocket gives kind ids only. Names, which list a kind belongs to, and a settings schema for the common
// ones (obs-websocket has no property list for filters: the form falls back to the settings' own types).
//   section: 'av' (Audio/Video Filters) or 'fx' (Effect Filters); audio: works on sound; video: needs a picture
const n = (key, label, min, max, step = 1, unit = '') => ({ key, label, type: 'number', min, max, step, unit });
const b = (key, label) => ({ key, label, type: 'bool' });
const c = (key, label) => ({ key, label, type: 'color' });
const s = (key, label) => ({ key, label, type: 'text' });
const l = (key, label, items) => ({ key, label, type: 'list', items });
const KEY_COLOR = l('key_color_type', 'Key Color Type', [['green', 'Green'], ['blue', 'Blue'], ['magenta', 'Magenta'], ['custom', 'Custom']]);

export const FILTER_KINDS = {
  // Audio/Video Filters
  gain_filter: { name: 'Gain', section: 'av', audio: true, props: [n('db', 'Gain', -30, 30, 0.1, 'dB')] },
  compressor_filter: {
    name: 'Compressor', section: 'av', audio: true, props: [
      n('ratio', 'Ratio', 1, 32, 0.5, ':1'), n('threshold', 'Threshold', -60, 0, 0.1, 'dB'),
      n('attack_time', 'Attack', 1, 500, 1, 'ms'), n('release_time', 'Release', 1, 1000, 1, 'ms'),
      n('output_gain', 'Output Gain', -32, 32, 0.1, 'dB'), s('sidechain_source', 'Sidechain/Ducking Source'),
    ],
  },
  limiter_filter: {
    name: 'Limiter', section: 'av', audio: true,
    props: [n('threshold', 'Threshold', -60, 0, 0.1, 'dB'), n('release_time', 'Release', 1, 1000, 1, 'ms')],
  },
  expander_filter: {
    name: 'Expander', section: 'av', audio: true, props: [
      l('presets', 'Presets', [['expander', 'Expander'], ['gate', 'Gate']]), n('ratio', 'Ratio', 1, 20, 0.1, ':1'),
      n('threshold', 'Threshold', -60, 0, 0.1, 'dB'), n('attack_time', 'Attack', 1, 100, 1, 'ms'),
      n('release_time', 'Release', 1, 1000, 1, 'ms'), n('output_gain', 'Output Gain', -32, 32, 0.1, 'dB'),
      l('detector', 'Detection', [['RMS', 'RMS'], ['peak', 'Peak']]),
    ],
  },
  upward_compressor_filter: {
    name: 'Upward Compressor', section: 'av', audio: true, props: [
      n('ratio', 'Ratio', 0, 1, 0.01), n('threshold', 'Threshold', -60, 0, 0.1, 'dB'),
      n('attack_time', 'Attack', 1, 100, 1, 'ms'), n('release_time', 'Release', 1, 1000, 1, 'ms'),
      n('output_gain', 'Output Gain', -32, 32, 0.1, 'dB'), n('knee_width', 'Knee', 0, 20, 1, 'dB'),
    ],
  },
  noise_gate_filter: {
    name: 'Noise Gate', section: 'av', audio: true, props: [
      n('close_threshold', 'Close Threshold', -96, 0, 0.1, 'dB'), n('open_threshold', 'Open Threshold', -96, 0, 0.1, 'dB'),
      n('attack_time', 'Attack Time', 0, 10000, 1, 'ms'), n('hold_time', 'Hold Time', 0, 10000, 1, 'ms'),
      n('release_time', 'Release Time', 0, 10000, 1, 'ms'),
    ],
  },
  noise_suppress_filter_v2: {
    name: 'Noise Suppression', section: 'av', audio: true, props: [
      l('method', 'Method', [['speex', 'Speex (low CPU, lower quality)'], ['rnnoise', 'RNNoise (good quality, more CPU)'],
        ['denoiser', 'NVIDIA Noise Removal']]),
      n('suppress_level', 'Suppression Level', -60, 0, 1, 'dB'),
    ],
  },
  noise_suppress_filter: { name: 'Noise Suppression', section: 'av', audio: true, obsolete: true },
  invert_polarity_filter: { name: 'Invert Polarity', section: 'av', audio: true, props: [] },
  basic_eq_filter: {
    name: '3-Band Equalizer', section: 'av', audio: true,
    props: [n('low', 'Low', -20, 20, 0.1, 'dB'), n('mid', 'Mid', -20, 20, 0.1, 'dB'), n('high', 'High', -20, 20, 0.1, 'dB')],
  },
  vst_filter: { name: 'VST 2.x Plug-in', section: 'av', audio: true, desktop: true },
  nvidia_audiofx_filter: { name: 'NVIDIA Audio Effects', section: 'av', audio: true, gpu: true },
  async_delay_filter: { name: 'Video Delay (Async)', section: 'av', video: true, props: [n('delay_ms', 'Delay', 0, 20000, 1, 'ms')] },
  // Effect Filters
  color_filter_v2: {
    name: 'Color Correction', section: 'fx', video: true, props: [
      n('gamma', 'Gamma', -3, 3, 0.01), n('contrast', 'Contrast', -4, 4, 0.01), n('brightness', 'Brightness', -1, 1, 0.0001),
      n('saturation', 'Saturation', -1, 5, 0.01), n('hue_shift', 'Hue Shift', -180, 180, 0.01, '°'),
      n('opacity', 'Opacity', 0, 1, 0.0001), c('color_multiply', 'Color Multiply'), c('color_add', 'Color Add'),
    ],
  },
  color_grade_filter: {
    name: 'Apply LUT', section: 'fx', video: true,
    props: [s('image_path', 'Path (on the server)'), n('clut_amount', 'Amount', 0, 1, 0.0001), b('passthrough_alpha', 'Passthrough Alpha')],
  },
  mask_filter_v2: {
    name: 'Image Mask/Blend', section: 'fx', video: true, props: [
      l('type', 'Type', [['mask_color_filter.effect', 'Alpha Mask (Color Channel)'], ['mask_alpha_filter.effect', 'Alpha Mask (Alpha Channel)'],
        ['blend_mul_filter.effect', 'Blend (Multiply)'], ['blend_add_filter.effect', 'Blend (Addition)'], ['blend_sub_filter.effect', 'Blend (Subtraction)']]),
      s('image_path', 'Path (on the server)'), c('color', 'Color'), n('opacity', 'Opacity', 0, 1, 0.0001), b('stretch', 'Stretch Image'),
    ],
  },
  crop_filter: {
    name: 'Crop/Pad', section: 'fx', video: true, props: [
      b('relative', 'Relative'), n('left', 'Left', -8192, 8192, 1, 'px'), n('top', 'Top', -8192, 8192, 1, 'px'),
      n('right', 'Right', -8192, 8192, 1, 'px'), n('bottom', 'Bottom', -8192, 8192, 1, 'px'),
      n('cx', 'Width', 0, 16384, 1, 'px'), n('cy', 'Height', 0, 16384, 1, 'px'),
    ],
  },
  gpu_delay: { name: 'Render Delay', section: 'fx', video: true, props: [n('delay_ms', 'Delay', 0, 500, 1, 'ms')] },
  scale_filter: {
    name: 'Scaling/Aspect Ratio', section: 'fx', video: true, props: [
      l('sampling', 'Scale Filtering', [['point', 'Point'], ['bilinear', 'Bilinear'], ['bicubic', 'Bicubic'], ['lanczos', 'Lanczos'], ['area', 'Area']]),
      s('resolution', 'Resolution (e.g. 1280x720)'), b('undistort', 'Undistort center of image'),
    ],
  },
  scroll_filter: {
    name: 'Scroll', section: 'fx', video: true, props: [
      n('speed_x', 'Horizontal Speed', -500, 500, 0.1), n('speed_y', 'Vertical Speed', -500, 500, 0.1),
      b('limit_cx', 'Limit Width'), n('cx', 'Width', 1, 8192, 1, 'px'), b('limit_cy', 'Limit Height'), n('cy', 'Height', 1, 8192, 1, 'px'),
      b('loop', 'Loop'),
    ],
  },
  sharpness_filter_v2: { name: 'Sharpen', section: 'fx', video: true, props: [n('sharpness', 'Sharpness', 0, 1, 0.0001)] },
  chroma_key_filter_v2: {
    name: 'Chroma Key', section: 'fx', video: true, props: [
      KEY_COLOR, c('key_color', 'Key Color'), n('similarity', 'Similarity', 1, 1000), n('smoothness', 'Smoothness', 1, 1000),
      n('spill', 'Key Color Spill Reduction', 1, 1000), n('opacity', 'Opacity', 0, 1, 0.0001), n('contrast', 'Contrast', -4, 4, 0.01),
      n('brightness', 'Brightness', -1, 1, 0.0001), n('gamma', 'Gamma', -1, 1, 0.01),
    ],
  },
  color_key_filter_v2: {
    name: 'Color Key', section: 'fx', video: true, props: [
      l('key_color_type', 'Key Color Type', [['green', 'Green'], ['blue', 'Blue'], ['red', 'Red'], ['magenta', 'Magenta'], ['custom', 'Custom']]),
      c('key_color', 'Key Color'), n('similarity', 'Similarity', 1, 1000), n('smoothness', 'Smoothness', 1, 1000),
      n('opacity', 'Opacity', 0, 1, 0.0001), n('contrast', 'Contrast', -4, 4, 0.01), n('brightness', 'Brightness', -1, 1, 0.0001),
      n('gamma', 'Gamma', -1, 1, 0.01),
    ],
  },
  luma_key_filter_v2: {
    name: 'Luma Key', section: 'fx', video: true, props: [
      n('luma_max', 'Luma Max', 0, 1, 0.0001), n('luma_max_smooth', 'Luma Max Smooth', 0, 1, 0.0001),
      n('luma_min', 'Luma Min', 0, 1, 0.0001), n('luma_min_smooth', 'Luma Min Smooth', 0, 1, 0.0001),
    ],
  },
  hdr_tonemap_filter: {
    name: 'HDR Tone Mapping (Override)', section: 'fx', video: true,
    props: [l('transform', 'Mode', [[0, 'SDR to HDR'], [1, 'HDR to SDR (Reinhard)'], [2, 'HDR to SDR (Maxrgb)']])],
  },
  nv_greenscreen_filter: { name: 'NVIDIA Background Removal', section: 'fx', video: true, gpu: true },
  nvidia_greenscreen_filter: { name: 'NVIDIA Background Removal', section: 'fx', video: true, gpu: true },
  nv_videofx_filter: { name: 'NVIDIA Video Effects', section: 'fx', video: true, gpu: true },
  shader_filter: { name: 'User-defined Shader', section: 'fx', video: true },
  // deprecated kinds: still listed when a source has one, never offered
  color_filter: { name: 'Color Correction', section: 'fx', video: true, obsolete: true },
  mask_filter: { name: 'Image Mask/Blend', section: 'fx', video: true, obsolete: true },
  sharpness_filter: { name: 'Sharpen', section: 'fx', video: true, obsolete: true },
  chroma_key_filter: { name: 'Chroma Key', section: 'fx', video: true, obsolete: true },
  color_key_filter: { name: 'Color Key', section: 'fx', video: true, obsolete: true },
  luma_key_filter: { name: 'Luma Key', section: 'fx', video: true, obsolete: true },
};

// what OBS calls a kind; an unknown kind gets a readable version of its id
export function kindInfo(kind) {
  const k = FILTER_KINDS[kind];
  if (k) return k;
  const audio = /audio|sound|vst|eq|gain|comp|gate|noise/i.test(kind);
  const pretty = String(kind).replace(/_(filter|v\d+)/g, '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
  return { name: pretty || kind, section: audio ? 'av' : 'fx', audio, video: !audio, unknown: true };
}

// 'Gain', then 'Gain 2', 'Gain 3'… as OBS names a new filter
export function uniqueName(base, taken) {
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

// OBS colours are 0xAABBGGRR integers
export const obsColorToHex = (v) => {
  const x = Number(v) >>> 0;
  const hex = (n) => n.toString(16).padStart(2, '0');
  return `#${hex(x & 0xff)}${hex((x >>> 8) & 0xff)}${hex((x >>> 16) & 0xff)}`;
};
export const hexToObsColor = (hex, old = 0xff000000) => {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const bl = parseInt(hex.slice(5, 7), 16);
  return ((((Number(old) >>> 24) & 0xff) << 24) | (bl << 16) | (g << 8) | r) >>> 0;
};


// ------------------------------------------------------------------ the Properties form
// W6's shared form (js/ui/properties-dialog.js, driven by the plugin's GetPropertiesSchema) once it's on the page.
// Until it lands, a plain form from the kind table and GetSourceFilterDefaultSettings (obs-websocket 5 has no
// property list for filters). Delete the fallback once W6's PR is in.
let sharedForm; // undefined: not tried; null: not there
async function loadSharedForm() {
  if (sharedForm !== undefined) return sharedForm;
  try {
    const mod = await import('../ui/properties-dialog.js');
    sharedForm = typeof mod.mountFilterProperties === 'function' ? mod : null;
  } catch {
    sharedForm = null;
  }
  return sharedForm;
}

// the properties to show: the kind's schema, then any other setting the filter has (by its value's type)
export function formProperties(kind, settings, defaults) {
  const known = kindInfo(kind).props || [];
  const props = [...known];
  const seen = new Set(known.map((p) => p.key));
  const all = { ...defaults, ...settings };
  for (const [key, v] of Object.entries(all)) {
    if (seen.has(key)) continue;
    const label = key.replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
    if (typeof v === 'boolean') props.push(b(key, label));
    else if (typeof v === 'number') props.push(/colou?r/i.test(key) && Number.isInteger(v) && v > 0xffffff ? c(key, label) : n(key, label));
    else if (typeof v === 'string') props.push(s(key, label));
    // objects and arrays (lists of points, nested data) are left to OBS: they can't be edited safely as text
  }
  return props;
}


function fallbackForm(host, { properties, settings, defaults, onChange, onButton, maskedKeys = [], t }) {
  const value = (p) => (settings[p.key] !== undefined ? settings[p.key] : defaults[p.key]);
  const help = (p, id) => (p.help ? h('p', { class: 'flt-help', id: `${id}-help` }, t(p.help)) : null);
  const described = (p, id) => (p.help ? `${id}-help` : null);
  const field = (p) => {
    const id = `flt-p-${p.key}`;
    const v = value(p);
    const disabled = !!p.disabled;
    let control;
    if (p.type === 'group') {
      return h('fieldset', { class: 'flt-group', disabled },
        h('legend', {}, t(p.label)), ...p.props.map(field));
    }
    if (p.type === 'info') return h('p', { class: 'flt-info' }, t(p.label));
    if (p.type === 'unsupported') {
      return h('div', { class: 'flt-field' }, h('span', { class: 'flt-label' }, t(p.label)),
        h('p', { class: 'flt-help' }, t('This setting is edited in CTD OBS on a desktop. It stays as it is.')));
    }
    if (p.type === 'button') {
      return h('div', { class: 'flt-field' }, h('button', { type: 'button', id, class: 'flt-btn', disabled, 'aria-describedby': described(p, id),
        onclick: () => onButton && onButton(p.key) }, t(p.label)), help(p, id));
    }
    if (p.type === 'bool') {
      control = h('input', { id, type: 'checkbox', checked: !!v, disabled, 'aria-describedby': described(p, id), onchange: (e) => onChange(p.key, e.target.checked) });
      return h('div', { class: 'flt-field' }, h('div', { class: 'flt-check' }, control, h('label', { for: id }, t(p.label))), help(p, id));
    }
    const label = h('label', { for: id }, t(p.label), p.unit ? h('span', { class: 'flt-unit' }, ` (${p.unit})`) : null);
    if (p.type === 'number') {
      const num = h('input', { id, type: 'number', class: 'flt-input num', step: String(p.step ?? 'any'), value: v ?? '', disabled,
        'aria-describedby': described(p, id),
        ...(p.min !== undefined ? { min: String(p.min) } : {}), ...(p.max !== undefined ? { max: String(p.max) } : {}) });
      let range = null;
      if (p.min !== undefined && p.max !== undefined && p.slider !== false) {
        range = h('input', { type: 'range', min: String(p.min), max: String(p.max), step: String(p.step ?? 1), value: v ?? p.min, disabled,
          'aria-label': t(p.label), tabindex: '-1' });
        range.addEventListener('input', () => {
          num.value = range.value;
          onChange(p.key, Number(range.value));
        });
      }
      num.addEventListener('input', () => {
        if (num.value === '' || Number.isNaN(Number(num.value))) return;
        if (range) range.value = num.value;
        onChange(p.key, Number(num.value));
      });
      return h('div', { class: 'flt-field' }, label, h('div', { class: 'flt-num' }, range, num), help(p, id));
    }
    if (p.type === 'color') {
      control = h('input', { id, type: 'color', class: 'flt-color', value: obsColorToHex(v ?? 0xffffffff), disabled, 'aria-describedby': described(p, id),
        oninput: (e) => onChange(p.key, hexToObsColor(e.target.value, value(p) ?? 0xff000000)) });
      return h('div', { class: 'flt-field' }, label, control, help(p, id));
    }
    if (p.type === 'list') {
      control = h('select', { id, class: 'flt-input', disabled, 'aria-describedby': described(p, id), onchange: (e) => {
        const item = p.items.find(([val]) => String(val) === e.target.value);
        onChange(p.key, item ? item[0] : e.target.value);
      } }, p.items.map(([val, text, off]) => h('option', { value: String(val), selected: String(val) === String(v), disabled: !!off }, t(text))));
      return h('div', { class: 'flt-field' }, label, control, help(p, id));
    }
    // text and paths; a masked key (a secret) is never put in the page: empty, with "set" shown, and sent only if typed
    const masked = maskedKeys.includes(p.key);
    if (p.multiline) control = h('textarea', { id, class: 'flt-input', rows: '4', disabled, spellcheck: false, 'aria-describedby': described(p, id) }, v ?? '');
    else {
      control = h('input', { id, type: masked || p.password ? 'password' : 'text', class: 'flt-input', disabled, spellcheck: false,
        autocomplete: 'off', value: masked ? '' : v ?? '', placeholder: masked ? t('Set (hidden)') : '', 'aria-describedby': described(p, id) });
    }
    control.addEventListener('change', () => {
      if (masked && !control.value) return;
      onChange(p.key, control.value);
    });
    return h('div', { class: 'flt-field' }, label, control, help(p, id));
  };
  const rows = properties.map(field);
  host.replaceChildren(...(rows.length ? rows : [h('p', { class: 'flt-dim' }, t('This filter has no settings.'))]));
}


// ------------------------------------------------------------------ the clipboard (filters copied, to paste)
const CLIP_KEY = 'filters.clipboard';
let clipboard = []; // [{ filterName, filterKind, filterEnabled, filterSettings }]
const getClip = (ctx) => (ctx?.store?.get ? ctx.store.get(CLIP_KEY) || clipboard : clipboard);
const setClip = (ctx, list) => {
  clipboard = list;
  if (ctx?.store?.set) ctx.store.set(CLIP_KEY, list);
};

// What the server says about filter kinds (W5's plugin request GetKinds {target:'filter'}): display name and the
// audio/video/async flags OBS sorts its two lists by. Without it (an older plugin), the table above.
const kindMeta = new Map(); // kind -> { displayName, audio, video, async, deprecated }
export function infoOf(kind) {
  const base = kindInfo(kind);
  const m = kindMeta.get(kind);
  if (!m) return base;
  // OBS: audio filters and async video filters go under Audio/Video Filters; the rest are effects
  return { ...base, name: m.displayName || base.name, section: m.audio || m.async ? 'av' : 'fx',
    audio: !!m.audio, video: !!m.video, async: !!m.async, obsolete: !!m.deprecated || base.obsolete };
}
async function loadKindMeta(obs) {
  try {
    const r = await obs.vendor('GetKinds', { target: 'filter', includeDeprecated: true });
    if (!Array.isArray(r.kinds)) return false;
    kindMeta.clear();
    for (const k of r.kinds) kindMeta.set(k.kind, k);
    return true;
  } catch {
    return false; // no such request on this plugin
  }
}

// kinds this server failed to create (a GPU or desktop feature it doesn't have)
const unavailableKinds = new Set();

const tr = (ctx, text, vars) => (ctx && typeof ctx.t === 'function' ? ctx.t(text, vars) : text);
const plural = (ctx, n) => (n === 1 ? tr(ctx, '1 filter') : tr(ctx, '{n} filters', { n }));

// ------------------------------------------------------------------ copy and paste, with or without the window

function pasteMessage(ctx, { added, skipped }, sourceName) {
  const msg = tr(ctx, 'Pasted {what} onto {name}', { what: plural(ctx, added), name: sourceName });
  return skipped.length ? `${msg}. ${tr(ctx, 'Skipped (not for this source): {names}', { names: skipped.join(', ') })}` : msg;
}

async function pasteCore(ctx, { sourceName, sourceType, hasAudio, hasVideo, isAsync, taken, kinds }) {
  const names = [...taken];
  const skipped = [];
  let added = 0;
  let last = null;
  for (const item of getClip(ctx)) {
    const info = infoOf(item.filterKind);
    // as OBS: audio filters on inputs with sound, async video filters on async inputs; effects need a picture
    const fits = info.section === 'av' ? sourceType === 'input' && (info.audio ? hasAudio : hasVideo && isAsync !== false) : hasVideo;
    if (!fits || unavailableKinds.has(item.filterKind) || (kinds.length && !kinds.includes(item.filterKind))) {
      skipped.push(item.filterName);
      continue;
    }
    const filterName = uniqueName(item.filterName, names);
    try {
      await ctx.obs.call('CreateSourceFilter', { sourceName, filterName, filterKind: item.filterKind, filterSettings: item.filterSettings });
      if (!item.filterEnabled) await ctx.obs.call('SetSourceFilterEnabled', { sourceName, filterName, filterEnabled: false });
      names.push(filterName);
      added++;
      last = filterName;
    } catch (err) {
      if (err.code === 700) unavailableKinds.add(item.filterKind);
      skipped.push(item.filterName);
    }
  }
  return { added, skipped, last };
}

const hasAudioOf = (obs, name) => obs.call('GetInputMute', { inputName: name }).then(() => true, () => false);
const isNoPicture = (err) => err && (err.code === 602 || err.code === 702 || /video|render/i.test(err.message || ''));

// does a source have sound, a picture, async video? W5's GetSourceCaps reads OBS's output flags; without it, guess
// from GetInputMute and a tiny screenshot (isAsync then unknown). A scene: a picture, and no sound in OBS's Filters.
async function sourceCaps(obs, sourceName, sourceType) {
  if (sourceType === 'scene') return { hasAudio: false, hasVideo: true, isAsync: false };
  try {
    const c = await obs.vendor('GetSourceCaps', { sourceName });
    if (c && c.ok) return { hasAudio: !!c.audio, hasVideo: !!c.video, isAsync: !!c.async };
  } catch {
    // an older plugin
  }
  const [hasAudio, hasVideo] = await Promise.all([
    hasAudioOf(obs, sourceName),
    obs.call('GetSourceScreenshot', { sourceName, imageFormat: 'jpg', imageWidth: 8 }).then(() => true, (err) => !isNoPicture(err)),
  ]);
  return { hasAudio, hasVideo };
}

export function hasCopiedFilters(ctx) {
  return getClip(ctx).length > 0;
}

// Copy Filters: every filter of the source, in order; resolves to how many
export async function copyFilters(ctx, { sourceName }) {
  const r = await ctx.obs.call('GetSourceFilterList', { sourceName });
  const list = [...(r.filters || [])].sort((a, z) => a.filterIndex - z.filterIndex)
    .map((f) => ({ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled, filterSettings: { ...f.filterSettings } }));
  setClip(ctx, list);
  current?.updatePasteButton();
  return list.length;
}

// Paste Filters: what was copied, onto this source; resolves to { added, skipped }
export async function pasteFilters(ctx, { sourceName, sourceType = 'input' }) {
  const type = sourceType === 'scene' ? 'scene' : 'input';
  if (current && current.sourceName === sourceName) return current.paste();
  const [caps, list, kindList] = await Promise.all([
    sourceCaps(ctx.obs, sourceName, type),
    ctx.obs.call('GetSourceFilterList', { sourceName }),
    ctx.obs.call('GetSourceFilterKindList').catch(() => ({ sourceFilterKinds: [] })),
  ]);
  if (!kindMeta.size) await loadKindMeta(ctx.obs);
  return pasteCore(ctx, { sourceName, sourceType: type, ...caps,
    taken: (list.filters || []).map((f) => f.filterName), kinds: kindList.sourceFilterKinds || [] });
}

// the three menu entries OBS has, for a source's or scene's context menu
export function filterMenuItems(ctx, { sourceName, sourceType }) {
  return [
    { label: tr(ctx, 'Filters'), icon: 'filters', onselect: () => openFilters(ctx, { sourceName, sourceType }) },
    { label: tr(ctx, 'Copy Filters'), onselect: () => copyFiltersToast(ctx, { sourceName }) },
    { label: tr(ctx, 'Paste Filters'), disabled: !hasCopiedFilters(ctx), onselect: () => pasteFiltersToast(ctx, { sourceName, sourceType }) },
  ];
}

async function copyFiltersToast(ctx, { sourceName }) {
  try {
    const n = await copyFilters(ctx, { sourceName });
    ui.toast(n ? tr(ctx, 'Copied {what} from {name}', { what: plural(ctx, n), name: sourceName })
      : tr(ctx, '{name} has no filters to copy', { name: sourceName }), n ? 'ok' : 'info');
  } catch (err) {
    ui.toast(`${tr(ctx, 'Copy Filters')}: ${err.message}`, 'error');
  }
}

async function pasteFiltersToast(ctx, { sourceName, sourceType }) {
  if (!hasCopiedFilters(ctx)) return ui.toast(tr(ctx, 'No filters copied yet. Use Copy Filters first.'), 'info');
  try {
    const r = await pasteFilters(ctx, { sourceName, sourceType });
    ui.toast(pasteMessage(ctx, r, sourceName), r.skipped.length ? 'error' : 'ok');
  } catch (err) {
    ui.toast(`${tr(ctx, 'Paste Filters')}: ${err.message}`, 'error');
  }
  return undefined;
}

// the hooks for lanes that don't import this file (their ctx comes in the event)
for (const [type, fn] of [['ctd:open-filters', openFilters], ['ctd:copy-filters', copyFiltersToast], ['ctd:paste-filters', pasteFiltersToast]]) {
  document.addEventListener(type, (e) => {
    const d = e.detail || {};
    if (d.ctx && d.sourceName) fn(d.ctx, d);
  });
}

// ------------------------------------------------------------------ the window

let current = null;

export function closeFilters() {
  current?.close();
}

export async function openFilters(ctx, target) {
  if (!ctx?.obs || !target?.sourceName) return null;
  if (current) {
    if (current.sourceName === target.sourceName) return current;
    current.close();
  }
  const win = new FiltersWindow(ctx, target);
  current = win;
  await win.open();
  return win;
}

class FiltersWindow {
  constructor(ctx, { sourceName, sourceType = 'input' }) {
    this.ctx = ctx;
    this.obs = ctx.obs;
    this.sourceName = sourceName;
    this.sourceType = sourceType === 'scene' ? 'scene' : 'input';
    this.filters = [];
    this.kinds = [];
    this.selected = null;
    this.hasVideo = true; // until a screenshot says otherwise
    this.hasAudio = false;
    this.offs = [];
    this.pending = new Map(); // filterName -> { timer, data } (fallback form only)
    this.t = (text, vars) => tr(ctx, text, vars);
  }

  // ---------------- building

  async open() {
    const t = this.t;
    this.previewImg = h('img', { class: 'flt-preview-img', alt: t('{name}, with its filters', { name: this.sourceName }) });
    this.preview = h('figure', { class: 'flt-preview' }, this.previewImg,
      h('figcaption', {}, icon('live', { size: 14 }), t('Live preview, with filters')));
    this.sections = { av: this.buildSection('av', t('Audio/Video Filters')), fx: this.buildSection('fx', t('Effect Filters')) };
    this.copyAllBtn = ui.button({ label: t('Copy all'), size: 'sm', onclick: () => this.copyAll(), class: 'flt-copy-all' });
    this.pasteBtn = ui.button({ label: t('Paste'), size: 'sm', onclick: () => this.paste(), class: 'flt-paste' });
    this.detail = h('section', { class: 'flt-detail', 'aria-label': t('Filter properties') });
    const bodyEl = h('div', { class: 'flt-body' },
      h('div', { class: 'flt-lists' }, this.sections.av.el, this.sections.fx.el, h('div', { class: 'flt-clip' }, this.copyAllBtn, this.pasteBtn)),
      h('div', { class: 'flt-main' }, this.preview, this.detail));
    this.modal = ui.modal({
      title: t('Filters for “{name}”', { name: this.sourceName }),
      body: bodyEl,
      size: 'lg',
      actions: [ui.button({ label: t('Close'), variant: 'secondary', onclick: () => this.modal.close(), attrs: { 'data-close': '' } })],
      onclose: () => this.closed || this.teardown(),
    });
    this.modal.el.classList.add('flt');
    this.modal.el.dataset.source = this.sourceName;
    this.modal.el.addEventListener('keydown', (e) => this.onKey(e));
    // Esc in a menu over this window closes the menu, not the window (the shell's Esc handler runs first)
    this.menuEsc = (e) => {
      if (e.key !== 'Escape' || !document.activeElement?.closest?.('.menu')) return;
      e.stopPropagation();
      e.preventDefault();
      ui.closeMenu();
    };
    window.addEventListener('keydown', this.menuEsc, true);
    this.listen();
    this.updatePasteButton();
    const caps = await sourceCaps(this.obs, this.sourceName, this.sourceType);
    this.hasAudio = caps.hasAudio;
    this.hasVideo = caps.hasVideo;
    this.isAsync = caps.isAsync; // undefined: not known (older plugin)
    await this.loadKinds(); // first: the lists need to know which kinds this server has
    await this.loadFilters();
    this.refreshPreview();
    this.timer = setInterval(() => this.refreshPreview(), PREVIEW_MS);
    return this;
  }

  buildSection(id, title) {
    const t = this.t;
    const list = ui.list({
      label: title,
      class: 'flt-list',
      key: (f) => f.filterName,
      empty: h('span', { class: 'flt-empty' }, id === 'av' ? t('No audio/video filters. Add one with +.') : t('No effect filters. Add one with +.')),
      rowAttrs: (f) => this.rowAttrs(f),
      render: (f) => this.renderRow(f),
      onActivate: (f) => this.select(f.filterName),
      onReorder: (f, from, to) => this.move(f, to - from, to),
      menu: (f) => this.rowMenu(f),
    });
    const addBtn = ui.button({ label: t('Add filter'), icon: 'plus', size: 'sm', class: 'flt-add',
      attrs: { 'aria-haspopup': 'menu' }, onclick: (e) => this.openKindMenu(id, e.currentTarget) });
    const removeBtn = ui.iconButton({ icon: 'trash', label: t('Remove filter'), class: 'flt-remove', onclick: () => this.remove(this.selectedIn(id)) });
    const upBtn = ui.iconButton({ icon: 'up', label: t('Move up'), class: 'flt-up', onclick: () => this.move(this.selectedIn(id), -1) });
    const downBtn = ui.iconButton({ icon: 'down', label: t('Move down'), class: 'flt-down', onclick: () => this.move(this.selectedIn(id), 1) });
    const el = h('section', { class: 'flt-section', 'data-section': id },
      h('h3', { class: 'flt-section-title' }, title), list.el,
      h('div', { class: 'flt-tools', role: 'toolbar', 'aria-label': title }, addBtn, h('span', { class: 'spacer' }), removeBtn, upBtn, downBtn));
    return { el, list, addBtn, removeBtn, upBtn, downBtn };
  }

  listen() {
    const on = (type, fn) => this.offs.push(this.obs.on(type, fn));
    const mine = (d) => d && d.sourceName === this.sourceName;
    for (const type of FILTER_EVENTS) {
      on(type, (d) => {
        if (!mine(d)) return;
        if (type === 'SourceFilterNameChanged' && d.oldFilterName === this.selected) this.selected = d.filterName;
        if (type === 'SourceFilterSettingsChanged') {
          // the form keeps itself current (W6); the fallback follows unless it's being typed in
          if (this.pending.has(d.filterName)) return;
          const f = this.filters.find((x) => x.filterName === d.filterName);
          if (f) f.filterSettings = d.filterSettings || f.filterSettings;
          if (!this.form && d.filterName === this.selected && !this.detail.contains(document.activeElement)) this.renderDetail();
          return;
        }
        clearTimeout(this.reloadTimer);
        this.reloadTimer = setTimeout(() => this.loadFilters(), 60);
      });
    }
    for (const type of ['InputNameChanged', 'SceneNameChanged']) {
      on(type, (d) => {
        if ((d.oldInputName ?? d.oldSceneName) !== this.sourceName) return;
        this.sourceName = d.inputName ?? d.sceneName;
        this.modal.el.dataset.source = this.sourceName;
        this.modal.el.querySelector('.modal-title').textContent = this.t('Filters for “{name}”', { name: this.sourceName });
      });
    }
    for (const type of ['InputRemoved', 'SceneRemoved']) {
      on(type, (d) => {
        if ((d.inputName ?? d.sceneName) !== this.sourceName) return;
        ui.toast(this.t('{name} was removed', { name: this.sourceName }), 'info');
        this.close();
      });
    }
    on('@disconnected', () => this.close());
  }

  close() {
    if (this.closed) return;
    this.modal.close(); // → teardown
  }

  teardown() {
    this.closed = true;
    this.settleForm();
    this.flushSettings();
    for (const off of this.offs.splice(0)) off && off();
    window.removeEventListener('keydown', this.menuEsc, true);
    clearInterval(this.timer);
    clearTimeout(this.reloadTimer);
    if (current === this) current = null;
    // the opener's row may have been redrawn while the window was open: put the focus on its new copy
    setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const name = CSS.escape(this.sourceName);
      document.querySelector(`#filters-sources li[data-source="${name}"], #sources li[data-source="${name}"], #scenes li[data-scene="${name}"]`)?.focus();
    }, 200);
  }

  // ---------------- data

  async call(type, data, what) {
    try {
      return await this.obs.call(type, data);
    } catch (err) {
      if (what) ui.toast(`${what}: ${err.message}`, 'error');
      throw err;
    }
  }

  async loadKinds() {
    await loadKindMeta(this.obs);
    try {
      this.kinds = (await this.obs.call('GetSourceFilterKindList')).sourceFilterKinds || [];
    } catch {
      this.kinds = [];
    }
  }

  async loadFilters() {
    if (this.closed) return;
    let r;
    try {
      r = await this.obs.call('GetSourceFilterList', { sourceName: this.sourceName });
    } catch (err) {
      ui.toast(`${this.t('Filters')}: ${err.message}`, 'error');
      return;
    }
    if (this.closed) return;
    const before = this.selected;
    this.filters = [...(r.filters || [])].sort((a, z) => a.filterIndex - z.filterIndex);
    if (!this.filters.some((f) => f.filterName === this.selected)) this.selected = this.filters[0]?.filterName ?? null;
    this.renderLists();
    // redraw the Properties only for another filter (W6's form follows its own filter's changes)
    if (before !== this.selected || !this.detail.firstChild || this.detailFor !== this.selected) this.renderDetail();
    else this.renderDetailHead();
  }

  async refreshPreview() {
    if (this.closed || !this.hasVideo || document.hidden || this.previewBusy) return;
    this.previewBusy = true;
    try {
      const r = await this.obs.call('GetSourceScreenshot', { sourceName: this.sourceName, imageFormat: 'jpg', imageWidth: 640, imageCompressionQuality: 70 });
      if (r.imageData && !this.closed) this.previewImg.src = r.imageData;
    } catch (err) {
      // no picture (audio only): no preview, and no Effect Filters (as OBS)
      if (isNoPicture(err)) {
        this.hasVideo = false;
        this.renderLists();
      }
    } finally {
      this.previewBusy = false;
    }
  }

  // ---------------- what goes where

  sectionOf(f) {
    return infoOf(f.filterKind).section;
  }

  sectionsShown() {
    // OBS: a scene has only Effect Filters; a source without a picture only Audio/Video Filters
    const has = (id) => this.filters.some((f) => this.sectionOf(f) === id);
    return { av: this.sourceType === 'input' || has('av'), fx: this.hasVideo || has('fx') };
  }

  kindsFor(section) {
    return this.kinds
      .map((kind) => ({ kind, info: infoOf(kind) }))
      .filter(({ info }) => !info.obsolete && info.section === section)
      .filter(({ info }) => (section === 'av' ? (info.audio ? this.hasAudio : this.hasVideo && this.isAsync !== false) : true))
      .sort((a, z) => a.info.name.localeCompare(z.info.name));
  }

  inSection(id) {
    return this.filters.filter((f) => this.sectionOf(f) === id);
  }

  selectedIn(id) {
    const f = this.filters.find((x) => x.filterName === this.selected);
    return f && this.sectionOf(f) === id ? f : null;
  }

  missing(f) {
    return this.kinds.length > 0 && !this.kinds.includes(f.filterKind);
  }

  // ---------------- drawing

  rowAttrs(f) {
    const selected = f.filterName === this.selected;
    return {
      'data-filter': f.filterName,
      class: ['flt-row', selected && 'selected', !f.filterEnabled && 'off', this.missing(f) && 'missing'].filter(Boolean).join(' '),
      'aria-current': selected ? 'true' : null,
      ondblclick: (e) => !e.target.closest('button, input') && this.rename(f),
    };
  }

  renderRow(f) {
    const t = this.t;
    const info = infoOf(f.filterKind);
    const on = !!f.filterEnabled;
    return [
      // on/off: colour + icon + word
      h('button', { type: 'button', class: ['flt-toggle', on ? 'on' : 'off'], 'aria-pressed': String(on),
        'aria-label': on ? t('Turn off {name}', { name: f.filterName }) : t('Turn on {name}', { name: f.filterName }),
        'data-tip': on ? t('On: click to turn it off') : t('Off: click to turn it on'),
        onclick: () => this.setEnabled(f, !on) }, icon(on ? 'eye' : 'eye-off', { size: 16 }), h('span', {}, on ? t('On') : t('Off'))),
      h('span', { class: 'flt-name', title: f.filterName }, h('span', { class: 'flt-name-text' }, f.filterName),
        h('span', { class: 'flt-kind' }, t(info.name))),
      this.missing(f) ? ui.statusPill('warn', t('Not on server'), { 'data-tip': t(NOT_ON_SERVER) }) : null,
    ];
  }

  rowMenu(f) {
    const t = this.t;
    const list = this.inSection(this.sectionOf(f));
    const at = list.indexOf(f);
    return [
      { label: f.filterEnabled ? t('Turn off') : t('Turn on'), icon: f.filterEnabled ? 'eye-off' : 'eye', onselect: () => this.setEnabled(f, !f.filterEnabled) },
      { label: t('Rename'), onselect: () => this.rename(f) },
      '-',
      { label: t('Move Up'), icon: 'up', disabled: at <= 0, onselect: () => this.move(f, -1) },
      { label: t('Move Down'), icon: 'down', disabled: at >= list.length - 1, onselect: () => this.move(f, 1) },
      '-',
      { label: t('Copy'), onselect: () => this.copy(f) },
      { label: t('Paste'), disabled: !hasCopiedFilters(this.ctx), onselect: () => this.paste() },
      '-',
      { label: t('Remove'), icon: 'trash', danger: true, onselect: () => this.remove(f) },
    ];
  }

  renderLists() {
    const shown = this.sectionsShown();
    for (const id of ['av', 'fx']) {
      const sec = this.sections[id];
      sec.el.hidden = !shown[id];
      // never redraw under a finger: a drag in progress, or a name being typed
      if (sec.list.el.classList.contains('is-dragging') || this.renaming) {
        this.redrawLater = true;
        continue;
      }
      const items = this.inSection(id);
      sec.list.update(items);
      const sel = this.selectedIn(id);
      sec.removeBtn.disabled = !sel;
      sec.upBtn.disabled = !sel || items.indexOf(sel) <= 0;
      sec.downBtn.disabled = !sel || items.indexOf(sel) >= items.length - 1;
      sec.addBtn.disabled = this.kinds.length > 0 && !this.kindsFor(id).length;
    }
    this.copyAllBtn.disabled = this.filters.length === 0;
  }

  renderDetailHead() {
    const f = this.filters.find((x) => x.filterName === this.selected);
    const name = this.detail.querySelector('.flt-detail-name');
    if (f && name) name.textContent = f.filterName;
  }

  renderDetail() {
    const t = this.t;
    this.settleForm();
    const f = this.filters.find((x) => x.filterName === this.selected);
    this.detailFor = f ? f.filterName : null;
    if (!f) {
      this.detail.replaceChildren(ui.empty({ icon: 'filters', title: this.filters.length ? t('Choose a filter') : t('No filters yet'),
        text: this.filters.length ? t('Its properties show here.') : t('Use Add filter to put one on this source.') }));
      return;
    }
    const info = infoOf(f.filterKind);
    const missing = this.missing(f);
    const formHost = h('div', { class: 'flt-form' });
    // ui.append skips null (replaceChildren would print "null")
    this.detail.replaceChildren();
    ui.append(this.detail, [
      h('header', { class: 'flt-detail-head' },
        h('div', { class: 'flt-detail-title' }, h('h3', { class: 'flt-detail-name' }, f.filterName), h('p', { class: 'flt-kind' }, t(info.name))),
        h('div', { class: 'flt-detail-actions' },
          ui.button({ label: t('Rename'), size: 'sm', class: 'flt-rename-btn', onclick: () => this.rename(f) }),
          ui.button({ label: t('Copy'), size: 'sm', class: 'flt-copy-btn', onclick: () => this.copy(f) }),
          ui.button({ label: t('Remove'), size: 'sm', variant: 'danger', icon: 'trash', class: 'flt-remove-btn', onclick: () => this.remove(f) }))),
      missing ? h('p', { class: 'flt-banner', role: 'note' }, icon('warn', { size: 16 }), h('span', {}, t(NOT_ON_SERVER))) : null,
      formHost,
      missing ? null : h('div', { class: 'flt-detail-foot' },
        ui.button({ label: t('Defaults'), size: 'sm', icon: 'refresh', class: 'flt-defaults', onclick: () => this.defaults(f) })),
    ]);
    this.drawForm(formHost, f, missing);
  }

  async drawForm(host, f, missing) {
    const t = this.t;
    if (missing) {
      host.replaceChildren(h('p', { class: 'flt-dim' }, t('Its settings stay as they are, and come back on a CTD OBS that has this filter.')));
      return;
    }
    host.replaceChildren(ui.skeleton({ lines: 3 }));
    const mount = typeof this.ctx.ui?.mountFilterProperties === 'function' ? this.ctx.ui.mountFilterProperties
      : (await loadSharedForm())?.mountFilterProperties;
    if (this.closed || f.filterName !== this.selected || !host.isConnected) return;
    if (mount) {
      try {
        this.form = await mount(host, this.ctx, this.sourceName, f.filterName);
        if (this.closed || f.filterName !== this.selected) this.settleForm();
        return;
      } catch {
        this.form = null; // W6's form said why in the pane; fall through to the plain form
      }
    }
    const defaults = await this.defaultsFor(f.filterKind);
    if (this.closed || f.filterName !== this.selected || !host.isConnected) return;
    const settings = f.filterSettings || {};
    fallbackForm(host, {
      properties: formProperties(f.filterKind, settings, defaults), settings, defaults, t,
      onChange: (key, value) => {
        f.filterSettings = { ...f.filterSettings, [key]: value };
        this.queueSettings(f.filterName, { [key]: value });
      },
    });
  }

  settleForm() {
    const form = this.form;
    this.form = null;
    if (!form) return;
    Promise.resolve(form.settle && form.settle()).catch(() => {}).finally(() => form.destroy && form.destroy());
  }

  async defaultsFor(kind) {
    this.defaultCache = this.defaultCache || new Map();
    if (this.defaultCache.has(kind)) return this.defaultCache.get(kind);
    let d = {};
    try {
      d = (await this.obs.call('GetSourceFilterDefaultSettings', { filterKind: kind })).defaultFilterSettings || {};
    } catch {
      // an unknown kind: just its own settings
    }
    this.defaultCache.set(kind, d);
    return d;
  }

  updatePasteButton() {
    const n = getClip(this.ctx).length;
    this.pasteBtn.disabled = n === 0;
    this.pasteBtn.querySelector('.btn-label').textContent = n > 1 ? this.t('Paste ({n})', { n }) : this.t('Paste');
  }

  focusRow(name) {
    const li = this.modal.el.querySelector(`.flt-row[data-filter="${CSS.escape(name || '')}"]`);
    if (li) li.focus();
  }

  // ---------------- doing

  async select(name, focus = false) {
    if (name === this.selected && this.detailFor === name) {
      if (focus) this.focusRow(name);
      return;
    }
    // W6's form saves as you go; settle() rejects when OBS refused a value: stay on this filter so it can be fixed
    if (this.form && this.form.settle) {
      try {
        await this.form.settle();
      } catch {
        this.renderLists();
        ui.toast(this.t('Fix the property marked in “{name}” first.', { name: this.detailFor || '' }), 'error');
        return;
      }
    }
    this.flushSettings();
    this.selected = name;
    this.renderLists();
    this.renderDetail();
    if (focus) this.focusRow(name);
    else if (phone()) (this.hasVideo ? this.preview : this.detail).scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  openKindMenu(section, anchor) {
    const t = this.t;
    const kinds = this.kindsFor(section);
    const r = anchor.getBoundingClientRect();
    const items = kinds.length ? kinds.map(({ kind, info }) => {
      const off = unavailableKinds.has(kind);
      return { label: off ? `${t(info.name)} (${t('not available on a server')})` : t(info.name), disabled: off, onselect: () => this.add(kind) };
    }) : [{ label: t('No filters of this type on this server'), disabled: true }];
    ui.openMenu(items, { x: r.left, y: r.bottom + 4, back: anchor, label: t('Add filter') });
    const menu = document.querySelector('.menu');
    if (menu) {
      menu.classList.add('flt-kind-menu');
      menu.dataset.section = section;
      [...menu.querySelectorAll('.menu-item')].forEach((b, i) => kinds[i] && (b.dataset.kind = kinds[i].kind));
    }
  }

  // a name for the new filter: OBS's own name for the kind, numbered if taken
  askName(kind) {
    const t = this.t;
    const info = infoOf(kind);
    return new Promise((resolve) => {
      const input = h('input', { type: 'text', class: 'input flt-new-name', value: uniqueName(t(info.name), this.filters.map((f) => f.filterName)),
        autocomplete: 'off', spellcheck: false, 'data-autofocus': '' });
      const err = h('p', { class: 'flt-err', role: 'alert' });
      let answer = null;
      const submit = () => {
        const v = input.value.trim();
        const problem = !v ? t('A name is needed.') : this.filters.some((f) => f.filterName === v) ? t('This source already has a filter with that name.') : '';
        if (problem) {
          err.textContent = problem;
          input.setAttribute('aria-invalid', 'true');
          input.focus();
          return;
        }
        answer = v;
        m.close(true);
      };
      input.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), submit()));
      const m = ui.modal({
        title: t('Add filter: {kind}', { kind: t(info.name) }),
        body: h('div', { class: 'flt-ask' }, ui.field({ label: t('Name'), control: input }), err),
        size: 'sm',
        actions: [ui.button({ label: t('Cancel'), onclick: () => m.close(false), attrs: { 'data-cancel': '' } }),
          ui.button({ label: t('Add filter'), variant: 'primary', onclick: submit, attrs: { 'data-confirm': '' } })],
        onclose: () => resolve(answer),
      });
      m.el.classList.add('flt-name-dialog');
      input.select();
    });
  }

  async add(kind) {
    const info = infoOf(kind);
    const name = await this.askName(kind);
    if (!name || this.closed) return;
    try {
      await this.obs.call('CreateSourceFilter', { sourceName: this.sourceName, filterName: name, filterKind: kind });
    } catch (err) {
      // listed but can't be made here (no GPU, no desktop): say so, and keep saying so in the picker
      if (err.code === 700 || err.code === 607 || /creat|support|gpu|unavailable/i.test(err.message || '')) {
        unavailableKinds.add(kind);
        ui.toast(`${this.t(info.name)}: ${this.t(NOT_ON_SERVER)}`, 'error');
      } else ui.toast(`${this.t('Add filter')}: ${err.message}`, 'error');
      return;
    }
    this.selected = name;
    await this.loadFilters();
    this.focusRow(name);
  }

  // rename in place, in the row: Enter or leaving the field saves, Esc cancels (and only that: not the window)
  rename(f) {
    if (!f || this.renaming) return;
    const li = this.modal.el.querySelector(`.flt-row[data-filter="${CSS.escape(f.filterName)}"]`);
    if (!li) return;
    const t = this.t;
    this.renaming = f.filterName;
    const input = h('input', { type: 'text', class: 'input flt-rename', value: f.filterName, spellcheck: false, autocomplete: 'off',
      'aria-label': t('New name for {name}', { name: f.filterName }) });
    const err = h('span', { class: 'flt-err', role: 'alert' });
    li.querySelector('.flt-name').replaceWith(h('span', { class: 'flt-name editing' }, input, err));
    for (const type of ['click', 'dblclick', 'pointerdown']) input.addEventListener(type, (e) => e.stopPropagation());
    let done = false;
    // the shell closes the top layer on Esc in the capture phase: catch it first while typing
    const escCatcher = (e) => {
      if (e.key === 'Escape' && e.target === input) {
        e.stopPropagation();
        e.preventDefault();
        finish(false);
      }
    };
    window.addEventListener('keydown', escCatcher, true);
    const stop = () => {
      done = true;
      this.renaming = null;
      window.removeEventListener('keydown', escCatcher, true);
    };
    const finish = async (commit, fromBlur = false) => {
      if (done) return;
      const v = input.value.trim();
      const taken = v !== f.filterName && this.filters.some((x) => x.filterName === v);
      if (commit && v && v !== f.filterName && !taken) {
        stop();
        this.flushSettings();
        try {
          await this.call('SetSourceFilterName', { sourceName: this.sourceName, filterName: f.filterName, newFilterName: v }, t('Rename'));
          if (this.selected === f.filterName) this.selected = v;
        } catch {
          // the toast said why; the old name stays
        }
        await this.loadFilters();
        this.renderDetailHead();
        this.focusRow(this.selected);
        return;
      }
      if (commit && !fromBlur && (taken || !v)) {
        err.textContent = taken ? t('This source already has a filter with that name.') : t('A name is needed.');
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      stop();
      this.renderLists();
      this.focusRow(f.filterName);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation(); // not the list's keys (Alt+arrows, Enter)
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      }
    });
    input.addEventListener('blur', () => finish(true, true));
    input.focus();
    input.select();
  }

  async remove(f) {
    if (!f) return;
    const t = this.t;
    const ok = await ui.confirm({
      title: t('Remove filter?'), confirmLabel: t('Remove filter'), danger: true,
      text: t('Remove “{filter}” from “{source}”? Its settings are lost.', { filter: f.filterName, source: this.sourceName }),
    });
    if (!ok || this.closed) return;
    this.pending.delete(f.filterName);
    if (this.detailFor === f.filterName) this.settleForm();
    try {
      await this.call('RemoveSourceFilter', { sourceName: this.sourceName, filterName: f.filterName }, t('Remove'));
    } catch {
      return;
    }
    const list = this.inSection(this.sectionOf(f));
    const i = list.indexOf(f);
    const next = list[i + 1] || list[i - 1] || this.filters.find((x) => x !== f);
    this.selected = next ? next.filterName : null;
    await this.loadFilters();
    this.focusRow(this.selected);
  }

  async setEnabled(f, on) {
    f.filterEnabled = on;
    this.renderLists();
    try {
      await this.call('SetSourceFilterEnabled', { sourceName: this.sourceName, filterName: f.filterName, filterEnabled: on }, this.t('Filter'));
    } catch {
      await this.loadFilters();
    }
  }

  // within its own list: by one (Move up/down), or to a position (drag, Alt+arrows)
  async move(f, delta, toPos) {
    if (!f) return;
    const list = this.inSection(this.sectionOf(f));
    const from = list.indexOf(f);
    const to = Math.min(list.length - 1, toPos ?? from + delta);
    if (to < 0 || to === from) return;
    // the global index of the filter at that spot: OBS moves ours there and shifts the rest
    const filterIndex = list[to].filterIndex;
    const all = this.filters.filter((x) => x !== f);
    all.splice(all.indexOf(list[to]) + (to > from ? 1 : 0), 0, f);
    this.filters = all;
    this.selected = f.filterName;
    this.renderLists();
    this.focusRow(f.filterName);
    try {
      await this.call('SetSourceFilterIndex', { sourceName: this.sourceName, filterName: f.filterName, filterIndex }, this.t('Move'));
    } catch {
      // the reload puts it back as OBS has it
    }
    await this.loadFilters();
    this.focusRow(f.filterName);
  }

  queueSettings(filterName, data) {
    const p = this.pending.get(filterName) || { data: {} };
    Object.assign(p.data, data);
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.sendSettings(filterName), SETTINGS_DEBOUNCE_MS);
    this.pending.set(filterName, p);
  }

  async sendSettings(filterName) {
    const p = this.pending.get(filterName);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(filterName);
    try {
      await this.obs.call('SetSourceFilterSettings', { sourceName: this.sourceName, filterName, filterSettings: p.data, overlay: true });
    } catch (err) {
      ui.toast(`${this.t('Filter properties')}: ${err.message}`, 'error');
    }
  }

  flushSettings() {
    for (const name of [...this.pending.keys()]) this.sendSettings(name);
  }

  async defaults(f) {
    const t = this.t;
    const ok = await ui.confirm({ title: t('Reset to defaults?'), confirmLabel: t('Reset to defaults'),
      text: t('Put every property of “{name}” back to its default.', { name: f.filterName }) });
    if (!ok || this.closed) return;
    if (this.form && this.detailFor === f.filterName && this.form.resetDefaults) {
      await ui.attempt(() => this.form.resetDefaults(), t('Defaults'));
      return;
    }
    this.pending.delete(f.filterName);
    const d = await this.defaultsFor(f.filterKind);
    try {
      await this.call('SetSourceFilterSettings', { sourceName: this.sourceName, filterName: f.filterName, filterSettings: d, overlay: false }, t('Defaults'));
    } catch {
      return;
    }
    f.filterSettings = { ...d };
    this.renderDetail();
  }

  copy(f) {
    setClip(this.ctx, [{ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled, filterSettings: { ...f.filterSettings } }]);
    this.updatePasteButton();
    ui.toast(this.t('Copied “{name}”', { name: f.filterName }), 'ok');
  }

  copyAll() {
    if (!this.filters.length) return;
    setClip(this.ctx, this.filters.map((f) => ({ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled,
      filterSettings: { ...f.filterSettings } })));
    this.updatePasteButton();
    ui.toast(this.t('Copied {what} from {name}', { what: plural(this.ctx, this.filters.length), name: this.sourceName }), 'ok');
  }

  // what was copied, onto this source: new names where taken; a kind this source can't have is skipped
  async paste() {
    if (!getClip(this.ctx).length) return { added: 0, skipped: [] };
    this.flushSettings();
    const r = await pasteCore(this.ctx, {
      sourceName: this.sourceName, sourceType: this.sourceType, hasAudio: this.hasAudio, hasVideo: this.hasVideo || this.sectionsShown().fx, isAsync: this.isAsync,
      taken: this.filters.map((f) => f.filterName), kinds: this.kinds,
    });
    if (r.last) this.selected = r.last;
    await this.loadFilters();
    ui.toast(pasteMessage(this.ctx, r, this.sourceName), r.skipped.length ? 'error' : 'ok');
    return r;
  }

  // keys on a row (the list does arrows, Enter and Alt+arrows): F2 renames, Delete removes
  onKey(e) {
    if (e.target.matches?.('input, textarea, select')) return;
    const li = e.target.closest?.('.flt-row');
    if (!li || e.target !== li) return;
    const f = this.filters.find((x) => x.filterName === li.dataset.filter);
    if (!f) return;
    if (e.key === 'F2') {
      e.preventDefault();
      this.rename(f);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.remove(f);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.altKey) {
      // the list moves the focus; the selection follows it, as in OBS
      setTimeout(() => {
        const to = document.activeElement?.closest?.('.flt-row');
        if (to && to !== li) this.select(to.dataset.filter, true);
      });
    }
  }
}

// ------------------------------------------------------------------ the panel
// The Filters drawer (side rail; More on a phone): every source and scene with how many filters it has; choose one
// to open its Filters window. Sources and Scenes menus open the window straight away.

export const panel = {
  id: 'filters',
  title: 'Filters',
  icon: 'filters',
  area: 'nav',
  order: 30,
  mount(el, ctx) {
    const { obs, t } = ctx;
    const row = (name, type) => ({ name, type, count: null });
    const list = ui.list({
      id: 'filters-sources',
      label: t('Sources and scenes'),
      key: (s) => `${s.type}:${s.name}`,
      empty: ui.empty({ icon: 'filters', title: t('No sources or scenes yet') }),
      rowAttrs: (s) => ({ 'data-source': s.name, 'data-type': s.type }),
      render: (s) => [
        icon(s.type === 'scene' ? 'scenes' : 'sources', { size: 16 }),
        h('span', { class: 'name' }, s.name),
        s.count ? ui.badge(plural(ctx, s.count)) : null,
      ],
      onActivate: (s) => openFilters(ctx, { sourceName: s.name, sourceType: s.type }),
      menu: (s) => filterMenuItems(ctx, { sourceName: s.name, sourceType: s.type }),
    });
    el.append(h('p', { class: 'flt-drawer-hint' }, t('Choose a source or scene to edit its filters. Right-click a source or scene for Copy Filters and Paste Filters.')), list.el);
    const load = async () => {
      try {
        const [inputs, scenes] = await Promise.all([obs.call('GetInputList'), obs.call('GetSceneList')]);
        const items = [
          ...(inputs.inputs || []).map((i) => row(i.inputName, 'input')),
          ...[...(scenes.scenes || [])].sort((a, z) => z.sceneIndex - a.sceneIndex).map((s) => row(s.sceneName, 'scene')),
        ];
        list.update(items);
        await Promise.all(items.map(async (s) => {
          s.count = ((await obs.call('GetSourceFilterList', { sourceName: s.name }).catch(() => ({}))).filters || []).length;
        }));
        list.update(items);
      } catch {
        // offline: the shell shows the banner
      }
    };
    obs.onConnect(load);
    for (const e of ['InputCreated', 'InputRemoved', 'InputNameChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged',
      'SourceFilterCreated', 'SourceFilterRemoved']) obs.on(e, load);
  },
};
