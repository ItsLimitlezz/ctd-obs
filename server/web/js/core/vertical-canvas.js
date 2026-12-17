// The vertical canvas's on/off switch (Relay Pro Max, the CTO's no-GPU decision). Aitum Vertical (ctd-vertical-canvas)
// answers obs-websocket vendor requests under the vendor name "aitum-vertical-canvas":
//   get_enabled {width?, height?}           → { enabled, success }
//   set_enabled {enabled, width?, height?}  → { success, error }   (no size: the Relay canvas; switching off stops the
//                                                                  outputs first, so it can take up to ~10 s)
//   vendor event enabled_changed { enabled, width, height }
// (ctd-vertical-canvas PR #24, branch ctd/vertical-switch)
// An older canvas has no get_enabled: then there is no switch (enabled reads as null).
// The CTD plugin's GetSupervisedState says how this server renders: renderer "software" | "gpu" (none on a desktop).

export const VERTICAL_VENDOR = 'aitum-vertical-canvas';

// asked before switching the vertical on without a graphics card (the CTO's words after the Runner's camera tests)
export const SOFTWARE_WARNING =
  'Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server.';

async function vendorCall(obs, requestType, requestData = {}) {
  const r = await obs.call('CallVendorRequest', { vendorName: VERTICAL_VENDOR, requestType, requestData });
  return (r && r.responseData) || {};
}

// true / false, or null when the canvas can't say (an older canvas, or no vertical canvas at all)
export async function getVerticalEnabled(obs) {
  try {
    const r = await vendorCall(obs, 'get_enabled');
    return r.success !== false && typeof r.enabled === 'boolean' ? r.enabled : null;
  } catch {
    return null;
  }
}

// { success, error }
export async function setVerticalEnabled(obs, enabled) {
  try {
    const r = await vendorCall(obs, 'set_enabled', { enabled: !!enabled });
    return { success: r.success !== false, error: typeof r.error === 'string' ? r.error : '' };
  } catch (err) {
    return { success: false, error: err.message || String(err) };
  }
}

// fn(enabled) on the canvas's enabled_changed event; returns an unsubscribe function. obs.on() comes from W0's ctx.obs
// (the event data) or a raw ObsWs (a CustomEvent).
export function onVerticalEnabled(obs, fn) {
  const handle = (d) => {
    const e = d && d.detail !== undefined && d.vendorName === undefined ? d.detail : d;
    if (!e || e.vendorName !== VERTICAL_VENDOR || e.eventType !== 'enabled_changed') return;
    const enabled = e.eventData && e.eventData.enabled;
    if (typeof enabled === 'boolean') fn(enabled);
  };
  const off = obs.on('VendorEvent', handle);
  return typeof off === 'function' ? off : () => {};
}

// asked before switching the vertical off while it is on air (Lucia), with any renderer
export const ON_AIR_WARNING =
  'The vertical is on air. Switching it off stops it now; inside Relay Pro, Relay makes the vertical from the landscape again within a few seconds.';

// is the vertical output on air? Any of: the CTD plugin's GetSupervisedState (outputs.vertical.state live or
// reconnecting), the canvas's own status (streaming), or the vertical entry of GetProgramScenes (streaming, desktop too)
export async function isVerticalOnAir(obs) {
  const checks = [
    obs.vendor('GetSupervisedState').then((r) => {
      const v = r && r.outputs && r.outputs.vertical;
      return !!v && (v.state === 'live' || v.state === 'reconnecting');
    }),
    vendorCall(obs, 'status').then((r) => r.streaming === true),
    obs.vendor('GetProgramScenes').then((r) => ((r && r.scenes) || []).some((c) => c.canvas === 'vertical' && c.streaming === true)),
  ].map((p) => p.catch(() => false));
  return (await Promise.all(checks)).some(Boolean);
}

// "software" | "gpu", or null (a desktop CTD OBS, an older plugin, or no plugin)
export async function fetchRenderer(obs) {
  try {
    const r = await obs.vendor('GetSupervisedState');
    return r && (r.renderer === 'software' || r.renderer === 'gpu') ? r.renderer : null;
  } catch {
    return null;
  }
}
