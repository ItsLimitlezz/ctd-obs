// CTD OBS Web: a file and folder picker for path properties, over the CTD plugin's sandboxed ListDirectory request.
// The server decides which folders can be seen (its roots); the page only shows what it is given.
//   ListDirectory { path, mode: 'file'|'directory'|'file_save', patterns? }
//     → { ok, path, parent, roots: [{ name, path }], entries: [{ name, path, dir, size? }] }

import { h, ensureStyles, parseFilter, matchesPatterns } from './properties-form.js';

const joinPath = (dir, name) => (dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`);
const dirOf = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) || '/' : '');
const baseOf = (p) => (p && p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p || '');

function formatSize(n) {
  if (typeof n !== 'number') return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * Opens the picker. Resolves with the chosen path (or paths, with multiple), or null when cancelled.
 *   opts: { mode: 'file'|'directory'|'file_save', filter (OBS filter string), path (the current value), dir (a folder
 *           to start in instead), title, multiple, t }
 */
export function pickPath(api, opts = {}) {
  ensureStyles();
  const tr = (s) => {
    const out = opts.t ? opts.t(s) : s;
    return typeof out === 'string' && out ? out : s;
  };
  const mode = opts.mode || 'file';
  const filters = parseFilter(opts.filter);
  let patterns = filters.length ? filters[0].patterns : [];
  const selected = new Set();
  let current = { path: '', entries: [], roots: [], parent: null };

  return new Promise((resolve) => {
    const titleId = `fp-title-${Date.now()}`;
    const status = h('p', { class: 'pf-fp-status', role: 'status' });
    const crumbs = h('nav', { class: 'pf-fp-crumbs', 'aria-label': tr('Folder') });
    const list = h('ul', { class: 'pf-fp-list', role: 'listbox', 'aria-label': tr('Files'), 'aria-multiselectable': opts.multiple ? 'true' : undefined });
    const roots = h('div', { class: 'pf-fp-roots' });
    const nameInput = mode === 'file_save'
      ? h('input', { type: 'text', class: 'pf-text', value: baseOf(opts.path), 'aria-label': tr('File name'), autocomplete: 'off', spellcheck: 'false' })
      : null;
    const filterSelect = filters.length > 1
      ? h('select', {
        class: 'pf-select', 'aria-label': tr('File types'),
        onchange: (e) => {
          patterns = filters[Number(e.target.value)].patterns;
          draw();
        },
      }, filters.map((f, i) => h('option', { value: String(i), text: f.label })))
      : null;
    const choose = h('button', {
      type: 'button', class: 'pf-button pf-primary',
      text: mode === 'directory' ? tr('Use this folder') : mode === 'file_save' ? tr('Save here') : tr('Select'),
      onclick: () => finish(),
    });
    const dlg = h('dialog', { class: 'pf-dialog pf-fp', 'aria-labelledby': titleId },
      h('div', { class: 'pf-stripe', 'aria-hidden': 'true' }),
      h('header', { class: 'pf-head' },
        h('h2', { id: titleId, class: 'pf-title', text: opts.title ? `${tr('Choose')}: ${opts.title}` : tr('Choose a file') }),
        h('button', { type: 'button', class: 'pf-icon pf-close', 'aria-label': tr('Close'), text: '✕', onclick: () => close(null) })),
      h('div', { class: 'pf-body pf-fp-body' }, roots, crumbs, list, status),
      h('footer', { class: 'pf-foot' },
        nameInput ? h('label', { class: 'pf-fp-name' }, h('span', { text: tr('File name') }), nameInput) : null,
        filterSelect,
        h('span', { class: 'pf-spacer' }),
        h('button', { type: 'button', class: 'pf-button', text: tr('Cancel'), onclick: () => close(null) }),
        choose));

    function close(value) {
      dlg.close();
      dlg.remove();
      resolve(value);
    }
    function finish() {
      if (mode === 'directory') return close(current.path || null);
      if (mode === 'file_save') {
        const name = nameInput.value.trim();
        if (!name || name.includes('/')) {
          status.textContent = tr('Type a file name');
          nameInput.focus();
          return undefined;
        }
        return close(joinPath(current.path, name));
      }
      if (!selected.size) {
        status.textContent = tr('Pick a file first');
        return undefined;
      }
      return close(opts.multiple ? [...selected] : [...selected][0]);
    }
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(null);
    });

    async function go(path) {
      status.textContent = tr('Loading…');
      try {
        const r = await api.list({ path, mode, patterns });
        current = { path: r.path || path, entries: r.entries || [], roots: r.roots || [], parent: r.parent ?? null };
        selected.clear();
        draw();
        status.textContent = '';
        const first = list.querySelector('button');
        if (first) first.focus();
      } catch (err) {
        status.textContent = `${tr("Can't open this folder")}: ${err.message}`;
        if (!current.path && path) await go(''); // fall back to the server's first root
      }
    }

    function draw() {
      roots.replaceChildren(...current.roots.map((r) => h('button', {
        type: 'button', class: `pf-chip${current.path.startsWith(r.path) ? ' pf-on' : ''}`, text: r.name || r.path,
        onclick: () => go(r.path),
      })));
      const parts = [];
      if (current.parent !== null && current.parent !== undefined) {
        parts.push(h('button', { type: 'button', class: 'pf-icon', 'aria-label': tr('Up one folder'), text: '↑', onclick: () => go(current.parent) }));
      }
      parts.push(h('span', { class: 'pf-mono pf-fp-path', text: current.path }));
      crumbs.replaceChildren(...parts);

      const dirs = current.entries.filter((e) => e.dir);
      const files = mode === 'directory' ? [] : current.entries.filter((e) => !e.dir && matchesPatterns(e.name, patterns));
      const items = [...dirs, ...files];
      list.replaceChildren(...items.map((e) => {
        const path = e.path || joinPath(current.path, e.name);
        const btn = h('button', {
          type: 'button', class: `pf-fp-item${e.dir ? ' pf-dir' : ''}`, role: 'option',
          'aria-selected': String(selected.has(path)),
          onclick: () => {
            if (e.dir) return go(path);
            if (mode === 'file_save') {
              nameInput.value = e.name;
              return undefined;
            }
            if (!opts.multiple) selected.clear();
            if (selected.has(path)) selected.delete(path);
            else selected.add(path);
            for (const b of list.querySelectorAll('.pf-fp-item')) b.setAttribute('aria-selected', String(selected.has(b.dataset.path)));
            return undefined;
          },
          ondblclick: () => {
            if (!e.dir && mode === 'file') {
              selected.clear();
              selected.add(path);
              finish();
            }
          },
        },
        h('span', { class: 'pf-fp-icon', 'aria-hidden': 'true', text: e.dir ? '▸' : '·' }),
        h('span', { class: 'pf-fp-name-text', text: e.name }),
        h('span', { class: 'pf-fp-size', text: e.dir ? '' : formatSize(e.size) }));
        btn.dataset.path = path;
        return h('li', {}, btn);
      }));
      if (!items.length) list.append(h('li', { class: 'pf-elist-empty', text: tr('Nothing here') }));
    }

    document.body.append(dlg);
    dlg.showModal();
    const start = opts.dir || (opts.path ? (mode === 'directory' ? opts.path : dirOf(opts.path)) : '');
    go(start);
  });
}
