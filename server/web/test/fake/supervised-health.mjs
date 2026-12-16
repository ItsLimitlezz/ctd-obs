// The CTD plugin's GetSupervisedState as Relay Pro Max's supervised mode reports it (ctd-obs-plugin #84,
// docs/supervised.md section 6a), for CTD OBS Web's server tests (/healthz). Answers only after a test sets a
// state with fake.plugins['supervised-health'].set(...); until then it passes the request on (another lane's fake,
// or "no such vendor request", as an older plugin).

export default () => {
  let current = null;
  return {
    vendor: {
      GetSupervisedState: (d, _api, next) => (current ? current : next(d)),
    },
    helpers: {
      // set({ landscape: 'live', vertical: 'stopped' }) or set(null); extra fields (renderer, rendererName) go
      // into the answer as they are
      set(states, extra = {}) {
        current = states
          ? {
              ...extra,
              supervised: true,
              outputs: Object.fromEntries(
                Object.entries(states).map(([k, state]) => [k, { set: state !== 'unset', state, paused_by_user: state === 'stopped', sending: state === 'live', reason: '' }]),
              ),
            }
          : null;
      },
    },
  };
};
