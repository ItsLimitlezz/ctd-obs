// Relay Pro's header in CTD OBS Web (supervised mode only: Relay Max serves this page under /obs/).
// Relay is asked for its shell, GET /api/pro/shell at the origin's root (its session cookie goes with it;
// CTD OBS Web's server never sees it), and the page draws Relay's header from it: brand, menu (the "obs"
// item current), the account menu with Log out, and the live side (profile switcher, live pills, pairing
// banner) from GET /api/pro/status. Contract: Relay-Pro docs/relay-pro/STUDIO.md → "One interface".
// Written for CTD OBS (GPL-2.0-or-later) against that contract; the markup uses Relay's "pro-" class
// names so css/relay-shell.css can give it Relay's look.
//
// Every answer is untrusted input: links only when they are same-origin absolute paths (safePath),
// every label is set as text, a colour only as six hex digits through the CSSOM. If anything fails,
// the page keeps its own header.

import { h, svg } from '../ui/dom.js';
import { setRelayWords, words } from '../core/words.js';
import { setRelayOverlays } from '../core/relay-overlays.js';
import { embedded } from '../core/embed.js';
import { t } from '../core/i18n.js';

export const SHELL_PATH = '/api/pro/shell';
const HOME = '/';
const ICON = '/favicon.svg';
const OUR_ID = 'obs';
// Relay Pro's repository (Relay-Pro relay/shared/shell.ts: REPO_URL): its footer links a build to its commit
export const REPO_URL = 'https://github.com/ItsLimitlezz/Relay-Pro';
// the engine's own licences and source, as the standalone page's footer links them (index.html)
const SOURCE_URL = 'https://github.com/ItsLimitlezz/ctd-obs';

// "/live", "/studio/#/live": a path on this origin. Not "//host", "https:…", "javascript:…", no
// backslash (browsers read "/\host" as "//host"), no control character.
export function safePath(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
  return value;
}

const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

function items(raw, max) {
  const out = [];
  const ids = new Set();
  if (!Array.isArray(raw)) return out;
  for (const it of raw.slice(0, max)) {
    if (!it || typeof it !== 'object') continue;
    const id = typeof it.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(it.id) ? it.id : undefined;
    const label = str(it.label, 60);
    const href = safePath(it.href);
    if (id && label && href && !ids.has(id)) {
      ids.add(id);
      out.push({ id, label, href });
    }
  }
  return out;
}

function logoutOf(raw) {
  if (!raw || typeof raw !== 'object' || String(raw.method).toUpperCase() !== 'POST') return undefined;
  const path = safePath(raw.path);
  if (!path) return undefined;
  const out = { method: 'POST', path, next: safePath(raw.next) };
  if (raw.csrf && typeof raw.csrf === 'object') {
    const from = safePath(raw.csrf.from);
    const header = typeof raw.csrf.header === 'string' && /^[a-z0-9-]{1,64}$/i.test(raw.csrf.header) ? raw.csrf.header : undefined;
    const field = typeof raw.csrf.field === 'string' && /^[\w-]{1,64}$/.test(raw.csrf.field) ? raw.csrf.field : undefined;
    if (!from || !header || !field) return undefined; // a token we couldn't send: no Log out to offer
    out.csrf = { from, header, field };
  }
  return out;
}

function liveOf(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const path = safePath(raw.path);
  if (!path) return undefined;
  const every = Number(raw.everyMs);
  return {
    path,
    everyMs: Number.isFinite(every) ? Math.min(60000, Math.max(2000, Math.round(every))) : 5000,
    profileKey: typeof raw.profileKey === 'string' && /^[\w.-]{1,40}$/.test(raw.profileKey) ? raw.profileKey : undefined,
    home: safePath(raw.home) || HOME,
    profiles: safePath(raw.profiles),
    pairings: safePath(raw.pairings),
  };
}

function versionOf(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const version = typeof raw.version === 'string' && /^[\w.+-]{1,40}$/.test(raw.version) ? raw.version : undefined;
  if (!version) return undefined;
  return {
    version,
    commit: typeof raw.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(raw.commit) ? raw.commit : null,
    buildDate: typeof raw.buildDate === 'string' && raw.buildDate.length <= 40 && Number.isFinite(Date.parse(raw.buildDate)) ? raw.buildDate : null,
    apiRevision: typeof raw.apiRevision === 'string' && /^[\w.-]{1,20}$/.test(raw.apiRevision) ? raw.apiRevision : '',
  };
}

// "v0.2.120" and "build d6b0c9e (Dec 10, 21:00)" (or "dev build"), as Relay's footer says them
export function versionLabel(v) {
  const date = v.buildDate ? new Date(v.buildDate) : null;
  const when = date && Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
  return { version: `v${v.version}`, build: v.commit ? `build ${v.commit}${when ? ` (${when})` : ''}` : 'dev build' };
}

// Relay Max's overlays for the Switcher's Add source menu: { path } or undefined (core/relay-overlays.js)
function overlaysOf(raw) {
  const path = raw && typeof raw === 'object' ? safePath(raw.path) : undefined;
  return path ? { path: path.replace(/\/+$/, '') } : undefined;
}

// The checked shell, or undefined when there's nothing to draw (no user, no usable menu item).
export function readShell(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const username = str(body.user && body.user.username, 64);
  const nav = items(body.nav, 40);
  if (!username || !nav.length) return undefined;
  return {
    brand: str(body.brand, 60) || 'Relay Max',
    user: { username, role: str(body.user.role, 20) || '' },
    nav,
    files: items(body.files, 20), // Relay Max: the tabs of its Library (overlays, templates, media, …)
    account: items(body.account, 8),
    logout: logoutOf(body.logout),
    live: liveOf(body.live),
    version: versionOf(body.version),
    // Relay Max's two words (Switcher, video), checked in core/words.js before they are used
    words: body.words && typeof body.words === 'object' && !Array.isArray(body.words) ? body.words : null,
    videoOverlays: overlaysOf(body.videoOverlays),
  };
}

const STATUS = {
  offline: { label: 'Offline', tone: 'neutral', pulse: false },
  starting: { label: 'Starting', tone: 'warn', pulse: true },
  live: { label: 'LIVE', tone: 'live', pulse: true },
  stopping: { label: 'Stopping', tone: 'warn', pulse: true },
};

// Relay's Video chip (Relay-Pro relay/web/src/state/server-obs.ts videoChip()): one of five words and its tone.
// null: no chip (video is off, or a Relay that doesn't say).
const VIDEO_LABELS = ['Running', 'Starting', 'Restarting', 'Stopped', 'Problem'];
const VIDEO_TONES = ['success', 'warn', 'neutral', 'danger'];
function videoOf(raw) {
  if (!raw || typeof raw !== 'object' || !VIDEO_LABELS.includes(raw.label)) return null;
  return { label: raw.label, tone: VIDEO_TONES.includes(raw.tone) ? raw.tone : 'neutral', pulse: raw.pulse === true, quiet: raw.quiet === true,
    href: safePath(raw.href) };
}

// The checked status ({ profiles, pairings, video }), or undefined.
export function readStatus(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.profiles)) return undefined;
  const profiles = [];
  const ids = new Set();
  for (const p of body.profiles.slice(0, 200)) {
    if (!p || typeof p !== 'object') continue;
    const id = typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p.id) ? p.id : undefined;
    const name = str(p.name, 60);
    if (!id || !name || ids.has(id)) continue;
    ids.add(id);
    profiles.push({
      id, name,
      color: typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : null,
      status: Object.prototype.hasOwnProperty.call(STATUS, p.status) ? p.status : 'offline',
      startedAt: typeof p.startedAt === 'string' && Number.isFinite(Date.parse(p.startedAt)) ? p.startedAt : null,
      testMode: p.testMode === true,
    });
  }
  const pairings = [];
  for (const p of Array.isArray(body.pairings) ? body.pairings.slice(0, 20) : []) {
    if (!p || typeof p !== 'object') continue;
    const id = typeof p.id === 'string' && /^[\w-]{1,80}$/.test(p.id) ? p.id : undefined;
    const code = str(p.code, 20);
    if (id && code) pairings.push({ id, appName: str(p.appName, 60) || '', code, expiresAt: typeof p.expiresAt === 'string' ? p.expiresAt : '' });
  }
  return { profiles, pairings, video: videoOf(body.video) };
}

async function getJson(path, timeoutMs) {
  const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 401) return { signedOut: true };
  if (res.status !== 200 || !/^application\/json\b/i.test(res.headers.get('content-type') || '')) return undefined;
  return { body: await res.json() };
}

// The shell, or undefined (never throws): the page keeps its own header then.
export async function fetchShell({ timeoutMs = 5000 } = {}) {
  try {
    const r = await getJson(SHELL_PATH, timeoutMs);
    return r && r.body ? readShell(r.body) : undefined;
  } catch {
    return undefined;
  }
}

async function fetchStatus(path) {
  try {
    const r = await getJson(path, 4000);
    if (!r) return undefined;
    if (r.signedOut) return { signedOut: true };
    const status = readStatus(r.body);
    return status ? { status } : undefined;
  } catch {
    return undefined;
  }
}

// Signs out of Relay as its web UI does: the CSRF token from Relay, then the sign-out. Throws in words.
export async function signOut(logout) {
  const failed = new Error('Relay could not sign you out. Check the connection and try again.');
  const headers = { accept: 'application/json' };
  try {
    if (logout.csrf) {
      const r = await fetch(logout.csrf.from, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
      if (r.status === 401) return;
      if (!r.ok) throw failed;
      const token = (await r.json())?.[logout.csrf.field];
      if (typeof token === 'string' && token) headers[logout.csrf.header] = token;
    }
    const r = await fetch(logout.path, { method: logout.method, credentials: 'same-origin', cache: 'no-store', headers });
    if (!r.ok && r.status !== 401) throw failed;
  } catch {
    throw failed;
  }
}

export const TEST_MODE_TITLE = 'Test mode is on: streams are private where the platform allows it; platforms without a test mode are skipped.';

const ICONS = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M18 6 6 18M6 6l12 12',
  chevron: 'm6 9 6 6 6-6',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  flask: 'M9 3h6M10 3v6.5L4.6 18.4A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.4-2.6L14 9.5V3M7.5 15h9',
  plug: 'M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0V7ZM12 17v5',
};
const ico = (name, size = 20) => svg('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
  'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
svg('path', { d: ICONS[name] }));
// replaceChildren() would turn a null into the text "null": drop the empty ones first
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
const dot = (tone, pulse) => h('span', { class: ['pro-dot', `pro-tone-${tone}`, pulse && 'pro-dot-pulse'], 'aria-hidden': 'true' });
function profileDot(p) {
  const el = h('span', { class: ['pro-profile-dot', !(p && p.color) && 'is-empty'], 'aria-hidden': 'true' });
  if (p && p.color) el.style.setProperty('background', p.color);
  return el;
}
const duration = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const two = (n) => String(n).padStart(2, '0');
  const hh = Math.floor(s / 3600);
  return hh ? `${hh}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
};
const storage = () => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};

// header(shell, { onLogout }) → { el, banners, footer, setStatus(status|undefined), stop() }
export function header(shell, { onLogout, onLive, watch = true } = {}) {
  const { brand, user, nav, account, logout, live, version } = shell;
  const st = { status: undefined, reachable: false, chosen: undefined };

  // the menu row (a drop-down behind the menu button on narrow screens)
  const navLinks = nav.map((it) => h('a', { class: 'pro-nav-link', href: it.href, 'data-pro-item': it.id,
    'aria-current': it.id === OUR_ID ? 'page' : undefined }, it.label));
  const toggle = h('button', { type: 'button', class: 'pro-icon-btn pro-nav-toggle', 'aria-label': 'Open menu', 'aria-expanded': 'false',
    'aria-controls': 'pro-nav' }, ico('menu'));
  const navEl = h('nav', { class: 'pro-nav', id: 'pro-nav', 'aria-label': 'Main' },
    h('div', { class: 'pro-nav-inner' }, navLinks,
      h('div', { class: 'pro-nav-mobile-footer' },
        h('span', { class: 'pro-muted pro-small pro-truncate' }, 'Signed in as ', h('strong', {}, user.username), user.role ? ` (${user.role})` : ''),
        logout ? h('button', { type: 'button', class: 'pro-btn', onclick: () => onLogout && onLogout() }, 'Log out') : null)));
  const setNav = (open) => {
    navEl.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    fill(toggle, ico(open ? 'close' : 'menu'));
  };
  toggle.addEventListener('click', () => setNav(!navEl.classList.contains('is-open')));

  // the account menu
  const userBtn = h('button', { type: 'button', class: 'pro-user-button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    'aria-label': `Account menu for ${user.username}` },
  h('span', { class: 'pro-avatar', 'aria-hidden': 'true' }, user.username.charAt(0)),
  h('span', { class: 'pro-user-name pro-truncate' }, user.username));
  const profilePage = nav.find((it) => it.id === 'profile');
  const userMenu = h('div', { class: 'pro-menu', role: 'menu', hidden: true },
    h('div', { class: 'pro-menu-header' }, h('div', { class: 'pro-truncate' }, h('strong', {}, user.username)),
      h('div', { class: 'pro-muted pro-small' }, user.role === 'admin' ? 'Administrator' : 'Operator')),
    profilePage ? h('a', { class: 'pro-menu-item', role: 'menuitem', href: profilePage.href }, 'Profile & security') : null,
    account.map((it) => h('a', { class: 'pro-menu-item', role: 'menuitem', href: it.href, 'data-pro-account': it.id }, it.label)),
    logout ? h('button', { type: 'button', class: 'pro-menu-item is-danger', role: 'menuitem', 'data-pro-logout': '',
      onclick: () => { setUser(false); if (onLogout) onLogout(); } }, 'Log out') : null);
  const userWrap = h('div', { class: 'pro-user-menu' }, userBtn, userMenu);
  function setUser(open) {
    if (open) setProfiles(false);
    userMenu.hidden = !open;
    userBtn.setAttribute('aria-expanded', String(open));
  }
  userBtn.addEventListener('click', () => setUser(userMenu.hidden));

  // the live side
  const pBtn = h('button', { type: 'button', class: 'pro-profile-button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const pMenu = h('div', { class: 'pro-menu pro-profile-menu', role: 'menu', 'aria-label': 'Streaming profiles', hidden: true });
  const switcher = live ? h('div', { class: 'pro-profile-switcher' }, pBtn, pMenu) : null;
  function setProfiles(open) {
    if (!switcher) return;
    if (open) setUser(false);
    pMenu.hidden = !open;
    pBtn.setAttribute('aria-expanded', String(open));
    if (open) (pMenu.querySelector('[aria-checked="true"]') || pMenu.querySelector('[role^="menuitem"]'))?.focus();
  }
  pBtn.addEventListener('click', () => setProfiles(pMenu.hidden));
  const remembered = () => {
    if (st.chosen) return st.chosen;
    try {
      return (live && live.profileKey && storage()?.getItem(live.profileKey)) || undefined;
    } catch {
      return undefined;
    }
  };
  const banner = h('div', { class: 'pro-pairing-banner', role: 'status' });
  const banners = h('div', { class: 'pro-banners', hidden: true }, banner);
  let pills = [];
  let ticker;

  function draw() {
    if (!live) return;
    const list = (st.status && st.status.profiles) || [];
    const want = remembered();
    const currentId = want && list.some((p) => p.id === want) ? want
      : !list.length || list.some((p) => p.id === 'default') ? 'default' : list[0].id;
    const current = list.find((p) => p.id === currentId);
    const name = current ? current.name : currentId === 'default' ? 'Main' : 'Profile';
    const liveOnes = list.filter((p) => p.status === 'live');
    const liveText = !liveOnes.length ? '' : liveOnes.length === 1 ? `${liveOnes[0].name} is live`
      : `${liveOnes.length} live: ${liveOnes.map((p) => p.name).join(' · ')}`;

    pBtn.setAttribute('aria-label', `Streaming profile: ${name}${liveText ? `. ${liveText}` : ''}. Switch profile`);
    fill(pBtn, profileDot(current), h('span', { class: 'pro-profile-button-name pro-truncate' }, name),
      liveOnes.some((p) => p.id !== currentId) ? dot('live', true) : null, ico('chevron', 14));
    fill(pMenu,
      h('div', { class: 'pro-menu-header' }, h('div', { class: 'pro-small pro-muted' }, 'Streaming profile'),
        liveText ? h('div', { class: 'pro-profile-menu-live' }, liveText) : null),
      ...(st.status ? list.map((p) => {
        const s = STATUS[p.status];
        const on = p.id === currentId;
        return h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(on), 'data-pro-profile': p.id,
          class: ['pro-menu-item', 'pro-profile-menu-item', on && 'is-current'],
          onclick: () => {
            setProfiles(false);
            pBtn.focus();
            if (on) return;
            st.chosen = p.id;
            try {
              if (live.profileKey) storage()?.setItem(live.profileKey, p.id);
            } catch {
              // blocked storage: for this page only
            }
            draw();
          } },
        profileDot(p), h('span', { class: 'pro-profile-menu-name pro-truncate' }, p.name),
        p.testMode ? h('span', { class: 'pro-profile-menu-test', title: 'Test mode' }, ico('flask', 14)) : null,
        p.status !== 'offline' ? h('span', { class: ['pro-profile-menu-status', `pro-tone-${s.tone}`] }, dot(s.tone, s.pulse), s.label) : null,
        h('span', { class: 'pro-profile-menu-check' }, on ? ico('check', 16) : null));
      }) : [h('div', { class: 'pro-menu-note pro-muted pro-small' }, 'Loading profiles…')]),
      live.profiles ? h('a', { class: 'pro-menu-item pro-profile-menu-manage', role: 'menuitem', href: live.profiles }, 'Manage profiles') : null);

    el.classList.toggle('has-profile-color', !!(current && current.color));
    if (current && current.color) el.style.setProperty('--pro-profile-color', current.color);
    else el.style.removeProperty('--pro-profile-color');

    const parts = [];
    if (liveOnes.length >= 2 || (liveOnes.length === 1 && liveOnes[0].id !== currentId)) {
      parts.push(h(live.profiles ? 'a' : 'span', { class: 'pro-live-pill is-live pro-live-summary', href: live.profiles, title: liveText,
        'aria-label': liveText }, dot('live', true), String(liveOnes.length), h('span', { class: 'pro-live-summary-word' }, ' live')));
    }
    if (current && current.testMode) {
      parts.push(h('a', { class: 'pro-live-pill is-test', href: live.home, 'aria-label': 'Test mode is on', title: TEST_MODE_TITLE },
        ico('flask', 14), h('span', {}, 'TEST', h('span', { class: 'pro-test-pill-long' }, ' MODE'))));
    }
    // Relay Max's Video chip: its dot, the word for the engine and one of five states, exactly as Relay's own pages
    // show it. A link only when Relay gives one (for its admins: Health and logs).
    const video = st.reachable && st.status ? st.status.video : null;
    if (video) {
      const name = words.videoCap();
      const said = `${name}: ${video.label}`;
      parts.push(h(video.href ? 'a' : 'span', { class: ['pro-live-pill', 'pro-video-chip', video.quiet && 'is-quiet',
        video.tone === 'danger' && 'is-danger', video.tone === 'warn' && 'is-warn'], href: video.href, role: video.href ? undefined : 'status',
      title: said, 'aria-label': said, 'data-pro-video': '' }, dot(video.tone, video.pulse),
      h('span', { class: 'pro-video-chip-name' }, name), h('span', { class: 'pro-video-chip-state' }, video.label)));
    }
    const onAir = st.reachable && current && current.status === 'live';
    if (onLive) onLive(!!onAir, current ? current.name : '');
    if (!st.reachable) {
      parts.push(h('span', { class: 'pro-live-pill is-warn', role: 'status', 'data-pro-status': '' }, dot('warn', true),
        st.status ? 'Reconnecting…' : 'Connecting…'));
    } else {
      const s = STATUS[current ? current.status : 'offline'];
      parts.push(h('a', { class: ['pro-live-pill', onAir && 'is-live'], href: live.home, 'data-pro-status': '',
        'aria-label': `Stream status${current ? ` (${current.name})` : ''}: ${s.label}` }, dot(s.tone, s.pulse), s.label,
      onAir ? h('span', { class: 'pro-live-elapsed', 'data-pro-elapsed': current.startedAt || '' }) : null));
    }
    for (const p of pills) p.remove();
    pills = parts;
    userWrap.before(...pills);
    tick();
    if (onAir && !ticker) ticker = setInterval(tick, 1000);
    else if (!onAir && ticker) {
      clearInterval(ticker);
      ticker = undefined;
    }

    const now = Date.now();
    const pending = live.pairings ? ((st.status && st.status.pairings) || []).filter((p) => {
      const t = Date.parse(p.expiresAt);
      return Number.isNaN(t) || t > now;
    }) : [];
    banners.hidden = !pending.length;
    if (pending.length) {
      const review = pending.length === 1 ? `${live.pairings}${live.pairings.includes('?') ? '&' : '?'}pair=${encodeURIComponent(pending[0].id)}` : live.pairings;
      const words = pending.length === 1 ? `${pending[0].appName || 'An app'} wants to connect to ${brand} (code ${pending[0].code}).`
        : `${pending.length} apps want to connect to ${brand}.`;
      fill(banner, ico('plug', 18), h('span', { class: 'pro-pairing-banner-text' }, words),
        h('a', { class: 'pro-btn pro-btn-primary', href: review }, 'Review'));
    } else banner.replaceChildren();
  }
  function tick() {
    const e = el.querySelector('[data-pro-elapsed]');
    if (!e) return;
    const since = Date.parse(e.dataset.proElapsed);
    e.textContent = duration(Number.isNaN(since) ? 0 : (Date.now() - since) / 1000);
  }
  function setStatus(status) {
    st.reachable = !!status;
    if (status) st.status = status;
    draw();
  }

  const el = h('header', { class: 'pro-topbar', id: 'pro-topbar', 'data-pro-shell': '' },
    h('div', { class: 'pro-topbar-inner' }, toggle,
      h('a', { class: 'pro-brand', href: HOME, 'aria-label': `${brand} home` }, h('img', { src: ICON, alt: '', width: '26', height: '26' }),
        h('span', { class: 'pro-brand-text' }, brand)),
      switcher, h('div', { class: 'pro-spacer' }), userWrap),
    navEl);
  draw();

  // the footer: Relay's version line ("Relay Max v0.2.120 · build d6b0c9e (Dec 10, 21:00) · API 1.23", the build linked
  // to its commit) and, under it, the engine's licence line (the GPL asks for it wherever the engine is offered)
  const footer = h('footer', { class: 'pro-app-footer', 'data-pro-footer': '' });
  if (version) {
    const label = versionLabel(version);
    footer.append(h('div', { class: 'pro-app-footer-version', 'data-pro-version': '' }, `${brand} ${label.version} · `,
      version.commit ? h('a', { href: `${REPO_URL}/commit/${version.commit}`, target: '_blank', rel: 'noreferrer' }, label.build) : label.build,
      version.apiRevision ? ` · API ${version.apiRevision}` : ''));
  }
  footer.append(h('div', { class: 'pro-app-footer-licence', 'data-pro-licence': '' }, words.licence(), ' ',
    h('a', { href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer' }, t('Licences and source'))));

  // ask Relay for the live side: now, every everyMs while visible, and when the tab shows again
  let stopped = false;
  let timer;
  let asking = false;
  async function ask() {
    clearTimeout(timer);
    if (stopped || asking) return;
    if (document.visibilityState !== 'hidden') {
      asking = true;
      const out = await fetchStatus(live.path);
      asking = false;
      if (stopped) return;
      if (!(out && out.signedOut)) setStatus(out && out.status);
    }
    timer = setTimeout(ask, live.everyMs);
  }
  const onVisible = () => document.visibilityState !== 'hidden' && ask();
  if (live && watch) {
    document.addEventListener('visibilitychange', onVisible);
    ask();
  }
  const onDown = (e) => {
    if (!userMenu.hidden && !userWrap.contains(e.target)) setUser(false);
    if (switcher && !pMenu.hidden && !switcher.contains(e.target)) setProfiles(false);
  };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    if (!userMenu.hidden) {
      setUser(false);
      userBtn.focus();
    } else if (switcher && !pMenu.hidden) {
      setProfiles(false);
      pBtn.focus();
    } else if (navEl.classList.contains('is-open')) {
      setNav(false);
      toggle.focus();
    }
  };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('keydown', onKey);

  return {
    el, banners, footer, setStatus,
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(ticker);
      document.removeEventListener('visibilitychange', onVisible);
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    },
  };
}

// Supervised mode: ask Relay for its shell; on an answer, wear Relay's header and look (html.relay-shell).
// Returns true when Relay's header is up (or, embedded, is the page's around us), false when the page keeps its own.
export async function mountRelayShell({ ui, store }) {
  const shell = await fetchShell();
  if (!shell) return false;
  setRelayWords(shell.words, shell.brand);
  // where overlays are made: a tab of Relay Max's Library, or its own menu item (a Relay from before the Library)
  const overlays = (it) => it.id === 'overlays';
  setRelayOverlays(shell.videoOverlays, shell.files.find(overlays) || shell.nav.find(overlays));
  const pro = header(shell, {
    // whether Relay says the profile on screen is live: the stop-sending confirm warns while it is
    onLive: (live, name) => store && store.set('relayLive', live ? { name } : null),
    onLogout: async () => {
      try {
        await signOut(shell.logout);
      } catch (err) {
        ui.toast(err.message, 'error');
        return;
      }
      const next = shell.logout.next && shell.logout.next.split('#')[0];
      if (next) location.assign(`${next}${next.includes('?') ? '&' : '?'}next=${encodeURIComponent(location.pathname)}`);
      else location.reload();
    },
  });
  document.documentElement.classList.add('relay-shell');
  if (embedded) {
    // the page of Relay's around us has the header, the banners and the footer; ours is made (it keeps asking whether
    // the show is live, for the confirms) but never shown. The licence line stays in the keyboard help.
    document.documentElement.classList.add('relay-embed');
    return true;
  }
  const ours = document.getElementById('topbar');
  ours.before(pro.el);
  ours.after(pro.banners);
  // after our own (hidden) footer, before the toasts and layers
  document.querySelector('footer.foot').after(pro.footer);
  // one app, one icon: Relay's own (/favicon.svg at the origin's root), not the engine's
  const icon = document.querySelector('link[rel="icon"]');
  if (icon) icon.setAttribute('href', ICON);
  return true;
}
