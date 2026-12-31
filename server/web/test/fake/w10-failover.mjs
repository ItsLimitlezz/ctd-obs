// Lane W10: the CTD plugin's failover (GetFailover, SetFailover), as src/obs/ws-failover.c answers. The state is
// fake.state.failover; null is a plugin from before the requests. Nothing here decides a switch: a test sets `last`.
const camera = (source, more = {}) => ({ source, kind: 'live', health: 'live', reason: '', watch: true, signalLost: true, bars: true, frozen: false,
  picture: false, pictures: [], target: '', verticalTarget: '', ...more });
const names = (list) => list.map((name) => ({ name }));

const BLUE = Buffer.from(Array.from({ length: 64 * 36 }, () => [16, 32, 160]).flat()).toString('base64');
let saved = 0;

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
    failoverPictures: {}, // by id: 64 x 36 RGB, base64
  },
  vendor: {
    GetFailover: (d, _api, next) => (st.failover ? { ok: true, ...structuredClone(st.failover) } : next(d)),
    GetFailoverPicture: ({ id }) => (st.failoverPictures[id] ? { ok: true, width: 64, height: 36, rgb: st.failoverPictures[id] } : { ok: false, error: 'no such picture' }),
    SetFailover: (d, _api, next) => {
      if (!st.failover) return next(d);
      st.failoverSets.push(d);
      const f = st.failover;
      const { vertical, cameras = [], ...own } = d;
      for (const c of cameras) {
        const cam = f.cameras.find((x) => x.source === c.source);
        if (c.picture === 'save' && cam.health !== 'live') return { ok: false, error: 'this camera has no picture right now' };
        if (c.addPicture !== undefined && Buffer.from(c.addPicture, 'base64').length !== 64 * 36 * 3) return { ok: false, error: 'addPicture is 64 x 36 RGB pixels, base64' };
      }
      Object.assign(f, own);
      if (vertical) Object.assign(f.vertical, vertical);
      for (const { source, picture, addPicture, removePicture, ...rest } of cameras) {
        const cam = Object.assign(f.cameras.find((x) => x.source === source), rest);
        const add = (rgb, plain) => {
          const id = (0x1000 + ++saved).toString(16).padStart(8, '0');
          st.failoverPictures[id] = rgb;
          cam.pictures.push({ id, plain });
        };
        if (picture === 'save') add(BLUE, true); // what every camera here shows: plain blue
        if (picture === 'clear') cam.pictures = [];
        if (addPicture) add(addPicture, false);
        if (removePicture) cam.pictures = cam.pictures.filter((p) => p.id !== removePicture);
        cam.picture = cam.pictures.length > 0;
      }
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
