// Lane W10: the CTD plugin's failover (GetFailover, SetFailover), as src/obs/ws-failover.c answers. The state is
// fake.state.failover; null is a plugin from before the requests. Nothing here decides a switch: a test sets `last`.
const camera = (source, more = {}) => ({ source, kind: 'live', health: 'live', reason: '', watch: true, signalLost: true, bars: true, frozen: false,
  picture: false, target: '', verticalTarget: '', ...more });
const names = (list) => list.map((name) => ({ name }));

export default ({ state: st, emit }) => ({
  state: {
    failover: {
      enabled: false, scenes: [], vertical: { enabled: false, scenes: [], state: 'off' }, delayMs: 2000, frozenMs: 10000, returnWhenBack: false, returnAfterMs: 5000,
      cameras: [camera('CTD cam A'), camera('CTD cam B', { health: 'ready' })],
      allScenes: [{ name: 'BRB', cameras: [] }, { name: 'Cam A', cameras: names(['CTD cam A']) }, { name: 'Cam B', cameras: names(['CTD cam B']) }],
      allVerticalScenes: [{ name: 'Tall A', cameras: names(['CTD cam A']) }, { name: 'Tall BRB', cameras: [] }],
      program: 'Cam A', verticalProgram: '', last: '', lastAtMs: 0,
    },
    failoverSets: [],
  },
  vendor: {
    GetFailover: (d, _api, next) => (st.failover ? { ok: true, ...structuredClone(st.failover) } : next(d)),
    SetFailover: (d, _api, next) => {
      if (!st.failover) return next(d);
      st.failoverSets.push(d);
      const f = st.failover;
      const { vertical, cameras = [], ...own } = d;
      for (const c of cameras) {
        const cam = f.cameras.find((x) => x.source === c.source);
        if (c.picture === 'save' && cam.health !== 'live') return { ok: false, error: 'this camera has no picture right now' };
      }
      Object.assign(f, own);
      if (vertical) Object.assign(f.vertical, vertical);
      for (const { source, picture, ...rest } of cameras) Object.assign(f.cameras.find((x) => x.source === source), rest, picture ? { picture: picture === 'save' } : {});
      return { ok: true, ...structuredClone(f) };
    },
  },
  helpers: {
    failed(source, to, title) {
      Object.assign(st.failover.cameras.find((c) => c.source === source), { health: 'down', reason: 'signal-lost' });
      Object.assign(st.failover, { last: title, lastAtMs: Date.now() });
      emit('VendorEvent', { vendorName: 'ctd', eventType: 'FailoverTriggered', eventData: { canvas: 'landscape', to, source, title } });
    },
  },
});
