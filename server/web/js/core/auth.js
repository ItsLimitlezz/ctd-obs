// Sign-in: the obs-websocket password (kept for this tab only, in sessionStorage), or none in supervised mode
// (Relay Max: Relay Pro signs people in and CTD OBS Web's server answers obs-websocket's challenge).

import { words } from './words.js';

const PASSWORD_KEY = 'ctd-obs-web.password';
const $ = (id) => document.getElementById(id);

export function createAuth({ connection, store, ui, t, onSignedIn }) {
  let supervised = false;
  let retry = null;
  let decided = false; // which mode this is: config.json said so, or someone signed in with the password

  async function signIn(password) {
    clearTimeout(retry);
    $('signin-error').textContent = '';
    $('signin-btn').disabled = true;
    try {
      await connection.connect(password);
    } catch (err) {
      $('signin-btn').disabled = false;
      if (supervised) {
        ui.toast(words.notAnswering(err.message), 'error');
        retry = setTimeout(() => signIn(''), 3000);
        return;
      }
      if (err.auth || !store.get('signedIn')) {
        sessionStorage.removeItem(PASSWORD_KEY);
        store.set('signedIn', false);
        $('signin-error').textContent = err.message;
        return;
      }
      // signed in before: the server went away; keep trying with the same password
      retry = setTimeout(() => signIn(password), 2000);
      return;
    }
    if (!supervised) sessionStorage.setItem(PASSWORD_KEY, password);
    $('signin-btn').disabled = false;
    $('password').value = '';
    const first = !store.get('signedIn');
    store.set('signedIn', true);
    if (first) onSignedIn();
  }

  connection.obs.on('@disconnected', () => {
    ui.toast(words.connectionLost(), 'error');
    retry = setTimeout(() => signIn(supervised ? '' : sessionStorage.getItem(PASSWORD_KEY) || ''), 2000);
  });

  function signOut() {
    sessionStorage.removeItem(PASSWORD_KEY);
    clearTimeout(retry);
    connection.close();
    location.reload();
  }

  // config.json (from CTD OBS Web's server under Relay Pro): supervised means no sign-in here. The standalone server
  // (Caddy) has none: 404. Anything else (no network, a 502 while the server restarts) says nothing: ask again.
  // Under Relay Max the server marked the page (data-by-relay), so there a 404 isn't an answer either.
  async function askMode() {
    try {
      const r = await fetch('config.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) });
      if (r.ok) return { supervised: !!(await r.json()).supervised };
      if (r.status === 404 && !('byRelay' in document.documentElement.dataset)) return { supervised: false };
    } catch {
      // no answer
    }
    return null;
  }

  async function start() {
    $('signin-form').addEventListener('submit', (e) => {
      e.preventDefault();
      decided = true;
      signIn($('password').value);
    });
    let mode = await askMode();
    while (!mode && !decided) {
      await new Promise((ok) => setTimeout(ok, 2000));
      if (!decided) mode = await askMode();
    }
    if (decided) return; // signing in with the password meanwhile
    decided = true;
    supervised = mode.supervised;
    store.set('supervised', supervised); // the words follow it (words.js): only now may the rest of the page show
    $('opening').hidden = true;
    for (const e of document.querySelectorAll('[data-standalone]')) e.hidden = false;
    if (supervised) return signIn('');
    const saved = sessionStorage.getItem(PASSWORD_KEY);
    if (saved !== null) signIn(saved);
  }

  return { start, signOut };
}
