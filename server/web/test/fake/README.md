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

Other plugins' obs-websocket vendors (not the CTD plugin's) go under `vendors`, keyed by vendor name, with the same
`(requestData, api, next)` handlers: `vendors: { 'aitum-vertical-canvas': { get_enabled: () => ({ enabled: true, success: true }) } }`.
An unknown vendor answers 600 ("No vendor was found by that name."), like obs-websocket. Send their events with
`emit('VendorEvent', { vendorName, eventType, eventData })`. A handler may also answer with a Promise, for requests
that take time (the reply goes out when it settles).

A plugin can also announce CTD vendor requests and hooks in the plugin's `GetCapabilities` answer:
`capabilities: { requests: ['SetSceneIndex'], hooks: { sceneReorder: true } }` (a hook can be `() => bool`).

**Answer only for what you own; pass the rest on.** Plugins load in file-name order, and a later plugin's handler
replaces an earlier one. So every handler gets `next` as its third argument and must call `next(d)` for anything it
doesn't own: another target, kind or source. Example:
`GetKinds: (d, api, next) => (d.target === 'filter' ? myAnswer : next(d))`. A handler that answers for everything
breaks every lane loaded before it.

A handler throws `[code, comment]` to fail, like OBS. Shared state is `fake.state`; every call is in `fake.calls`.
