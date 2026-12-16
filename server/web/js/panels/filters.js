// CTD OBS Web: the Filters window (lane W2), at parity with OBS's own.
//
// One window per source (an input or a scene), with OBS's two lists:
//   Audio/Video Filters  audio filters and async video filters (inputs only)
//   Effect Filters       video effect filters (sources with video, and scenes)
// Add (kind picker), rename, remove (asks first), show/hide, reorder (drag or Move up/down), copy and paste,
// a settings form, Defaults, and a live picture of the source with its filters applied.
//
// Opening it:
//   import { openFilters } from './panels/filters.js';
//   openFilters(ctx, { sourceName, sourceType: 'input' | 'scene' });
// or, from anywhere without importing this module (Sources and Scenes context menus, the Mixer's menu):
//   document.dispatchEvent(new CustomEvent('ctd:open-filters', { detail: { sourceName, sourceType } }));
// Copy Filters / Paste Filters for the same menus (no window; a toast says what happened):
//   'ctd:copy-filters' { sourceName }   'ctd:paste-filters' { sourceName, sourceType }
//   or copyFilters(ctx, { sourceName }), pasteFilters(ctx, { sourceName, sourceType }), hasCopiedFilters(ctx) to grey out Paste.
// The events work once the panel is mounted.
//
// Every bit of text from OBS goes in with textContent, never as HTML.

const FILTER_EVENTS = [
  'SourceFilterCreated', 'SourceFilterRemoved', 'SourceFilterNameChanged', 'SourceFilterListReindexed',
  'SourceFilterEnableStateChanged', 'SourceFilterSettingsChanged',
];
const PREVIEW_MS = 1000;
const SETTINGS_DEBOUNCE_MS = 150;
const NOT_ON_SERVER = 'Not available on a server: this filter needs a GPU or desktop features this server doesn\'t have.';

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

// ------------------------------------------------------------------ little helpers

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const ch of children.flat()) {
    if (ch === undefined || ch === null || ch === false) continue;
    el.append(ch instanceof Node ? ch : document.createTextNode(String(ch)));
  }
  return el;
}

// small line icons (currentColor), decorative: every icon sits next to a word
const ICONS = {
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  plus: 'M12 5v14M5 12h14',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  copy: 'M8 8h11v11H8zM5 16V5h11',
  paste: 'M8 4h8v3H8zM6 6H5v15h14V6h-1',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z',
  eyeOff: 'M3 3l18 18M10.6 6.1A10 10 0 0112 6c6 0 10 6 10 6a17 17 0 01-3.2 3.8M6.6 6.6C3.8 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 004.4-1',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  close: 'M6 6l12 12M18 6L6 18',
  reset: 'M4 12a8 8 0 108-8H8M8 1v6h6',
  warn: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  check: 'M5 12l5 5L20 7',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'flt-icon');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name] || '');
  svg.append(p);
  return svg;
}

const tr = (ctx, text) => (ctx && typeof ctx.t === 'function' ? ctx.t(text) : text);

function toast(ctx, text, bad = false) {
  // the open window sits above the page's toasts (top layer): say it in the window too
  if (current?.status) {
    const st = current.status;
    st.replaceChildren(icon(bad ? 'warn' : 'check'), h('span', {}, `${bad ? tr(ctx, 'Problem') : tr(ctx, 'Done')}: ${text}`));
    st.className = `flt-status ${bad ? 'bad' : 'good'}`;
    st.hidden = false;
    clearTimeout(st.timer);
    st.timer = setTimeout(() => (st.hidden = true), 6000);
  }
  if (ctx?.ui && typeof ctx.ui.toast === 'function') return ctx.ui.toast(text, bad);
  const t = document.getElementById('toast');
  if (!t) return undefined;
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
  return undefined;
}

// a small modal on top of the Filters window: confirm, or ask for a name
function ask(ctx, { title, body, label, value, ok, danger, validate }) {
  return new Promise((resolve) => {
    const input = label !== undefined ? h('input', { type: 'text', value: value ?? '', required: true, class: 'flt-input', autocomplete: 'off', spellcheck: false }) : null;
    const err = h('p', { class: 'flt-err', role: 'alert' });
    const dlg = h('dialog', { class: 'flt-ask', 'aria-labelledby': 'flt-ask-title' });
    const okBtn = h('button', { type: 'submit', class: `flt-btn ${danger ? 'danger' : 'primary'}`, value: 'ok' }, ok);
    const form = h('form', { method: 'dialog' },
      h('h3', { id: 'flt-ask-title' }, title),
      body ? h('p', {}, body) : null,
      input ? h('label', { class: 'flt-field' }, h('span', {}, label), input) : null,
      err,
      h('div', { class: 'flt-ask-actions' },
        h('button', { type: 'button', class: 'flt-btn', onclick: () => dlg.close('cancel') }, tr(ctx, 'Cancel')), okBtn));
    form.addEventListener('submit', (e) => {
      if (input) {
        const v = input.value.trim();
        const problem = !v ? tr(ctx, 'A name is needed.') : validate ? validate(v) : '';
        if (problem) {
          e.preventDefault();
          err.textContent = problem;
          input.focus();
          return;
        }
      }
      dlg.returnValue = 'ok';
    });
    dlg.append(form);
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok' ? (input ? input.value.trim() : true) : null);
    });
    (document.querySelector('dialog.flt[open]') || document.body).append(dlg);
    dlg.showModal();
    if (input) {
      input.focus();
      input.select();
    } else okBtn.focus();
  });
}

// ------------------------------------------------------------------ the settings form
// The schema: W5's plugin request GetPropertiesSchema (OBS's own property list for the filter) when the server has it,
// else the kind table above plus the settings' own types (obs-websocket 5 has no property list for filters).
// The form: W6's shared ui/properties-form.js once it lands; the fallback below until then (or if it can't).
// Asked of W6: renderPropertiesForm(host, { schema, properties, settings, defaults, kind, onChange(key, value), onButton(name), t })
// where schema is W5's response (or null) and properties are this file's simplified form of it.
let sharedForm; // undefined: not tried; null: not there
async function loadSharedForm() {
  if (sharedForm !== undefined) return sharedForm;
  try {
    const mod = await import('../ui/properties-form.js');
    sharedForm = typeof mod.renderPropertiesForm === 'function' ? mod : null;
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

// W5's plugin schema (GetPropertiesSchema) as this form's properties: OBS's own property list, with visible/enabled
export function schemaToProps(properties = []) {
  const out = [];
  for (const p of properties) {
    if (p.visible === false) continue;
    const base = { key: p.name, label: p.description || p.name, help: p.longDescription || '', disabled: p.enabled === false };
    switch (p.type) {
      case 'bool': out.push({ ...base, type: 'bool' }); break;
      case 'int':
      case 'float':
        out.push({ ...base, type: 'number', min: p.min, max: p.max, step: p.step ?? (p.type === 'int' ? 1 : 0.01),
          unit: (p.suffix || '').trim(), slider: p.numberType === 'slider' });
        break;
      case 'text':
        if (p.textType === 'info') out.push({ ...base, type: 'info' });
        else out.push({ ...base, type: 'text', multiline: p.textType === 'multiline', password: p.textType === 'password' });
        break;
      case 'path': out.push({ ...base, type: 'text', path: true, help: base.help || 'A path on the server.' }); break;
      case 'list':
        out.push({ ...base, type: 'list', items: (p.items || []).map((i) => [i.value, i.name, i.enabled === false]), editable: p.listType === 'editable' });
        break;
      case 'color':
      case 'color_alpha': out.push({ ...base, type: 'color' }); break;
      case 'button': out.push({ ...base, type: 'button' }); break;
      case 'group': out.push({ ...base, type: 'group', props: schemaToProps(p.properties || []) }); break;
      // font, editable list, frame rate: nothing sensible to edit here yet; say so instead of a broken control
      default: out.push({ ...base, type: 'unsupported' });
    }
  }
  return out;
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
// lives as long as the page; W0's store keeps it across panels if it has one
let clipboard = []; // [{ filterName, filterKind, filterEnabled, filterSettings }]
const getClip = (ctx) => (ctx?.store && typeof ctx.store.get === 'function' ? ctx.store.get('filters.clipboard') || [] : clipboard);
const setClip = (ctx, list) => {
  clipboard = list;
  if (ctx?.store && typeof ctx.store.set === 'function') ctx.store.set('filters.clipboard', list);
};

// the plugin has no GetPropertiesSchema (an older CTD OBS): don't ask again
let noSchemaRequest = false;
// what a schema shows: which properties, visible/enabled, and their choices (not their values)
const schemaSig = (schema) => JSON.stringify((schema.properties || []).map(function walk(p) {
  return [p.name, p.type, p.visible, p.enabled, p.description, (p.items || []).map((i) => [i.value, i.name, i.enabled]), (p.properties || []).map(walk)];
}));

// kinds this server failed to create (a GPU or desktop feature it doesn't have)
const unavailableKinds = new Set();

// ------------------------------------------------------------------ copy and paste, with or without the window

function pasteMessage(ctx, { added, skipped }) {
  const msg = `${tr(ctx, 'Pasted')} ${added} ${added === 1 ? tr(ctx, 'filter') : tr(ctx, 'filters')}`;
  return skipped.length ? `${msg}; ${tr(ctx, 'skipped (not for this source)')}: ${skipped.join(', ')}` : msg;
}

async function pasteCore(ctx, obs, { sourceName, sourceType, hasAudio, hasVideo, taken, kinds }) {
  const names = [...taken];
  const skipped = [];
  let added = 0;
  let last = null;
  for (const item of getClip(ctx)) {
    const info = kindInfo(item.filterKind);
    // as OBS: audio and async video filters only on inputs that have sound / a picture; effects need a picture
    const fits = info.section === 'av' ? sourceType === 'input' && (info.audio ? hasAudio : hasVideo) : hasVideo;
    if (!fits || unavailableKinds.has(item.filterKind) || (kinds.length && !kinds.includes(item.filterKind))) {
      skipped.push(item.filterName);
      continue;
    }
    const filterName = uniqueName(item.filterName, names);
    try {
      await obs.call('CreateSourceFilter', { sourceName, filterName, filterKind: item.filterKind, filterSettings: item.filterSettings });
      if (!item.filterEnabled) await obs.call('SetSourceFilterEnabled', { sourceName, filterName, filterEnabled: false });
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

// does an input have sound, a picture? (a scene: a picture, no sound of its own in OBS's Filters)
async function sourceCaps(obs, sourceName, sourceType) {
  if (sourceType === 'scene') return { hasAudio: false, hasVideo: true };
  const [hasAudio, hasVideo] = await Promise.all([
    obs.call('GetInputMute', { inputName: sourceName }).then(() => true, () => false),
    obs.call('GetSourceScreenshot', { sourceName, imageFormat: 'jpg', imageWidth: 8 })
      .then(() => true, (err) => !(err.code === 602 || /video/i.test(err.message || ''))),
  ]);
  return { hasAudio, hasVideo };
}

export function hasCopiedFilters(ctx) {
  return getClip(ctx).length > 0;
}

// Copy Filters (Sources, Scenes and Mixer menus): every filter of the source; resolves to how many
export async function copyFilters(ctx, { sourceName }) {
  const r = await ctx.obs.call('GetSourceFilterList', { sourceName });
  const list = [...(r.filters || [])].sort((a, z) => a.filterIndex - z.filterIndex)
    .map((f) => ({ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled, filterSettings: { ...f.filterSettings } }));
  setClip(ctx, list);
  if (current) current.updatePasteButton();
  return list.length;
}

// Paste Filters: what was copied, onto this source; resolves to { added, skipped }
export async function pasteFilters(ctx, { sourceName, sourceType = 'input' }) {
  const type = sourceType === 'scene' ? 'scene' : 'input';
  if (current && current.sourceName === sourceName) {
    await current.paste();
    return null;
  }
  const [caps, list, kindList] = await Promise.all([
    sourceCaps(ctx.obs, sourceName, type),
    ctx.obs.call('GetSourceFilterList', { sourceName }),
    ctx.obs.call('GetSourceFilterKindList').catch(() => ({ sourceFilterKinds: [] })),
  ]);
  return pasteCore(ctx, ctx.obs, { sourceName, sourceType: type, ...caps,
    taken: (list.filters || []).map((f) => f.filterName), kinds: kindList.sourceFilterKinds || [] });
}

// ------------------------------------------------------------------ the window

let current = null; // the open window

export function closeFilters() {
  if (current) current.close();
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
    this.selected = null; // filter name
    this.hasVideo = true; // until a screenshot says otherwise
    this.hasAudio = this.sourceType === 'input';
    this.abort = new AbortController();
    this.timers = [];
    this.pendingSettings = new Map(); // filterName -> { timer, data }
    this.t = (text) => tr(ctx, text);
  }

  // ---------------- building

  async open() {
    const t = this.t;
    this.titleName = h('span', { class: 'flt-source' }, this.sourceName);
    this.previewImg = h('img', { alt: t('Live preview of the source with its filters'), class: 'flt-preview-img' });
    this.preview = h('figure', { class: 'flt-preview' }, this.previewImg,
      h('figcaption', {}, h('span', { class: 'flt-live-dot', 'aria-hidden': 'true' }), t('Live preview, with filters')));
    this.sections = {
      av: this.buildSection('av', t('Audio/Video Filters')),
      fx: this.buildSection('fx', t('Effect Filters')),
    };
    this.pasteBtn = h('button', { type: 'button', class: 'flt-btn', onclick: () => this.paste() }, icon('paste'), h('span', {}, t('Paste')));
    this.copyAllBtn = h('button', { type: 'button', class: 'flt-btn', onclick: () => this.copyAll() }, icon('copy'), h('span', {}, t('Copy all')));
    this.detail = h('section', { class: 'flt-detail', 'aria-live': 'polite' });
    this.dialog = h('dialog', { class: 'flt', 'aria-labelledby': 'flt-title', 'data-source': this.sourceName },
      h('header', { class: 'flt-head' },
        h('h2', { id: 'flt-title' }, icon('filter'), h('span', {}, t('Filters for')), ' ', this.titleName),
        h('button', { type: 'button', class: 'flt-btn icon-only flt-close', 'aria-label': t('Close'), onclick: () => this.close() }, icon('close'))),
      h('div', { class: 'flt-body' },
        h('div', { class: 'flt-lists' }, this.sections.av.el, this.sections.fx.el,
          h('div', { class: 'flt-clip' }, this.copyAllBtn, this.pasteBtn)),
        h('div', { class: 'flt-main' }, this.preview, this.detail)),
      h('footer', { class: 'flt-foot' },
        this.status = h('p', { class: 'flt-status', role: 'status', hidden: true }),
        h('button', { type: 'button', class: 'flt-btn primary', onclick: () => this.close() }, t('Close'))));
    this.dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    this.dialog.addEventListener('keydown', (e) => this.onKey(e));
    document.body.append(this.dialog);
    this.dialog.showModal();
    this.listen();
    this.updatePasteButton();
    if (this.sourceType === 'input') {
      this.hasAudio = await this.obs.call('GetInputMute', { inputName: this.sourceName }).then(() => true, () => false);
    }
    await Promise.all([this.loadKinds(), this.loadFilters()]);
    this.refreshPreview();
    this.timers.push(setInterval(() => this.refreshPreview(), PREVIEW_MS));
    return this;
  }

  buildSection(id, title) {
    const t = this.t;
    const list = h('ul', { class: 'flt-list', 'aria-label': title });
    const menu = h('div', { class: 'flt-menu', role: 'menu', hidden: true, 'aria-label': t('Add a filter') });
    const addBtn = h('button', { type: 'button', class: 'flt-btn add', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => this.toggleMenu(id) }, icon('plus'), h('span', {}, t('Add')));
    const removeBtn = h('button', { type: 'button', class: 'flt-btn icon-only', 'aria-label': t('Remove filter'), title: t('Remove'),
      onclick: () => this.remove(this.selectedIn(id)) }, icon('trash'));
    const upBtn = h('button', { type: 'button', class: 'flt-btn icon-only', 'aria-label': t('Move up'), title: t('Move up'),
      onclick: () => this.move(this.selectedIn(id), -1) }, icon('up'));
    const downBtn = h('button', { type: 'button', class: 'flt-btn icon-only', 'aria-label': t('Move down'), title: t('Move down'),
      onclick: () => this.move(this.selectedIn(id), 1) }, icon('down'));
    const empty = h('p', { class: 'flt-empty' }, id === 'av' ? t('No audio/video filters.') : t('No effect filters.'));
    const el = h('section', { class: 'flt-section', 'data-section': id },
      h('h3', {}, title), list, empty,
      h('div', { class: 'flt-tools', role: 'toolbar', 'aria-label': title }, h('div', { class: 'flt-add-wrap' }, addBtn, menu), removeBtn, upBtn, downBtn));
    return { el, list, menu, addBtn, removeBtn, upBtn, downBtn, empty };
  }

  listen() {
    const opts = { signal: this.abort.signal };
    const mine = (d) => d && (d.sourceName === this.sourceName);
    const reload = () => {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => this.loadFilters(), 60);
    };
    for (const type of FILTER_EVENTS) {
      this.obs.addEventListener(type, (e) => {
        const d = e.detail || {};
        if (!mine(d)) return;
        if (type === 'SourceFilterNameChanged' && d.oldFilterName === this.selected) this.selected = d.filterName;
        if (type === 'SourceFilterSettingsChanged') {
          // someone else changed it: follow, unless it's ours or the form is being typed in
          if (this.pendingSettings.has(d.filterName)) return;
          const f = this.filters.find((x) => x.filterName === d.filterName);
          if (f) f.filterSettings = d.filterSettings || f.filterSettings;
          if (d.filterName === this.selected && !this.detail.contains(document.activeElement)) this.renderDetail();
          return;
        }
        reload();
      }, opts);
    }
    for (const type of ['InputNameChanged', 'SceneNameChanged']) {
      this.obs.addEventListener(type, (e) => {
        const d = e.detail || {};
        const old = d.oldInputName ?? d.oldSceneName;
        if (old !== this.sourceName) return;
        this.sourceName = d.inputName ?? d.sceneName;
        this.titleName.textContent = this.sourceName;
        this.dialog.dataset.source = this.sourceName;
      }, opts);
    }
    for (const type of ['InputRemoved', 'SceneRemoved']) {
      this.obs.addEventListener(type, (e) => {
        const d = e.detail || {};
        if ((d.inputName ?? d.sceneName) !== this.sourceName) return;
        toast(this.ctx, `${this.sourceName}: ${this.t('the source was removed')}`, true);
        this.close();
      }, opts);
    }
    this.obs.addEventListener('ConnectionClosed', () => this.close(), opts);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.flushSettings();
    this.abort.abort();
    for (const tm of this.timers) clearInterval(tm);
    clearTimeout(this.reloadTimer);
    if (this.dialog.open) this.dialog.close();
    this.dialog.remove();
    if (current === this) current = null;
    if (this.returnFocus && document.contains(this.returnFocus)) this.returnFocus.focus();
  }

  // ---------------- data

  async call(type, data, what) {
    try {
      return await this.obs.call(type, data);
    } catch (err) {
      if (what) toast(this.ctx, `${what}: ${err.message}`, true);
      throw err;
    }
  }

  async loadKinds() {
    try {
      const r = await this.obs.call('GetSourceFilterKindList');
      this.kinds = r.sourceFilterKinds || [];
    } catch {
      this.kinds = [];
    }
    this.renderMenus();
  }

  async loadFilters() {
    if (this.closed) return;
    let r;
    try {
      r = await this.obs.call('GetSourceFilterList', { sourceName: this.sourceName });
    } catch (err) {
      toast(this.ctx, `${this.t('Filters')}: ${err.message}`, true);
      return;
    }
    if (this.closed) return;
    this.filters = [...(r.filters || [])].sort((a, z) => a.filterIndex - z.filterIndex);
    if (!this.filters.some((f) => f.filterName === this.selected)) this.selected = this.filters[0]?.filterName ?? null;
    this.renderLists();
    this.renderDetail();
  }

  async refreshPreview() {
    if (this.closed || !this.hasVideo || document.hidden || this.previewBusy) return;
    this.previewBusy = true;
    try {
      const r = await this.obs.call('GetSourceScreenshot', { sourceName: this.sourceName, imageFormat: 'jpg', imageWidth: 640, imageCompressionQuality: 70 });
      if (r.imageData && !this.closed) this.previewImg.src = r.imageData;
    } catch (err) {
      // an audio-only source has no picture: no preview, and no Effect Filters (as OBS)
      if (err.code === 602 || /video/i.test(err.message || '')) {
        this.hasVideo = false;
        this.renderLists();
        this.renderMenus();
      }
    } finally {
      this.previewBusy = false;
    }
  }

  // ---------------- what goes where

  sectionOf(f) {
    return kindInfo(f.filterKind).section;
  }

  sectionsShown() {
    // OBS: scenes have only Effect Filters; an audio-only source only Audio/Video Filters
    const has = (id) => this.filters.some((f) => this.sectionOf(f) === id);
    return {
      av: this.sourceType === 'input' || has('av'),
      fx: this.hasVideo || has('fx'),
    };
  }

  kindsFor(section) {
    return this.kinds
      .map((kind) => ({ kind, info: kindInfo(kind) }))
      .filter(({ info }) => !info.obsolete && info.section === section)
      .filter(({ info }) => (section === 'av' ? (info.audio ? this.hasAudio : this.hasVideo) : true))
      .sort((a, z) => a.info.name.localeCompare(z.info.name));
  }

  inSection(id) {
    return this.filters.filter((f) => this.sectionOf(f) === id);
  }

  selectedIn(id) {
    const f = this.filters.find((x) => x.filterName === this.selected);
    return f && this.sectionOf(f) === id ? f : null;
  }

  // ---------------- drawing

  renderMenus() {
    for (const id of ['av', 'fx']) {
      const sec = this.sections[id];
      const kinds = this.kindsFor(id);
      sec.menu.replaceChildren(...(kinds.length
        ? kinds.map(({ kind, info }) => {
          const off = unavailableKinds.has(kind);
          return h('button', { type: 'button', role: 'menuitem', class: `flt-menu-item${off ? ' off' : ''}`, 'data-kind': kind,
            'aria-disabled': off ? 'true' : null, title: off ? this.t(NOT_ON_SERVER) : null,
            onclick: () => (off ? toast(this.ctx, `${info.name}: ${this.t(NOT_ON_SERVER)}`, true) : this.add(kind)) },
          h('span', {}, this.t(info.name)), off ? h('small', { class: 'flt-note' }, icon('warn'), this.t('Not available on a server')) : null);
        })
        : [h('p', { class: 'flt-dim' }, this.t('No filters of this type on this server.'))]));
      sec.addBtn.disabled = !kinds.length && !this.kinds.length;
    }
  }

  toggleMenu(id, force) {
    for (const other of ['av', 'fx']) {
      const sec = this.sections[other];
      const show = other === id ? (force ?? sec.menu.hidden) : false;
      sec.menu.hidden = !show;
      sec.addBtn.setAttribute('aria-expanded', String(show));
      if (show) sec.menu.querySelector('[role=menuitem]:not([aria-disabled])')?.focus();
    }
  }

  renderLists() {
    // never redraw under a finger: an OBS event mid-drag waits until the drop
    if (this.dragging || this.renaming) {
      this.redrawAfterDrag = true;
      return;
    }
    const shown = this.sectionsShown();
    for (const id of ['av', 'fx']) {
      const sec = this.sections[id];
      sec.el.hidden = !shown[id];
      const items = this.inSection(id);
      sec.list.replaceChildren(...items.map((f, i) => this.renderItem(f, i, items.length)));
      sec.empty.hidden = items.length > 0;
      const sel = this.selectedIn(id);
      sec.removeBtn.disabled = !sel;
      sec.upBtn.disabled = !sel || items.indexOf(sel) <= 0;
      sec.downBtn.disabled = !sel || items.indexOf(sel) >= items.length - 1;
    }
    this.copyAllBtn.disabled = this.filters.length === 0;
  }

  renderItem(f, index) {
    const t = this.t;
    const info = kindInfo(f.filterKind);
    const missing = this.kinds.length > 0 && !this.kinds.includes(f.filterKind);
    const on = !!f.filterEnabled;
    const selected = f.filterName === this.selected;
    const toggle = h('button', {
      type: 'button', class: `flt-toggle ${on ? 'on' : 'off'}`, 'aria-pressed': String(on),
      'aria-label': `${on ? t('Hide') : t('Show')} ${f.filterName}`, title: on ? t('Filter on: click to turn it off') : t('Filter off: click to turn it on'),
      onclick: (e) => {
        e.stopPropagation();
        this.setEnabled(f, !on);
      },
    }, icon(on ? 'eye' : 'eyeOff'), h('span', {}, on ? t('On') : t('Off')));
    const grip = h('span', { class: 'flt-grip', 'aria-hidden': 'true', title: t('Drag to reorder') }, icon('grip'));
    grip.addEventListener('pointerdown', (e) => this.startDrag(e, f));
    const li = h('li', {
      'data-filter': f.filterName,
      class: `flt-item${selected ? ' selected' : ''}${on ? '' : ' disabled'}${missing ? ' missing' : ''}`,
      onclick: () => this.select(f.filterName),
      ondblclick: () => this.rename(f),
    }, grip, toggle,
    // the row's own button chooses the filter (a list of buttons: no controls nested in an option)
    h('button', { type: 'button', class: 'flt-name flt-pick', title: f.filterName, 'aria-current': selected ? 'true' : null,
      'aria-label': `${f.filterName}, ${t(info.name)}, ${on ? t('on') : t('off')}${missing ? `, ${t('not available on a server')}` : ''}` },
    h('span', { class: 'flt-name-text' }, f.filterName), h('small', { class: 'flt-kind' }, t(info.name))),
    missing ? h('span', { class: 'flt-badge warn', title: t(NOT_ON_SERVER) }, icon('warn'), t('Not on server')) : null);
    li.dataset.index = String(index);
    return li;
  }

  renderDetail() {
    const t = this.t;
    const f = this.filters.find((x) => x.filterName === this.selected);
    if (!f) {
      this.detail.replaceChildren(h('div', { class: 'flt-placeholder' }, icon('filter'),
        h('p', {}, this.filters.length ? t('Choose a filter to change its settings.') : t('No filters yet. Use Add to put one on this source.'))));
      return;
    }
    const info = kindInfo(f.filterKind);
    const missing = this.kinds.length > 0 && !this.kinds.includes(f.filterKind);
    const formHost = h('div', { class: 'flt-form' });
    this.detail.replaceChildren(
      h('header', { class: 'flt-detail-head' },
        h('div', {}, h('h3', { class: 'flt-detail-name' }, f.filterName), h('p', { class: 'flt-kind' }, t(info.name))),
        h('div', { class: 'flt-detail-actions' },
          h('button', { type: 'button', class: 'flt-btn', onclick: () => this.rename(f) }, icon('edit'), h('span', {}, t('Rename'))),
          h('button', { type: 'button', class: 'flt-btn', onclick: () => this.copy(f) }, icon('copy'), h('span', {}, t('Copy'))),
          h('button', { type: 'button', class: 'flt-btn danger', onclick: () => this.remove(f) }, icon('trash'), h('span', {}, t('Remove'))))),
      ...(missing ? [h('p', { class: 'flt-banner warn', role: 'note' }, icon('warn'), h('span', {}, t(NOT_ON_SERVER)))] : []),
      formHost,
      h('div', { class: 'flt-detail-foot' },
        h('button', { type: 'button', class: 'flt-btn', onclick: () => this.defaults(f) }, icon('reset'), h('span', {}, t('Defaults')))));
    this.drawForm(formHost, f, missing);
  }

  async drawForm(host, f, missing) {
    if (missing) {
      host.replaceChildren(h('p', { class: 'flt-dim' }, this.t('Its settings stay as they are, and come back on a CTD OBS that has this filter.')));
      return;
    }
    host.replaceChildren(h('p', { class: 'flt-dim' }, this.t('Loading…')));
    const schema = await this.schemaFor(f);
    if (this.closed || f.filterName !== this.selected) return;
    if (schema) {
      await this.drawSchema(host, f, schema);
      return;
    }
    const defaults = await this.defaultsFor(f.filterKind);
    if (this.closed || f.filterName !== this.selected) return;
    const settings = f.filterSettings || {};
    const properties = formProperties(f.filterKind, settings, defaults);
    const onChange = (key, value) => {
      f.filterSettings = { ...f.filterSettings, [key]: value };
      this.queueSettings(f.filterName, { [key]: value });
    };
    await this.renderForm(host, { schema: null, properties, settings, defaults, kind: f.filterKind, onChange });
  }

  // W5's schema: OBS's own properties for this filter, re-read after every change (a change can show, hide or
  // fill other properties, as OBS's modified callbacks do)
  async drawSchema(host, f, schema) {
    this.formSchemaSig = schemaSig(schema);
    const onChange = (key, value) => {
      f.filterSettings = { ...f.filterSettings, [key]: value };
      this.queueSettings(f.filterName, { [key]: value }, host);
    };
    const onButton = async (property) => {
      this.flushSettings();
      let r;
      try {
        r = await this.vendor('PressPropertiesButton', { target: 'filter', sourceName: this.sourceName, filterName: f.filterName, property });
      } catch (err) {
        toast(this.ctx, `${this.t('Filter settings')}: ${err.message}`, true);
        return;
      }
      if (!r.ok) {
        toast(this.ctx, `${this.t('Filter settings')}: ${r.error || this.t('the button didn\'t work')}`, true);
        return;
      }
      if (r.url && /^https?:\/\//i.test(r.url)) window.open(r.url, '_blank', 'noopener,noreferrer');
      this.schemaChanged(host, f, r);
    };
    await this.renderForm(host, {
      schema, properties: schemaToProps(schema.properties), settings: schema.settings || {}, defaults: schema.defaults || {},
      maskedKeys: schema.maskedKeys || [], kind: f.filterKind, onChange, onButton,
    });
  }

  // after a change: redraw only if what's shown changed (so a slider being dragged isn't redrawn under the finger)
  schemaChanged(host, f, schema) {
    if (!schema || !schema.properties || this.closed || f.filterName !== this.selected || !host.isConnected) return;
    if (schema.settings) f.filterSettings = schema.settings;
    if (schemaSig(schema) === this.formSchemaSig) return;
    const focused = document.activeElement && host.contains(document.activeElement) ? document.activeElement.id : null;
    this.drawSchema(host, f, schema).then(() => focused && document.getElementById(focused)?.focus());
  }

  async renderForm(host, opts) {
    const shared = await loadSharedForm();
    if (shared) {
      try {
        shared.renderPropertiesForm(host, { ...opts, t: this.t });
        return;
      } catch {
        // fall back
      }
    }
    fallbackForm(host, { ...opts, t: this.t });
  }

  async vendor(requestType, requestData) {
    const r = await this.obs.call('CallVendorRequest', { vendorName: 'ctd', requestType, requestData });
    return r.responseData || {};
  }

  // null: the plugin has no schema request (an older one), or it couldn't read this filter
  async schemaFor(f) {
    if (noSchemaRequest) return null;
    try {
      const r = await this.vendor('GetPropertiesSchema', { target: 'filter', sourceName: this.sourceName, filterName: f.filterName });
      return r.ok && Array.isArray(r.properties) ? r : null;
    } catch {
      noSchemaRequest = true;
      return null;
    }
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
    const clip = getClip(this.ctx);
    this.pasteBtn.disabled = clip.length === 0;
    this.pasteBtn.querySelector('span').textContent = clip.length > 1 ? `${this.t('Paste')} (${clip.length})` : this.t('Paste');
  }

  // ---------------- doing

  select(name, focus = false) {
    this.flushSettings();
    this.selected = name;
    this.renderLists();
    this.renderDetail();
    if (focus) this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(name)}"] .flt-pick`)?.focus();
    // a phone has the settings under the lists: bring them up
    else if (matchMedia('(max-width: 760px)').matches) {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      (this.hasVideo ? this.preview : this.detail).scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    }
  }

  async add(kind) {
    this.toggleMenu(null, false);
    const info = kindInfo(kind);
    const name = await ask(this.ctx, {
      title: this.t('Add filter'), label: this.t('Name'), ok: this.t('Add filter'),
      value: uniqueName(this.t(info.name), this.filters.map((f) => f.filterName)),
      validate: (v) => (this.filters.some((f) => f.filterName === v) ? this.t('This source already has a filter with that name.') : ''),
    });
    if (!name || this.closed) return;
    try {
      await this.obs.call('CreateSourceFilter', { sourceName: this.sourceName, filterName: name, filterKind: kind });
    } catch (err) {
      // a kind the server lists but can't make (no GPU, no desktop): say so, and keep saying so in the menu
      if (err.code === 700 || err.code === 607 || /creat|support|gpu|unavailable/i.test(err.message || '')) {
        unavailableKinds.add(kind);
        this.renderMenus();
        toast(this.ctx, `${this.t(info.name)}: ${this.t(NOT_ON_SERVER)}`, true);
      } else toast(this.ctx, `${this.t('Add filter')}: ${err.message}`, true);
      return;
    }
    this.selected = name;
    await this.loadFilters();
  }

  // rename in place, in the list row: Enter or leaving the field saves, Esc cancels
  rename(f) {
    if (!f || this.renaming) return;
    const li = this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(f.filterName)}"]`);
    if (!li) return;
    this.renaming = f.filterName;
    const input = h('input', { type: 'text', class: 'flt-input flt-rename', value: f.filterName, spellcheck: false, autocomplete: 'off',
      'aria-label': `${this.t('New name for')} ${f.filterName}` });
    const err = h('span', { class: 'flt-err', role: 'alert' });
    li.querySelector('.flt-name').replaceWith(h('span', { class: 'flt-name editing' }, input, err));
    for (const type of ['click', 'dblclick', 'pointerdown']) input.addEventListener(type, (e) => e.stopPropagation());
    let done = false;
    const stop = () => {
      done = true;
      this.renaming = null;
    };
    const finish = async (commit, fromBlur = false) => {
      if (done) return;
      const v = input.value.trim();
      const taken = v !== f.filterName && this.filters.some((x) => x.filterName === v);
      if (commit && v && v !== f.filterName && !taken) {
        stop();
        this.flushSettings();
        try {
          await this.call('SetSourceFilterName', { sourceName: this.sourceName, filterName: f.filterName, newFilterName: v }, this.t('Rename'));
          if (this.selected === f.filterName) this.selected = v;
        } catch {
          // the toast said why; the old name stays
        }
        await this.loadFilters();
        this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(this.selected || '')}"] .flt-pick`)?.focus();
        return;
      }
      if (commit && !fromBlur && (taken || !v)) {
        err.textContent = taken ? this.t('This source already has a filter with that name.') : this.t('A name is needed.');
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      stop();
      this.renderLists();
      this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(f.filterName)}"] .flt-pick`)?.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault(); // not the window's Esc
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true, true));
    input.focus();
    input.select();
  }

  async remove(f) {
    if (!f) return;
    const ok = await ask(this.ctx, {
      title: this.t('Remove filter?'), ok: this.t('Remove filter'), danger: true,
      body: `${this.t('Remove')} “${f.filterName}” ${this.t('from')} “${this.sourceName}”? ${this.t('Its settings are lost.')}`,
    });
    if (!ok || this.closed) return;
    this.pendingSettings.delete(f.filterName);
    try {
      await this.call('RemoveSourceFilter', { sourceName: this.sourceName, filterName: f.filterName }, this.t('Remove'));
    } catch {
      return;
    }
    const list = this.inSection(this.sectionOf(f));
    const i = list.indexOf(f);
    const next = list[i + 1] || list[i - 1] || this.filters.find((x) => x !== f);
    this.selected = next ? next.filterName : null;
    await this.loadFilters();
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

  // move within its own list: by one (up/down), or to a position (drag)
  async move(f, delta, toPos) {
    if (!f) return;
    const list = this.inSection(this.sectionOf(f));
    const from = list.indexOf(f);
    const to = toPos ?? from + delta;
    if (to < 0 || to >= list.length || to === from) return;
    // the global index of the filter now at that spot: OBS moves ours there and shifts the rest
    const filterIndex = list[to].filterIndex;
    // draw it moved straight away
    const all = this.filters.filter((x) => x !== f);
    all.splice(all.indexOf(list[to]) + (to > from ? 1 : 0), 0, f);
    this.filters = all;
    this.renderLists();
    this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(f.filterName)}"] .flt-pick`)?.focus();
    try {
      await this.call('SetSourceFilterIndex', { sourceName: this.sourceName, filterName: f.filterName, filterIndex }, this.t('Move'));
    } catch {
      // put it back as OBS has it
    }
    await this.loadFilters();
    this.dialog.querySelector(`.flt-item[data-filter="${CSS.escape(f.filterName)}"] .flt-pick`)?.focus();
  }

  queueSettings(filterName, data, schemaHost) {
    const p = this.pendingSettings.get(filterName) || { data: {} };
    Object.assign(p.data, data);
    if (schemaHost) p.schemaHost = schemaHost;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => this.sendSettings(filterName), SETTINGS_DEBOUNCE_MS);
    this.pendingSettings.set(filterName, p);
  }

  async sendSettings(filterName) {
    const p = this.pendingSettings.get(filterName);
    if (!p) return;
    clearTimeout(p.timer);
    this.pendingSettings.delete(filterName);
    try {
      if (p.schemaHost) {
        const r = await this.vendor('SetPropertiesSettings', { target: 'filter', sourceName: this.sourceName, filterName, settings: p.data });
        if (!r.ok) throw new Error(r.error || 'not saved');
        const f = this.filters.find((x) => x.filterName === filterName);
        if (f) this.schemaChanged(p.schemaHost, f, r);
      } else await this.obs.call('SetSourceFilterSettings', { sourceName: this.sourceName, filterName, filterSettings: p.data, overlay: true });
    } catch (err) {
      toast(this.ctx, `${this.t('Filter settings')}: ${err.message}`, true);
    }
  }

  flushSettings() {
    for (const name of [...this.pendingSettings.keys()]) this.sendSettings(name);
  }

  async defaults(f) {
    const ok = await ask(this.ctx, {
      title: this.t('Reset to defaults?'), ok: this.t('Reset to defaults'),
      body: `${this.t('Put every setting of')} “${f.filterName}” ${this.t('back to its default.')}`,
    });
    if (!ok || this.closed) return;
    this.pendingSettings.delete(f.filterName);
    const d = await this.defaultsFor(f.filterKind);
    try {
      await this.call('SetSourceFilterSettings', { sourceName: this.sourceName, filterName: f.filterName, filterSettings: d, overlay: false }, this.t('Defaults'));
    } catch {
      return;
    }
    await this.loadFilters();
  }

  copy(f) {
    setClip(this.ctx, [{ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled, filterSettings: { ...f.filterSettings } }]);
    this.updatePasteButton();
    toast(this.ctx, `${this.t('Copied')} “${f.filterName}”`);
  }

  copyAll() {
    if (!this.filters.length) return;
    setClip(this.ctx, this.filters.map((f) => ({ filterName: f.filterName, filterKind: f.filterKind, filterEnabled: f.filterEnabled,
      filterSettings: { ...f.filterSettings } })));
    this.updatePasteButton();
    toast(this.ctx, `${this.t('Copied')} ${this.filters.length} ${this.filters.length === 1 ? this.t('filter') : this.t('filters')}`);
  }

  // paste what was copied onto this source: new names where taken; a kind this source can't have is skipped
  async paste() {
    if (!getClip(this.ctx).length) return;
    this.flushSettings();
    const r = await pasteCore(this.ctx, this.obs, {
      sourceName: this.sourceName, sourceType: this.sourceType, hasAudio: this.hasAudio, hasVideo: this.hasVideo || this.sectionsShown().fx,
      taken: this.filters.map((f) => f.filterName), kinds: this.kinds,
    });
    if (r.last) this.selected = r.last;
    await this.loadFilters();
    this.renderMenus();
    toast(this.ctx, pasteMessage(this.ctx, r), r.skipped.length > 0);
  }

  // ---------------- drag to reorder (pointer events: mouse, pen and touch)

  startDrag(e, f) {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const sec = this.sections[this.sectionOf(f)];
    const li = e.target.closest('.flt-item');
    const items = [...sec.list.children];
    const from = items.indexOf(li);
    if (from < 0) return;
    const rects = items.map((x) => x.getBoundingClientRect());
    const startY = e.clientY;
    const pointerId = e.pointerId;
    // where the dragged row's middle is now, as a position in the list
    const spot = (clientY) => {
      const y = rects[from].top + rects[from].height / 2 + (clientY - startY);
      const i = rects.findIndex((r) => y < r.bottom);
      return i < 0 ? rects.length - 1 : i;
    };
    let to = from;
    this.dragging = true;
    li.classList.add('dragging');
    // listen on the document: the row may not keep the pointer, and nothing may redraw it mid-drag
    const ctl = new AbortController();
    const opts = { signal: ctl.signal };
    document.addEventListener('pointermove', (ev) => {
      if (ev.pointerId !== pointerId) return;
      li.style.transform = `translateY(${ev.clientY - startY}px)`;
      to = spot(ev.clientY);
      items.forEach((x, i) => {
        x.classList.toggle('drop-before', i === to && to < from);
        x.classList.toggle('drop-after', i === to && to > from);
      });
    }, opts);
    const end = (ev) => {
      if (ev.pointerId !== pointerId) return;
      ctl.abort();
      if (ev.type === 'pointerup') to = spot(ev.clientY);
      else to = from; // cancelled: nothing moves
      li.style.transform = '';
      li.classList.remove('dragging');
      items.forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      this.dragging = false;
      this.redrawAfterDrag = false;
      this.selected = f.filterName;
      // the filter as OBS last listed it (a reload may have come in during the drag)
      const fresh = this.filters.find((x) => x.filterName === f.filterName);
      const list = fresh ? this.inSection(this.sectionOf(fresh)) : [];
      if (fresh && to !== from) this.move(fresh, 0, Math.min(to, list.length - 1));
      else this.select(f.filterName, true);
    };
    document.addEventListener('pointerup', end, opts);
    document.addEventListener('pointercancel', end, opts);
  }

  // ---------------- keyboard: arrows choose, Alt+arrows move, F2 renames, Delete removes, Esc closes a menu

  onKey(e) {
    const menuOpen = ['av', 'fx'].find((id) => !this.sections[id].menu.hidden);
    if (menuOpen) {
      const items = [...this.sections[menuOpen].menu.querySelectorAll('[role=menuitem]')];
      const i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleMenu(null, false);
        this.sections[menuOpen].addBtn.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }
      return;
    }
    if (e.target.matches?.('input, textarea, select')) return;
    const li = e.target.closest?.('.flt-item');
    if (!li) return;
    const f = this.filters.find((x) => x.filterName === li.dataset.filter);
    if (!f) return;
    const list = this.inSection(this.sectionOf(f));
    const i = list.indexOf(f);
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey) {
      e.preventDefault();
      this.move(f, e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = list[i + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) this.select(next.filterName, true);
    } else if (e.key === 'F2') {
      e.preventDefault();
      this.rename(f);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.remove(f);
    }
  }
}

// ------------------------------------------------------------------ the panel
// A small dock: pick any source or scene and open its filters. It also answers 'ctd:open-filters' from the
// Sources and Scenes context menus and the Mixer's per-input menu.

export const panel = {
  id: 'filters',
  title: 'Filters',
  icon: 'filter',
  mount(el, ctx) {
    this.ctx = ctx;
    this.el = el;
    this.abort = new AbortController();
    document.addEventListener('ctd:open-filters', (e) => {
      const d = e.detail || {};
      openFilters(ctx, d).then((win) => {
        if (win && d.returnFocus) win.returnFocus = d.returnFocus;
      });
    }, { signal: this.abort.signal });
    document.addEventListener('ctd:copy-filters', async (e) => {
      const d = e.detail || {};
      try {
        const count = await copyFilters(ctx, d);
        toast(ctx, count ? `${tr(ctx, 'Copied')} ${count} ${count === 1 ? tr(ctx, 'filter') : tr(ctx, 'filters')} ${tr(ctx, 'from')} ${d.sourceName}`
          : `${d.sourceName} ${tr(ctx, 'has no filters to copy')}`, !count);
      } catch (err) {
        toast(ctx, `${tr(ctx, 'Copy filters')}: ${err.message}`, true);
      }
    }, { signal: this.abort.signal });
    document.addEventListener('ctd:paste-filters', async (e) => {
      const d = e.detail || {};
      if (!hasCopiedFilters(ctx)) return toast(ctx, tr(ctx, 'No filters copied yet. Use Copy Filters first.'), true);
      try {
        const r = await pasteFilters(ctx, d);
        if (r) toast(ctx, `${pasteMessage(ctx, r)} (${d.sourceName})`, r.skipped.length > 0);
      } catch (err) {
        toast(ctx, `${tr(ctx, 'Paste filters')}: ${err.message}`, true);
      }
      return undefined;
    }, { signal: this.abort.signal });
    const t = (x) => tr(ctx, x);
    const select = h('select', { class: 'flt-input', 'aria-label': t('Source or scene'), id: 'flt-dock-source' });
    const openBtn = h('button', { type: 'button', class: 'flt-btn', id: 'flt-dock-open', 'aria-haspopup': 'dialog', onclick: () => {
      const opt = select.selectedOptions[0];
      if (opt) openFilters(ctx, { sourceName: opt.value, sourceType: opt.dataset.type }).then((w) => w && (w.returnFocus = openBtn));
    } }, icon('filter'), h('span', {}, t('Edit filters')));
    const refresh = async () => {
      if (!ctx.obs) return;
      try {
        const [inputs, scenes] = await Promise.all([ctx.obs.call('GetInputList'), ctx.obs.call('GetSceneList')]);
        const keep = select.value;
        select.replaceChildren(
          h('optgroup', { label: t('Sources') }, (inputs.inputs || []).map((i) => h('option', { value: i.inputName, 'data-type': 'input' }, i.inputName))),
          h('optgroup', { label: t('Scenes') }, [...(scenes.scenes || [])].sort((a, z) => z.sceneIndex - a.sceneIndex)
            .map((sc) => h('option', { value: sc.sceneName, 'data-type': 'scene' }, sc.sceneName))));
        if (keep) select.value = keep;
        openBtn.disabled = !select.options.length;
      } catch {
        // not connected yet
      }
    };
    select.addEventListener('focus', refresh, { signal: this.abort.signal });
    el.replaceChildren(h('div', { class: 'flt-dock' }, select, openBtn));
    this.refresh = refresh;
    refresh();
  },
  unmount() {
    this.abort?.abort();
    closeFilters();
    this.el?.replaceChildren();
  },
};
