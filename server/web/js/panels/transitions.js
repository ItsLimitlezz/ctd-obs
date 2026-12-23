// Scene Transitions dock: the transition list, duration, Quick Transitions and the T-bar (OBS "Scene Transitions").
// Adding, removing and renaming a transition are not in obs-websocket 5; they are CTD vendor requests
// (CreateTransition, RemoveTransition, RenameTransition), shown only when the plugin lists them in its GetCapabilities.
import { h, ensureCss, owner, attempt, savedSetting, saveSetting } from './_w7.js';

const DEFAULT_QUICK = [
  { name: 'Cut', transition: 'Cut', duration: 0 },
  { name: 'Fade', transition: 'Fade', duration: 300 },
];

export const panel = {
  id: 'transitions',
  title: 'Scene Transitions',
  icon: 'transition',
  shortTitle: 'Transitions',
  area: 'dock',
  order: 40,
  grow: 0.8,
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(ctx);
    const s = {
      list: [],
      current: '',
      duration: 300,
      kinds: [],
      studio: false,
      caps: new Set(),
      quick: savedSetting('quick', DEFAULT_QUICK),
      tbar: 0,
    };
    const canEdit = () => s.caps.has('CreateTransition') && s.caps.has('RemoveTransition') && s.caps.has('RenameTransition');

    const select = h('select', { id: 'transition-select', class: 'select', 'aria-label': 'Transition', 'data-role': 'transition-select', onchange: () => setCurrent(select.value) });
    const durInput = h('input', { id: 'transition-duration', class: 'input', type: 'number', min: 0, max: 20000, step: 50, 'aria-label': 'Duration (ms)', 'data-role': 'duration', inputmode: 'numeric' });
    durInput.addEventListener('change', () => setDuration(Number(durInput.value)));
    const durRow = h('label', { class: 'w7-field' }, h('span', { class: 'w7-lbl' }, 'Duration'), durInput, h('span', { class: 'w7-dim' }, 'ms'));

    const bAdd = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'add', onclick: () => addForm() }, 'Add');
    const bRename = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'rename', onclick: () => renameForm() }, 'Rename');
    const bRemove = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'remove', onclick: () => remove() }, 'Remove');
    const bProps = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'props', onclick: () => openProps() }, 'Properties…');
    const tools = h('div', { class: 'w7-buttons' }, bAdd, bRename, bRemove, bProps);
    const formSlot = h('div', { class: 'w7-slot' });

    const quickRow = h('div', { class: 'w7-buttons', 'data-role': 'quick' });
    const quickHint = h('p', { class: 'w7-dim' });
    const quickHead = h('h3', { class: 'w7-sub' }, 'Quick Transitions');
    const tbarSlot = h('div', { class: 'w7-tbar-wrap' });

    el.replaceChildren(h('div', { class: 'w7 w7-transitions' },
      h('div', { class: 'w7-field-row' }, h('label', { class: 'w7-field grow' }, h('span', { class: 'w7-lbl' }, 'Transition'), select)),
      durRow, tools, formSlot,
      quickHead, quickRow, quickHint,
      tbarSlot));

    // ---------------------------------------------------------------- loading
    async function load() {
      const [list, cur, studio] = await Promise.all([
        obs.call('GetSceneTransitionList'),
        obs.call('GetCurrentSceneTransition').catch(() => null),
        obs.call('GetStudioModeEnabled').catch(() => ({ studioModeEnabled: false })),
      ]);
      s.list = list.transitions || [];
      s.current = list.currentSceneTransitionName || (cur && cur.transitionName) || '';
      s.duration = cur && cur.transitionDuration !== undefined ? cur.transitionDuration : s.duration;
      s.currentInfo = cur || {};
      s.studio = !!studio.studioModeEnabled;
      render();
    }
    async function loadStatic() {
      try {
        s.kinds = (await obs.call('GetTransitionKindList')).transitionKinds || [];
      } catch {
        s.kinds = [];
      }
      try {
        s.caps = new Set(((await obs.vendor('GetCapabilities')).requests || []).map((r) => (typeof r === 'string' ? r : r.name)));
      } catch {
        s.caps = new Set();
      }
      render();
    }

    function currentEntry() {
      return s.list.find((t) => t.transitionName === s.current);
    }

    function render() {
      select.replaceChildren(...s.list.map((t) => h('option', { value: t.transitionName }, t.transitionName)));
      select.value = s.current;
      const cur = currentEntry();
      const fixed = cur && cur.transitionFixed;
      durRow.hidden = !!fixed; // Cut and Stinger have no duration of their own
      if (document.activeElement !== durInput) durInput.value = String(s.duration);
      bAdd.hidden = !canEdit();
      bRename.hidden = !canEdit();
      bRemove.hidden = !canEdit();
      // the form is W6's (ctx.ui.propertiesForm); until it lands it says properties are coming soon
      bProps.hidden = !(cur && cur.transitionConfigurable);
      tools.hidden = bAdd.hidden && bRename.hidden && bRemove.hidden && bProps.hidden;
      bRemove.disabled = s.list.length <= 1;
      renderQuick();
      renderTbar();
    }

    // ---------------------------------------------------------------- actions
    async function setCurrent(name) {
      s.current = name;
      await attempt(ctx, () => obs.call('SetCurrentSceneTransition', { transitionName: name }), 'Transition');
      await load();
    }
    async function setDuration(ms) {
      if (!Number.isFinite(ms)) return;
      ms = Math.min(20000, Math.max(0, Math.round(ms)));
      s.duration = ms;
      await attempt(ctx, () => obs.call('SetCurrentSceneTransitionDuration', { transitionDuration: ms }), 'Duration');
      await load();
    }

    function inlineForm(fields, confirmLabel, onSubmit) {
      const form = h('form', { class: 'w7-form', onsubmit: async (e) => {
        e.preventDefault();
        const r = await onSubmit(form);
        if (r !== false) formSlot.replaceChildren();
      } }, ...fields, h('div', { class: 'w7-buttons' },
        h('button', { type: 'submit', class: 'btn btn-primary w7-btn' }, confirmLabel),
        h('button', { type: 'button', class: 'w7-btn', onclick: () => formSlot.replaceChildren() }, 'Cancel')));
      formSlot.replaceChildren(form);
      form.querySelector('input,select')?.focus();
    }
    function addForm() {
      const name = h('input', { type: 'text', name: 'name', required: true, maxlength: 60, 'aria-label': 'Transition name', placeholder: 'Name' });
      const kind = h('select', { name: 'kind', 'aria-label': 'Transition type' }, ...s.kinds.map((k) => h('option', { value: k }, k)));
      inlineForm([h('label', { class: 'w7-field' }, h('span', { class: 'w7-lbl' }, 'Name'), name), h('label', { class: 'w7-field' }, h('span', { class: 'w7-lbl' }, 'Type'), kind)], 'Add transition', async () => {
        const n = name.value.trim();
        if (!n) return false;
        if (s.list.some((t) => t.transitionName === n)) return (name.setCustomValidity('That name is taken'), name.reportValidity(), false);
        await attempt(ctx, () => obs.vendor('CreateTransition', { transitionName: n, transitionKind: kind.value }), 'Add transition');
        await load();
        return true;
      });
    }
    function renameForm() {
      const name = h('input', { type: 'text', name: 'name', required: true, maxlength: 60, 'aria-label': 'New name', value: s.current });
      inlineForm([h('label', { class: 'w7-field' }, h('span', { class: 'w7-lbl' }, 'New name'), name)], 'Rename', async () => {
        const n = name.value.trim();
        if (!n || n === s.current) return true;
        if (s.list.some((t) => t.transitionName === n)) return (name.setCustomValidity('That name is taken'), name.reportValidity(), false);
        const old = s.current;
        await attempt(ctx, () => obs.vendor('RenameTransition', { transitionName: old, newTransitionName: n }), 'Rename transition');
        s.quick = s.quick.map((q) => (q.transition === old ? { ...q, transition: n } : q));
        saveSetting('quick', s.quick);
        await load();
        return true;
      });
    }
    async function remove() {
      const ok = await ctx.ui.confirm({ title: `Remove "${s.current}"?`, text: 'The transition is deleted from OBS.', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
      const old = s.current;
      await attempt(ctx, () => obs.vendor('RemoveTransition', { transitionName: old }), 'Remove transition');
      s.quick = s.quick.filter((q) => q.transition !== old);
      saveSetting('quick', s.quick);
      await load();
    }
    function openProps() {
      const form = ctx.ui.propertiesForm({ obs, kind: 'transition', name: s.current });
      ctx.ui.modal({ title: `${s.current}: properties`, body: form.el, onclose: () => form.destroy && form.destroy() });
    }

    // ---------------------------------------------------------------- quick transitions
    // OBS keeps Quick Transitions in its own config, which obs-websocket can't reach; these live in this browser.
    function renderQuick() {
      // Relay Max: nothing here until Studio Mode is on, instead of a note about it
      for (const e of [quickHead, quickRow, quickHint]) e.hidden = !s.studio && !!ctx.store?.get('supervised');
      if (!s.studio) {
        quickRow.replaceChildren();
        quickHint.textContent = 'Quick Transitions run from Preview to Program. Turn on Studio Mode to use them.';
        return;
      }
      quickHint.textContent = 'Saved in this browser.';
      const valid = s.quick.filter((q) => s.list.some((t) => t.transitionName === q.transition));
      const btns = valid.map((q) => h('span', { class: 'w7-split' },
        h('button', { type: 'button', class: 'w7-btn', 'data-quick': q.name, onclick: () => runQuick(q) }, q.name, h('span', { class: 'w7-dim' }, ` ${q.duration} ms`)),
        h('button', { type: 'button', class: 'w7-btn icon', 'aria-label': `Remove quick transition ${q.name}`, onclick: () => dropQuick(q) }, '×')));
      const bSave = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'quick-add', onclick: () => addQuick() }, `+ ${s.current} ${s.duration} ms`);
      quickRow.replaceChildren(...btns, bSave);
    }
    async function runQuick(q) {
      await attempt(ctx, async () => {
        await obs.call('SetCurrentSceneTransition', { transitionName: q.transition });
        const info = s.list.find((t) => t.transitionName === q.transition);
        if (!(info && info.transitionFixed)) await obs.call('SetCurrentSceneTransitionDuration', { transitionDuration: q.duration });
        await obs.call('TriggerStudioModeTransition');
      }, `Quick transition ${q.name}`);
      await load();
    }
    function addQuick() {
      if (s.quick.some((q) => q.transition === s.current && q.duration === s.duration)) return;
      s.quick = [...s.quick, { name: s.current, transition: s.current, duration: s.duration }];
      saveSetting('quick', s.quick);
      renderQuick();
    }
    function dropQuick(q) {
      s.quick = s.quick.filter((x) => x !== q);
      saveSetting('quick', s.quick);
      renderQuick();
    }

    // ---------------------------------------------------------------- T-bar
    let handle;
    let track;
    function renderTbar() {
      if (!s.studio) {
        tbarSlot.replaceChildren();
        track = null;
        return;
      }
      if (track) return;
      track = h('div', { class: 'w7-tbar', role: 'slider', tabindex: 0, 'aria-label': 'T-bar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0, 'aria-orientation': 'horizontal', 'data-role': 'tbar' });
      handle = h('span', { class: 'w7-tbar-handle', 'aria-hidden': 'true' });
      track.append(h('span', { class: 'w7-tbar-rail', 'aria-hidden': 'true' }), handle);
      tbarSlot.replaceChildren(h('h3', { class: 'w7-sub' }, 'T-bar'), track, h('p', { class: 'w7-dim' }, 'Drag to transition Preview into Program, or use the arrow keys.'));
      wireTbar();
      setPos(0);
    }
    function setPos(p) {
      s.tbar = Math.min(1, Math.max(0, p));
      handle.style.left = `calc((100% - 48px) * ${s.tbar})`;
      track.setAttribute('aria-valuenow', String(Math.round(s.tbar * 100)));
    }
    function wireTbar() {
      let dragging = false;
      let queued = null;
      let sending = false;
      const posOf = (e) => {
        const r = track.getBoundingClientRect();
        return Math.min(1, Math.max(0, (e.clientX - r.left - 24) / (r.width - 48)));
      };
      const pump = async () => {
        if (sending) return;
        sending = true;
        while (queued !== null) {
          const p = queued;
          queued = null;
          try {
            await obs.call('SetTBarPosition', { position: p, release: false });
          } catch {
            // studio mode went away; the event reloads us
          }
        }
        sending = false;
      };
      const move = (p) => {
        setPos(p);
        queued = p;
        pump();
      };
      const commit = async () => {
        track.classList.remove('dragging');
        await attempt(ctx, async () => {
          await obs.call('SetTBarPosition', { position: s.tbar, release: false });
          await obs.call('ReleaseTBar');
        }, 'T-bar');
        if (s.tbar >= 0.98) {
          setPos(0);
          await load();
        }
      };
      const release = async () => {
        if (!dragging) return;
        dragging = false;
        await commit();
      };
      track.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button > 0) return;
        dragging = true;
        track.setPointerCapture?.(e.pointerId);
        track.classList.add('dragging');
        track.focus();
        move(posOf(e));
        e.preventDefault();
      });
      track.addEventListener('pointermove', (e) => dragging && move(posOf(e)));
      track.addEventListener('pointerup', release);
      track.addEventListener('pointercancel', release);
      track.addEventListener('keydown', async (e) => {
        const step = e.shiftKey ? 0.25 : 0.05;
        let p = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') p = s.tbar + step;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') p = s.tbar - step;
        else if (e.key === 'Home') p = 0;
        else if (e.key === 'End') p = 1;
        if (p === null) return;
        e.preventDefault();
        move(Math.min(1, Math.max(0, p)));
        if (p >= 1 || p <= 0) await commit();
      });
    }

    for (const ev of ['CurrentSceneTransitionChanged', 'CurrentSceneTransitionDurationChanged', 'SceneTransitionEnded', 'StudioModeStateChanged']) {
      own.on(ev, () => {
        if (ev === 'SceneTransitionEnded' && track) setPos(0);
        load().catch(() => {});
      });
    }
    ctx.obs.onConnect(() => {
      loadStatic();
      load().catch(() => {});
    });
  },
};
