// Lane W7: the CTD NDI module's vendor requests (vendor "ctd-ndi"). Every answer has ok; failures also error.
// A server without the module answers 600 ("No vendor was found by that name."), like obs-websocket: need() throws
// it when state.ndiAvailable is false, so a test can switch NDI off at run time.
// API: GetNdiStatus {} -> status; SetNdiMode {mode, program?, vertical?} -> status (records the last request in
// state.ndiLast); SetupNdi {} -> status + message; SetNdiPaused {paused} -> status; GetNdiFilters {} -> filters.
export default ({ state }) => {
  const status = () => ({
    ok: true,
    mode: state.ndiLaunchDisabled ? 'off' : state.ndiConfigured,
    configured: state.ndiConfigured,
    paused: state.ndiPaused,
    launchDisabled: state.ndiLaunchDisabled,
    loaded: state.ndiLoaded,
    version: state.ndiLoaded ? state.ndiVersion : '',
    installed: state.ndiVersion,
    message: '',
    senders: state.ndiConfigured === 'send' && !state.ndiPaused ? (state.ndiProgram ? 1 : 0) + (state.ndiVertical ? 1 : 0) + state.ndiFilters.length : 0,
    maxSenders: 8,
    dropped: 0,
    program: state.ndiConfigured === 'send' && !state.ndiPaused && state.ndiProgram,
    vertical: state.ndiConfigured === 'send' && !state.ndiPaused && state.ndiVertical,
    sendProgram: state.ndiProgram,
    sendVertical: state.ndiVertical,
    systemPieces: [],
  });
  const need = () => {
    if (!state.ndiAvailable) throw [600, 'No vendor was found by that name.'];
  };
  return {
    state: {
      ndiAvailable: true,
      ndiBusy: false, // the UI thread doesn't answer in time: {ok: false, error}
      ndiConfigured: 'off',
      ndiPaused: false,
      ndiLoaded: true,
      ndiVersion: '6.4.0.2',
      ndiProgram: true,
      ndiVertical: false,
      ndiLaunchDisabled: false,
      ndiFilters: [{ sourceName: 'Camera', filterName: 'NDI® Output', enabled: true, state: 'Sending' }],
      ndiLast: null,
    },
    vendors: {
      'ctd-ndi': {
        GetNdiStatus: () => {
          need();
          if (state.ndiBusy) return { ok: false, error: "CTD OBS is busy and hasn't answered yet; a change may still be made" };
          return status();
        },
        SetNdiMode: (d) => {
          need();
          state.ndiLast = d;
          if (d.mode !== 'off' && d.mode !== 'send') return { ok: false, error: 'mode must be off or send', ...status() };
          state.ndiConfigured = d.mode;
          if (typeof d.program === 'boolean') state.ndiProgram = d.program;
          if (typeof d.vertical === 'boolean') state.ndiVertical = d.vertical;
          return status();
        },
        SetupNdi: () => {
          need();
          state.ndiLoaded = true;
          return { ...status(), ok: true, message: 'NDI 6.4.0.2 set up from the NDI Runtime.' };
        },
        SetNdiPaused: (d) => {
          need();
          state.ndiPaused = d.paused === true;
          return status();
        },
        GetNdiFilters: () => {
          need();
          return { ok: true, filters: state.ndiFilters };
        },
      },
    },
  };
};
