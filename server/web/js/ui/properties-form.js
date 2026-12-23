// CTD OBS Web: the one renderer behind every OBS Properties form (sources, filters, transitions, encoders, services).
// Lane W6. It renders the schema from the CTD plugin's GetPropertiesSchema (lane W5, plugins/ctd-live-source/docs/api.md),
// sends changes with SetPropertiesSettings (debounced, or on OK when the object defers updates, as OBS does), and
// re-renders from the schema that comes back, so visibility, enabled flags and list items follow the settings live.
//
// Uses the shell's component classes (css/components.css: field, input, select, toggle, slider, btn) and tokens only
// (css/lanes/w6.css). Everything from the server is shown as text, never as HTML. No inline style attributes
// (the page's CSP refuses them): styles are set through element.style.

export const PROPERTY_TYPES = [
  'bool', 'int', 'float', 'text', 'path', 'list', 'color', 'color_alpha', 'button', 'font', 'editable_list',
  'frame_rate', 'group',
];
// how a set secret reads back (8 × U+2022); sending it back unchanged is ignored by the plugin
export const MASK = '\u2022'.repeat(8);
export const FONT_FLAGS = { bold: 1, italic: 2, underline: 4, strikeout: 8 };

const DEBOUNCE = { text: 400, number: 150, now: 0 };
const COMMON_FONTS = [
  'Sans Serif', 'Serif', 'Monospace', 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono', 'Liberation Sans',
  'Liberation Serif', 'Liberation Mono', 'Noto Sans', 'Noto Serif', 'Noto Sans Mono', 'Roboto', 'Open Sans', 'Inter',
  'Chakra Petch',
];

let formCount = 0;
let stylesAdded = false;

// The page links css/lanes/w6.css (index.html); this adds it when a module is used on a page without it.
export function ensureStyles() {
  if (stylesAdded || typeof document === 'undefined') return;
  stylesAdded = true;
  if (document.querySelector('link[href$="css/lanes/w6.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../../css/lanes/w6.css', import.meta.url).href;
  document.head.append(link);
}

// --- the vendor requests (one place: the contract is lane W5's) -----------------------------------------------------

// target: { target: 'input'|'filter'|'transition'|'output'|'encoder'|'service', sourceName?, filterName?, name?,
//           outputName?, audioTrack? }
export function propertiesApi(obs) {
  const checked = async (type, data) => {
    const r = await obs.vendor(type, data);
    if (r && r.ok === false) throw new Error(r.error || `${type} failed`);
    return r || {};
  };
  return {
    get: (target) => checked('GetPropertiesSchema', { ...target }),
    // extra: { replace, revertEdit, endEdit } (ctd-obs-plugin #82)
    set: (target, settings, extra = {}) => checked('SetPropertiesSettings', { ...target, settings, ...extra }),
    press: (target, property) => checked('PressPropertiesButton', { ...target, property }),
    list: (req) => checked('ListDirectory', req),
    revealKey: (name) => checked('RevealStreamKey', name ? { name } : {}),
  };
}

export function normalizeSchema(r) {
  const s = r && (r.schema || r);
  if (!s || !Array.isArray(s.properties)) return null;
  const masked = new Set((s.maskedKeys || []).map((k) => (typeof k === 'string' ? k : k && k.name)).filter(Boolean));
  return {
    properties: s.properties,
    settings: { ...(s.settings || {}) },
    defaults: { ...(s.defaults || {}) },
    deferUpdate: !!s.deferUpdate,
    kind: s.kind || '',
    masked,
    roots: Array.isArray(s.roots) ? s.roots : [],
  };
}

// --- value helpers -------------------------------------------------------------------------------------------------

// OBS colours are 0xAABBGGRR integers.
export function intToRgba(v) {
  const n = Number(v) >>> 0;
  return { r: n & 0xff, g: (n >>> 8) & 0xff, b: (n >>> 16) & 0xff, a: (n >>> 24) & 0xff };
}
export function rgbaToInt({ r, g, b, a = 255 }) {
  return a * 0x1000000 + (b << 16) + (g << 8) + r;
}
const hex2 = (n) => n.toString(16).padStart(2, '0');
export function intToHex(v, alpha = false) {
  const { r, g, b, a } = intToRgba(v);
  return `#${hex2(r)}${hex2(g)}${hex2(b)}${alpha ? hex2(a) : ''}`.toUpperCase();
}
export function hexToInt(hex, alphaFallback = 255) {
  const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(String(hex).trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return rgbaToInt({ r: n >> 16, g: (n >> 8) & 0xff, b: n & 0xff, a: m[2] ? parseInt(m[2], 16) : alphaFallback });
}

// "Images (*.png *.jpg);;All Files (*.*)" → [{ label, patterns: ['*.png', '*.jpg'] }]
export function parseFilter(filter) {
  if (!filter) return [];
  return String(filter)
    .split(';;')
    .map((part) => {
      const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(part.trim());
      return m ? { label: part.trim(), patterns: m[2].split(/\s+/).filter(Boolean) } : null;
    })
    .filter(Boolean);
}
export function matchesPatterns(name, patterns) {
  if (!patterns || !patterns.length || patterns.includes('*') || patterns.includes('*.*')) return true;
  const lower = name.toLowerCase();
  return patterns.some((p) => {
    const re = new RegExp(`^${p.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    return re.test(lower);
  });
}

// frame rates: OBS's { numerator, denominator } (W5 ranges use { num, den })
const fpsOf = (o) => {
  if (!o || typeof o !== 'object') return 0;
  const n = o.numerator ?? o.num;
  const d = o.denominator ?? o.den;
  return n && d ? n / d : 0;
};

function decimals(step) {
  const s = String(step ?? 1);
  return s.includes('.') ? s.split('.')[1].length : 0;
}
function clampNumber(v, prop) {
  let n = Number(v);
  if (v === '' || !Number.isFinite(n)) return null;
  if (prop.min !== undefined) n = Math.max(prop.min, n);
  if (prop.max !== undefined) n = Math.min(prop.max, n);
  if (prop.type === 'int') n = Math.round(n);
  else n = Number(n.toFixed(Math.max(decimals(prop.step), 0) + 2));
  return n;
}
function fromFormat(raw, format) {
  if (format === 'int') return parseInt(raw, 10);
  if (format === 'float') return parseFloat(raw);
  if (format === 'bool') return raw === 'true' || raw === true;
  return String(raw);
}
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- a tiny DOM helper (dataset objects, no style attributes) ------------------------------------------------------

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

// --- the form ------------------------------------------------------------------------------------------------------

/**
 * A live properties form for one OBS object.
 *   obs     ctx.obs (anything with vendor(type, data))
 *   target  the selector sent with every request, e.g. { target: 'input', sourceName: 'Camera' }
 *   opts    { t, scroller (element whose scroll position to keep), onError(err), onChange(schema), pickFile(opts),
 *             adapt(schema) → { hide: [names], keep: [names] } | null: properties this form never shows, and settings
 *             the Defaults button leaves as they are (a setting someone else owns, e.g. Relay's overlay address) }
 * Returns { el, load(), settle(), resetDefaults(), revert(), destroy(), schema, dirty, deferred }.
 */
export function createPropertiesForm(obs, target, opts = {}) {
  ensureStyles();
  const api = opts.api || propertiesApi(obs);
  const tr = (s, vars) => {
    const out = opts.t ? opts.t(s, vars) : s;
    return typeof out === 'string' && out ? out : s;
  };
  const uid = `pf${++formCount}`;
  const el = h('div', { class: 'pf-form', dataset: { pf: uid } });
  const pickFile = opts.pickFile
    || ((o) => import('./file-picker.js').then((m) => m.pickPath(api, { roots: schema ? schema.roots : [], ...o, t: tr })));

  let schema = null;
  let original = null; // the settings when the form opened: Cancel sends these back
  let pending = {};
  let timer = null;
  let seq = 0;
  let inflight = Promise.resolve();
  let sent = false; // anything reached OBS since the form opened
  let composing = false;
  let renderQueued = false;
  let destroyed = false;
  let structureKey = '';
  let shown = {}; // the effective values the controls show right now
  const fieldErrors = new Map(); // property name → message from OBS, shown under that field
  // Secrets (passwords, stream keys) typed into the form are held here and only sent on OK, so a Cancel never has to
  // put one back (Lucia, 2026-12-16).
  let heldSecrets = {};
  let editId = null; // W5's edit snapshot: Cancel puts the object back exactly as it was, secrets included

  const effective = (sc) => ({ ...sc.defaults, ...sc.settings });
  const value = (name) => {
    if (!schema) return undefined;
    if (Object.prototype.hasOwnProperty.call(schema.settings, name)) return schema.settings[name];
    return schema.defaults[name];
  };
  const secretNames = (props, out = new Set()) => {
    for (const p of props || []) {
      if (p.type === 'text' && p.textType === 'password') out.add(p.name);
      if (p.type === 'group') secretNames(p.properties, out);
    }
    return out;
  };
  const isSecret = (name) => !!schema && (schema.masked.has(name) || secretNames(schema.properties).has(name));
  const allNames = (props, out = new Set()) => {
    for (const p of props || []) {
      out.add(p.name);
      if (p.type === 'group') allNames(p.properties, out);
    }
    return out;
  };

  function reportError(err) {
    if (opts.onError) opts.onError(err);
    else console.warn('[properties]', err && err.message);
  }

  // A control changed: keep it locally, then send it (batched, debounced; or on OK when OBS defers updates).
  //   rerender: the change alters other controls (a checkable group), so the next schema is always drawn.
  function change(name, v, delay = DEBOUNCE.now, { rerender = false } = {}) {
    if (destroyed || !schema) return;
    schema.settings[name] = v;
    if (!rerender) shown[name] = v;
    if (isSecret(name)) {
      heldSecrets[name] = v; // goes out with OK, never live
      return;
    }
    pending[name] = v;
    if (fieldErrors.delete(name)) clearFieldError(name);
    clearTimeout(timer);
    timer = null;
    // Deferred (OBS sends these on OK): nothing reaches the object yet, but the schema for the edited settings is
    // asked for in kind mode, so visibility and lists still follow the form.
    timer = setTimeout(schema.deferUpdate ? previewDeferred : flush, delay);
  }

  function previewDeferred() {
    timer = null;
    if (!schema || !schema.kind) {
      render();
      return;
    }
    const mine = ++seq;
    const edited = { ...schema.settings };
    inflight = api
      .get({ target: target.target, kind: schema.kind, settings: edited })
      .then((r) => {
        if (mine !== seq || timer || destroyed) return;
        const next = normalizeSchema(r);
        if (!next) return;
        // keep the object's own flags and secrets: only the properties come from the preview
        apply({ ...r, deferUpdate: true, kind: schema.kind, settings: { ...edited }, defaults: schema.defaults,
          maskedKeys: [...schema.masked].map((name) => ({ name })), roots: schema.roots });
      })
      .catch(() => {}); // a preview that fails just leaves the form as it is
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!Object.keys(pending).length) return inflight;
    const changes = pending;
    pending = {};
    const mine = ++seq;
    sent = true;
    inflight = api
      .set(target, changes)
      .then((r) => {
        if (mine === seq && !timer && !Object.keys(pending).length) apply(r);
      })
      .catch((err) => showError(err));
    return inflight;
  }

  // "<prop> is outside the server's folders" → under that field; anything else → the form's error line
  function showError(err) {
    const msg = (err && err.message) || String(err);
    const names = schema ? allNames(schema.properties) : new Set();
    const m = /^(\S+)\s/.exec(msg);
    if (m && names.has(m[1])) {
      fieldErrors.set(m[1], msg);
      showFieldError(m[1]);
      return;
    }
    reportError(err);
  }
  function showFieldError(name) {
    const row = el.querySelector(`[data-prop="${cssEscape(name)}"]`);
    if (!row) {
      reportError(new Error(fieldErrors.get(name)));
      return;
    }
    clearFieldError(name);
    const id = `${uid}-${name}-error`;
    row.append(h('p', { class: 'pf-field-error', id, role: 'alert' },
      h('span', { class: 'pf-err-icon', 'aria-hidden': 'true', text: '!' }), h('span', { text: fieldErrors.get(name) })));
    const control = row.querySelector('[data-role="value"]');
    if (control) {
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-errormessage', id);
    }
  }
  function clearFieldError(name) {
    const row = el.querySelector(`[data-prop="${cssEscape(name)}"]`);
    if (!row) return;
    row.querySelectorAll(':scope > .pf-field-error').forEach((e) => e.remove());
    const control = row.querySelector('[data-role="value"]');
    if (control) {
      control.removeAttribute('aria-invalid');
      control.removeAttribute('aria-errormessage');
    }
  }

  // opts.adapt: what this form leaves out and leaves alone, asked again for every schema
  let hidden = new Set();
  let kept = new Set();
  function adapt(next) {
    const rule = (opts.adapt && opts.adapt(next)) || {};
    const was = [...hidden].join('\n');
    hidden = new Set(rule.hide || []);
    kept = new Set(rule.keep || []);
    return was !== [...hidden].join('\n');
  }

  function apply(r) {
    const next = normalizeSchema(r);
    if (!next || destroyed) return;
    if (adapt(next)) structureKey = ''; // what is left out changed: draw again
    const key = JSON.stringify(next.properties);
    const eff = effective(next);
    const valuesSame = Object.keys({ ...eff, ...shown }).every((k) => sameValue(eff[k], shown[k]));
    schema = next;
    if (opts.onChange) opts.onChange(schema);
    // nothing a control shows changed: leave the DOM (and the user's caret) alone
    if (key === structureKey && valuesSame) return;
    structureKey = key;
    render();
  }

  function render() {
    if (composing) {
      renderQueued = true;
      return;
    }
    renderQueued = false;
    shown = effective(schema);
    const scroller = opts.scroller || el;
    const scrollTop = scroller.scrollTop;
    const active = document.activeElement;
    let focus = null;
    if (active && el.contains(active)) {
      const row = active.closest('[data-prop]');
      focus = {
        prop: row && row.dataset.prop,
        role: active.dataset.role,
        value: 'value' in active ? active.value : undefined,
        start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
        end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
      };
    }

    const frag = document.createDocumentFragment();
    const visible = schema.properties.filter((p) => p.visible !== false && !hidden.has(p.name) && PROPERTY_TYPES.includes(p.type));
    if (!visible.length) frag.append(h('p', { class: 'pf-empty', text: tr('No properties available') }));
    else renderList(schema.properties, frag, false, 0);
    el.replaceChildren(frag);
    for (const name of fieldErrors.keys()) showFieldError(name);

    if (focus && focus.prop) {
      const row = el.querySelector(`[data-prop="${cssEscape(focus.prop)}"]`);
      const next = row && row.querySelector(`[data-role="${cssEscape(focus.role || '')}"]`);
      if (next && !next.disabled) {
        // a field the user is still typing in keeps what they typed
        if (focus.value !== undefined && focus.prop in pending && 'value' in next) next.value = focus.value;
        next.focus({ preventScroll: true });
        if (focus.start !== null && typeof next.setSelectionRange === 'function') {
          try {
            next.setSelectionRange(focus.start, focus.end);
          } catch {
            // not a text control
          }
        }
      }
    }
    scroller.scrollTop = scrollTop;
  }

  el.addEventListener('compositionstart', () => {
    composing = true;
  });
  el.addEventListener('compositionend', () => {
    composing = false;
    if (renderQueued) render();
  });

  function renderList(props, parent, parentDisabled, depth) {
    for (const p of props) {
      if (p.visible === false || hidden.has(p.name)) continue;
      if (!PROPERTY_TYPES.includes(p.type)) continue; // "invalid" and unknown types are left out, never shown broken
      parent.append(renderProp(p, parentDisabled || p.enabled === false, depth));
    }
  }

  // data-key="<object>-<property>" on each property's main control: the shell's settings convention, a stable hook
  // for other lanes and their tests (opts.keyPrefix overrides the object part)
  const keyPrefix = opts.keyPrefix || target.outputName || target.name || target.filterName || target.sourceName || target.kind || 'pf';

  // label above, control, help text under (docs/ctd/web-ui-review.md U-7)
  function field(p, disabled, labelFor, control, { label = true, wide = false } = {}) {
    const hintId = p.longDescription ? `${uid}-${p.name}-hint` : null;
    const row = h('div', {
      class: ['field', 'pf-row', `pf-type-${p.type}`, disabled && 'pf-disabled', wide && 'pf-wide'],
      dataset: { prop: p.name },
    },
    label ? h(labelFor ? 'label' : 'span', {
      class: 'field-label', for: labelFor, id: `${uid}-${p.name}-label`, text: p.description || p.name,
    }) : null,
    control,
    hintId ? h('span', { class: 'field-hint pf-hint', id: hintId, text: p.longDescription }) : null);
    const main = row.querySelector('[data-role="value"]');
    if (main) main.dataset.key = `${keyPrefix}-${p.name}`;
    if (hintId) {
      for (const c of row.querySelectorAll('input, select, textarea, button')) {
        const prev = c.getAttribute('aria-describedby');
        c.setAttribute('aria-describedby', prev ? `${prev} ${hintId}` : hintId);
      }
    }
    return row;
  }

  function renderProp(p, disabled, depth) {
    const id = `${uid}-${p.name}`;
    switch (p.type) {
      case 'bool': {
        const control = h('label', { class: 'toggle pf-toggle-row' },
          h('input', {
            type: 'checkbox', role: 'switch', id, checked: !!value(p.name), disabled, dataset: { role: 'value' },
            onchange: (e) => change(p.name, e.target.checked),
          }),
          h('span', { class: 'toggle-track', 'aria-hidden': 'true' }, h('span', { class: 'toggle-thumb' })),
          h('span', { class: 'toggle-label', text: p.description || p.name }));
        return field(p, disabled, null, control, { label: false });
      }
      case 'int':
      case 'float':
        return renderNumber(p, id, disabled);
      case 'text':
        return renderText(p, id, disabled);
      case 'path':
        return renderPath(p, id, disabled);
      case 'list':
        return renderListProp(p, id, disabled);
      case 'color':
      case 'color_alpha':
        return renderColor(p, id, disabled);
      case 'button': {
        const btn = h('button', {
          type: 'button', id, class: 'btn btn-secondary pf-button', disabled, dataset: { role: 'value' },
          text: p.description || p.name, onclick: () => pressButton(p),
        });
        if (p.buttonType === 'url') btn.append(h('span', { class: 'pf-ext', 'aria-hidden': 'true', text: ' ↗' }));
        return field(p, disabled, null, btn, { label: false });
      }
      case 'font':
        return renderFont(p, id, disabled);
      case 'editable_list':
        return renderEditableList(p, id, disabled);
      case 'frame_rate':
        return renderFrameRate(p, id, disabled);
      case 'group':
        return renderGroup(p, id, disabled, depth);
      default:
        return document.createComment(p.type);
    }
  }

  function renderNumber(p, id, disabled) {
    const isFloat = p.type === 'float';
    const step = p.step || (isFloat ? 0.01 : 1);
    const v = Number(value(p.name) ?? 0);
    const fmt = (n) => (isFloat ? Number(n).toFixed(decimals(step)) : String(n));
    const commit = (raw, delay) => {
      const n = clampNumber(raw, p);
      if (n !== null) change(p.name, n, delay);
    };
    const number = h('input', {
      type: 'number', id, class: 'input input-number', inputmode: isFloat ? 'decimal' : 'numeric', min: p.min, max: p.max,
      step, value: fmt(v), disabled, dataset: { role: 'value' },
      oninput: (e) => {
        const slider = e.target.closest('.pf-row').querySelector('[data-role="slider"]');
        if (slider && e.target.value !== '') slider.value = e.target.value;
        if (e.target.value !== '') commit(e.target.value, DEBOUNCE.number);
      },
      onchange: (e) => {
        const n = clampNumber(e.target.value, p);
        if (n === null) {
          e.target.value = fmt(value(p.name) ?? 0);
          return;
        }
        e.target.value = fmt(n);
        commit(n, DEBOUNCE.now);
      },
    });
    const parts = [];
    if (p.numberType === 'slider' && p.min !== undefined && p.max !== undefined) {
      parts.push(h('input', {
        type: 'range', class: 'slider pf-slider', min: p.min, max: p.max, step, value: v, disabled,
        'aria-label': p.description || p.name, dataset: { role: 'slider' },
        oninput: (e) => {
          const num = e.target.closest('.pf-row').querySelector('[data-role="value"]');
          if (num) num.value = fmt(e.target.value);
          commit(e.target.value, DEBOUNCE.number);
        },
      }));
    }
    const suffix = p.suffix ? p.suffix.trim() : '';
    parts.push(h('span', { class: 'input-unit pf-number-wrap' }, number, suffix ? h('span', { class: 'unit pf-suffix', text: suffix }) : null));
    return field(p, disabled, id, h('div', { class: 'pf-number-group' }, parts));
  }

  function renderText(p, id, disabled) {
    const textType = p.textType || 'default';
    if (textType === 'info') {
      const kind = p.infoType === 'warning' || p.infoType === 'error' ? p.infoType : 'info';
      const extra = value(p.name);
      const box = h('div', {
        class: ['pf-info', `pf-info-${kind}`, (p.wordWrap === false || p.infoWordWrap === false) && 'pf-nowrap'],
        role: kind === 'error' ? 'alert' : 'note',
      },
      h('span', { class: 'pf-info-icon', 'aria-hidden': 'true', text: kind === 'info' ? 'i' : '!' }),
      h('div', { class: 'pf-info-text' },
        h('span', { text: p.description || '' }),
        typeof extra === 'string' && extra ? h('span', { class: 'pf-info-extra', text: extra }) : null));
      return h('div', { class: 'pf-row pf-type-info', dataset: { prop: p.name } }, box);
    }
    if (textType === 'password') return renderSecret(p, id, disabled);
    const common = {
      id, disabled, dataset: { role: 'value' }, spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => change(p.name, e.target.value, DEBOUNCE.text),
      onchange: (e) => change(p.name, e.target.value, DEBOUNCE.now),
    };
    if (textType === 'multiline') {
      const ta = h('textarea', { ...common, class: ['input', 'pf-textarea'], rows: 4 });
      ta.value = value(p.name) ?? '';
      return field(p, disabled, id, ta, { wide: true });
    }
    return field(p, disabled, id, h('input', {
      ...common, type: 'text', class: 'input', value: value(p.name) ?? '',
    }));
  }

  // Passwords and stream keys: always type=password. A saved one reads back as the mask and is never put in the
  // page; type to replace it. Show reveals what was typed, or (stream key only) asks RevealStreamKey.
  function renderSecret(p, id, disabled) {
    const v = value(p.name);
    const saved = v === MASK || (schema.masked.has(p.name) && v !== '' && v !== undefined);
    const canReveal = target.target === 'service' && p.name === 'key';
    const input = h('input', {
      type: 'password', id, class: 'input', disabled, dataset: { role: 'value' }, autocomplete: 'new-password',
      spellcheck: 'false', value: saved ? '' : (v ?? ''),
      placeholder: saved ? tr('Saved. Type to replace it') : '',
      oninput: (e) => change(p.name, e.target.value, DEBOUNCE.text),
      onchange: (e) => change(p.name, e.target.value, DEBOUNCE.now),
    });
    const btn = h('button', {
      type: 'button', class: 'btn btn-secondary pf-reveal', disabled,
      'aria-pressed': 'false', 'aria-controls': id, dataset: { role: 'reveal' }, text: tr('Show'),
      onclick: async (e) => {
        const b = e.currentTarget;
        const inp = b.parentElement.querySelector('input');
        const show = inp.type === 'password';
        if (show && saved && !inp.value) {
          if (!canReveal) {
            // other secrets can only be replaced, never read back
            inp.placeholder = tr('Saved and hidden: type to replace it');
            return;
          }
          try {
            const r = await api.revealKey(target.name);
            inp.value = r.key || '';
          } catch (err) {
            showError(err);
            return;
          }
        }
        inp.type = show ? 'text' : 'password';
        b.setAttribute('aria-pressed', String(show));
        b.textContent = show ? tr('Hide') : tr('Show');
      },
    });
    return field(p, disabled, id, h('div', { class: 'input-secret pf-inline' }, input, btn));
  }

  function renderPath(p, id, disabled) {
    const input = h('input', {
      type: 'text', id, class: 'input', disabled, value: value(p.name) ?? '', dataset: { role: 'value' },
      spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => change(p.name, e.target.value, DEBOUNCE.text),
      onchange: (e) => change(p.name, e.target.value, DEBOUNCE.now),
    });
    const browse = h('button', {
      type: 'button', class: 'btn btn-secondary', disabled, dataset: { role: 'browse' }, text: tr('Browse…'),
      'aria-label': `${tr('Browse for')} ${p.description || p.name}`,
      onclick: async () => {
        const current = value(p.name) || '';
        const picked = await pickFile({
          mode: p.pathType === 'directory' ? 'directory' : p.pathType === 'save' || p.pathType === 'file_save' ? 'save' : 'file',
          filter: p.filter,
          path: current,
          dir: current ? undefined : p.defaultPath,
          title: p.description || p.name,
        });
        if (picked) {
          const box = el.querySelector(`[data-prop="${cssEscape(p.name)}"] [data-role="value"]`);
          if (box) box.value = picked;
          change(p.name, picked, DEBOUNCE.now);
        }
      },
    });
    return field(p, disabled, id, h('div', { class: 'pf-inline' }, input, browse));
  }

  function renderListProp(p, id, disabled) {
    const items = p.items || [];
    const off = (it) => it.enabled === false || it.disabled === true;
    const current = value(p.name);
    const format = p.format || 'string';
    if (p.listType === 'editable') {
      const listId = `${id}-options`;
      const input = h('input', {
        type: 'text', id, class: 'input', list: listId, disabled, value: current ?? '', dataset: { role: 'value' },
        autocomplete: 'off',
        oninput: (e) => change(p.name, fromFormat(e.target.value, format), DEBOUNCE.text),
        onchange: (e) => change(p.name, fromFormat(e.target.value, format), DEBOUNCE.now),
      });
      const dl = h('datalist', { id: listId }, items.filter((it) => !off(it)).map((it) => h('option', { value: String(it.value), text: it.name })));
      return field(p, disabled, id, h('div', { class: 'pf-inline' }, input, dl));
    }
    if (p.listType === 'radio') {
      const group = h('div', { class: 'pf-radios', role: 'radiogroup', 'aria-labelledby': `${uid}-${p.name}-label` },
        items.map((it, i) => h('label', { class: 'pf-radio' },
          h('input', {
            type: 'radio', name: id, value: String(it.value), checked: sameValue(it.value, current),
            disabled: disabled || off(it), dataset: { role: i === 0 ? 'value' : `radio-${i}` },
            onchange: () => change(p.name, it.value),
          }),
          h('span', { text: it.name }))));
      return field(p, disabled, null, group);
    }
    const select = h('select', {
      id, class: 'select', disabled: disabled || !items.length, dataset: { role: 'value' },
      onchange: (e) => {
        const it = items[Number(e.target.value)];
        if (it) change(p.name, it.value);
      },
    });
    let found = false;
    items.forEach((it, i) => {
      const sel = !found && (sameValue(it.value, current) || (format !== 'string' && String(it.value) === String(current)));
      if (sel) found = true;
      select.append(h('option', { value: String(i), disabled: off(it), text: it.name, selected: sel }));
    });
    if (!found) {
      // the saved value isn't offered (a device that went away): say so rather than silently picking another
      const missing = current !== undefined && current !== null && current !== '';
      const text = missing ? `${String(current)} (${tr('not available')})` : items.length ? tr('Choose…') : tr('Nothing to choose');
      const opt = h('option', { value: '', disabled: true, text });
      opt.selected = true;
      select.prepend(opt);
    }
    return field(p, disabled, id, select);
  }

  function renderColor(p, id, disabled) {
    const alpha = p.type === 'color_alpha';
    const v = value(p.name) ?? 0xffffffff;
    const rgba = intToRgba(v);
    const paint = (rowEl, int) => {
      const fill = rowEl.querySelector('.pf-swatch-fill');
      const c = intToRgba(int);
      if (fill) fill.style.background = `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a / 255})`;
    };
    const currentAlpha = () => (alpha ? intToRgba(value(p.name) ?? 0xffffffff).a : 255);
    const picker = h('input', {
      type: 'color', id, class: 'pf-color', disabled, value: intToHex(v).toLowerCase(), dataset: { role: 'value' },
      'aria-label': `${p.description || p.name}: ${tr('pick a colour')}`,
      oninput: (e) => {
        const rowEl = e.target.closest('.pf-row');
        const int = hexToInt(e.target.value, currentAlpha());
        rowEl.querySelector('[data-role="hex"]').value = intToHex(int, alpha);
        paint(rowEl, int);
        change(p.name, int, DEBOUNCE.number);
      },
    });
    const hex = h('input', {
      type: 'text', class: 'input pf-hex', disabled, value: intToHex(v, alpha), dataset: { role: 'hex' },
      'aria-label': `${p.description || p.name}: ${alpha ? tr('hex, with opacity') : tr('hex')}`, maxlength: alpha ? 9 : 7,
      spellcheck: 'false', autocomplete: 'off',
      onchange: (e) => {
        const rowEl = e.target.closest('.pf-row');
        const int = hexToInt(e.target.value, currentAlpha());
        if (int === null) {
          e.target.value = intToHex(value(p.name) ?? 0xffffffff, alpha);
          return;
        }
        e.target.value = intToHex(int, alpha);
        rowEl.querySelector('[data-role="value"]').value = intToHex(int).toLowerCase();
        const alphaEl = rowEl.querySelector('[data-role="alpha"]');
        if (alphaEl) alphaEl.value = String(intToRgba(int).a);
        paint(rowEl, int);
        change(p.name, int);
      },
    });
    const parts = [picker, hex];
    if (alpha) {
      // a swatch over a checkerboard shows the see-through colour, which the native picker can't
      const fill = h('span', { class: 'pf-swatch-fill' });
      fill.style.background = `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${rgba.a / 255})`;
      parts.unshift(h('span', { class: 'pf-swatch', 'aria-hidden': 'true' }, fill));
      parts.push(h('label', { class: 'pf-alpha' }, h('span', { text: tr('Opacity') }), h('input', {
        type: 'range', class: 'slider', min: 0, max: 255, step: 1, value: rgba.a, disabled, dataset: { role: 'alpha' },
        'aria-label': `${p.description || p.name}: ${tr('opacity')}`,
        oninput: (e) => {
          const rowEl = e.target.closest('.pf-row');
          const int = rgbaToInt({ ...intToRgba(value(p.name) ?? 0xffffffff), a: Number(e.target.value) });
          rowEl.querySelector('[data-role="hex"]').value = intToHex(int, true);
          paint(rowEl, int);
          change(p.name, int, DEBOUNCE.number);
        },
      })));
    }
    return field(p, disabled, id, h('div', { class: 'pf-color-group' }, parts));
  }

  function renderFont(p, id, disabled) {
    const f = { face: 'Sans Serif', style: 'Regular', size: 72, flags: 0, ...(value(p.name) || {}) };
    const set = (patch, delay = DEBOUNCE.now) => {
      const next = { ...f, ...(value(p.name) || {}), ...patch };
      change(p.name, next, delay);
      const rowEl = el.querySelector(`[data-prop="${cssEscape(p.name)}"]`);
      if (rowEl) styleSample(rowEl.querySelector('.pf-font-sample'), next);
    };
    const faces = Array.isArray(p.faces) && p.faces.length ? p.faces : COMMON_FONTS;
    const listId = `${id}-faces`;
    const face = h('input', {
      type: 'text', id, class: 'input', list: listId, disabled, value: f.face, dataset: { role: 'value' },
      autocomplete: 'off', oninput: (e) => set({ face: e.target.value }, DEBOUNCE.text),
    });
    const styles = Array.isArray(p.styles) && p.styles.length ? p.styles : ['Regular', 'Bold', 'Italic', 'Bold Italic'];
    const style = h('select', {
      class: 'select', disabled, dataset: { role: 'style' }, 'aria-label': `${p.description || p.name}: ${tr('style')}`,
      onchange: (e) => set({ style: e.target.value }),
    }, (styles.includes(f.style) ? styles : [f.style, ...styles]).map((s) => h('option', { value: s, text: s, selected: s === f.style })));
    const size = h('input', {
      type: 'number', class: 'input input-number', min: 1, max: 1024, step: 1, value: f.size, disabled, inputmode: 'numeric',
      dataset: { role: 'size' }, 'aria-label': `${p.description || p.name}: ${tr('size')}`,
      onchange: (e) => {
        const n = Math.min(1024, Math.max(1, Math.round(Number(e.target.value) || f.size)));
        e.target.value = n;
        set({ size: n });
      },
    });
    const flagBtn = (key, label, glyph) => h('button', {
      type: 'button', class: `btn btn-secondary btn-icon pf-flag pf-flag-${key}`, disabled,
      'aria-pressed': String(!!(f.flags & FONT_FLAGS[key])), 'aria-label': tr(label), 'data-tip': tr(label), text: glyph,
      dataset: { role: `flag-${key}` },
      onclick: (e) => {
        const flags = ((value(p.name) || f).flags || 0) ^ FONT_FLAGS[key];
        e.currentTarget.setAttribute('aria-pressed', String(!!(flags & FONT_FLAGS[key])));
        set({ flags });
      },
    });
    const sample = h('div', { class: 'pf-font-sample', 'aria-hidden': 'true', text: 'AaBbCc 0123' });
    styleSample(sample, f);
    const control = h('div', { class: 'pf-font' },
      h('div', { class: 'pf-inline' }, face, h('datalist', { id: listId }, faces.map((x) => h('option', { value: x })))),
      h('div', { class: 'pf-inline' }, style, h('span', { class: 'input-unit' }, size, h('span', { class: 'unit', text: 'pt' }))),
      h('div', { class: 'pf-inline pf-flags', role: 'group', 'aria-label': tr('Text effects') },
        flagBtn('bold', 'Bold', 'B'), flagBtn('italic', 'Italic', 'I'), flagBtn('underline', 'Underline', 'U'),
        flagBtn('strikeout', 'Strikeout', 'S')),
      sample);
    return field(p, disabled, id, control, { wide: true });
  }

  function renderEditableList(p, id, disabled) {
    const items = () => (Array.isArray(value(p.name)) ? value(p.name).map((x) => ({ ...x })) : []);
    const kind = p.listType || 'strings';
    const save = (list) => {
      change(p.name, list, DEBOUNCE.now);
      const rowEl = el.querySelector(`[data-prop="${cssEscape(p.name)}"]`);
      if (rowEl) rowEl.querySelector('.pf-elist-items').replaceWith(renderItems(list));
    };
    const renderItems = (list) => {
      const ul = h('ul', { class: 'pf-elist-items', 'aria-label': p.description || p.name });
      if (!list.length) ul.append(h('li', { class: 'pf-elist-empty', text: tr('Empty: add an entry below') }));
      list.forEach((it, i) => {
        const label = String(it.value ?? '');
        ul.append(h('li', { class: 'pf-elist-item' },
          h('input', {
            type: 'text', class: 'input', value: label, disabled, dataset: { role: `item-${i}` },
            'aria-label': `${tr('Entry')} ${i + 1}`, spellcheck: 'false', autocomplete: 'off',
            onchange: (e) => {
              if (!e.target.value.trim()) return;
              const l = items();
              l[i] = { ...l[i], value: e.target.value };
              change(p.name, l, DEBOUNCE.now);
            },
          }),
          h('button', {
            type: 'button', class: 'btn btn-secondary btn-icon', disabled: disabled || i === 0, 'aria-label': `${tr('Move up')}: ${label}`, text: '↑',
            onclick: () => {
              const l = items();
              [l[i - 1], l[i]] = [l[i], l[i - 1]];
              save(l);
              focusIn(p.name, `.pf-elist-item:nth-child(${i}) .btn-icon:nth-of-type(1)`);
            },
          }),
          h('button', {
            type: 'button', class: 'btn btn-secondary btn-icon', disabled: disabled || i === list.length - 1,
            'aria-label': `${tr('Move down')}: ${label}`, text: '↓',
            onclick: () => {
              const l = items();
              [l[i + 1], l[i]] = [l[i], l[i + 1]];
              save(l);
              focusIn(p.name, `.pf-elist-item:nth-child(${i + 2}) .btn-icon:nth-of-type(2)`);
            },
          }),
          h('button', {
            type: 'button', class: 'btn btn-secondary btn-icon pf-danger', disabled, 'aria-label': `${tr('Remove')}: ${label}`, text: '✕',
            onclick: () => {
              const l = items();
              l.splice(i, 1);
              save(l);
              focusIn(p.name, '[data-role="add-input"], [data-role="add-files"]');
            },
          })));
      });
      return ul;
    };
    const add = (v) => {
      if (!v) return;
      const l = items();
      l.push({ value: v, selected: false, hidden: false });
      save(l);
    };
    const adders = [];
    if (kind === 'strings' || kind === 'files_and_urls') {
      const input = h('input', {
        type: kind === 'strings' ? 'text' : 'url', class: 'input', disabled, dataset: { role: 'add-input' },
        placeholder: kind === 'strings' ? tr('New entry') : 'https://…', autocomplete: 'off',
        'aria-label': kind === 'strings' ? `${tr('New entry for')} ${p.description || p.name}` : tr('Add a URL'),
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            add(e.target.value.trim());
            e.target.value = '';
          }
        },
      });
      adders.push(h('div', { class: 'pf-inline' }, input, h('button', {
        type: 'button', class: 'btn btn-secondary', disabled, text: kind === 'strings' ? tr('Add') : tr('Add URL'),
        onclick: (e) => {
          const inp = e.currentTarget.parentElement.querySelector('input');
          add(inp.value.trim());
          inp.value = '';
          inp.focus();
        },
      })));
    }
    if (kind === 'files' || kind === 'files_and_urls') {
      adders.push(h('div', { class: 'pf-inline' },
        h('button', {
          type: 'button', class: 'btn btn-secondary', disabled, text: tr('Add files…'), dataset: { role: 'add-files' },
          onclick: async () => {
            const picked = await pickFile({ mode: 'file', filter: p.filter, dir: p.defaultPath || '', title: p.description || p.name, multiple: true });
            const list = Array.isArray(picked) ? picked : picked ? [picked] : [];
            if (list.length) {
              const l = items();
              for (const v of list) l.push({ value: v, selected: false, hidden: false });
              save(l);
            }
          },
        }),
        h('button', {
          type: 'button', class: 'btn btn-secondary', disabled, text: tr('Add folder…'),
          onclick: async () => add(await pickFile({ mode: 'directory', dir: p.defaultPath || '', title: p.description || p.name })),
        })));
    }
    const control = h('div', { class: 'pf-elist', id }, renderItems(items()), h('div', { class: 'pf-elist-add' }, adders));
    return field(p, disabled, null, control, { wide: true });
  }

  // value: an option ({ option: name }, or the bare name) or a custom rate ({ numerator, denominator })
  function renderFrameRate(p, id, disabled) {
    const v = value(p.name);
    const options = p.options || [];
    const ranges = p.ranges || [];
    const optionName = typeof v === 'string' ? v : v && typeof v === 'object' && v.option ? v.option : null;
    const isCustom = !optionName && fpsOf(v) > 0;
    const select = h('select', {
      id, class: 'select', disabled, dataset: { role: 'value' },
      onchange: (e) => {
        const custom = e.target.closest('.pf-row').querySelector('.pf-fps-custom');
        if (e.target.value === '__custom') {
          custom.hidden = false;
          const cur = value(p.name);
          change(p.name, fpsOf(cur) ? { numerator: cur.numerator ?? cur.num, denominator: cur.denominator ?? cur.den } : { numerator: 30, denominator: 1 });
        } else {
          custom.hidden = true;
          change(p.name, { option: e.target.value });
        }
      },
    },
    options.map((o) => h('option', { value: o.name, text: o.description || o.name, selected: optionName === o.name })),
    ranges.length ? h('option', { value: '__custom', text: tr('Custom…'), selected: isCustom }) : null);
    if (!isCustom && !options.some((o) => o.name === optionName)) {
      select.prepend(h('option', { value: '', disabled: true, selected: true, text: tr('Choose…') }));
    }
    const cur = isCustom ? { numerator: v.numerator ?? v.num, denominator: v.denominator ?? v.den } : { numerator: 30, denominator: 1 };
    const out = h('output', { class: 'pf-fps-out', text: `${fpsOf(cur).toFixed(2)} fps` });
    const setCustom = (rowEl) => {
      const numerator = Math.max(1, Math.round(Number(rowEl.querySelector('[data-role="num"]').value) || 1));
      const denominator = Math.max(1, Math.round(Number(rowEl.querySelector('[data-role="den"]').value) || 1));
      const f = numerator / denominator;
      const ok = !ranges.length || ranges.some((r) => f >= fpsOf(r.min) - 1e-9 && f <= fpsOf(r.max) + 1e-9);
      const o = rowEl.querySelector('.pf-fps-out');
      o.textContent = `${f.toFixed(2)} fps${ok ? '' : ` (${tr('out of range')})`}`;
      o.classList.toggle('pf-bad', !ok);
      if (ok) change(p.name, { numerator, denominator }, DEBOUNCE.number);
    };
    const custom = h('div', { class: 'pf-fps-custom pf-inline', hidden: !isCustom },
      h('input', { type: 'number', class: 'input input-number', min: 1, step: 1, value: cur.numerator, disabled, dataset: { role: 'num' },
        'aria-label': tr('Frames (numerator)'), oninput: (e) => setCustom(e.target.closest('.pf-row')) }),
      h('span', { class: 'unit', text: '/' }),
      h('input', { type: 'number', class: 'input input-number', min: 1, step: 1, value: cur.denominator, disabled, dataset: { role: 'den' },
        'aria-label': tr('Seconds (denominator)'), oninput: (e) => setCustom(e.target.closest('.pf-row')) }),
      out,
      ranges.length
        ? h('span', { class: 'field-hint', text: `${tr('Allowed')}: ${ranges.map((r) => `${fpsOf(r.min).toFixed(2)}–${fpsOf(r.max).toFixed(2)}`).join(', ')}` })
        : null);
    return field(p, disabled, id, h('div', { class: 'pf-fps' }, select, custom));
  }

  function renderGroup(p, id, disabled, depth) {
    const checkable = p.groupType === 'checkable';
    const on = checkable ? !!value(p.name) : true;
    const legend = h('legend', { class: 'pf-legend' });
    if (checkable) {
      legend.append(h('label', { class: 'toggle' },
        h('input', {
          type: 'checkbox', role: 'switch', id, checked: on, disabled, dataset: { role: 'value' },
          onchange: (e) => change(p.name, e.target.checked, DEBOUNCE.now, { rerender: true }),
        }),
        h('span', { class: 'toggle-track', 'aria-hidden': 'true' }, h('span', { class: 'toggle-thumb' })),
        h('span', { class: 'toggle-label', text: p.description || p.name })));
    } else legend.textContent = p.description || p.name;
    const fs = h('fieldset', {
      class: ['pf-group', checkable && 'pf-checkable', depth && 'pf-nested', !on && 'pf-off'],
      dataset: { prop: p.name },
    }, legend);
    if (p.longDescription) fs.append(h('p', { class: 'field-hint pf-hint', text: p.longDescription }));
    const body = h('div', { class: 'pf-group-body' });
    renderList(p.properties || [], body, disabled || !on, depth + 1);
    fs.append(body);
    return fs;
  }

  function focusIn(name, selector) {
    requestAnimationFrame(() => {
      const next = el.querySelector(`[data-prop="${cssEscape(name)}"]`)?.querySelector(selector);
      if (next && !next.disabled) next.focus();
    });
  }

  async function pressButton(p) {
    await flush();
    try {
      const r = await api.press(target, p.name);
      if (r.url) openSafeUrl(r.url);
      else if (p.buttonType === 'url' && p.url) openSafeUrl(p.url);
      if (normalizeSchema(r)) apply(r);
    } catch (err) {
      showError(err);
    }
  }

  return {
    el,
    target,
    get schema() {
      return schema;
    },
    get dirty() {
      return sent || Object.keys(pending).length > 0 || Object.keys(heldSecrets).length > 0;
    },
    get deferred() {
      return !!(schema && schema.deferUpdate);
    },
    get original() {
      return original;
    },
    // Fetches the schema and renders it. Rejects if there's no schema (the error says why).
    async load() {
      const r = await api.get({ ...target, beginEdit: true });
      editId = r.editId || null;
      const s = normalizeSchema(r);
      if (!s) throw new Error('No properties schema');
      original = JSON.parse(JSON.stringify(s.settings));
      schema = null;
      structureKey = '';
      apply(r);
      return schema;
    },
    // Sends anything still waiting (OK / Apply) and waits for OBS. Rejects if OBS refused the change.
    async settle() {
      clearTimeout(timer);
      timer = null;
      await inflight;
      const changes = { ...pending, ...heldSecrets };
      pending = {};
      heldSecrets = {};
      if (Object.keys(changes).length || editId) {
        sent = sent || Object.keys(changes).length > 0;
        seq++;
        try {
          const r = await api.set(target, changes, editId ? { endEdit: editId } : {});
          editId = null;
          apply(r);
        } catch (err) {
          showError(err);
          throw err;
        }
      }
      if (fieldErrors.size) throw new Error([...fieldErrors.values()][0]);
    },
    // OBS's Defaults button: every property back to its default. Secrets keep their saved value (sent back masked)
    // until OK, when their defaults go out with the rest.
    async resetDefaults() {
      clearTimeout(timer);
      timer = null;
      pending = {};
      seq++;
      await inflight;
      fieldErrors.clear();
      const live = {};
      const defaults = Object.fromEntries(Object.entries(schema.defaults).filter(([k]) => !kept.has(k)));
      for (const [k, v] of Object.entries(defaults)) {
        if (isSecret(k)) {
          heldSecrets[k] = v;
          if (schema.masked.has(k)) live[k] = MASK; // with replace, a secret sent back masked is kept
        } else live[k] = v;
      }
      if (schema.deferUpdate) {
        // nothing is sent until OK: show the defaults and keep them waiting
        pending = live;
        schema.settings = { ...schema.settings, ...defaults };
        previewDeferred();
        return;
      }
      // replace clears the object's own settings first: what the form was told to leave alone goes back as it is
      for (const k of kept) if (Object.prototype.hasOwnProperty.call(schema.settings, k) && !isSecret(k)) live[k] = schema.settings[k];
      sent = true;
      apply(await api.set(target, live, { replace: true }));
    },
    // Cancel: the object goes back to how it was when the form opened. With W5's edit snapshot that's exact (secrets
    // included); without it, the opening settings are sent back (held secrets were never sent, so nothing to undo).
    async revert() {
      clearTimeout(timer);
      timer = null;
      pending = {};
      heldSecrets = {};
      seq++;
      await inflight;
      if (editId) {
        const id = editId;
        editId = null;
        if (!sent) {
          await api.set(target, {}, { endEdit: id }).catch(() => {});
          return;
        }
        apply(await api.set(target, {}, { revertEdit: id }));
        sent = false;
        return;
      }
      if (!sent || !original) return;
      apply(await api.set(target, original));
      sent = false;
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      el.remove();
    },
  };
}

/**
 * The shell's entry point (ctx.ui.propertiesForm, kept from W0's placeholder): a form that loads itself.
 *   propertiesForm({ obs, target | kind, name, sourceName, filterName, outputName, audioTrack, t, onError, onChange })
 *     kind is the placeholder's 'input'|'filter'|'transition' (the same as W5's target); for an input or filter, name
 *     is the source's name when sourceName isn't given.
 *   → the createPropertiesForm controller, plus `ready` (a promise that settles once the schema is shown). A load
 *     failure is shown in the form, in words, rather than as a broken form.
 */
export function propertiesForm({ obs, target, kind, name, sourceName, filterName, outputName, audioTrack, ...opts } = {}) {
  const type = target || kind;
  const sel = { target: type };
  if (type === 'input' || type === 'filter') sel.sourceName = sourceName || name;
  else if (name !== undefined) sel.name = name;
  if (filterName !== undefined) sel.filterName = filterName;
  if (outputName !== undefined) sel.outputName = outputName;
  if (audioTrack !== undefined) sel.audioTrack = audioTrack;
  const form = createPropertiesForm(obs, sel, opts);
  form.el.append(h('p', { class: 'pf-loading', role: 'status', text: 'Loading properties…' }));
  form.ready = form.load().catch((err) => {
    form.el.replaceChildren(h('p', { class: 'pf-info pf-info-error', role: 'alert', text: `Couldn't load the properties: ${err.message}` }));
    throw err;
  });
  form.ready.catch(() => {});
  return form;
}

export function openSafeUrl(url) {
  try {
    const u = new URL(url, location.href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    window.open(u.href, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}

function styleSample(sample, f) {
  if (!sample) return;
  sample.style.fontFamily = `"${String(f.face).replace(/["\\]/g, '')}", sans-serif`;
  const style = String(f.style || '').toLowerCase();
  sample.style.fontWeight = f.flags & FONT_FLAGS.bold || style.includes('bold') ? '700' : '400';
  sample.style.fontStyle = f.flags & FONT_FLAGS.italic || style.includes('italic') ? 'italic' : 'normal';
  const deco = [];
  if (f.flags & FONT_FLAGS.underline) deco.push('underline');
  if (f.flags & FONT_FLAGS.strikeout) deco.push('line-through');
  sample.style.textDecoration = deco.join(' ') || 'none';
}

function cssEscape(s) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&');
}
