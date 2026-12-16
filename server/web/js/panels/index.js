// The panel registry. Each lane owns one file in ./lanes/ (w0.js … w10.js) and adds its panels there, one line per
// panel, so lanes never edit the same file. The shell places each panel by its `area` and `order`
// (docs/ctd/web-ui.md → "Adding a panel"). Panel ids must be unique across lanes.

import * as w0 from './lanes/w0.js';
import * as w1 from './lanes/w1.js';
import * as w2 from './lanes/w2.js';
import * as w3 from './lanes/w3.js';
import * as w4 from './lanes/w4.js';
import * as w5 from './lanes/w5.js';
import * as w6 from './lanes/w6.js';
import * as w7 from './lanes/w7.js';
import * as w8 from './lanes/w8.js';
import * as w9 from './lanes/w9.js';
import * as w10 from './lanes/w10.js';

export const panels = [w0, w1, w2, w3, w4, w5, w6, w7, w8, w9, w10].flatMap((lane) => Object.values(lane));
