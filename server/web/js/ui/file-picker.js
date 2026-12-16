// CTD OBS Web: a file and folder picker for path properties, over the CTD plugin's sandboxed ListDirectory request.
// The server decides which folders can be seen (its roots); the page only shows what it is given. Lane W5's contract:
//   ListDirectory { path?, filter? (the Qt filter, verbatim), dirsOnly? } → { ok, path, parent|null, roots: [{ name, path }],
//                                                   entries: [{ name, path, dir, size, mtime }] }
// It's a modal on the shell's overlay stack, so it sits above the Properties dialog and Escape closes only it.

import { modal } from './overlay.js';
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
 *   opts: { mode: 'file'|'directory'|'save', filter (OBS filter string), path (the current value), dir (a folder
 *           to start in instead), roots (from the schema), title, multiple, t }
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
  let current = { path: '', entries: [], roots: opts.roots || [], parent: null };

  return new Promise((resolve) => {
    const status = h('p', { class: 'pf-fp-status', role: 'status' });
    const crumbs = h('nav', { class: 'pf-fp-crumbs', 'aria-label': tr('Folder') });
    // a plain list of buttons (W8: no listbox around nested buttons); selection is aria-pressed
    const list = h('ul', { class: 'pf-fp-list', 'aria-label': tr('Files') });
    const roots = h('div', { class: 'pf-fp-roots' });
    const nameInput = mode === 'save'
      ? h('input', { type: 'text', class: 'input', value: baseOf(opts.path), 'aria-label': tr('File name'), autocomplete: 'off', spellcheck: 'false' })
      : null;
    const filterSelect = filters.length > 1
      ? h('select', {
        class: 'select', 'aria-label': tr('File types'),
        onchange: (e) => {
          patterns = filters[Number(e.target.value)].patterns;
          draw();
        },
      }, filters.map((f, i) => h('option', { value: String(i), text: f.label })))
      : null;
    let chosen = false;
    const choose = h('button', {
      type: 'button', class: 'btn btn-primary', dataset: { action: 'choose' },
      text: mode === 'directory' ? tr('Use this folder') : mode === 'save' ? tr('Save here') : tr('Select'),
      onclick: () => finish(),
    });
    const cancel = h('button', { type: 'button', class: 'btn btn-secondary', text: tr('Cancel'), onclick: () => m.close(false) });
    const body = h('div', { class: 'pf-fp-body' },
      roots, crumbs, list, status,
      nameInput ? h('label', { class: 'field pf-fp-name' }, h('span', { class: 'field-label', text: tr('File name') }), nameInput) : null,
      filterSelect ? h('label', { class: 'field' }, h('span', { class: 'field-label', text: tr('File types') }), filterSelect) : null);
    const m = modal({
      title: opts.title ? `${tr('Choose')}: ${opts.title}` : tr('Choose a file'),
      body,
      size: 'md',
      actions: [cancel, choose],
      onclose: () => {
        if (!chosen) resolve(null);
      },
    });
    m.el.classList.add('pf-fp');
    m.el.prepend(h('div', { class: 'pf-stripe', 'aria-hidden': 'true' }));

    function close(value) {
      chosen = true;
      m.close(true);
      resolve(value);
    }
    function finish() {
      if (mode === 'directory') return current.path ? close(current.path) : undefined;
      if (mode === 'save') {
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

    async function go(path) {
      status.textContent = tr('Loading…');
      try {
        const req = {};
        if (path) req.path = path;
        if (mode === 'directory') req.dirsOnly = true;
        // W5 takes the property's Qt filter verbatim ("Images (*.png);;All Files (*.*)"); the list is filtered here
        // by the chosen type too
        else if (opts.filter) req.filter = opts.filter;
        const r = await api.list(req);
        current = { path: r.path || path, entries: r.entries || [], roots: r.roots || current.roots, parent: r.parent ?? null };
        selected.clear();
        draw();
        status.textContent = '';
        const first = list.querySelector('button');
        if (first) first.focus();
      } catch (err) {
        const msg = `${tr("Can't open this folder")}: ${err.message}`;
        if (!current.path && path) await go(''); // fall back to the server's folders
        status.textContent = msg;
      }
    }

    function draw() {
      roots.replaceChildren(...current.roots.map((r) => h('button', {
        type: 'button', class: `btn btn-secondary pf-chip${current.path === r.path || current.path.startsWith(`${r.path}/`) ? ' pf-on' : ''}`, 'aria-pressed': String(current.path === r.path || current.path.startsWith(`${r.path}/`)), text: r.name || r.path,
        onclick: () => go(r.path),
      })));
      const parts = [];
      if (current.parent !== null && current.parent !== undefined) {
        parts.push(h('button', { type: 'button', class: 'btn btn-secondary btn-icon', 'aria-label': tr('Up one folder'), text: '↑', onclick: () => go(current.parent) }));
      }
      parts.push(h('span', { class: 'pf-fp-path', text: current.path }));
      crumbs.replaceChildren(...parts);

      const dirs = current.entries.filter((e) => e.dir);
      const files = mode === 'directory' ? [] : current.entries.filter((e) => !e.dir && matchesPatterns(e.name, patterns));
      const items = [...dirs, ...files];
      list.replaceChildren(...items.map((e) => {
        const path = e.path || joinPath(current.path, e.name);
        const btn = h('button', {
          type: 'button', class: `pf-fp-item${e.dir ? ' pf-dir' : ''}`,
          'aria-pressed': e.dir ? undefined : String(selected.has(path)),
          'aria-label': e.dir ? `${tr('Folder')}: ${e.name}` : undefined,
          onclick: () => {
            if (e.dir) return go(path);
            if (mode === 'save') {
              nameInput.value = e.name;
              return undefined;
            }
            if (!opts.multiple) selected.clear();
            if (selected.has(path)) selected.delete(path);
            else selected.add(path);
            for (const b of list.querySelectorAll('.pf-fp-item:not(.pf-dir)')) b.setAttribute('aria-pressed', String(selected.has(b.dataset.path)));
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

    const start = opts.dir || (opts.path ? (mode === 'directory' ? opts.path : dirOf(opts.path)) : '')
      || (current.roots[0] && current.roots[0].path) || '';
    go(start);
  });
}
