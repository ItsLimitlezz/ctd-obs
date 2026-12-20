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
import { panels } from './panels/index.js';
import { mountShell } from './shell/shell.js';
import { mountTopbar } from './shell/topbar.js';
import { mountRelayShell } from './shell/relay-shell.js';
import { bindWords } from './core/words.js';

const store = createStore({ connection: 'offline', signedIn: false, supervised: false, studio: false, program: '', preview: '', scenes: [] });
bindWords(store); // the words follow supervised mode: no "CTD OBS" inside Relay Max (core/words.js)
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

// connection lost: say so, and pause every control (inert) until it's back
const banner = document.getElementById('conn-banner');
const appEl = document.getElementById('app');
const syncBanner = () => {
  const lost = store.get('signedIn') && store.get('connection') !== 'connected';
  banner.hidden = !lost;
  appEl.inert = !!lost;
  document.getElementById('outputs').inert = !!lost;
};
store.on('connection', syncBanner);
store.on('signedIn', syncBanner);
// supervised (Relay Max, ONE-APP.md "CTD OBS Web's side"): our own bar is gone (html.supervised): Relay's header owns
// going live, recording, the engine's health and the way back; the keyboard help stays in the rail and More, and on "?"
store.on('supervised', (s) => document.documentElement.classList.toggle('supervised', !!s));
// supervised: wear Relay Pro's header and look when Relay answers GET /api/pro/shell (else keep ours)
let relayShellAsked = false;
store.on('supervised', (s) => {
  if (!s || relayShellAsked) return;
  relayShellAsked = true;
  mountRelayShell({ ui, store }).then((on) => store.set('relayShell', on));
});

shell = mountShell({ panels, obs, store });
mountTopbar({ obs, store, auth, help: () => shell.showHelp() });
auth.start();
