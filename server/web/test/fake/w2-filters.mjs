// Lane W2: filters for the fake obs-websocket. obs-websocket 5's filter requests and events, plus the CTD plugin's
// GetKinds / GetSourceCaps (W5) so the page can sort kinds into OBS's two lists. fake.plugins['w2-filters'].plugin(false)
// answers those two as an older plugin would (no such request), to test the page's fallback.

// a 2×2 grey JPEG (the base fake's picture)
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

// what this server can make: nv_greenscreen_filter is listed but fails (no GPU), as on a real server
const KINDS = {
  gain_filter: { displayName: 'Gain', audio: true, defaults: { db: 0 } },
  compressor_filter: { displayName: 'Compressor', audio: true,
    defaults: { ratio: 10, threshold: -18, attack_time: 6, release_time: 60, output_gain: 0, sidechain_source: 'none' } },
  noise_suppress_filter_v2: { displayName: 'Noise Suppression', audio: true, defaults: { method: 'rnnoise', suppress_level: -30 } },
  async_delay_filter: { displayName: 'Video Delay (Async)', video: true, async: true, defaults: { delay_ms: 0 } },
  color_filter_v2: { displayName: 'Color Correction', video: true,
    defaults: { gamma: 0, contrast: 0, brightness: 0, saturation: 0, hue_shift: 0, opacity: 1, color_multiply: 0xffffffff, color_add: 0xff000000 } },
  crop_filter: { displayName: 'Crop/Pad', video: true, defaults: { relative: true, left: 0, top: 0, right: 0, bottom: 0, cx: 0, cy: 0 } },
  chroma_key_filter_v2: { displayName: 'Chroma Key', video: true,
    defaults: { key_color_type: 'green', key_color: 0xff00ff00, similarity: 400, smoothness: 80, spill: 100, opacity: 1, contrast: 0, brightness: 0, gamma: 0 } },
  sharpness_filter_v2: { displayName: 'Sharpen', video: true, defaults: { sharpness: 0.08 } },
  color_filter: { displayName: 'Color Correction', video: true, deprecated: true, defaults: {} },
  nv_greenscreen_filter: { displayName: 'NVIDIA Background Removal', video: true, defaults: { mode: 1 } },
};

// what each source is (OBS's output flags)
const CAPS = {
  Mic: { kind: 'pulse_input_capture', audio: true, video: false, async: false },
  'CTD cam A': { kind: 'ctd_live_source', audio: true, video: true, async: true },
  'Lower third': { kind: 'image_source', audio: false, video: true, async: false },
};

export default ({ state, emit }) => {
  let plugin = true;
  const input = (name) => (state.inputs || []).find((i) => i.inputName === name);
  const exists = (name) => !!input(name) || (state.scenes || []).includes(name);
  const list = (name) => {
    if (!exists(name)) throw [600, `No source was found by the name of \`${name}\`.`];
    if (!state.filters[name]) state.filters[name] = [];
    return state.filters[name];
  };
  const find = (d) => {
    const l = list(d.sourceName);
    const f = l.find((x) => x.filterName === d.filterName);
    if (!f) throw [600, `No filter was found in the source \`${d.sourceName}\` with the name \`${d.filterName}\`.`];
    return { l, f };
  };
  const out = (f, l) => ({ ...f, filterIndex: l.indexOf(f), filterSettings: { ...f.filterSettings } });
  const noRequest = () => {
    throw [100, 'No such vendor request'];
  };

  return {
    state: {
      // filters per source, in OBS's order (filterIndex)
      filters: {
        'CTD cam A': [
          { filterName: 'Color Correction', filterKind: 'color_filter_v2', filterEnabled: true, filterSettings: { saturation: 0.2 } },
          { filterName: 'Video Delay', filterKind: 'async_delay_filter', filterEnabled: true, filterSettings: { delay_ms: 120 } },
          { filterName: 'Crop', filterKind: 'crop_filter', filterEnabled: false, filterSettings: { left: 10 } },
        ],
        Mic: [{ filterName: 'Noise Suppression', filterKind: 'noise_suppress_filter_v2', filterEnabled: true, filterSettings: { method: 'rnnoise' } }],
        'Camera 2': [{ filterName: 'Old plug-in', filterKind: 'win_only_filter', filterEnabled: true, filterSettings: { a: 1 } }],
      },
    },
    requests: {
      // an audio-only source has no picture
      GetSourceScreenshot: (d) => {
        const i = d.sourceName && input(d.sourceName);
        if (i && i.inputKind === 'pulse_input_capture') throw [702, 'Failed to render screenshot'];
        return { imageData: JPEG };
      },
      GetSourceFilterKindList: () => ({ sourceFilterKinds: Object.keys(KINDS) }),
      GetSourceFilterList: (d) => {
        const l = list(d.sourceName);
        return { filters: l.map((f) => out(f, l)) };
      },
      GetSourceFilterDefaultSettings: (d) => {
        if (!KINDS[d.filterKind]) throw [607, 'Your specified filter kind is not supported by OBS.'];
        return { defaultFilterSettings: { ...KINDS[d.filterKind].defaults } };
      },
      GetSourceFilter: (d) => {
        const { l, f } = find(d);
        const { filterName, ...rest } = out(f, l);
        return rest;
      },
      CreateSourceFilter: (d) => {
        const l = list(d.sourceName);
        if (!d.filterName) throw [300, 'Your request is missing the `filterName` field.'];
        if (l.some((x) => x.filterName === d.filterName)) throw [601, 'A filter already exists by that name.'];
        if (!KINDS[d.filterKind]) throw [607, 'Your specified filter kind is not supported by OBS.'];
        if (d.filterKind === 'nv_greenscreen_filter') throw [700, 'Creation of the filter failed.'];
        const f = { filterName: d.filterName, filterKind: d.filterKind, filterEnabled: true, filterSettings: { ...(d.filterSettings || {}) } };
        l.push(f);
        emit('SourceFilterCreated', { sourceName: d.sourceName, filterName: f.filterName, filterKind: f.filterKind, filterIndex: l.length - 1,
          filterSettings: f.filterSettings, defaultFilterSettings: { ...KINDS[d.filterKind].defaults } });
      },
      RemoveSourceFilter: (d) => {
        const { l, f } = find(d);
        l.splice(l.indexOf(f), 1);
        emit('SourceFilterRemoved', { sourceName: d.sourceName, filterName: d.filterName });
      },
      SetSourceFilterName: (d) => {
        const { l, f } = find(d);
        if (l.some((x) => x.filterName === d.newFilterName)) throw [601, 'A filter already exists by that new name.'];
        f.filterName = d.newFilterName;
        emit('SourceFilterNameChanged', { sourceName: d.sourceName, oldFilterName: d.filterName, filterName: d.newFilterName });
      },
      SetSourceFilterIndex: (d) => {
        const { l, f } = find(d);
        if (!(d.filterIndex >= 0)) throw [402, 'The field value of `filterIndex` is below the minimum of `0`'];
        l.splice(l.indexOf(f), 1);
        l.splice(Math.min(d.filterIndex, l.length), 0, f);
        emit('SourceFilterListReindexed', { sourceName: d.sourceName, filters: l.map((x) => out(x, l)) });
      },
      SetSourceFilterSettings: (d) => {
        const { f } = find(d);
        f.filterSettings = d.overlay === false ? { ...d.filterSettings } : { ...f.filterSettings, ...d.filterSettings };
        emit('SourceFilterSettingsChanged', { sourceName: d.sourceName, filterName: d.filterName, filterSettings: { ...f.filterSettings } });
      },
      SetSourceFilterEnabled: (d) => {
        const { f } = find(d);
        f.filterEnabled = !!d.filterEnabled;
        emit('SourceFilterEnableStateChanged', { sourceName: d.sourceName, filterName: d.filterName, filterEnabled: f.filterEnabled });
      },
    },
    vendor: {
      GetKinds: (d) => {
        if (!plugin) noRequest();
        if (d.target !== 'filter') return { ok: false, error: 'only filters in this fake' };
        return { ok: true, kinds: Object.entries(KINDS).filter(([, k]) => d.includeDeprecated || !k.deprecated)
          .map(([kind, k]) => ({ kind, displayName: k.displayName, deprecated: !!k.deprecated, video: !!k.video, audio: !!k.audio, async: !!k.async })) };
      },
      GetSourceCaps: (d) => {
        if (!plugin) noRequest();
        if ((state.scenes || []).includes(d.sourceName)) {
          return { ok: true, kind: 'scene', type: 'scene', displayName: 'Scene', video: true, audio: false, async: false, composite: true };
        }
        const c = CAPS[d.sourceName];
        return c ? { ok: true, type: 'input', displayName: c.kind, ...c } : { ok: false, error: 'no such source' };
      },
    },
    helpers: {
      plugin: (on) => {
        plugin = !!on;
      },
    },
  };
};
