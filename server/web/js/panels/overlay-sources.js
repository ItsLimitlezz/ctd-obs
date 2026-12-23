// Relay Max: the overlays made in the same app, in the Sources dock (core/relay-overlays.js has the contract).
//   overlayMenuItem(...)  "Overlay ▸" in the Add source menu: the overlays by name, one click adds one to the scene
//   watchAddOverlay(...)  "#add-overlay=<id>" on the page (Relay's Overlays page links here): asks which scene, adds it
// Nothing here shows unless Relay announced its overlays (overlaysOn()): standalone CTD OBS Web is unchanged.

import { overlaysOn, overlaysPage, listOverlays, addOverlay, overlayName, overlayFromHash } from '../core/relay-overlays.js';
import { leave } from '../core/embed.js';

// adds the overlay and says what happened; resolves Relay's answer, or undefined after saying why not
async function add(ctx, overlay, scene) {
  const { ui, t } = ctx;
  let r;
  try {
    r = await addOverlay(overlay.id, scene);
  } catch (err) {
    ui.toast(`${t('Add overlay')}: ${err.message}`, 'error');
    return undefined;
  }
  const said = { name: overlay.name, scene: r.scene || scene };
  if (r.result === 'already') ui.toast(t('“{name}” is already in “{scene}”', said), 'info');
  else ui.toast(t('“{name}” added to “{scene}”', said), 'ok');
  return r;
}

// The Add source menu's entry, or null. scene(): the scene being edited; added(answer): after one was added.
export function overlayMenuItem(ctx, { anchor, scene, parent, added }) {
  if (!overlaysOn()) return null;
  const { ui, t } = ctx;
  return {
    label: `${t('Overlay')} ▸`,
    onselect: async () => {
      const r = anchor.getBoundingClientRect();
      const at = { x: Math.min(r.left + 48, window.innerWidth - 8), y: Math.max(8, Math.min(r.top + 8, window.innerHeight - 8)) };
      let list;
      try {
        list = await listOverlays();
      } catch (err) {
        ui.toast(`${t('Overlays')}: ${err.message}`, 'error');
        return;
      }
      const page = overlaysPage();
      if (!list.length && !page) { // a menu with nothing to choose can't be left with the keyboard: say it instead
        ui.toast(t('No overlays yet. Make one in Overlays first.'), 'info');
        return;
      }
      const back = parent ? [{ label: `‹ ${parent.label}`, onselect: () => ui.openMenu(parent.items().filter(Boolean), { ...at, back: anchor, label: parent.label }) }, '-'] : [];
      ui.openMenu([
        ...back,
        ...(list.length
          ? list.map((o) => ({ label: o.name, onselect: async () => {
            const done = await add(ctx, o, scene());
            if (done && added) added(done);
          } }))
          : [{ label: t('No overlays yet'), disabled: true }]),
        ...(page ? ['-', { label: list.length ? t('Make or edit overlays…') : t('Make one in Overlays…'), onselect: () => leave(page) }] : []),
      ], { ...at, back: anchor, label: t('Overlay') });
    },
  };
}

// "#add-overlay=<id>": once the page is connected and Relay's shell has answered, ask which scene (the one being
// edited first) and add it there. Landscape scenes only: `scenes()` is the main canvas's list. The hash is cleared
// as soon as it has been read, so a reload or the Back button doesn't ask again.
export function watchAddOverlay(ctx, { scenes, current, added }) {
  const { ui, t, store } = ctx;
  const { h } = ui;
  let asking = false;

  async function ask(id) {
    const name = await overlayName(id);
    if (!name) {
      ui.toast(`${t('Add overlay')}: ${t('That overlay no longer exists.')}`, 'error');
      return;
    }
    const list = scenes();
    const pick = ui.select({ label: t('Scene'), options: list, value: list.includes(current()) ? current() : list[0] });
    pick.setAttribute('data-autofocus', '');
    let go = false;
    const m = ui.modal({
      title: t('Add “{name}” to a scene', { name }),
      body: h('div', { class: 'w1-form', 'data-add-overlay': id },
        h('p', { class: 'w1-hint' }, t('The overlay goes on top of the scene you choose. You can move, resize or hide it there like any source.')),
        ui.field({ label: t('Scene'), control: pick })),
      actions: [ui.button({ label: t('Cancel'), onclick: () => m.close(false) }),
        ui.button({ label: t('Add'), variant: 'primary', attrs: { 'data-add': '' }, onclick: () => { go = true; m.close(true); } })],
      size: 'sm',
      onclose: async () => {
        if (!go) return;
        const done = await add(ctx, { id, name }, pick.value);
        if (done && added) added(done);
      },
    });
  }

  function look() {
    if (asking || !overlaysOn() || store.get('connection') !== 'connected' || !scenes().length) return;
    const id = overlayFromHash(location.hash);
    if (!id) return;
    // read once: gone from the address (and from history's current entry) before anything is asked
    history.replaceState(null, '', location.pathname + location.search);
    asking = true;
    ask(id).finally(() => {
      asking = false;
    });
  }
  window.addEventListener('hashchange', look);
  store.on('relayShell', look, { now: false });
  store.on('connection', look, { now: false });
  store.on('scenes', look, { now: false });
  look();
}
