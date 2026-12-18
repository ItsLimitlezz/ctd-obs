// CTD OBS Web's server for supervised mode (Relay Pro Max; contract in the hub, team/plans/RELAY-PRO-MAX.md):
// Relay Pro runs CTD OBS as a child and proxies /obs/ to this server over loopback, adding its signed identity header.
//
//   GET  /healthz            {ok, obs: running|starting|crashed, outputs:{landscape,vertical}, fps, cpu, skippedFrames,
//                            and once known renderer: software|gpu, rendererName, verticalCanvas: true|false,
//                            fpsTarget (the configured rate; fps is what OBS really draws)
//                            (false: outputs.vertical is "off")}
//   GET  <base>/…            the page (server/web/), only with a valid identity header in supervised mode
//   GET  <base>/config.json  {supervised, basePath}: the page skips its own sign-in when supervised
//   WS   <base>/ws           obs-websocket on loopback; in supervised mode this server answers obs-websocket's
//                            sign-in challenge itself with the password from CTD_OBS_WS_PASSWORD_FILE, so the page
//                            never sees the password
//
// The seam (Relay Max, docs/relay-pro/ONE-APP.md in Relay-Pro): calls Relay's own server makes over loopback, with
// the same signed identity as the page. Supervised mode only (404 otherwise); never meant for the browser.
//   POST <base>/api/record   {action: start|stop|pause|resume} → {ok, record}; 409 {error} when OBS says no,
//                            503 {error} when CTD OBS isn't running
//   GET  <base>/api/logs?tail=N   CTD OBS's current log (the last N lines, 1–5000, default 500), text/plain, one line
//                            each with its time, masked with the Logs panel's rules (web/js/core/redact.js)
// <base> is CTD_OBS_WEB_BASE_PATH (/obs). Paths without it are accepted too, in case the proxy strips the prefix.
//
// Environment: CTD_OBS_WEB_PORT (4860), CTD_OBS_WEB_HOST (127.0.0.1), CTD_OBS_WEB_BASE_PATH (/obs), CTD_OBS_WS_PORT
// (4455), CTD_OBS_WS_PASSWORD_FILE, CTD_OBS_IDENTITY_FILE (turns the identity check on; required when
// CTD_OBS_SUPERVISED=1), CTD_OBS_WEB_ROOT (../web next to this file).

import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';
import { createIdentityChecker, isLoopback } from './identity.mjs';
import { createObsLink, obsAuth } from './obs-link.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'self'",
  'cache-control': 'no-store',
};

const log = (level, message) => process.stdout.write(`${JSON.stringify({ level, msg: message, at: new Date().toISOString() })}\n`);

function readPassword(file) {
  if (!file) return '';
  const text = readFileSync(file, 'utf8').trim();
  if (!text) throw new Error(`${file} is empty`);
  return text;
}

export function createWebServer(opts = {}) {
  const env = opts.env || process.env;
  const here = dirname(fileURLToPath(import.meta.url));
  const supervised = env.CTD_OBS_SUPERVISED === '1';
  const basePath = (env.CTD_OBS_WEB_BASE_PATH || '/obs').replace(/\/+$/, '') || '';
  const webRoot = resolve(env.CTD_OBS_WEB_ROOT || join(here, '..', 'web'));
  const wsUrl = `ws://127.0.0.1:${Number(env.CTD_OBS_WS_PORT) || 4455}`;
  const passwordFile = env.CTD_OBS_WS_PASSWORD_FILE || '';
  const identityFile = env.CTD_OBS_IDENTITY_FILE || '';
  const logf = opts.log || log;
  if (supervised && !identityFile) throw new Error('CTD_OBS_SUPERVISED=1 needs CTD_OBS_IDENTITY_FILE');
  if (supervised && !passwordFile) throw new Error('CTD_OBS_SUPERVISED=1 needs CTD_OBS_WS_PASSWORD_FILE');
  const checkIdentity = identityFile ? createIdentityChecker({ file: identityFile, log: logf, now: opts.now }) : null;
  // the password is read per connection, so Relay Pro can change it (and restart CTD OBS) without restarting us
  const password = () => readPassword(passwordFile);
  const obsLink = passwordFile ? createObsLink({ url: wsUrl, password: password(), log: logf, ...(opts.obsLink || {}) }) : null;
  // /api/logs masks with the page's own rules (one source). If they can't be loaded the log is never sent unmasked:
  // /api/logs answers 503 instead.
  const redactor = import(pathToFileURL(join(webRoot, 'js', 'core', 'redact.js')).href)
    .then((m) => (typeof m.redact === 'function' ? m.redact : null))
    .catch(() => null);

  // "/obs/js/app.js" → "/js/app.js"; also takes paths the proxy already stripped
  // The request target as a path (never resolved as a URL against a base, Relay Pro's R2 rule): the part before
  // '?', which must start with one '/' and hold no backslash, NUL or encoded slash. null when it doesn't.
  const splitTarget = (target) => {
    if (typeof target !== 'string' || target.length > 2048) return null;
    const q = target.indexOf('?');
    const pathname = q < 0 ? target : target.slice(0, q);
    const search = q < 0 ? '' : target.slice(q);
    if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\0]|%(2f|5c|00)/i.test(pathname)) return null;
    return { pathname, search };
  };

  const localPath = (pathname) => {
    if (basePath && (pathname === basePath || pathname.startsWith(`${basePath}/`))) return pathname.slice(basePath.length) || '/';
    return pathname;
  };

  // the identity check for one request: null when it may go on, else the refusal already sent
  const gate = (req) => {
    if (!checkIdentity) return null;
    const r = checkIdentity(req);
    if (r.identity) {
      req.identity = r.identity;
      return null;
    }
    return r.none ? 'signed-out' : r.error;
  };

  const send = (res, status, body, type = 'text/plain; charset=utf-8', extra = {}) => {
    res.writeHead(status, { 'content-type': type, ...SECURITY_HEADERS, ...extra });
    res.end(body);
  };

  const json = (res, status, body) => send(res, status, JSON.stringify(body), 'application/json');

  // a small JSON body (the seam's POSTs): null when it isn't one
  const readJson = (req, limit = 1024) => new Promise((ok) => {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return ok(null);
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        ok(null);
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
        ok(v && typeof v === 'object' && !Array.isArray(v) ? v : null);
      } catch {
        ok(null);
      }
    });
    req.on('error', () => ok(null));
  });

  const RECORD = { start: 'StartRecord', stop: 'StopRecord', pause: 'PauseRecord', resume: 'ResumeRecord' };

  // the seam: loopback + signed identity, supervised mode only
  async function api(req, res, path, search) {
    if (!checkIdentity) return send(res, 404, 'Not found');
    if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, 'Forbidden');
    if (gate(req)) return json(res, 401, { error: 'Sign in to Relay Max first.' });

    if (path === '/api/record') {
      if (req.method !== 'POST') return send(res, 405, 'Method not allowed', undefined, { allow: 'POST' });
      const body = await readJson(req);
      const request = body && Object.hasOwn(RECORD, body.action) ? RECORD[body.action] : null;
      if (!request) return json(res, 400, { error: 'action is start, stop, pause or resume' });
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      try {
        const r = await obsLink.call(request);
        if (request === 'StopRecord') obsLink.recorded(r.outputPath);
      } catch (err) {
        return json(res, 409, { error: String(err.message || 'refused').slice(0, 200) });
      }
      await obsLink.refresh();
      logf('info', `recording: ${body.action} (${req.identity && req.identity.role})`);
      return json(res, 200, { ok: true, record: obsLink.health().record || null });
    }

    if (path === '/api/logs') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD' });
      const redact = await redactor;
      if (!redact) return json(res, 503, { error: "The log can't be masked, so it isn't sent." });
      const m = /[?&]tail=(\d{1,6})(?:&|$)/.exec(search);
      const tail = Math.max(1, Math.min(5000, m ? Number(m[1]) : 500));
      if (!obsLink || !obsLink.connected()) return json(res, 503, { error: "Video isn't running." });
      let lines;
      try {
        const r = await obsLink.call('CallVendorRequest', { vendorName: 'ctd', requestType: 'GetCurrentLog', requestData: { tail } });
        lines = (r.responseData && r.responseData.lines) || [];
      } catch (err) {
        return json(res, 503, { error: String(err.message || 'no log').slice(0, 200) });
      }
      const text = lines.slice(-tail).map((l) => redact(String(l)).replace(/[\r\n]+/g, ' ')).join('\n');
      return send(res, 200, req.method === 'HEAD' ? '' : `${text}\n`);
    }

    return send(res, 404, 'Not found');
  }

  const server = createServer(async (req, res) => {
    const url = splitTarget(req.url);
    if (!url) return send(res, 400, 'Bad request');
    const path = localPath(url.pathname);
    if (path === '/api' || path.startsWith('/api/')) return api(req, res, path, url.search);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', undefined, { allow: 'GET, HEAD' });

    // health: loopback only, no identity (Relay Pro's supervisor asks it); nothing secret in it
    if (path === '/healthz') {
      if (!isLoopback(req.socket.remoteAddress)) return send(res, 403, 'Forbidden');
      const body = obsLink ? obsLink.health() : { ok: false, obs: 'starting', outputs: { landscape: 'stopped', vertical: 'stopped' }, fps: 0, cpu: 0, skippedFrames: 0 };
      // 200 whenever this page can serve (Relay Pro proxies /obs/ only after that); whether CTD OBS itself is up is
      // in the body (ok, obs), which Relay Pro's status shows.
      return send(res, 200, JSON.stringify(body), 'application/json');
    }

    const refused = gate(req);
    if (refused) return send(res, 401, 'Sign in to Relay Pro and open CTD OBS from there.');

    // the page under the base path needs its trailing slash, so its relative links resolve
    if (basePath && url.pathname === basePath) return send(res, 308, '', undefined, { location: `${basePath}/${url.search}` });

    if (path === '/config.json')
      return send(res, 200, JSON.stringify({ supervised: !!checkIdentity, basePath }), 'application/json');

    // static files, inside the web root only, never the tests
    let file;
    try {
      const rel = normalize(decodeURIComponent(path)).replace(/^([/\\])+/, '');
      file = resolve(webRoot, rel === '' || rel === '.' ? 'index.html' : rel);
    } catch {
      return send(res, 400, 'Bad request');
    }
    if (!(file === webRoot || file.startsWith(webRoot + sep)) || file.startsWith(join(webRoot, 'test') + sep))
      return send(res, 404, 'Not found');
    try {
      const st = await stat(file);
      if (st.isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      return send(res, 200, req.method === 'HEAD' ? '' : body, TYPES[extname(file)] || 'application/octet-stream');
    } catch {
      return send(res, 404, 'Not found');
    }
  });

  // the page's obs-websocket, proxied to CTD OBS over loopback
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has('obswebsocket.json') ? 'obswebsocket.json' : false) });
  server.on('upgrade', (req, socket, head) => {
    const target = splitTarget(req.url);
    const path = target ? localPath(target.pathname) : null;
    const refuse = (status, text) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!target) return refuse(400, 'Bad Request');
    if (path !== '/ws') return refuse(404, 'Not Found');
    if (gate(req)) return refuse(401, 'Unauthorized');
    wss.handleUpgrade(req, socket, head, (client) => proxyObs(client));
  });

  function proxyObs(client) {
    const upstream = new WebSocket(wsUrl, 'obswebsocket.json');
    const queue = [];
    let challenge = null;
    const closeCode = (code) => (code >= 4000 && code < 5000) || code === 1000 ? code : 1011;
    upstream.on('open', () => {
      for (const m of queue.splice(0)) upstream.send(m);
    });
    upstream.on('message', (data) => {
      let text = data.toString();
      // Hello: in supervised mode we answer the challenge, so the page is told there's none
      if (checkIdentity) {
        try {
          const msg = JSON.parse(text);
          if (msg.op === 0 && msg.d && msg.d.authentication) {
            challenge = msg.d.authentication;
            delete msg.d.authentication;
            text = JSON.stringify(msg);
          }
        } catch {
          // passed on as is
        }
      }
      if (client.readyState === WebSocket.OPEN) client.send(text);
    });
    client.on('message', (data) => {
      let text = data.toString();
      if (checkIdentity) {
        try {
          const msg = JSON.parse(text);
          if (msg.op === 1 && msg.d) {
            delete msg.d.authentication;
            if (challenge) msg.d.authentication = obsAuth(password(), challenge);
            text = JSON.stringify(msg);
          }
        } catch {
          // passed on as is
        }
      }
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
      else if (upstream.readyState === WebSocket.CONNECTING) queue.push(text);
    });
    upstream.on('close', (code, reason) => {
      if (client.readyState === WebSocket.OPEN) client.close(closeCode(code), reason.toString().slice(0, 120));
    });
    client.on('close', (code) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.close(closeCode(code));
      else if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
    });
    upstream.on('error', () => {
      if (client.readyState === WebSocket.OPEN) client.close(1011, 'CTD OBS is not answering');
    });
    client.on('error', () => upstream.terminate());
  }

  return {
    server,
    basePath,
    listen(port = Number(env.CTD_OBS_WEB_PORT) || 4860, host = env.CTD_OBS_WEB_HOST || '127.0.0.1') {
      return new Promise((ok) => server.listen(port, host, () => ok(server.address())));
    },
    close() {
      if (obsLink) obsLink.stop();
      for (const c of wss.clients) c.terminate();
      return new Promise((ok) => server.close(() => ok()));
    },
  };
}

// run as a program
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let web;
  try {
    web = createWebServer();
  } catch (err) {
    log('error', err.message);
    process.exit(78); // configuration error: restarting won't fix it (same code Overlay uses)
  }
  const addr = await web.listen();
  log('info', `CTD OBS Web on ${addr.address}:${addr.port}${web.basePath}/`);
  const stop = () => web.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
