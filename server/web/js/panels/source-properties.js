// CTD OBS Web panel: every input with its Properties (lane W6). The Sources dock (W1) opens the same dialog with
// openSourceProperties(ctx, sourceName) from js/ui/properties-dialog.js.

import { openSourceProperties } from '../ui/properties-dialog.js';
import { h, ensureStyles } from '../ui/properties-form.js';

export { openSourceProperties };

let cleanup = null;

export const panel = {
  id: 'source-properties',
  title: 'Source properties',
  icon: 'sliders',
  mount(el, ctx) {
    ensureStyles();
    const tr = (s) => {
      const out = ctx.t ? ctx.t(s) : s;
      return typeof out === 'string' && out ? out : s;
    };
    const list = h('ul', { class: 'pf-sources', 'aria-label': tr('Sources') });
    const status = h('p', { class: 'pf-hint', role: 'status' });
    el.replaceChildren(list, status);

    async function refresh() {
      try {
        const { inputs = [] } = await ctx.obs.call('GetInputList');
        list.replaceChildren(...inputs.map((i) => h('li', { class: 'pf-source-row' },
          h('span', { class: 'pf-source-name', text: i.inputName }),
          h('span', { class: 'pf-source-kind', text: i.inputKind }),
          h('button', {
            type: 'button', class: 'pf-button', text: tr('Properties'), dataset: { source: i.inputName },
            'aria-label': `${tr('Properties for')} ${i.inputName}`,
            onclick: () => openSourceProperties(ctx, i.inputName),
          }))));
        status.textContent = inputs.length ? '' : tr('No sources yet');
      } catch (err) {
        status.textContent = `${tr("Couldn't list the sources")}: ${err.message}`;
      }
    }
    const events = ['InputCreated', 'InputRemoved', 'InputNameChanged'];
    const handler = () => refresh();
    for (const e of events) ctx.obs.addEventListener(e, handler);
    cleanup = () => {
      for (const e of events) ctx.obs.removeEventListener(e, handler);
    };
    refresh();
  },
  unmount() {
    if (cleanup) cleanup();
    cleanup = null;
  },
};
