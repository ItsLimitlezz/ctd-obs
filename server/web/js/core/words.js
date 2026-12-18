// The words a person reads for the engine and for this page, in one place (Relay Max as one app, rule 2: in
// supervised mode no text says "CTD OBS"; the tab is "Switcher" and the engine is "video"). Each word is one
// constant, so it can be renamed here and nowhere else. Standalone CTD OBS Web keeps "CTD OBS" everywhere:
// the words switch on store.supervised only.

import { t } from './i18n.js';

export const APP = 'CTD OBS'; // standalone: the engine
export const APP_WEB = 'CTD OBS Web'; // standalone: this page
export const VIDEO = 'video'; // supervised (Relay Max): the engine, in messages (default)
export const SWITCHER = 'Switcher'; // supervised: this page, Relay's tab for it (default)
// Relay names both: GET /api/pro/shell → words: { switcher, video } (Relay Max), so a word changed on Relay's side
// reaches this page too. Until it answers, or if a word isn't usable, the defaults above.
const said = { video: VIDEO, switcher: SWITCHER };
const usable = (v) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 40 && !/[\u0000-\u001f\u007f<>]/.test(v);

let supervised = false;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// what the engine is called mid-sentence, or at the start of one ({ start: true })
export const engine = ({ start = false } = {}) => (supervised ? (start ? cap(said.video) : said.video) : APP);
// what this page is called (the document title)
export const page = () => (supervised ? said.switcher : APP_WEB);

// every sentence that names the engine or the page; standalone, each reads exactly as it did before
export const words = {
  title: () => page(),
  heading: () => (supervised ? said.switcher : APP),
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

// the page's own static text (index.html) follows the mode: the title, the screen-reader heading, the banner
function applyPageWords() {
  document.title = words.title();
  const heading = document.querySelector('#app h1.sr-only');
  if (heading) heading.textContent = words.heading();
  const banner = document.getElementById('conn-banner');
  if (banner) banner.textContent = words.connectionBanner();
}

// Relay's words (relay-shell.js passes the shell answer's `words`): each one used only if it is a short plain word
export function setRelayWords(raw) {
  if (!raw || typeof raw !== 'object') return;
  for (const k of ['video', 'switcher']) if (usable(raw[k])) said[k] = raw[k].trim();
  applyPageWords();
}

export function bindWords(store) {
  store.on('supervised', (s) => {
    supervised = !!s;
    applyPageWords();
  });
}
export const isSupervised = () => supervised;
