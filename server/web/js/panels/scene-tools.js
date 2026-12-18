// Shared by the Scenes and Sources docks (lane W1): a name prompt, submenus on top of ui.openMenu, unique names,
// and the CTD plugin's extra requests (scene order, groups, scale filtering), which obs-websocket 5 doesn't have.
// Everything visual comes from ctx.ui.

// "Name", "Name 2", "Name 3", …: the first one not taken
export function uniqueName(base, taken) {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  const m = /^(.*?)(?: (\d+))?$/.exec(base);
  let n = m[2] ? Number(m[2]) + 1 : 2;
  while (set.has(`${m[1]} ${n}`)) n++;
  return `${m[1]} ${n}`;
}

// asks for a name in a modal; resolves the trimmed name, or null. validate(name) → a problem, or ''.
export function promptName(ui, t, { title, label, value = '', action, validate }) {
  const { h } = ui;
  return new Promise((resolve) => {
    let result = null;
    const input = ui.textInput({ label, value, autocomplete: 'off' });
    input.setAttribute('data-autofocus', '');
    const err = h('p', { class: 'field-error', role: 'alert' });
    const ok = ui.button({ label: action || t('OK'), variant: 'primary', attrs: { 'data-ok': '' }, onclick: () => submit() });
    const cancel = ui.button({ label: t('Cancel'), variant: 'secondary', attrs: { 'data-cancel': '' }, onclick: () => m.close(false) });
    const check = () => {
      const v = input.value.trim();
      const problem = !v ? t('Type a name.') : validate ? validate(v) : '';
      err.textContent = problem || '';
      ok.disabled = !!problem;
      return !problem;
    };
    const submit = () => {
      if (!check()) return;
      result = input.value.trim();
      m.close(true);
    };
    input.addEventListener('input', check);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submit();
      }
    });
    const m = ui.modal({
      title,
      body: h('form', { class: 'w1-form', onsubmit: (e) => e.preventDefault() }, ui.field({ label, control: input }), err),
      actions: [cancel, ok],
      size: 'sm',
      onclose: () => resolve(result),
    });
    m.el.classList.add('w1-prompt');
    check();
    input.select();
  });
}

// a menu item that opens a second menu in place of the first (W0's menus are one level). The submenu starts with
// "‹ <parent>", so a phone drills down and back instead of stacking menus.
export function subMenu(ui, label, items, anchor, extra = {}, parent = null) {
  return {
    label: `${label} ▸`,
    ...extra,
    onselect: () => {
      const r = anchor.getBoundingClientRect();
      const at = { x: Math.min(r.left + 48, window.innerWidth - 8), y: Math.max(8, Math.min(r.top + 8, window.innerHeight - 8)) };
      const back = parent ? [{ label: `‹ ${parent.label}`, onselect: () => ui.openMenu(parent.items().filter(Boolean), { ...at, back: anchor, label: parent.label }) }, '-'] : [];
      ui.openMenu([...back, ...items.filter(Boolean)], { ...at, back: anchor, label });
    },
  };
}

// what this CTD plugin build can do beyond obs-websocket (W5's GetCapabilities, asked once per connection):
// sceneOrder (SetSceneIndex through CTD OBS's frontend hook), groups (CreateGroup/UngroupSceneItem),
// options (Get/SetSceneItemOptions: scale filtering, blending method, colour tag, show/hide transitions),
// deinterlace (Get/SetSourceDeinterlace)
const capsCache = new WeakMap();
export function capabilities(obs) {
  if (!capsCache.has(obs)) {
    capsCache.set(obs, obs.vendor('GetCapabilities').then((r) => {
      const names = new Set(((r && r.requests) || []).map((x) => (typeof x === 'string' ? x : x.name)));
      const hooks = (r && r.hooks) || {};
      return {
        sceneOrder: !!hooks.sceneReorder && names.has('SetSceneIndex'),
        groups: names.has('CreateGroup') && names.has('UngroupSceneItem'),
        options: names.has('SetSceneItemOptions'),
        optionsList: names.has('GetSceneItemOptionsList'),
        deinterlace: names.has('GetSourceDeinterlace') && names.has('SetSourceDeinterlace'),
      };
    }, () => ({})));
  }
  return capsCache.get(obs);
}
export async function vendorCall(obs, type, data) {
  const r = await obs.vendor(type, data);
  if (r && r.ok === false) throw new Error(r.error || `${type} failed`);
  return r || {};
}
export const NEEDS_PLUGIN = 'needs a newer CTD plugin';

// a lane module that may not have landed yet (W2 Filters, W6 Properties, W9 Transform): null until it has
const optional = new Map();
export function optionalModule(path) {
  if (!optional.has(path)) optional.set(path, import(path).catch(() => null));
  return optional.get(path);
}
