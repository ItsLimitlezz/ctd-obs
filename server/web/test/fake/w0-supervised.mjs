// W0: the CTD plugin's GetSupervisedState (Relay Pro Max). Answers only once a test sets state.supervisedOutputs
// ({ landscape, vertical }, each { state, reason, paused_by_user, set }); until then an older plugin's refusal.
export default ({ state }) => ({
  vendor: {
    GetSupervisedState: (d, api, next) => (state.supervisedOutputs ? { outputs: state.supervisedOutputs } : next(d)),
  },
  capabilities: { requests: ['GetSupervisedState'] },
});
