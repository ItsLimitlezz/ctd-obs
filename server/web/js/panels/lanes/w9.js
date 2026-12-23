// Lane W9's panels. Only W9 edits this file (no shared registry, no merge conflicts).
// One line per panel: export { panel as <id> } from '../<id>.js';

export { panel as transform } from '../transform.js';
// Relay Max (supervised only): Settings › Hotkeys as its own panel on the OBS page, the Settings window with one section
export { hotkeysPanel as hotkeys } from '../settings.js';
