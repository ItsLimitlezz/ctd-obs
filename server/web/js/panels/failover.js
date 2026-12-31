// Camera failover (lane W10): when a camera on air fails, cut to a backup by itself. The rules run in the CTD plugin
// (plugins/ctd-live-source/docs/failover.md); this is its settings window, CTD ▸ Failover…, as a panel. Every change is
// saved at once. Vendor requests: GetFailover, SetFailover (docs/api.md "Failover"); a backup is always a scene, so the
// lists say which cameras a scene shows. What a camera or capture card shows when it fails is saved as a small picture of
// 64 x 36 dots (GetFailoverPicture): the plugin compares exactly that, so it is what is shown here too.
import { engine, sourceLabels, words } from '../core/words.js';

const HEALTH = {
  live: ['ok', 'Receiving'],
  ready: ['idle', 'Ready'], // nothing shows it, and Relay says it is sending
  off: ['idle', 'Not in use'],
};
const FAILED = {
  'signal-lost': 'No signal',
  'color-bars': 'Colour bars',
  'image-match': 'Failure picture',
  'frozen-picture': 'Frozen',
};
const DOTS = { w: 64, h: 36 };
const MOST_PICTURES = 4;

// a picture file as the plugin wants it: each dot the average of its part, R, G, B, base64
async function dotsOf(file) {
  const image = await createImageBitmap(file);
  const by = 4;
  const canvas = Object.assign(document.createElement('canvas'), { width: DOTS.w * by, height: DOTS.h * by });
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = g.getImageData(0, 0, canvas.width, canvas.height);
  let out = '';
  for (let y = 0; y < DOTS.h; y++) {
    for (let x = 0; x < DOTS.w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let i = 0; i < by * by; i++) sum += data[((y * by + (i >> 2)) * canvas.width + x * by + (i & 3)) * 4 + c];
        out += String.fromCharCode(Math.round(sum / (by * by)));
      }
    }
  }
  return btoa(out);
}
function drawDots(canvas, rgb) {
  const dots = atob(rgb);
  const image = new ImageData(DOTS.w, DOTS.h);
  for (let i = 0; i < DOTS.w * DOTS.h; i++) {
    for (let c = 0; c < 3; c++) image.data[i * 4 + c] = dots.charCodeAt(i * 3 + c);
    image.data[i * 4 + 3] = 255;
  }
  canvas.getContext('2d').putImageData(image, 0, 0);
}

const NOT_VERTICAL = {
  off: 'The vertical canvas is off, so nothing is switched there.',
  'no-scenes': 'The vertical canvas has no scenes yet, so nothing is switched there.',
  missing: 'There is no vertical canvas here, so nothing is switched there.',
};
const CANVASES = [
  { id: 'main', target: 'target', scenes: 'allScenes', of: (s) => s, patch: (p) => p },
  { id: 'vertical', target: 'verticalTarget', scenes: 'allVerticalScenes', of: (s) => s.vertical, patch: (p) => ({ vertical: p }) },
];

export const panel = {
  id: 'failover',
  title: 'Camera failover',
  icon: 'failover',
  area: 'nav',
  order: 72,
  mount(el, ctx) {
    const { obs, store, ui, t } = ctx;
    const { h } = ui;
    const box = h('div', { class: 'stack ctd-panel fo', id: 'failover' }, ui.skeleton());
    el.append(box);

    let state = null; // the last answer
    let shape = ''; // what the controls were drawn from: a camera's health alone never redraws them
    let canvas = 'main';
    let moreOpen = false;
    const picturesOpen = new Set(); // cameras
    const pictures = new Map(); // what GetFailoverPicture said, by camera and id: a picture never changes
    let changes = 0; // an answer asked for before a change is out of date
    let saving = Promise.resolve();

    // what to change, or a function that says it from the state as the changes before it left it
    function save(change) {
      changes++;
      saving = saving.then(async () => {
        const r = await ui.attempt(() => obs.vendor('SetFailover', typeof change === 'function' ? change() : change), t('Camera failover'));
        changes++;
        if (r && r.ok) return show(r);
        if (r) ui.toast(r.error || t("That couldn't be saved."), 'error');
        shape = ''; // the control goes back to what is saved
        if (state) show(state);
        return undefined;
      });
      return saving;
    }
    const saveCamera = (source, patch) => save({ cameras: [{ source, ...patch }] });

    // ---- names
    const labels = () => sourceLabels(state.cameras.map((c) => ({ name: c.source, relayFeed: c.kind === 'relay' })));
    // the scenes of a canvas, the main one's in the page's order
    function scenesOf(c) {
      const list = state[c.scenes] || [];
      const order = c.id === 'main' ? store.get('scenes') || [] : [];
      const at = (s) => (order.indexOf(s.name) + 1 || order.length + 1);
      return [...list].sort((a, b) => at(a) - at(b));
    }
    // "Wide", and which cameras it shows unless its name says so: "Wide (Cam 2, Cam 3)"
    function sceneLabel(scene, names) {
      const shows = scene.cameras.map((c) => names.get(c.name) || c.name);
      return !shows.length || (shows.length === 1 && shows[0] === scene.name) ? scene.name : `${scene.name} (${shows.join(', ')})`;
    }

    // ---- what a camera shows when it fails
    async function fillPicture(canvas, source, id) {
      const key = JSON.stringify([source, id]);
      if (!pictures.has(key)) pictures.set(key, obs.vendor('GetFailoverPicture', { source, id }).then((r) => (r.ok ? r.rgb : '')).catch(() => ''));
      const rgb = await pictures.get(key);
      if (rgb) drawDots(canvas, rgb);
      else pictures.delete(key); // asked for again the next time it is drawn
    }
    function drawPictures(cam, i, name) {
      const saved = cam.pictures || [];
      const full = saved.length >= MOST_PICTURES;
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true, id: `fo-picture-file-${i}`, onchange: async () => {
        const [chosen] = file.files;
        file.value = '';
        if (!chosen) return;
        let addPicture;
        try {
          addPicture = await dotsOf(chosen);
        } catch {
          ui.toast(t("That file isn't a picture."), 'error');
          return;
        }
        saveCamera(cam.source, { addPicture });
      } });
      const one = (p, k) => {
        const canvas = p.id === 'old' ? null : h('canvas', { width: DOTS.w, height: DOTS.h, class: 'fo-picture', role: 'img', 'aria-label': t('Failure picture {n} of {name}', { n: k + 1, name }) });
        if (canvas) fillPicture(canvas, cam.source, p.id);
        return h('li', { 'data-picture': p.id },
          canvas || h('p', { class: 'dim' }, t('Saved in an earlier version: it only counts after the wait. Save it again to have it count at once.')),
          p.plain ? h('p', { class: 'dim' }, t('One plain colour: a shot that looks exactly like this counts as failed too.')) : null,
          ui.button({ id: `fo-picture-remove-${i}-${k}`, label: t('Remove'), onclick: () => saveCamera(cam.source, { removePicture: p.id }) }));
      };
      return h('details', { class: 'fo-pictures', open: picturesOpen.has(cam.source), ontoggle: (e) => { picturesOpen[e.target.open ? 'add' : 'delete'](cam.source); } },
        h('summary', { id: `fo-pictures-${i}` }, saved.length ? t('Failure pictures ({n})', { n: saved.length }) : t('What does it look like when it fails?')),
        h('div', { class: 'stack' },
          h('p', { class: 'dim' }, t('Unplug it, wait for its “no signal” screen, and save it. When that is on air again, {obs} cuts away at once, without a wait or a fade. If it goes black first, save both.', { obs: words.heading() })),
          saved.length && !state.enabled && !state.vertical.enabled ? h('p', { class: 'ctd-warn-text', 'data-role': 'pictures-off' }, t('Failover is off, so this does nothing yet. Turn it on at the top.')) : null,
          saved.length ? h('ul', { class: 'fo-picture-list' }, saved.map(one)) : null,
          full ? h('p', { class: 'dim' }, t('That is as many as a camera can have. Remove one to save another.')) : null,
          h('div', { class: 'row' },
            ui.button({ id: `fo-picture-save-${i}`, label: t('Save what it shows now'), attrs: { disabled: full }, onclick: () => saveCamera(cam.source, { picture: 'save' }) }),
            ui.button({ id: `fo-picture-choose-${i}`, label: t('Use a picture file…'), attrs: { disabled: full }, onclick: () => file.click() }), file)));
    }

    // ---- one canvas: its switch, each camera's backup, and the backups for every camera
    function drawCanvas(c) {
      const own = c.of(state);
      const names = labels();
      const scenes = scenesOf(c);
      const known = new Map(scenes.map((s) => [s.name, s]));
      const list = own.scenes.map((s) => s.name);
      // the whole list is sent, so each edit starts from the latest one: two quick ones must not undo each other
      const saveList = (edit) => save(() => c.patch({ scenes: edit(c.of(state).scenes.map((s) => s.name)).map((name) => ({ name })) }));
      const said = (name) => (known.has(name) ? sceneLabel(known.get(name), names) : t('{name} (no longer there)', { name }));
      const hasBackup = list.length > 0 || state.cameras.some((cam) => cam[c.target]);

      const row = (cam, i) => {
        const name = names.get(cam.source);
        const gone = cam[c.target] && !known.has(cam[c.target]);
        return h('li', { class: 'ctd-row', 'data-camera': cam.source },
          h('div', { class: 'ctd-row-main' },
            h('div', { class: 'row' }, h('strong', { class: 'ctd-name' }, name), h('span', { class: 'fo-health' }))),
          ui.field({ label: t('If it fails, go to'), id: `fo-${c.id}-target-${i}`,
            control: ui.select({ label: t('If {name} fails, go to', { name }), value: cam[c.target], disabled: !cam.watch,
              options: [
                { value: '', label: cam.watch ? t('The first backup that works') : t('Not watched') },
                // a scene that shows this camera would fail with it
                ...scenes.map((s) => ({ value: s.name, label: sceneLabel(s, names), disabled: s.cameras.some((x) => x.name === cam.source) && s.name !== cam[c.target] })),
                ...(gone ? [{ value: cam[c.target], label: said(cam[c.target]) }] : []),
              ],
              onchange: (value) => saveCamera(cam.source, { [c.target]: value }) }) }),
          cam.watch ? drawPictures(cam, i, name) : null);
      };
      const move = (name, by) => saveList((names) => {
        const i = names.indexOf(name);
        if (i >= 0 && i + by >= 0) names.splice(i + by, 0, names.splice(i, 1)[0]);
        return names;
      });
      return h('div', { class: 'stack' },
        ui.toggle({ id: `fo-${c.id}-on`, checked: own.enabled, onchange: (enabled) => save(c.patch({ enabled })),
          label: c.id === 'main' ? t('Switch by itself when a camera on air fails') : t('Switch the vertical canvas by itself when its camera fails') }),
        c.id === 'vertical' && NOT_VERTICAL[own.state] ? h('p', { class: 'ctd-warn-text' }, t(NOT_VERTICAL[own.state])) : null,
        own.enabled && !hasBackup ? h('p', { class: 'ctd-warn-text', 'data-role': 'no-backup' }, t('Choose a backup below. Until then there is nowhere to switch to.')) : null,
        h('h3', { class: 'section-title' }, t('Cameras')),
        state.cameras.length ? h('ul', { class: 'ctd-list' }, state.cameras.map(row))
          : ui.empty({ icon: 'feeds', title: t('No cameras yet'), text: t('Add a camera or a capture card to a scene and it shows here.') }),
        h('h3', { class: 'section-title' }, t('Backups for every camera')),
        h('p', { class: 'dim' }, t('Tried from the top. One that shows a failed camera is skipped, so put a scene without a camera last.')),
        list.length ? h('ol', { class: 'ctd-list fo-backups' }, list.map((name, i) => h('li', { class: 'ctd-row', 'data-backup': name },
          h('div', { class: 'ctd-row-main' }, h('span', { class: 'ctd-name' }, `${i + 1}. ${said(name)}`)),
          h('div', { class: 'row' },
            ui.iconButton({ icon: 'up', id: `fo-${c.id}-up-${i}`, label: t('Move {name} up', { name }), attrs: { disabled: i === 0 }, onclick: () => move(name, -1) }),
            ui.iconButton({ icon: 'down', id: `fo-${c.id}-down-${i}`, label: t('Move {name} down', { name }), attrs: { disabled: i === list.length - 1 }, onclick: () => move(name, 1) }),
            ui.iconButton({ icon: 'trash', id: `fo-${c.id}-remove-${i}`, label: t('Remove {name}', { name }), onclick: () => saveList((names) => names.filter((n) => n !== name)) }))))) : null,
        ui.select({ id: `fo-${c.id}-add`, label: t('Add a backup'), value: '',
          options: [{ value: '', label: t('Add a backup…') }, ...scenes.filter((s) => !list.includes(s.name)).map((s) => ({ value: s.name, label: sceneLabel(s, names) }))],
          onchange: (value) => value && saveList((names) => (names.includes(value) ? names : [...names, value])) }));
    }

    // ---- what counts as failed, and the waits: the same for both canvases
    function drawMore() {
      const names = labels();
      const seconds = (id, label, key, min, max) => ui.field({ label, id,
        control: ui.numberInput({ label, value: state[key] / 1000, min, max,
          onchange: (v) => save({ [key]: Math.round(Math.min(max, Math.max(min, Number.isFinite(v) ? v : min)) * 1000) }) }) });
      const checks = [['signalLost', t('No signal')], ['bars', t('Colour bars')], ['frozen', t('Frozen picture')]];
      return h('details', { class: 'fo-more', open: moreOpen, ontoggle: (e) => { moreOpen = e.target.open; } },
        h('summary', { id: 'fo-more' }, t('More settings')),
        h('div', { class: 'stack' },
          seconds('fo-delay', t('Wait before switching (seconds)'), 'delayMs', 0, 60),
          h('p', { class: 'dim' }, t('A failure picture never waits.')),
          seconds('fo-frozen', t('Frozen means no change for (seconds)'), 'frozenMs', 1, 600),
          ui.toggle({ id: 'fo-return', checked: state.returnWhenBack, label: t('Go back when the camera works again'), onchange: (returnWhenBack) => save({ returnWhenBack }) }),
          state.returnWhenBack ? seconds('fo-return-after', t('After it has worked for (seconds)'), 'returnAfterMs', 0, 600) : null,
          state.cameras.length ? h('h3', { class: 'section-title' }, t('What counts as failed')) : null,
          state.cameras.map((cam, i) => h('fieldset', { class: 'fo-checks' },
            h('legend', {}, names.get(cam.source)),
            ui.toggle({ id: `fo-watch-${i}`, checked: cam.watch, label: t('Watch this camera'), onchange: (watch) => saveCamera(cam.source, { watch }) }),
            cam.watch ? checks.map(([key, label]) => ui.toggle({ id: `fo-${key}-${i}`, checked: cam[key], label, onchange: (on) => saveCamera(cam.source, { [key]: on }) })) : null))));
    }

    function draw() {
      const focus = box.contains(document.activeElement) ? document.activeElement.id : '';
      const vertical = state.vertical.state === 'ready' || state.vertical.enabled;
      if (!vertical) canvas = 'main';
      const body = vertical
        ? ui.tabs({ label: t('Canvas'), value: `fo-${canvas}`, onchange: (id) => { canvas = id.slice(3); health(); },
          tabs: CANVASES.map((c) => ({ id: `fo-${c.id}`, label: c.id === 'main' ? t('Main') : t('Vertical'), render: (into) => into.append(drawCanvas(c)) })) }).el
        : drawCanvas(CANVASES[0]);
      box.replaceChildren(
        h('p', { class: 'dim' }, t('When a camera on air fails, {obs} cuts to a backup. Cutting back yourself always wins.', { obs: words.heading() })),
        body, drawMore(), h('p', { class: 'dim', 'data-role': 'last', 'aria-live': 'polite' }));
      health();
      if (focus) document.getElementById(focus)?.focus();
    }

    // the parts that change by themselves: each camera's state, and the last switch
    function health() {
      if (!state) return;
      const by = new Map(state.cameras.map((c) => [c.source, c]));
      for (const li of box.querySelectorAll('[data-camera]')) {
        const cam = by.get(li.dataset.camera);
        const spot = li.querySelector('.fo-health');
        const [kind, word] = cam.health === 'down' ? ['error', FAILED[cam.reason] || 'No signal'] : HEALTH[cam.health] || HEALTH.off;
        if (spot.dataset.word === word) continue;
        spot.dataset.word = word;
        spot.replaceChildren(ui.statusPill(kind, t(word), { 'data-health': cam.health }));
      }
      const last = box.querySelector('[data-role=last]');
      const text = state.last ? t('Last switch at {time}: {what}', { time: new Date(state.lastAtMs).toLocaleTimeString(), what: state.last }) : t('No switch yet.');
      if (last && last.textContent !== text) last.textContent = text;
    }

    function show(r) {
      state = r;
      const now = JSON.stringify([r.enabled, r.scenes, r.vertical, r.delayMs, r.frozenMs, r.returnWhenBack, r.returnAfterMs, r.allScenes, r.allVerticalScenes,
        r.cameras.map((c) => ({ ...c, health: '', reason: '' }))]);
      if (now === shape) return health();
      shape = now;
      return draw();
    }

    async function refresh() {
      const before = changes;
      try {
        const r = await obs.vendor('GetFailover');
        if (before === changes && r.ok) show(r);
      } catch {
        if (state || !obs.connected) return; // busy or away for a moment: keep what is there
        box.replaceChildren(ui.empty({ icon: 'failover', title: t('Not available'), text: t("This version of {engine} can't switch cameras by itself yet.", { engine: engine() }) }));
      }
    }
    obs.onConnect(refresh);
    obs.every(2000, refresh);
    obs.on('ctd:FailoverTriggered', refresh);
  },
};
