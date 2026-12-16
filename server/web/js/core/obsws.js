// obs-websocket 5 client for CTD OBS Web (CTD OBS F7, docs/ctd/headless.md, docs/ctd/web-ui.md).
// Panels never use this directly: they get ctx.obs (js/core/connection.js), which survives reconnects.
// Events arrive as DOM events named after their eventType; the CTD plugin's vendor events as "ctd:<eventType>".

import { sha256Base64 } from './sha256.js';

export const EVENTS_ALL = 0x7ff; // General … Ui
export const EVENTS_VOLUME_METERS = 1 << 16; // high volume: InputVolumeMeters
export const EVENTS_SCENE_ITEM_TRANSFORM = 1 << 19; // high volume: SceneItemTransformChanged (the preview editor)
export const CTD_VENDOR = 'ctd';

export class RequestError extends Error {
  constructor(requestType, code, comment) {
    super(comment || `${requestType} failed (${code})`);
    this.requestType = requestType;
    this.code = code;
  }
}

export class ObsWs extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.socket = null;
    this.pending = new Map();
    this.nextId = 1;
    this.identified = false;
    this.version = null;
  }

  // Resolves once identified. Rejects with err.auth = true when the password is refused.
  connect(password, subscriptions = EVENTS_ALL | EVENTS_VOLUME_METERS | EVENTS_SCENE_ITEM_TRANSFORM) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(this.url, 'obswebsocket.json');
      this.socket = socket;
      socket.onmessage = async (message) => {
        let msg;
        try {
          msg = JSON.parse(message.data);
        } catch {
          return;
        }
        const d = msg.d || {};
        if (msg.op === 0) {
          // Hello
          this.version = d.obsWebSocketVersion;
          const identify = { rpcVersion: 1, eventSubscriptions: subscriptions };
          if (d.authentication) {
            const secret = sha256Base64((password || '') + d.authentication.salt);
            identify.authentication = sha256Base64(secret + d.authentication.challenge);
          }
          socket.send(JSON.stringify({ op: 1, d: identify }));
        } else if (msg.op === 2) {
          this.identified = true;
          settled = true;
          resolve(d);
        } else if (msg.op === 5) {
          this.handleEvent(d);
        } else if (msg.op === 9) {
          const waiter = this.pending.get(d.requestId);
          if (!waiter) return;
          this.pending.delete(d.requestId);
          waiter.resolve(d.results || []);
        } else if (msg.op === 7) {
          const waiter = this.pending.get(d.requestId);
          if (!waiter) return;
          this.pending.delete(d.requestId);
          const status = d.requestStatus || {};
          if (status.result) waiter.resolve(d.responseData || {});
          else waiter.reject(new RequestError(d.requestType, status.code, status.comment));
        }
      };
      socket.onclose = (event) => {
        const wasIdentified = this.identified;
        this.identified = false;
        for (const waiter of this.pending.values()) waiter.reject(new Error('connection closed'));
        this.pending.clear();
        if (!settled) {
          settled = true;
          const err = new Error(
            event.code === 4009 ? 'Wrong password' : `Couldn't connect (${event.code || 'no answer'})`,
          );
          err.auth = event.code === 4009;
          reject(err);
        }
        if (wasIdentified) this.dispatchEvent(new CustomEvent('ConnectionClosed', { detail: { code: event.code } }));
      };
      socket.onerror = () => {}; // onclose follows with the code
    });
  }

  handleEvent(d) {
    let type = d.eventType;
    let detail = d.eventData || {};
    if (d.eventType === 'VendorEvent' && d.eventData && d.eventData.vendorName === CTD_VENDOR) {
      type = `ctd:${d.eventData.eventType}`;
      detail = d.eventData.eventData || {};
    }
    this.dispatchEvent(new CustomEvent(type, { detail }));
    if (this.onAny) this.onAny(type, detail);
  }

  on(type, fn) {
    this.addEventListener(type, (e) => fn(e.detail));
  }

  call(requestType, requestData = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.identified)
      return Promise.reject(new Error('not connected'));
    const requestId = String(this.nextId++);
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }

  // obs-websocket RequestBatch (op 8): resolves with one { requestType, requestStatus, responseData } per request,
  // in order. haltOnFailure stops at the first failure (the rest are left out of the answer).
  batch(requests, { haltOnFailure = false } = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.identified)
      return Promise.reject(new Error('not connected'));
    const requestId = `b${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.socket.send(JSON.stringify({
        op: 8,
        d: { requestId, haltOnFailure, executionType: 0, requests: requests.map((r) => ({ requestType: r.requestType, requestData: r.requestData || {} })) },
      }));
    });
  }

  // A CTD plugin request: its answer (responseData.responseData).
  async vendor(requestType, requestData = {}) {
    const r = await this.call('CallVendorRequest', { vendorName: CTD_VENDOR, requestType, requestData });
    return r.responseData || {};
  }

  close() {
    if (this.socket) this.socket.close(1000);
  }
}
