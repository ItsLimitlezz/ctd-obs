// CTD OBS Web: the one renderer behind every OBS Properties dialog (sources, filters, transitions, encoders, services).
// Lane W6. It renders an obs_properties schema from the CTD plugin's vendor request GetPropertiesSchema, sends every
// change with SetPropertiesSettings (debounced) and re-renders from the schema that comes back, like OBS's live dialogs.
//
// Schema (see docs/reports/UI-W6.md for the full contract):
//   { ok, settings: {...user settings}, defaults: {...}, properties: [Property] }
//   Property: { name, type, description, longDescription, visible, enabled, ...type fields }
//   types: bool int float text path list color color_alpha button font editable_list frame_rate group
//
// Everything from the server is shown as text (textContent / value), never as HTML.

export const PROPERTY_TYPES = [
  'bool', 'int', 'float', 'text', 'path', 'list', 'color', 'color_alpha', 'button', 'font', 'editable_list',
  'frame_rate', 'group',
];

const DEBOUNCE = { text: 400, number: 150, now: 0 };
const COMMON_FONTS = [
  'Sans Serif', 'Serif', 'Monospace', 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono', 'Liberation Sans',
  'Liberation Serif', 'Liberation Mono', 'Noto Sans', 'Noto Serif', 'Noto Sans Mono', 'Roboto', 'Open Sans', 'Inter',
  'Chakra Petch',
];
export const FONT_FLAGS = { bold: 1, italic: 2, underline: 4, strikeout: 8 };

let formCount = 0;
let stylesAdded = false;

// Loads properties-form.css next to this module once (no build step, so each module brings its own styles).
export function ensureStyles() {
  if (stylesAdded || typeof document === 'undefined') return;
  stylesAdded = true;
  const href = new URL('./properties-form.css', import.meta.url).href;
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

// --- the vendor requests (one place, so a change in W5's contract is a change here) -----------------------------------

export function propertiesApi(obs) {
  const vendor = (type, data) => (obs.vendor ? obs.vendor(type, data) : callVendor(obs, type, data));
  const checked = async (type, data) => {
    const r = await vendor(type, data);
    if (r && r.ok === false) throw new Error(r.error || `${type} failed`);
    return r || {};
  };
  return {
    get: (target) => checked('GetPropertiesSchema', { ...target }),
    set: (target, settings, { replace = false } = {}) =>
      checked('SetPropertiesSettings', { ...target, settings, ...(replace ? { replace: true } : {}) }),
    press: (target, property) => checked('PressPropertiesButton', { ...target, property }),
    list: (req) => checked('ListDirectory', req),
  };
}

async function callVendor(obs, requestType, requestData) {
  const r = await obs.call('CallVendorRequest', { vendorName: 'ctd', requestType, requestData });
  return r.responseData || {};
}

export function normalizeSchema(r) {
  const s = r && (r.schema || r);
  if (!s || !Array.isArray(s.properties)) return null;
  return { properties: s.properties, settings: { ...(s.settings || {}) }, defaults: { ...(s.defaults || {}) } };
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
      if (!m) return null;
      return { label: part.trim(), patterns: m[2].split(/\s+/).filter(Boolean) };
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

function decimals(step) {
  const s = String(step ?? 1);
  return s.includes('.') ? s.split('.')[1].length : 0;
}
function clampNumber(v, prop) {
  let n = Number(v);
  if (!Number.isFinite(n)) return null;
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

// --- tiny DOM helper ------------------------------------------------------------------------------------------------

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'indeterminate') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

// --- the form ------------------------------------------------------------------------------------------------------

/**
 * Creates a live properties form for one OBS object.
 *   target   the request fields that name the object, passed through to every vendor request:
 *            { kind: 'source', sourceName } | { kind: 'filter', sourceName, filterName } |
 *            { kind: 'transition', transitionName } | { kind: 'encoder', encoderId | outputName… } | { kind: 'service', … }
 *   opts     { t, scroller (element whose scroll to keep), onError(err), onChange(schema), pickFile(opts) }
 * Returns a controller: { el, load(), settle(), resetDefaults(), revert(), destroy(), get schema, get dirty }.
 */
export function createPropertiesForm(obs, target, opts = {}) {
  ensureStyles();
  const api = opts.api || propertiesApi(obs);
  const tr = (s) => {
    const out = opts.t ? opts.t(s) : s;
    return typeof out === 'string' && out ? out : s;
  };
  const uid = `pf${++formCount}`;
  const el = h('div', { class: 'pf-form', 'data-pf': uid });
  const pickFile = opts.pickFile || ((o) => import('./file-picker.js').then((m) => m.pickPath(api, { ...o, t: tr })));

  let schema = null;
  let original = null; // the user settings when the form opened: Cancel puts these back
  let pending = {};
  let timer = null;
  let seq = 0;
  let inflight = Promise.resolve();
  let dirty = false;
  let composing = false;
  let renderQueued = false;
  let destroyed = false;
  let structureKey = '';
  let shown = {}; // the effective values the controls show right now
  const effective = (sc) => ({ ...sc.defaults, ...sc.settings });

  const value = (name) => {
    if (!schema) return undefined;
    if (Object.prototype.hasOwnProperty.call(schema.settings, name)) return schema.settings[name];
    return schema.defaults[name];
  };

  function reportError(err) {
    if (opts.onError) opts.onError(err);
    else console.warn('[properties]', err && err.message);
  }

  // A control changed: keep it locally, then send it (batched, debounced).
  // rerender: the change alters other controls (a checkable group), so the next schema is always drawn.
  function change(name, v, delay = DEBOUNCE.now, { rerender = false } = {}) {
    if (destroyed || !schema) return;
    schema.settings[name] = v;
    if (!rerender) shown[name] = v;
    pending[name] = v;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, delay);
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!Object.keys(pending).length) return inflight;
    const changes = pending;
    pending = {};
    const mine = ++seq;
    inflight = api
      .set(target, changes)
      .then((r) => {
        if (mine === seq && !timer && !Object.keys(pending).length) apply(r);
      })
      .catch((err) => {
        reportError(err);
      });
    return inflight;
  }

  function apply(r) {
    const next = normalizeSchema(r);
    if (!next || destroyed) return;
    const key = JSON.stringify(next.properties);
    const eff = effective(next);
    const valuesSame = Object.keys({ ...eff, ...shown }).every((k) => sameValue(eff[k], shown[k]));
    schema = next;
    if (opts.onChange) opts.onChange(schema);
    // Nothing a control would show changed: leave the DOM (and the user's caret) alone.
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
        start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
        end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
      };
    }

    const frag = document.createDocumentFragment();
    const visible = schema.properties.filter((p) => p.visible !== false);
    if (!visible.length) frag.append(h('p', { class: 'pf-empty', text: tr('No properties available') }));
    else renderList(schema.properties, frag, false, 0);
    el.replaceChildren(frag);

    if (focus && focus.prop) {
      const row = el.querySelector(`[data-prop="${cssEscape(focus.prop)}"]`);
      const target2 = row && (row.querySelector(`[data-role="${cssEscape(focus.role || '')}"]`) || null);
      if (target2 && !target2.disabled) {
        target2.focus({ preventScroll: true });
        if (focus.start !== null && typeof target2.setSelectionRange === 'function') {
          try {
            target2.setSelectionRange(focus.start, focus.end);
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
      if (p.visible === false) continue;
      if (!PROPERTY_TYPES.includes(p.type)) continue; // an unknown type is left out rather than shown broken
      parent.append(renderProp(p, parentDisabled || p.enabled === false, depth));
    }
  }

  function helpParts(p) {
    if (!p.longDescription) return { button: null, text: null, describedBy: undefined };
    const id = `${uid}-${p.name}-help`;
    const text = h('p', { class: 'pf-help', id, hidden: true, text: p.longDescription });
    const button = h('button', {
      type: 'button',
      class: 'pf-help-btn',
      'aria-label': `${tr('About')} ${p.description || p.name}`,
      'aria-expanded': 'false',
      'aria-controls': id,
      title: p.longDescription,
      text: '?',
      onclick: (e) => {
        const open = text.hidden;
        text.hidden = !open;
        e.currentTarget.setAttribute('aria-expanded', String(open));
      },
    });
    return { button, text, describedBy: id };
  }

  function row(p, disabled, labelFor, control, { wide = false, noLabel = false } = {}) {
    const help = helpParts(p);
    const label = noLabel
      ? h('span', { class: 'pf-label' })
      : h(labelFor ? 'label' : 'span', {
        class: 'pf-label',
        for: labelFor,
        id: `${uid}-${p.name}-label`,
        title: p.longDescription || undefined,
        text: p.description || p.name,
      });
    const r = h(
      'div',
      { class: `pf-row pf-type-${p.type}${disabled ? ' pf-disabled' : ''}${wide ? ' pf-wide' : ''}`, dataset: { prop: p.name } },
      label,
      h('div', { class: 'pf-field' }, h('div', { class: 'pf-control' }, control, help.button), help.text),
    );
    if (help.describedBy) {
      for (const c of r.querySelectorAll('input, select, textarea, button:not(.pf-help-btn)')) {
        c.setAttribute('aria-describedby', help.describedBy);
      }
    }
    return r;
  }

  function renderProp(p, disabled, depth) {
    const id = `${uid}-${p.name}`;
    switch (p.type) {
      case 'bool': {
        const input = h('input', {
          type: 'checkbox', id, checked: !!value(p.name), disabled, dataset: { role: 'value' },
          onchange: (e) => change(p.name, e.target.checked),
        });
        const control = h('label', { class: 'pf-check', for: id, title: p.longDescription || undefined },
          input, h('span', { text: p.description || p.name }));
        return row(p, disabled, null, control, { noLabel: true });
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
          type: 'button', id, class: 'pf-button', disabled, dataset: { role: 'value' },
          text: p.description || p.name, title: p.longDescription || undefined,
          onclick: () => pressButton(p),
        });
        return row(p, disabled, null, btn, { noLabel: true });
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
    const step = p.step ?? (isFloat ? 0.01 : 1);
    const v = Number(value(p.name) ?? 0);
    const fmt = (n) => (isFloat ? Number(n).toFixed(decimals(step)) : String(n));
    const commit = (raw, delay) => {
      const n = clampNumber(raw, p);
      if (n === null) return;
      change(p.name, n, delay);
    };
    const number = h('input', {
      type: 'number', id, class: 'pf-number', inputmode: isFloat ? 'decimal' : 'numeric', min: p.min, max: p.max, step,
      value: fmt(v), disabled, dataset: { role: 'value' },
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
        type: 'range', class: 'pf-slider', min: p.min, max: p.max, step, value: v, disabled,
        'aria-label': p.description || p.name, dataset: { role: 'slider' },
        oninput: (e) => {
          const num = e.target.closest('.pf-row').querySelector('[data-role="value"]');
          if (num) num.value = fmt(e.target.value);
          commit(e.target.value, DEBOUNCE.number);
        },
      }));
    }
    parts.push(h('span', { class: 'pf-number-wrap' }, number, p.suffix ? h('span', { class: 'pf-suffix', text: p.suffix.trim() }) : null));
    return row(p, disabled, id, h('div', { class: 'pf-number-group' }, parts));
  }

  function renderText(p, id, disabled) {
    const textType = p.textType || 'default';
    if (textType === 'info') {
      const kind = ['warning', 'error'].includes(p.infoType) ? p.infoType : 'info';
      const box = h('div', {
        class: `pf-info pf-info-${kind}${p.infoWordWrap === false ? ' pf-nowrap' : ''}`,
        role: kind === 'error' ? 'alert' : 'note',
      },
      h('span', { class: 'pf-info-icon', 'aria-hidden': 'true', text: kind === 'info' ? 'i' : '!' }),
      h('div', {},
        p.description ? h('strong', { class: 'pf-info-title', text: p.description }) : null,
        h('span', { text: value(p.name) ?? p.longDescription ?? '' })));
      const r = h('div', { class: 'pf-row pf-type-info pf-wide', dataset: { prop: p.name } }, box);
      return r;
    }
    const common = {
      id, disabled, dataset: { role: 'value' }, spellcheck: 'false',
      class: `pf-text${p.monospace ? ' pf-mono' : ''}`,
      oninput: (e) => change(p.name, e.target.value, DEBOUNCE.text),
      onchange: (e) => change(p.name, e.target.value, DEBOUNCE.now),
    };
    if (textType === 'multiline') {
      const ta = h('textarea', { ...common, rows: 4 });
      ta.value = value(p.name) ?? '';
      return row(p, disabled, id, ta, { wide: true });
    }
    const input = h('input', {
      ...common,
      type: textType === 'password' ? 'password' : 'text',
      autocomplete: textType === 'password' ? 'new-password' : 'off',
      value: value(p.name) ?? '',
    });
    return row(p, disabled, id, input);
  }

  function renderPath(p, id, disabled) {
    const input = h('input', {
      type: 'text', id, class: 'pf-text pf-mono', disabled, value: value(p.name) ?? '', dataset: { role: 'value' },
      spellcheck: 'false', autocomplete: 'off',
      oninput: (e) => change(p.name, e.target.value, DEBOUNCE.text),
      onchange: (e) => change(p.name, e.target.value, DEBOUNCE.now),
    });
    const browse = h('button', {
      type: 'button', class: 'pf-button', disabled, dataset: { role: 'browse' },
      text: tr('Browse…'),
      'aria-label': `${tr('Browse for')} ${p.description || p.name}`,
      onclick: async () => {
        const current = value(p.name) || '';
        const picked = await pickFile({
          dir: current ? undefined : p.defaultPath,
          mode: p.pathType === 'directory' ? 'directory' : p.pathType === 'file_save' ? 'file_save' : 'file',
          filter: p.filter,
          path: current,
          title: p.description || p.name,
        });
        if (picked) {
          change(p.name, picked, DEBOUNCE.now);
          const row2 = el.querySelector(`[data-prop="${cssEscape(p.name)}"] [data-role="value"]`);
          if (row2) row2.value = picked;
        }
      },
    });
    return row(p, disabled, id, h('div', { class: 'pf-inline' }, input, browse));
  }

  function renderListProp(p, id, disabled) {
    const items = p.items || [];
    const current = value(p.name);
    const format = p.format || 'string';
    if (p.listType === 'editable') {
      const listId = `${id}-options`;
      const input = h('input', {
        type: 'text', id, class: 'pf-text', list: listId, disabled, value: current ?? '', dataset: { role: 'value' },
        autocomplete: 'off',
        oninput: (e) => change(p.name, fromFormat(e.target.value, format), DEBOUNCE.text),
        onchange: (e) => change(p.name, fromFormat(e.target.value, format), DEBOUNCE.now),
      });
      const dl = h('datalist', { id: listId }, items.map((it) => h('option', { value: String(it.value), text: it.name })));
      return row(p, disabled, id, h('div', { class: 'pf-inline' }, input, dl));
    }
    if (p.listType === 'radio') {
      const group = h('div', { class: 'pf-radios', role: 'radiogroup', 'aria-labelledby': `${uid}-${p.name}-label` },
        items.map((it, i) => h('label', { class: 'pf-check' },
          h('input', {
            type: 'radio', name: id, value: String(it.value), checked: sameValue(it.value, current),
            disabled: disabled || it.disabled, dataset: { role: i === 0 ? 'value' : `radio-${i}` },
            onchange: () => change(p.name, it.value),
          }),
          h('span', { text: it.name }))));
      return row(p, disabled, null, group);
    }
    const select = h('select', {
      id, class: 'pf-select', disabled, dataset: { role: 'value' },
      onchange: (e) => {
        const it = items[Number(e.target.value)];
        if (it) change(p.name, it.value);
      },
    });
    let found = false;
    items.forEach((it, i) => {
      const sel = sameValue(it.value, current) || (format !== 'string' && String(it.value) === String(current));
      if (sel) found = true;
      select.append(h('option', { value: String(i), disabled: it.disabled, text: it.name, selected: sel }));
    });
    if (!found && current !== undefined && current !== null && current !== '') {
      // The saved value isn't offered (a device that went away): show it rather than silently picking another.
      const opt = h('option', { value: '', disabled: true, text: `${String(current)} (${tr('not available')})` });
      opt.selected = true;
      select.prepend(opt);
    } else if (!found) {
      const opt = h('option', { value: '', disabled: true, text: items.length ? tr('Choose…') : tr('Nothing to choose') });
      opt.selected = true;
      select.prepend(opt);
    }
    if (!items.length) select.disabled = true;
    return row(p, disabled, id, select);
  }

  function renderColor(p, id, disabled) {
    const alpha = p.type === 'color_alpha';
    const v = value(p.name) ?? 0xffffffff;
    const rgba = intToRgba(v);
    const update = (rowEl, int) => {
      const swatch = rowEl.querySelector('.pf-swatch-fill');
      const c = intToRgba(int);
      if (swatch) swatch.style.background = `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha ? c.a / 255 : 1})`;
    };
    const picker = h('input', {
      type: 'color', id, class: 'pf-color', disabled, value: intToHex(v).toLowerCase(), dataset: { role: 'value' },
      'aria-label': p.description || p.name,
      oninput: (e) => {
        const rowEl = e.target.closest('.pf-row');
        const a = alpha ? intToRgba(value(p.name) ?? 0xffffffff).a : 255;
        const int = hexToInt(e.target.value, a);
        rowEl.querySelector('[data-role="hex"]').value = intToHex(int, alpha);
        const alphaEl = rowEl.querySelector('[data-role="alpha"]');
        if (alphaEl) alphaEl.value = String(a);
        update(rowEl, int);
        change(p.name, int, DEBOUNCE.number);
      },
    });
    const hex = h('input', {
      type: 'text', class: 'pf-text pf-mono pf-hex', disabled, value: intToHex(v, alpha), dataset: { role: 'hex' },
      'aria-label': `${p.description || p.name} (${alpha ? 'hex RGBA' : 'hex'})`, maxlength: alpha ? 9 : 7,
      spellcheck: 'false', autocomplete: 'off',
      onchange: (e) => {
        const rowEl = e.target.closest('.pf-row');
        const int = hexToInt(e.target.value, alpha ? intToRgba(value(p.name) ?? 0xffffffff).a : 255);
        if (int === null) {
          e.target.value = intToHex(value(p.name) ?? 0xffffffff, alpha);
          e.target.setAttribute('aria-invalid', 'true');
          return;
        }
        e.target.removeAttribute('aria-invalid');
        e.target.value = intToHex(int, alpha);
        rowEl.querySelector('[data-role="value"]').value = intToHex(int).toLowerCase();
        const alphaEl = rowEl.querySelector('[data-role="alpha"]');
        if (alphaEl) alphaEl.value = String(intToRgba(int).a);
        update(rowEl, int);
        change(p.name, int);
      },
    });
    const parts = [
      // with opacity, a swatch over a checkerboard shows the see-through colour (the picker can't)
      alpha ? h('span', { class: 'pf-swatch', 'aria-hidden': 'true' }, h('span', {
        class: 'pf-swatch-fill',
        style: `background: rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${rgba.a / 255})`,
      })) : null,
      picker,
      hex,
    ];
    if (alpha) {
      parts.push(h('label', { class: 'pf-alpha' }, h('span', { text: tr('Opacity') }), h('input', {
        type: 'range', min: 0, max: 255, step: 1, value: rgba.a, disabled, dataset: { role: 'alpha' },
        'aria-label': `${p.description || p.name} ${tr('opacity')}`,
        oninput: (e) => {
          const rowEl = e.target.closest('.pf-row');
          const c = intToRgba(value(p.name) ?? 0xffffffff);
          const int = rgbaToInt({ ...c, a: Number(e.target.value) });
          rowEl.querySelector('[data-role="hex"]').value = intToHex(int, true);
          update(rowEl, int);
          change(p.name, int, DEBOUNCE.number);
        },
      })));
    }
    return row(p, disabled, id, h('div', { class: 'pf-color-group' }, parts));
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
      type: 'text', id, class: 'pf-text', list: listId, disabled, value: f.face, dataset: { role: 'value' },
      'aria-label': `${p.description || p.name}: ${tr('font')}`, autocomplete: 'off',
      oninput: (e) => set({ face: e.target.value }, DEBOUNCE.text),
    });
    const styles = Array.isArray(p.styles) && p.styles.length ? p.styles : ['Regular', 'Bold', 'Italic', 'Bold Italic'];
    const style = h('select', {
      class: 'pf-select', disabled, dataset: { role: 'style' }, 'aria-label': `${p.description || p.name}: ${tr('style')}`,
      onchange: (e) => set({ style: e.target.value }),
    }, (styles.includes(f.style) ? styles : [f.style, ...styles]).map((s) => h('option', { value: s, text: s, selected: s === f.style })));
    const size = h('input', {
      type: 'number', class: 'pf-number', min: 1, max: 1024, step: 1, value: f.size, disabled, inputmode: 'numeric',
      dataset: { role: 'size' }, 'aria-label': `${p.description || p.name}: ${tr('size')}`,
      onchange: (e) => {
        const n = Math.min(1024, Math.max(1, Math.round(Number(e.target.value) || f.size)));
        e.target.value = n;
        set({ size: n });
      },
    });
    const flagBtn = (key, label, glyph) => h('button', {
      type: 'button', class: `pf-toggle pf-flag-${key}`, disabled, 'aria-pressed': String(!!(f.flags & FONT_FLAGS[key])),
      'aria-label': tr(label), title: tr(label), text: glyph, dataset: { role: `flag-${key}` },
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
      h('div', { class: 'pf-inline' }, style, h('span', { class: 'pf-number-wrap' }, size, h('span', { class: 'pf-suffix', text: 'pt' }))),
      h('div', { class: 'pf-inline pf-flags', role: 'group', 'aria-label': tr('Text effects') },
        flagBtn('bold', 'Bold', 'B'), flagBtn('italic', 'Italic', 'I'), flagBtn('underline', 'Underline', 'U'),
        flagBtn('strikeout', 'Strikeout', 'S')),
      sample);
    return row(p, disabled, id, control, { wide: true });
  }

  function renderEditableList(p, id, disabled) {
    const items = () => (Array.isArray(value(p.name)) ? value(p.name).map((x) => ({ ...x })) : []);
    const save = (list) => {
      change(p.name, list, DEBOUNCE.now);
      const rowEl = el.querySelector(`[data-prop="${cssEscape(p.name)}"]`);
      if (rowEl) rowEl.querySelector('.pf-elist-items').replaceWith(renderItems(list));
    };
    const kind = p.listType || 'strings';
    const renderItems = (list) => {
      const ul = h('ul', { class: 'pf-elist-items', 'aria-label': p.description || p.name });
      if (!list.length) ul.append(h('li', { class: 'pf-elist-empty', text: tr('Empty: add an entry below') }));
      list.forEach((it, i) => {
        const label = String(it.value ?? '');
        ul.append(h('li', { class: 'pf-elist-item' },
          h('input', {
            type: 'text', class: 'pf-text pf-mono', value: label, disabled, dataset: { role: `item-${i}` },
            'aria-label': `${tr('Entry')} ${i + 1}`, spellcheck: 'false', autocomplete: 'off',
            onchange: (e) => {
              const l = items();
              if (!e.target.value.trim()) return;
              l[i] = { ...l[i], value: e.target.value };
              change(p.name, l, DEBOUNCE.now);
            },
          }),
          h('button', {
            type: 'button', class: 'pf-icon', disabled: disabled || i === 0, 'aria-label': `${tr('Move up')}: ${label}`, text: '↑',
            onclick: () => {
              const l = items();
              [l[i - 1], l[i]] = [l[i], l[i - 1]];
              save(l);
              focusIn(p.name, `.pf-elist-item:nth-child(${i}) .pf-icon:nth-of-type(1)`);
            },
          }),
          h('button', {
            type: 'button', class: 'pf-icon', disabled: disabled || i === list.length - 1,
            'aria-label': `${tr('Move down')}: ${label}`, text: '↓',
            onclick: () => {
              const l = items();
              [l[i + 1], l[i]] = [l[i], l[i + 1]];
              save(l);
              focusIn(p.name, `.pf-elist-item:nth-child(${i + 2}) .pf-icon:nth-of-type(2)`);
            },
          }),
          h('button', {
            type: 'button', class: 'pf-icon pf-danger', disabled, 'aria-label': `${tr('Remove')}: ${label}`, text: '✕',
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
        type: kind === 'strings' ? 'text' : 'url', class: 'pf-text', disabled, dataset: { role: 'add-input' },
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
        type: 'button', class: 'pf-button', disabled, text: kind === 'strings' ? tr('Add') : tr('Add URL'),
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
          type: 'button', class: 'pf-button', disabled, text: tr('Add files…'), dataset: { role: 'add-files' },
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
          type: 'button', class: 'pf-button', disabled, text: tr('Add folder…'),
          onclick: async () => add(await pickFile({ mode: 'directory', path: p.defaultPath || '', title: p.description || p.name })),
        })));
    }
    const control = h('div', { class: 'pf-elist', id }, renderItems(items()), h('div', { class: 'pf-elist-add' }, adders));
    return row(p, disabled, null, control, { wide: true });
  }

  function renderFrameRate(p, id, disabled) {
    const v = value(p.name);
    const options = p.options || [];
    const ranges = p.ranges || [];
    const isCustom = v && typeof v === 'object';
    const fps = (o) => (o && o.denominator ? o.numerator / o.denominator : 0);
    const select = h('select', {
      id, class: 'pf-select', disabled, dataset: { role: 'value' },
      onchange: (e) => {
        const rowEl = e.target.closest('.pf-row');
        const custom = rowEl.querySelector('.pf-fps-custom');
        if (e.target.value === '__custom') {
          custom.hidden = false;
          const cur = value(p.name);
          const o = cur && typeof cur === 'object' ? cur : { numerator: 30, denominator: 1 };
          change(p.name, o);
        } else {
          custom.hidden = true;
          change(p.name, e.target.value);
        }
      },
    },
    options.map((o) => h('option', { value: o.name, text: o.description || o.name, selected: !isCustom && v === o.name })),
    ranges.length ? h('option', { value: '__custom', text: tr('Custom…'), selected: isCustom }) : null);
    if (!isCustom && !options.some((o) => o.name === v)) {
      select.prepend(h('option', { value: '', disabled: true, selected: true, text: tr('Choose…') }));
    }
    const cur = isCustom ? v : { numerator: 30, denominator: 1 };
    const out = h('output', { class: 'pf-fps-out', text: `${fps(cur).toFixed(2)} fps` });
    const setCustom = (rowEl) => {
      const numerator = Math.max(1, Math.round(Number(rowEl.querySelector('[data-role="num"]').value) || 1));
      const denominator = Math.max(1, Math.round(Number(rowEl.querySelector('[data-role="den"]').value) || 1));
      const o = { numerator, denominator };
      const f = fps(o);
      const ok = !ranges.length || ranges.some((r) => f >= fps(r.min) - 1e-9 && f <= fps(r.max) + 1e-9);
      rowEl.querySelector('.pf-fps-out').textContent = `${f.toFixed(2)} fps${ok ? '' : ` (${tr('out of range')})`}`;
      rowEl.querySelector('.pf-fps-out').classList.toggle('pf-bad', !ok);
      if (ok) change(p.name, o, DEBOUNCE.number);
    };
    const custom = h('div', { class: 'pf-fps-custom pf-inline', hidden: !isCustom },
      h('input', { type: 'number', class: 'pf-number', min: 1, step: 1, value: cur.numerator, disabled, dataset: { role: 'num' },
        'aria-label': tr('Frames (numerator)'), oninput: (e) => setCustom(e.target.closest('.pf-row')) }),
      h('span', { class: 'pf-suffix', text: '/' }),
      h('input', { type: 'number', class: 'pf-number', min: 1, step: 1, value: cur.denominator, disabled, dataset: { role: 'den' },
        'aria-label': tr('Seconds (denominator)'), oninput: (e) => setCustom(e.target.closest('.pf-row')) }),
      out,
      ranges.length
        ? h('span', { class: 'pf-hint', text: `${tr('Allowed')}: ${ranges.map((r) => `${fps(r.min).toFixed(2)}–${fps(r.max).toFixed(2)}`).join(', ')}` })
        : null);
    return row(p, disabled, id, h('div', { class: 'pf-fps' }, select, custom));
  }

  function renderGroup(p, id, disabled, depth) {
    const checkable = p.groupType === 'checkable';
    const on = checkable ? !!value(p.name) : true;
    const legendText = p.description || p.name;
    const legend = h('legend', { class: 'pf-legend' });
    if (checkable) {
      legend.append(h('label', { class: 'pf-check', for: id },
        h('input', { type: 'checkbox', id, checked: on, disabled, dataset: { role: 'value' }, onchange: (e) => change(p.name, e.target.checked, DEBOUNCE.now, { rerender: true }) }),
        h('span', { text: legendText })));
    } else legend.textContent = legendText;
    const fs = h('fieldset', {
      class: `pf-group${checkable ? ' pf-checkable' : ''}${depth ? ' pf-nested' : ''}${!on ? ' pf-off' : ''}`,
      dataset: { prop: p.name },
      title: p.longDescription || undefined,
    }, legend);
    const body = h('div', { class: 'pf-group-body' });
    renderList(p.properties || [], body, disabled || !on, depth + 1);
    fs.append(body);
    return fs;
  }

  function focusIn(name, selector) {
    requestAnimationFrame(() => {
      const target2 = el.querySelector(`[data-prop="${cssEscape(name)}"]`)?.querySelector(selector);
      if (target2 && !target2.disabled) target2.focus();
    });
  }

  async function pressButton(p) {
    if (p.buttonType === 'url' && p.url) {
      openSafeUrl(p.url);
      return;
    }
    await flush();
    try {
      const r = await api.press(target, p.name);
      if (r.url) openSafeUrl(r.url);
      if (normalizeSchema(r)) apply(r);
      else if (r.changed !== false) await reload();
    } catch (err) {
      reportError(err);
    }
  }

  async function reload() {
    const r = await api.get(target);
    apply(r);
  }

  return {
    el,
    target,
    get schema() {
      return schema;
    },
    get dirty() {
      return dirty;
    },
    get original() {
      return original;
    },
    // Fetches the schema and renders it. Resolves with the schema; rejects if the object has no properties to show.
    async load() {
      const r = await api.get(target);
      const s = normalizeSchema(r);
      if (!s) throw new Error('No properties schema');
      original = JSON.parse(JSON.stringify(s.settings));
      schema = null;
      structureKey = '';
      apply(r);
      return schema;
    },
    // Sends anything still waiting and waits for OBS to answer.
    async settle() {
      await flush();
      await inflight;
    },
    // OBS's "Defaults" button: clears the user settings so every property is back to its default.
    async resetDefaults() {
      clearTimeout(timer);
      timer = null;
      pending = {};
      seq++;
      await inflight;
      dirty = true;
      const r = await api.set(target, {}, { replace: true });
      apply(r);
    },
    // Cancel: puts back the settings the form opened with.
    async revert() {
      clearTimeout(timer);
      timer = null;
      pending = {};
      seq++;
      await inflight;
      if (!dirty || !original) return;
      const r = await api.set(target, original, { replace: true });
      dirty = false;
      apply(r);
    },
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      el.remove();
    },
  };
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
