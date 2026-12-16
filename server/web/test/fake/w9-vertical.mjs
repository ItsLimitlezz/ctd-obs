// Lane W9: Aitum Vertical's on/off switch (vendor "aitum-vertical-canvas") and the renderer the CTD plugin reports in
// GetSupervisedState (Relay Pro Max). Tests drive it through fake.plugins['w9-vertical']:
//   setCanvas({ switchable, enabled })  switchable false = an older canvas without get_enabled
//   setRenderer('software' | 'gpu' | null)
export default ({ state, emit }) => {
  const changed = () => emit('VendorEvent', {
    vendorName: 'aitum-vertical-canvas', eventType: 'enabled_changed', eventData: { enabled: state.verticalEnabled },
  });
  const need = () => {
    if (!state.verticalSwitchable) throw [100, 'No such vendor request'];
  };
  return {
    state: { verticalSwitchable: true, verticalEnabled: true, verticalRefuse: '', renderer: null },
    vendors: {
      'aitum-vertical-canvas': {
        get_enabled: () => {
          need();
          return { enabled: state.verticalEnabled };
        },
        set_enabled: (d) => {
          need();
          if (typeof d.enabled !== 'boolean') return { success: false, error: 'enabled must be true or false' };
          if (state.verticalRefuse) {
            const error = state.verticalRefuse;
            state.verticalRefuse = '';
            return { success: false, error };
          }
          state.verticalEnabled = d.enabled;
          changed();
          return { success: true, error: '' };
        },
        status: () => ({ enabled: state.verticalEnabled }),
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
