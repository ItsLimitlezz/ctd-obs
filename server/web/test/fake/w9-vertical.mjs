// Lane W9: Aitum Vertical's on/off switch (vendor "aitum-vertical-canvas") and the renderer the CTD plugin reports in
// GetSupervisedState (Relay Pro Max). Tests drive it through fake.plugins['w9-vertical']:
//   setCanvas({ switchable, enabled })  switchable false = an older canvas without get_enabled
//   setRenderer('software' | 'gpu' | null), slowOff(ms), refuseNext(error), flip(enabled)
// API as in ctd-vertical-canvas PR #24: get_enabled → {enabled, success}; set_enabled {enabled} → {success, error};
// event enabled_changed {enabled, width, height}; as in ctd-vertical-canvas PR #30: status also gives width and height,
// set_size {width, height} → {success, error} (64–8192, refused while the canvas streams)
export default ({ state, emit }) => {
  const changed = () => emit('VendorEvent', {
    vendorName: 'aitum-vertical-canvas', eventType: 'enabled_changed', eventData: { enabled: state.verticalEnabled, width: state.verticalWidth, height: state.verticalHeight },
  });
  const need = () => {
    if (!state.verticalSwitchable) throw [100, 'No such vendor request'];
  };
  return {
    state: { verticalSwitchable: true, verticalEnabled: true, verticalRefuse: '', verticalOffDelayMs: 0, verticalCanvasStreaming: false, renderer: null,
      verticalWidth: 1080, verticalHeight: 1920 },
    vendors: {
      'aitum-vertical-canvas': {
        get_enabled: () => {
          need();
          return { enabled: state.verticalEnabled, success: true };
        },
        set_enabled: (d) => {
          need();
          if (typeof d.enabled !== 'boolean') return { success: false, error: 'enabled must be true or false' };
          if (state.verticalRefuse) {
            const error = state.verticalRefuse;
            state.verticalRefuse = '';
            return { success: false, error };
          }
          const done = () => {
            state.verticalEnabled = d.enabled;
            changed();
            return { success: true, error: '' };
          };
          // switching off stops the outputs first (up to 10 s on the real canvas)
          if (!d.enabled && state.verticalOffDelayMs) {
            return new Promise((ok) => setTimeout(() => ok(done()), state.verticalOffDelayMs));
          }
          return done();
        },
        status: () => ({ success: true, enabled: state.verticalEnabled, streaming: !!state.verticalCanvasStreaming,
          width: state.verticalWidth, height: state.verticalHeight }),
        set_size: (d) => {
          const ok = (n) => Number.isInteger(n) && n >= 64 && n <= 8192;
          if (!ok(d.width) || !ok(d.height)) return { success: false, error: 'the size must be between 64 and 8192' };
          if (state.verticalCanvasStreaming) return { success: false, error: "busy: stop the vertical canvas's outputs first" };
          state.verticalWidth = d.width;
          state.verticalHeight = d.height;
          return { success: true, error: '' };
        },
      },
    },
    vendor: {
      // add `renderer` to the plugin's answer when a test sets one (the other fakes answer the outputs)
      GetSupervisedState: (d, _api, next) => {
        if (!state.renderer) return next(d);
        let base = {};
        try {
          base = next(d) || {};
        } catch {
          // no outputs state from the other fakes: the renderer alone
        }
        return { ...base, renderer: state.renderer };
      },
    },
    helpers: {
      setCanvas({ switchable = true, enabled = true } = {}) {
        state.verticalSwitchable = switchable;
        state.verticalEnabled = enabled;
      },
      setRenderer(r) {
        state.renderer = r;
      },
      // set_enabled(false) answers after ms (the real canvas stops its outputs first)
      slowOff(ms) {
        state.verticalOffDelayMs = ms;
      },
      // the next set_enabled answers { success: false, error }
      refuseNext(error) {
        state.verticalRefuse = error;
      },
      flip(enabled) {
        state.verticalEnabled = enabled;
        changed();
      },
    },
  };
};
