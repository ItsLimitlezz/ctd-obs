// The panel registry: one line per panel. The shell places each by its `area` and `order`
// (docs/ctd/web-ui.md → "Adding a panel"). Export names must be unique; they're the panels' ids.

export { panel as program } from './program.js';
export { panel as scenes } from './scenes.js';
export { panel as sources } from './sources.js';
export { panel as mixer } from './mixer.js';
export { panel as transitions } from './transitions.js';
export { panel as controls } from './controls.js';
export { panel as settings } from './settings.js';
export { panel as profiles } from './profiles.js';
export { panel as collections } from './collections.js';
export { panel as relay } from './relay.js';
export { panel as feeds } from './feeds.js';
export { panel as vertical } from './vertical.js';
export { panel as studio } from './studio.js';
export { panel as stats } from './stats.js';
export { panel as logs } from './logs.js';
export { panel as outputs } from './outputs.js';
export { panel as transform } from './transform.js';
