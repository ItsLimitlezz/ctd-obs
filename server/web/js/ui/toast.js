// Toasts: short messages in #toast (an aria-live region). tone: info | ok | error. Errors stay longer.
// Never put secrets (keys, passwords, pairing codes) in a toast.

import { h } from './dom.js';
import { icon } from './icons.js';

const ICON = { info: 'info', ok: 'check', error: 'error' };

export function toast(text, tone = 'info') {
  if (tone === true) tone = 'error'; // old signature: toast(text, bad)
  const region = document.getElementById('toast');
  if (!region) return;
  const el = h('div', { class: ['toast', `toast-${tone}`], role: tone === 'error' ? 'alert' : undefined },
    icon(ICON[tone] || 'info', { size: 18 }), h('span', {}, text),
    h('button', { type: 'button', class: 'toast-close', 'aria-label': 'Dismiss', onclick: () => el.remove() }, icon('close', { size: 16 })));
  region.append(el);
  while (region.children.length > 3) region.firstElementChild.remove();
  setTimeout(() => el.remove(), tone === 'error' ? 6000 : 4000);
}

// runs a request; a failure becomes a toast instead of an unhandled rejection
export async function attempt(fn, what) {
  try {
    return await fn();
  } catch (err) {
    toast(`${what}: ${err.message}`, 'error');
    return undefined;
  }
}
