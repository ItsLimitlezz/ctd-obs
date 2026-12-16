// A level meter, -60 to 0 dBFS, with OBS's green / yellow / red zones (-20 and -9 dB).
// meter() → { el, set(levels) } where levels is obs-websocket's inputLevelsMul: [[magnitude, peak, inputPeak], …].
// The fill is the <i> inside .meter (its width is the loudest channel's peak).

import { h } from './dom.js';
import { mulToDb } from '../core/format.js';

export function meter({ label } = {}) {
  const fill = h('i');
  const el = h('div', { class: 'meter', role: 'meter', 'aria-label': label || 'Level', 'aria-valuemin': '-60',
    'aria-valuemax': '0', 'aria-valuenow': '-60' }, fill);
  return {
    el,
    set(levels) {
      let peak = 0;
      for (const ch of levels || []) peak = Math.max(peak, ch[1] || 0);
      const db = mulToDb(peak);
      const pct = Number.isFinite(db) ? Math.max(0, Math.min(100, ((db + 60) / 60) * 100)) : 0;
      fill.style.width = `${pct}%`;
      el.setAttribute('aria-valuenow', Number.isFinite(db) ? db.toFixed(0) : '-60');
      el.classList.toggle('meter-hot', db > -9);
    },
  };
}
