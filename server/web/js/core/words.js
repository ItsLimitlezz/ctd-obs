// The words a person reads for the engine and for this page, in one place (Relay Max as one app, rule 2: in
// supervised mode no text says "CTD OBS"; the tab is "OBS" and the engine is "video"). Each word is one
// constant, so it can be renamed here and nowhere else. Standalone CTD OBS Web keeps "CTD OBS" everywhere:
// the words switch on store.supervised only.

import { t } from './i18n.js';

export const APP = 'CTD OBS'; // standalone: the engine
export const APP_WEB = 'CTD OBS Web'; // standalone: this page
export const VIDEO = 'video'; // supervised (Relay Max): the engine, in messages (default)
export const PAGE = 'OBS'; // supervised: this page, Relay's tab for it (default)
// Relay names both: GET /api/pro/shell → words: { switcher, video } (Relay Max), so a word changed on Relay's side
// reaches this page too. Until it answers, or if a word isn't usable, the defaults above.
const said = { video: VIDEO, switcher: PAGE, brand: '' }; // brand: Relay's product name once its shell answered
const usable = (v) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 40 && !/[\u0000-\u001f\u007f<>]/.test(v);

let supervised = false;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// what the engine is called mid-sentence, or at the start of one ({ start: true })
export const engine = ({ start = false } = {}) => (supervised ? (start ? cap(said.video) : said.video) : APP);
// what this page is called
export const page = () => (supervised ? said.switcher : APP_WEB);
// the browser tab, as Relay titles its own pages: "<page> · <product>" ("OBS · Relay Max")
const tab = () => (supervised && said.brand ? `${said.switcher} · ${said.brand}` : page());

// every sentence that names the engine or the page; standalone, each reads exactly as it did before
export const words = {
  title: () => tab(),
  // the engine's word as a label of its own (Relay's Video chip): "Video"
  videoCap: () => cap(said.video),
  heading: () => (supervised ? said.switcher : APP),
  // the sign-in screen: supervised mode has no password (Relay signs people in), so it only waits for the engine
  signinHeading: () => (supervised ? t('Waiting for {video}…', { video: said.video }) : t('Sign in to {app}', { app: APP })),
  notAnswering: (message) => (supervised
    ? t('{Video} is starting ({message}): trying again…', { Video: engine({ start: true }), message })
    : t("{app} isn't answering yet ({message}): trying again…", { app: APP, message })),
  connectionLost: () => (supervised
    ? t("{Video} isn't responding: reconnecting…", { Video: engine({ start: true }) })
    : t('Connection to {app} lost: reconnecting…', { app: APP })),
  connectionBanner: () => `${words.connectionLost()} ${t("Controls are paused until it's back.")}`,
  metersPaused: () => t('Connection lost. Meters are paused until {page} reconnects.', { page: supervised ? said.video : APP_WEB }),
  audioSaved: () => t('Saved. Audio changes apply the next time {app} starts.', { app: engine() }),
  audioRestartHint: () => t('Sample rate and channels are saved to the profile and apply the next time {app} starts.', { app: engine() }),
  filterElsewhere: () => (supervised
    ? t('Its settings stay as they are, and come back once {video} has this filter.', { video: said.video })
    : t('Its settings stay as they are, and come back on a {app} that has this filter.', { app: APP })),
  noPlugin: () => (supervised
    ? t('{Video} has no CTD plugin.', { Video: engine({ start: true }) })
    : t('This {app} has no CTD plugin.', { app: APP })),
  relayStops: () => t('Relay stops getting Program from {app}.', { app: engine() }),
  licence: () => (supervised
    ? t('The {video} engine is free software under the GNU GPL (version 2 or later), based on OBS Studio.', { video: said.video })
    : t('{app} is free software under the GNU GPL (version 2 or later), based on OBS Studio.', { app: APP })),
};

// the page's own static text (index.html) follows the mode: the title, the screen-reader heading, the banner, and
// the sign-in screen and its footer (seen in supervised mode while the engine isn't answering yet: no "CTD OBS", no
// password form)
function applyPageWords() {
  document.title = words.title();
  const heading = document.querySelector('#app h1.sr-only');
  if (heading) heading.textContent = words.heading();
  const signin = document.querySelector('#signin h1');
  if (signin) signin.textContent = words.signinHeading();
  for (const e of document.querySelectorAll('#signin-form .dim, #signin-form .field, #signin-btn')) e.hidden = supervised;
  const licence = document.getElementById('foot-licence'); // the footer under it
  if (licence) licence.textContent = words.licence();
  const banner = document.getElementById('conn-banner');
  if (banner) banner.textContent = words.connectionBanner();
}

// Relay's words (relay-shell.js passes the shell answer's `words` and `brand`): each one used only if it is a short
// plain word
export function setRelayWords(raw, brand) {
  if (usable(brand)) said.brand = brand.trim();
  if (raw && typeof raw === 'object') for (const k of ['video', 'switcher']) if (usable(raw[k])) said[k] = raw[k].trim();
  applyPageWords();
}

export function bindWords(store) {
  store.on('supervised', (s) => {
    supervised = !!s;
    applyPageWords();
  });
}
export const isSupervised = () => supervised;

// What a source is called in a list. The engine names Relay Max's cameras "<name> (Relay)"; there every camera is
// Relay's, so the lists leave that out, unless two rows would then read the same. Only the text shown: every request,
// tooltip and rename has the real name.
export function sourceLabels(sources) {
  const labels = new Map(sources.map((s) => [s.name, s.name]));
  if (!supervised) return labels;
  const short = (s) => (s.relayFeed && s.name.endsWith(' (Relay)') ? s.name.slice(0, -' (Relay)'.length).trim() || s.name : s.name);
  const uses = new Map();
  for (const name of labels.keys()) {
    const s = sources.find((x) => x.name === name);
    uses.set(short(s), (uses.get(short(s)) || 0) + 1);
  }
  for (const s of sources) if (uses.get(short(s)) === 1) labels.set(s.name, short(s));
  return labels;
}
