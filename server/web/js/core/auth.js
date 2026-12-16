// Sign-in: the obs-websocket password (kept for this tab only, in sessionStorage), or none in supervised mode
// (Relay Pro Max: Relay Pro signs people in and CTD OBS Web's server answers obs-websocket's challenge).

const PASSWORD_KEY = 'ctd-obs-web.password';
const $ = (id) => document.getElementById(id);

export function createAuth({ connection, store, ui, t, onSignedIn }) {
  let supervised = false;
  let retry = null;

  async function signIn(password) {
    clearTimeout(retry);
    $('signin-error').textContent = '';
    $('signin-btn').disabled = true;
    try {
      await connection.connect(password);
    } catch (err) {
      $('signin-btn').disabled = false;
      if (supervised) {
        ui.toast(t("CTD OBS isn't answering yet ({message}): trying again…", { message: err.message }), 'error');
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
    ui.toast(t('Connection to CTD OBS lost: reconnecting…'), 'error');
    retry = setTimeout(() => signIn(supervised ? '' : sessionStorage.getItem(PASSWORD_KEY) || ''), 2000);
  });

  function signOut() {
    sessionStorage.removeItem(PASSWORD_KEY);
    clearTimeout(retry);
    connection.close();
    location.reload();
  }

  // config.json (from CTD OBS Web's server under Relay Pro): supervised means no sign-in here
  async function start() {
    $('signin-form').addEventListener('submit', (e) => {
      e.preventDefault();
      signIn($('password').value);
    });
    try {
      const r = await fetch('config.json', { cache: 'no-store' });
      if (r.ok) supervised = !!(await r.json()).supervised;
    } catch {
      // the standalone server (Caddy) has no config.json: sign in with the password
    }
    store.set('supervised', supervised);
    if (supervised) return signIn('');
    const saved = sessionStorage.getItem(PASSWORD_KEY);
    if (saved !== null) signIn(saved);
  }

  return { start, signOut };
}
