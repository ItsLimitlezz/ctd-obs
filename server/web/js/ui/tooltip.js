// Tooltips: any element with data-tip="…" shows it on hover and keyboard focus (one shared bubble, placed
// above the element, or below when there's no room). Touch screens skip it: controls carry their own words.

let tip;
let current = null;

function place(el) {
  const r = el.getBoundingClientRect();
  tip.hidden = false;
  const t = tip.getBoundingClientRect();
  let top = r.top - t.height - 8;
  if (top < 4) top = r.bottom + 8;
  const left = Math.max(4, Math.min(window.innerWidth - t.width - 4, r.left + r.width / 2 - t.width / 2));
  tip.style.top = `${Math.round(top)}px`;
  tip.style.left = `${Math.round(left)}px`;
}

function show(el) {
  const text = el.getAttribute('data-tip');
  if (!text) return;
  current = el;
  tip.textContent = text;
  place(el);
}

function hide() {
  current = null;
  if (tip) tip.hidden = true;
}

export function installTooltips() {
  tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (el && el !== current) show(el);
    else if (!el && current) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (el && el.matches(':focus-visible')) show(el);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
  window.addEventListener('scroll', hide, true);
}
