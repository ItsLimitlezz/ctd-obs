// CTD OBS Web (CTD OBS F7, docs/ctd/headless.md; UI architecture in docs/ctd/web-ui.md): runs a headless
// CTD OBS Server from a browser. This file only wires the pieces together:
//   js/core/   connection (obs-websocket 5), auth (sign-in), store (shared state), obs-state (keeps it current)
//   js/ui/     the CTD component library (ctx.ui)
//   js/shell/  top bar, rail, dock grid, phone tab bar, shortcuts overlay
//   js/panels/ one file per panel, registered in js/panels/index.js

import { createStore } from './core/store.js';
import { createConnection } from './core/connection.js';
import { createAuth } from './core/auth.js';
import { syncObsState } from './core/obs-state.js';
import { t } from './core/i18n.js';
import * as ui from './ui/index.js';
import { installTooltips } from './ui/tooltip.js';
import * as registry from './panels/index.js';
import { mountShell } from './shell/shell.js';
import { mountTopbar } from './shell/topbar.js';

const store = createStore({ connection: 'offline', signedIn: false, supervised: false, studio: false, program: '', preview: '', scenes: [] });
const connection = createConnection(store);
const { obs } = connection;
syncObsState({ obs, store });
installTooltips();
ui.shortcuts.install({ layerOpen: ui.layerOpen });

let shell = null;
const auth = createAuth({
  connection, store, ui, t,
  onSignedIn() {
    document.getElementById('signin').hidden = true;
    document.getElementById('app').hidden = false;
    document.getElementById('outputs').hidden = false;
    document.body.classList.add('signed-in');
  },
});

shell = mountShell({ panels: Object.values(registry), obs, store });
mountTopbar({ obs, store, auth, help: () => shell.showHelp() });
auth.start();
