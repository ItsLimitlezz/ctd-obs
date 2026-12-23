// Relay Max's overlays in the OBS page (supervised mode only). The overlays are made in the same app (its Overlays
// page); Relay announces them in its shell answer, GET /api/pro/shell → videoOverlays: { path }, and the page asks
// Relay, never the overlay server:
//   GET  <path>            → { overlays: [{ id, name, width, height, updatedAt }] }   (no address: Relay keeps it;
//                            width, height and updatedAt may be null)
//   POST <path>/<id>/add   { scene? } → { result: 'added' | 'already', scene, source }
//   a refusal              → { error, code }: `error` is a sentence for the person, shown as it is (as text)
// Relay makes the browser source (or reuses it), marks its settings with relay_overlay_id and repairs its address
// by itself, so this page never sees or writes one. Both go with Relay's session cookie; the POST also carries
// Relay's CSRF token (GET /api/auth/me → csrfToken, in the x-csrf-token header), as its own pages send it.
// Contract: Relay-Pro docs/relay-pro/STUDIO.md → "One interface". Every answer is untrusted input.

import { t } from './i18n.js';

const CSRF_FROM = '/api/auth/me';
const CSRF_FIELD = 'csrfToken';
const CSRF_HEADER = 'x-csrf-token';
const ID = /^[A-Za-z0-9_-]{1,80}$/;
export const SETTINGS_KEY = 'relay_overlay_id'; // on a browser source: the overlay it shows
// The engine's own source for an overlay (the plugin's "Overlay", supervised mode only; plugin docs/supervised.md
// section 9). Its settings name the overlay (overlay_id, canvas, overlay_name: no address); the engine asks Relay
// where the page is and keeps that to itself. Relay makes this kind instead of a marked browser source when the
// engine has it; browser sources marked with relay_overlay_id keep working as before.
export const OVERLAY_KIND = 'ctd_overlay_source';
export const OVERLAY_KIND_SETTINGS = ['overlay_id', 'canvas', 'overlay_name'];
export const HASH_KEY = 'add-overlay'; // "#add-overlay=<id>" on the OBS page: add this overlay to a scene

let conf = null; // { path, page } once Relay announced them
// relay-shell.js: the shell's (already checked, same-origin) videoOverlays, and the item that leads to its Overlays page
// if any
export function setRelayOverlays(overlays, pageItem) {
  conf = overlays && overlays.path ? { path: overlays.path, page: pageItem && pageItem.href ? pageItem.href : undefined } : null;
  names.clear();
}
export const overlaysOn = () => !!conf;
// where overlays are made (Relay's page for them), or undefined
export const overlaysPage = () => (conf && conf.page) || undefined;
export const overlayId = (v) => (typeof v === 'string' && ID.test(v) ? v : undefined);

const size = (v) => (Number.isInteger(v) && v > 0 && v <= 16384 ? v : 0);
// The checked list, or undefined when the answer isn't one.
export function readOverlays(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.overlays)) return undefined;
  const out = [];
  const seen = new Set();
  for (const o of body.overlays.slice(0, 500)) {
    if (!o || typeof o !== 'object') continue;
    const id = overlayId(o.id);
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 120) : undefined;
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, width: size(o.width), height: size(o.height),
      updatedAt: typeof o.updatedAt === 'string' && Number.isFinite(Date.parse(o.updatedAt)) ? o.updatedAt : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// why Relay said no, in words a person can act on
function refusal(status, doing) {
  if (status === 401) return t('You are signed out. Sign in again, then try once more.');
  if (status === 403) return t("Your account isn't allowed to do this.");
  if (status === 404) return doing === 'add' ? t('That overlay no longer exists.') : t("This Relay doesn't list overlays.");
  return doing === 'add' ? t("The overlay couldn't be added. Try again in a moment.") : t("The overlays couldn't be loaded. Try again in a moment.");
}
const isJson = (res) => /^application\/json\b/i.test(res.headers.get('content-type') || '');
// Relay's own sentence for a refusal ({ error, code }), else ours for the status. Signed out is always ours: it says
// what to do.
async function why(res, doing) {
  if (res.status !== 200 && res.status !== 401 && isJson(res)) {
    const body = await res.json().catch(() => null);
    const said = body && typeof body.error === 'string' ? body.error.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '';
    if (said && said.length <= 300) return said;
  }
  return refusal(res.status === 200 ? 0 : res.status, doing);
}

const names = new Map(); // id → name, from the last list
// The overlays, by name. Throws in words.
export async function listOverlays() {
  if (!conf) throw new Error(refusal(404, 'list'));
  let res;
  try {
    res = await fetch(conf.path, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error(refusal(0, 'list'));
  }
  const list = res.status === 200 && isJson(res) ? readOverlays(await res.json().catch(() => null)) : undefined;
  if (!list) throw new Error(await why(res, 'list'));
  names.clear();
  for (const o of list) names.set(o.id, o.name);
  return list;
}
// An overlay's name, or undefined (never throws): for a source that shows one.
export async function overlayName(id) {
  if (!conf || !overlayId(id)) return undefined;
  if (!names.has(id)) await listOverlays().catch(() => undefined);
  return names.get(id);
}

// Adds overlay `id` to `scene` (Relay's default, the program scene, without one). Relay makes or reuses the source.
// → { result: 'added' | 'already', scene, source }. Throws in words.
export async function addOverlay(id, scene) {
  if (!conf || !overlayId(id)) throw new Error(refusal(404, 'add'));
  const failed = new Error(refusal(0, 'add'));
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  let res;
  try {
    const me = await fetch(CSRF_FROM, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000) });
    if (me.status === 401) throw new Error(refusal(401, 'add'));
    const token = me.ok && isJson(me) ? (await me.json().catch(() => null))?.[CSRF_FIELD] : undefined;
    if (typeof token !== 'string' || !token || token.length > 512) throw failed;
    headers[CSRF_HEADER] = token;
    res = await fetch(`${conf.path}/${encodeURIComponent(id)}/add`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers,
      body: JSON.stringify(typeof scene === 'string' && scene ? { scene } : {}), signal: AbortSignal.timeout(15000) });
  } catch (err) {
    throw err instanceof Error && err.message && err.name === 'Error' ? err : failed;
  }
  if (res.status !== 200 || !isJson(res)) throw new Error(await why(res, 'add'));
  const body = await res.json().catch(() => null);
  const str = (v) => (typeof v === 'string' && v && v.length <= 256 ? v : '');
  if (!body || typeof body !== 'object' || (body.result !== 'added' && body.result !== 'already')) throw failed;
  return { result: body.result, scene: str(body.scene) || (typeof scene === 'string' ? scene : ''), source: str(body.source) };
}

// "#add-overlay=<id>" → the id, or undefined
export function overlayFromHash(hash) {
  const m = new RegExp(`^#${HASH_KEY}=([^&]*)$`).exec(typeof hash === 'string' ? hash : '');
  if (!m) return undefined;
  try {
    return overlayId(decodeURIComponent(m[1]));
  } catch {
    return undefined;
  }
}
