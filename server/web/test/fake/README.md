# Fake obs-websocket plugins

Every `*.mjs` file here is loaded by `../fake-obs.mjs`. Each lane keeps its mock requests in its own file
(`w2-filters.mjs`, `w4-settings.mjs`, …), so lanes never edit the same file.

```js
// test/fake/w2-filters.mjs
export default ({ state, emit }) => ({
  state: { filters: {} },                       // merged into the shared state (existing keys win)
  requests: {
    GetSourceFilterList: (d) => ({ filters: state.filters[d.sourceName] || [] }),
    CreateSourceFilter: (d) => {
      (state.filters[d.sourceName] ||= []).push({ filterName: d.filterName, filterKind: d.filterKind, filterEnabled: true });
      emit('SourceFilterCreated', { sourceName: d.sourceName, filterName: d.filterName });
    },
  },
  vendor: {},                                   // CTD vendor requests (vendorName "ctd")
  helpers: { reset: () => (state.filters = {}) }, // tests: fake.plugins['w2-filters'].reset()
});
```

A plugin can also announce CTD vendor requests and hooks in the plugin's `GetCapabilities` answer:
`capabilities: { requests: ['SetSceneIndex'], hooks: { sceneReorder: true } }` (a hook can be `() => bool`).

A handler throws `[code, comment]` to fail, like OBS. Shared state is `fake.state`; every call is in `fake.calls`.
