// The list manager behind Profiles and Scene Collections: list, switch, new, duplicate, rename, remove,
// import, export. Each action shows only when obs-websocket or the CTD plugin can do it; switching is blocked while
// live, with the reason.

import { h, ensureCss, useShellUi, notify, confirmDialog, promptName, nameError, watchLive, liveWords, hasWebRequests, listen, maybeVendor } from './settings-kit.js';

// kind: {
//   what: 'profile', title: 'Profiles', listEvent, currentEvent,
//   list(obs) -> { current, names }, switchTo(obs, name), create(obs, name), remove?(obs, name),
//   extra: { rename?, duplicate?, remove?, export?, import? }: functions using the CTD plugin's requests, offered
//          only when the plugin has them (hasWebRequests),
//   switchHelp, liveBlock(live) -> bool
// }
// Anything that can switch profile or collection, even for a moment, is off while live (the plugin refuses it too).
export function createNamedList(root, ctx, kind) {
  ensureCss();
  useShellUi(ctx.ui);
  const obs = ctx.obs;
  let state = { current: '', names: [] };
  let live = { any: false };
  const caps = { rename: false, duplicate: false, remove: !!kind.remove, export: false, import: false };

  const listEl = h('ul', { class: 'w4-namelist', 'aria-label': kind.title });
  const banner = h('p', { class: 'w4-note warn', role: 'status', hidden: true });
  const gaps = h('p', { class: 'w4-help w4-gaps' });
  const newBtn = h('button', { type: 'button', class: 'w4-btn primary', 'data-action': 'new', onclick: () => create() }, `New ${kind.what}`);
  const importBtn = h('button', { type: 'button', class: 'w4-btn', 'data-action': 'import', hidden: true, onclick: () => importFile() }, 'Import…');
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, 'aria-hidden': 'true' });
  fileInput.addEventListener('change', () => onFile());
  root.replaceChildren(h('div', { class: 'w4-named', 'data-kind': kind.what },
    h('header', { class: 'w4-named-head' }, h('h2', { class: 'w4-title' }, kind.title),
      h('div', { class: 'w4-row' }, newBtn, importBtn, fileInput)),
    h('p', { class: 'w4-help' }, kind.help),
    banner, listEl, gaps));

  const watcher = watchLive(obs, (l) => {
    live = l;
    render();
  });
  const onList = () => refresh();
  const offs = [listen(obs, kind.listEvent, onList), listen(obs, kind.currentEvent, onList)];

  probe().then(refresh);

  async function probe() {
    const plugin = await hasWebRequests(obs);
    // some actions need a CTD OBS hook as well as the plugin request (GetCapabilities.hooks)
    const capsAnswer = plugin && kind.hooks ? await maybeVendor(obs, 'GetCapabilities').catch(() => null) : null;
    const hooks = (capsAnswer && capsAnswer.ok !== false && capsAnswer.hooks) || {};
    for (const cap of ['rename', 'duplicate', 'remove', 'export', 'import']) {
      const needs = kind.hooks && kind.hooks[cap];
      if (!caps[cap]) caps[cap] = plugin && typeof kind.extra[cap] === 'function' && (!needs || !!hooks[needs]);
    }
    importBtn.hidden = !caps.import;
    const missing = ['rename', 'duplicate', 'remove', 'export', 'import'].filter((c) => !caps[c]);
    gaps.textContent = missing.length
      ? `${sentence(missing.map((m) => ({ rename: 'renaming', duplicate: 'duplicating', remove: 'removing', export: 'exporting', import: 'importing' }[m])))} ${kind.what}s ${missing.length > 1 ? 'need' : 'needs'} a CTD OBS update, so ${missing.length > 1 ? 'those buttons aren\'t' : 'that button isn\'t'} shown yet.`
      : '';
    if (caps.export && kind.exportNote) gaps.textContent = `${kind.exportNote} ${gaps.textContent}`.trim();
  }

  async function refresh() {
    try {
      state = await kind.list(obs);
    } catch (err) {
      listEl.replaceChildren(h('li', { class: 'w4-error' }, `Couldn't list ${kind.what}s: ${err.message}`));
      return;
    }
    render();
  }

  function blocked() {
    return kind.liveBlock(live);
  }

  function render() {
    const b = blocked();
    banner.hidden = !b;
    newBtn.disabled = b;
    importBtn.disabled = b;
    banner.textContent = b ? `CTD OBS is ${liveWords(live)}. ${kind.switchHelp}` : '';
    listEl.replaceChildren(...state.names.map((name) => {
      const isCurrent = name === state.current;
      const actions = [];
      if (!isCurrent) {
        actions.push(h('button', {
          type: 'button', class: 'w4-btn', 'data-action': 'switch', disabled: b,
          title: b ? kind.switchHelp : null, onclick: () => switchTo(name),
        }, 'Switch'));
      }
      if (caps.duplicate) actions.push(h('button', { type: 'button', class: 'w4-btn ghost', 'data-action': 'duplicate', disabled: b, onclick: () => duplicate(name) }, 'Duplicate'));
      if (caps.rename) actions.push(h('button', { type: 'button', class: 'w4-btn ghost', 'data-action': 'rename', disabled: b, onclick: () => rename(name) }, 'Rename'));
      if (caps.export) actions.push(h('button', { type: 'button', class: 'w4-btn ghost', 'data-action': 'export', onclick: () => exportOne(name) }, 'Export'));
      if (caps.remove) {
        actions.push(h('button', {
          type: 'button', class: 'w4-btn ghost danger', 'data-action': 'remove',
          disabled: state.names.length < 2 || b || (isCurrent && !kind.remove),
          'aria-description': state.names.length < 2 ? `OBS needs at least one ${kind.what}.`
            : isCurrent && !kind.remove ? `Switch to another ${kind.what} first.` : null,
          onclick: () => remove(name),
        }, 'Remove'));
      }
      return h('li', {
        class: `w4-nameitem${isCurrent ? ' current' : ''}`, 'aria-current': isCurrent ? 'true' : null, 'data-name': name,
      },
      h('span', { class: 'w4-name' }, name),
      isCurrent ? h('span', { class: 'w4-badge' }, 'Current') : null,
      h('span', { class: 'w4-row w4-name-actions' }, actions));
    }));
  }

  async function run(fn, what) {
    try {
      await fn();
      await refresh();
      return true;
    } catch (err) {
      notify(ctx, `${what}: ${err.message}`, true);
      await refresh();
      return false;
    }
  }

  async function switchTo(name) {
    if (blocked()) return notify(ctx, kind.switchHelp, true);
    if (kind.beforeSwitch && !(await kind.beforeSwitch(name))) return undefined;
    if (await run(() => kind.switchTo(obs, name), 'Switch')) notify(ctx, `Switched to "${name}"`);
    return undefined;
  }

  async function create() {
    const name = await promptName(ctx, {
      title: `New ${kind.what}`, label: 'Name', ok: 'Create', validate: (n) => nameError(n, state.names, kind.what),
    });
    if (!name) return;
    if (blocked() && kind.createSwitches) return notify(ctx, kind.switchHelp, true);
    if (await run(() => kind.create(obs, name), `New ${kind.what}`)) notify(ctx, `Created "${name}"${kind.createSwitches ? ' and switched to it' : ''}`);
  }

  async function duplicate(name) {
    const newName = await promptName(ctx, {
      title: `Duplicate ${kind.what}`, label: 'Name of the copy', value: `${name} (copy)`, ok: 'Duplicate',
      validate: (n) => nameError(n, state.names, kind.what),
    });
    if (!newName) return;
    if (await run(() => kind.extra.duplicate(obs, name, newName), 'Duplicate')) notify(ctx, `Duplicated as "${newName}"`);
  }

  async function rename(name) {
    const newName = await promptName(ctx, {
      title: `Rename ${kind.what}`, label: 'New name', value: name, ok: 'Rename',
      validate: (n) => (n === name ? 'Type a different name.' : nameError(n, state.names.filter((x) => x !== name), kind.what)),
    });
    if (!newName) return;
    if (await run(() => kind.extra.rename(obs, name, newName), 'Rename')) notify(ctx, `Renamed to "${newName}"`);
  }

  async function remove(name) {
    const isCurrent = name === state.current;
    const ok = await confirmDialog(ctx, {
      title: `Remove the ${kind.what} "${name}"?`,
      body: `${kind.removeWarning}${isCurrent ? ` It's the current ${kind.what}, so CTD OBS switches to another one first.` : ''} This can't be undone.`,
      ok: 'Remove', danger: true,
    });
    if (!ok) return;
    const fn = kind.remove ? () => kind.remove(obs, name) : () => kind.extra.remove(obs, name);
    if (await run(fn, 'Remove')) notify(ctx, `Removed "${name}"`);
  }

  async function exportOne(name) {
    await run(async () => {
      const { fileName, mimeType, text } = await kind.extra.export(obs, name);
      const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
      const a = h('a', { href: url, download: fileName, hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'Export');
  }

  function importFile() {
    fileInput.value = '';
    fileInput.click();
  }

  async function onFile() {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) return notify(ctx, 'That file is too big to import (over 20 MB).', true);
    const text = await file.text();
    const base = file.name.replace(/\.(json|zip)$/i, '').replace(/\.ctd-profile$/i, '');
    const name = await promptName(ctx, {
      title: `Import ${kind.what}`, label: 'Name', value: base, ok: 'Import', validate: (n) => nameError(n, state.names, kind.what),
    });
    if (!name) return undefined;
    if (blocked()) return notify(ctx, kind.switchHelp, true);
    if (await run(() => kind.extra.import(obs, name, text), 'Import')) notify(ctx, `Imported "${name}"`);
    return undefined;
  }

  return {
    destroy() {
      watcher.stop();
      offs.forEach((off) => off());
    },
  };
}

function sentence(words) {
  const s = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0];
  return s.charAt(0).toUpperCase() + s.slice(1);
}
