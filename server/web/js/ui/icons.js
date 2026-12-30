// The CTD OBS Web icon set: 24×24, 2px strokes, currentColor. icon(name) returns an <svg> (aria-hidden; the
// control next to it carries the words). Add an icon by adding its path data here.

import { svg } from './dom.js';

// each entry: list of [element, attrs]
const P = (d) => ['path', { d }];
const C = (cx, cy, r, fill) => ['circle', { cx, cy, r, ...(fill ? { fill: 'currentColor', stroke: 'none' } : {}) }];
const R = (x, y, w, hh, rx = 2) => ['rect', { x, y, width: w, height: hh, rx }];

const ICONS = {
  scenes: [R(3, 4, 18, 12), P('M7 20h10')],
  sources: [P('M12 3 3 8l9 5 9-5-9-5Z'), P('m3 13 9 5 9-5')],
  mixer: [P('M6 4v16M12 4v16M18 4v16'), R(4, 13, 4, 3, 1), R(10, 7, 4, 3, 1), R(16, 11, 4, 3, 1)],
  transition: [P('M4 7h12l-3-3M20 17H8l3 3')],
  controls: [C(12, 12, 3), P('M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1')],
  settings: [C(12, 12, 3), P('M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z')],
  filters: [P('M3 5h18l-7 8v6l-4 2v-8L3 5Z')],
  profiles: [C(9, 8, 4), P('M2 21a7 7 0 0 1 14 0M17 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3')],
  logs: [P('M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01')],
  relay: [C(5, 12, 2), C(19, 5, 2), C(19, 19, 2), C(19, 12, 2), P('M7 12h10M7 11l10-5M7 13l10 5')],
  feeds: [P('M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16'), C(5, 19, 1.5, true)],
  failover: [R(2, 4, 11, 8), P('M13 7l3-2v6l-3-2M20 13v5h-9l3-3M11 18l3 3')],
  vertical: [R(7, 2, 10, 20, 2), P('M11 18h2')],
  transform: [R(6, 6, 12, 12, 0), R(3, 3, 3, 3, 0), R(18, 3, 3, 3, 0), R(3, 18, 3, 3, 0), R(18, 18, 3, 3, 0)],
  eye: [P('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z'), C(12, 12, 3)],
  'eye-off': [P('M3 3l18 18M10.6 5.1A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2')],
  lock: [R(4, 11, 16, 10), P('M8 11V7a4 4 0 0 1 8 0v4')],
  unlock: [R(4, 11, 16, 10), P('M8 11V7a4 4 0 0 1 7.8-1.3')],
  plus: [P('M12 5v14M5 12h14')],
  minus: [P('M5 12h14')],
  trash: [P('M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15')],
  more: [C(5, 12, 1.5, true), C(12, 12, 1.5, true), C(19, 12, 1.5, true)],
  help: [C(12, 12, 10), P('M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01')],
  close: [P('M18 6 6 18M6 6l12 12')],
  menu: [P('M3 6h18M3 12h18M3 18h18')],
  live: [C(12, 12, 4, true), P('M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4')],
  rec: [C(12, 12, 6, true)],
  pause: [P('M9 5v14M15 5v14')],
  play: [P('m7 4 13 8-13 8V4Z')],
  stop: [R(6, 6, 12, 12, 1)],
  check: [P('M20 6 9 17l-5-5')],
  warn: [P('M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0ZM12 9v4M12 17h.01')],
  error: [C(12, 12, 10), P('M15 9l-6 6M9 9l6 6')],
  info: [C(12, 12, 10), P('M12 16v-4M12 8h.01')],
  drag: [C(9, 6, 1.3, true), C(15, 6, 1.3, true), C(9, 12, 1.3, true), C(15, 12, 1.3, true), C(9, 18, 1.3, true), C(15, 18, 1.3, true)],
  'chevron-down': [P('m6 9 6 6 6-6')],
  'chevron-right': [P('m9 6 6 6-6 6')],
  up: [P('M12 19V5M5 12l7-7 7 7')],
  down: [P('M12 5v14M19 12l-7 7-7-7')],
  refresh: [P('M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5')],
  'volume': [P('M11 5 6 9H2v6h4l5 4V5ZM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14')],
  'volume-off': [P('M11 5 6 9H2v6h4l5 4V5ZM22 9l-6 6M16 9l6 6')],
  cpu: [R(5, 5, 14, 14), R(9, 9, 6, 6, 1), P('M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3')],
  signal: [P('M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 4v16')],
  link: [P('M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7')],
  keyboard: [R(2, 6, 20, 12), P('M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10')],
  replay: [P('M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5'), P('M12 8v4l3 2')],
  program: [R(2, 4, 20, 14), P('M8 21h8M12 18v3')],
  signout: [P('M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9')],
};

export function icon(name, { size = 20, label } = {}) {
  const parts = ICONS[name] || ICONS.info;
  const el = svg('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'icon', focusable: 'false',
    ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }),
  }, ...parts.map(([tag, attrs]) => svg(tag, attrs)));
  return el;
}

export const iconNames = () => Object.keys(ICONS);
