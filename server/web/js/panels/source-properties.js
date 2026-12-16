// CTD OBS Web: every input with its Properties (lane W6). Not in the registry: the Sources dock (W1) opens the same
// dialog with ctx.ui.openSourceProperties(ctx, name). Register it in js/panels/index.js if a list view is wanted.

import { openSourceProperties } from '../ui/properties-dialog.js';
import { h, ensureStyles } from '../ui/properties-form.js';

export { openSourceProperties };

export const panel = {
  id: 'sourceProperties',
  title: 'Source properties',
  shortTitle: 'Properties',
  icon: 'settings',
  area: 'nav',
  order: 40,
  mount(el, ctx) {
    ensureStyles();
    const tr = (s) => {
      const out = ctx.t ? ctx.t(s) : s;
      return typeof out === 'string' && out ? out : s;
    };
    const list = h('ul', { class: 'pf-sources', 'aria-label': tr('Sources') });
    const status = h('p', { class: 'field-hint', role: 'status' });
    el.replaceChildren(list, status);

    async function refresh() {
      try {
        const { inputs = [] } = await ctx.obs.call('GetInputList');
        list.replaceChildren(...inputs.map((i) => h('li', { class: 'pf-source-row' },
          h('span', { class: 'pf-source-name', text: i.inputName }),
          h('span', { class: 'pf-source-kind', text: i.inputKind }),
          h('button', {
            type: 'button', class: 'btn btn-secondary', text: tr('Properties'), dataset: { source: i.inputName },
            'aria-label': `${tr('Properties for')} ${i.inputName}`,
            onclick: () => openSourceProperties(ctx, i.inputName),
          }))));
        status.textContent = inputs.length ? '' : tr('No sources yet');
      } catch (err) {
        status.textContent = `${tr("Couldn't list the sources")}: ${err.message}`;
      }
    }
    for (const e of ['InputCreated', 'InputRemoved', 'InputNameChanged']) ctx.obs.on(e, refresh);
    if (ctx.obs.onConnect) ctx.obs.onConnect(refresh);
    else refresh();
  },
};
