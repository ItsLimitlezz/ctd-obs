// Relay Pro Max: CTD OBS Web trusts who Relay Pro says is signed in, as Overlay's managed mode does
// (Relay-Pro overlay/src/auth/relay-identity.js and relay/server/src/studio/identity.ts). Same header, same checks:
//
//   x-relaypro-identity: v1.<payload>.<mac>
//   payload: base64url of JSON { v: 1, aud: 'ctd-obs', uid, name, role: 'admin' | 'operator', owner, sid, iat, exp, jti, m, p }
//   mac:     base64url of HMAC-SHA256(secret, "v1." + payload)
//
// The secret is 64 hex characters in the file CTD_OBS_IDENTITY_FILE names (Relay Pro writes it, 0600). A header is
// taken only when all of these hold, else the request is refused (401):
// - it came over loopback (Relay Pro's proxy, in the same container), never from the network;
// - its MAC is right (constant-time compare);
// - it is for CTD OBS: aud is "ctd-obs" (Relay Pro's /obs/ proxy, R2). A header for Overlay (no aud) or any other
//   child is refused, so a header can never be replayed on another child even if their secrets were the same;
// - it is in time: issued no later than now + 5 s, not expired, valid for at most 60 s;
// - it names this request: its method (GET for a WebSocket upgrade) and its path with the query, as CTD OBS Web got
//   them (Relay Pro strips /obs before signing when it strips it from the path);
// - its jti hasn't been seen before (kept until it expires).
// No header at all is "not signed in" (also 401 in supervised mode). The header itself is never logged.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const IDENTITY_HEADER = 'x-relaypro-identity';
const SKEW_MS = 5_000;
const MAX_TTL_MS = 60_000;
const REREAD_MS = 5_000;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const SID = /^[A-Za-z0-9_-]{16,128}$/;
const ROLES = new Set(['admin', 'operator']);
export const AUDIENCE = 'ctd-obs';

export function isLoopback(address) {
  if (!address) return false;
  const a = address.startsWith('::ffff:') ? address.slice(7) : address;
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a);
}

export function readIdentitySecret(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8').trim();
  } catch (err) {
    throw new Error(`Can't read Relay Pro's identity secret ${file} (${err.code || err.message})`);
  }
  if (!/^[0-9a-f]{64}$/.test(text)) throw new Error(`Relay Pro's identity secret ${file} isn't 64 hexadecimal characters`);
  return Buffer.from(text, 'hex');
}

// check(req) → { identity } | { error: reason } | { none: true }
export function createIdentityChecker({ file, now = Date.now, log = () => {}, read = readIdentitySecret }) {
  let secret = read(file);
  let readAt = now();
  const seen = new Map(); // jti → until
  const warned = new Set();

  const mac = (body) => createHmac('sha256', secret).update(body).digest();
  const sameMac = (body, given) => {
    const want = mac(body);
    const got = Buffer.from(String(given), 'base64url');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  // Relay Pro made a new secret (file deleted, restart): read it again, at most every 5 s.
  const fresh = () => {
    if (now() - readAt < REREAD_MS) return false;
    readAt = now();
    try {
      const next = read(file);
      const changed = !next.equals(secret);
      secret = next;
      return changed;
    } catch (err) {
      log('warn', `identity secret could not be read again: ${err.message}`);
      return false;
    }
  };
  const prune = () => {
    const t = now();
    for (const [jti, until] of seen) if (until < t) seen.delete(jti);
  };

  return function check(req) {
    const raw = req.headers[IDENTITY_HEADER];
    if (raw === undefined) return { none: true };
    const fail = (reason) => {
      if (!warned.has(reason)) {
        warned.add(reason);
        log('warn', `refused a request with a Relay Pro identity header (${reason})`);
      }
      return { error: reason };
    };
    if (typeof raw !== 'string' || raw.length > 4096) return fail('malformed');
    if (!isLoopback(req.socket?.remoteAddress)) return fail('not-from-relay');
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return fail('malformed');
    const body = `v1.${parts[1]}`;
    if (!sameMac(body, parts[2]) && !(fresh() && sameMac(body, parts[2]))) return fail('signature');
    let c;
    try {
      c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
      return fail('malformed');
    }
    if (
      !c || typeof c !== 'object' || c.v !== 1 || typeof c.uid !== 'string' || !UID.test(c.uid) ||
      typeof c.name !== 'string' || !c.name || c.name.length > 64 || !ROLES.has(c.role) ||
      typeof c.owner !== 'boolean' || (c.owner && c.role !== 'admin') || typeof c.sid !== 'string' || !SID.test(c.sid) ||
      !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || typeof c.jti !== 'string' || !JTI.test(c.jti) ||
      typeof c.m !== 'string' || typeof c.p !== 'string'
    )
      return fail('malformed');
    if (c.aud !== AUDIENCE) return fail('audience');
    const t = now();
    if (c.iat > t + SKEW_MS || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_MS) return fail('bad-time');
    if (c.exp < t) return fail('expired');
    if (c.m !== req.method || c.p !== req.url) return fail('another-request');
    if (seen.size > 1000) prune();
    if (seen.has(c.jti)) return fail('replayed');
    seen.set(c.jti, c.exp + SKEW_MS);
    return { identity: { uid: c.uid, name: c.name, role: c.role, owner: c.owner, sid: c.sid } };
  };
}

// For tests and for anything standing in for Relay Pro's proxy: the header for one request.
export function signIdentity(secret, { method, path, uid = 'u1', name = 'test', role = 'admin', owner = true,
  ttlMs = 30_000, now = Date.now(), jti, sid = 'session-0123456789abcdef', aud = AUDIENCE }) {
  const claims = {
    v: 1, ...(aud === null ? {} : { aud }), uid, name, role, owner, sid, iat: now, exp: now + ttlMs,
    jti: jti || Buffer.from(Array.from({ length: 16 }, () => Math.floor(Math.random() * 256))).toString('base64url'),
    m: method, p: path,
  };
  const body = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
