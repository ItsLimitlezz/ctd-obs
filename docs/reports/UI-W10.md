# UI-W10: CTD panels (2026-12-16)

Lane W10 (Mid dev, Lucia's team). Status: **first PR open and green**: ItsLimitlezz/ctd-obs#68
(`ui/w10-ctd-extras` into `ctd/f7-web`).

## Delivered
- `js/panels/relay.js`
  - Paired state, triple-coded.
  - Pair flow: address → code + approve link → new code / cancel. Once paired: re-pair and unpair.
  - Profile picker.
  - Supervised mode: "Linked to this server's Relay" + profile picker only.
- `js/panels/feeds.js`
  - Feeds with state and Reconnect.
  - Sync groups with Sync all, F6 timecode state (pending, reasons, at-limit) and nudges.
- `js/panels/vertical.js`
  - 9:16 picture by UUID and the vertical output on or off air.
  - Encoder settings opens W6's properties form.
  - One help line: the vertical follows the landscape scene. No switching controls.
- `js/panels/outputs-relay.js`: supervised only. Landscape and vertical going to this server's Relay, with state, bitrate and dropped frames.
- `css/panels/ctd.css`: tokens only (with brand fallbacks until W0's `tokens.css` lands).
- `fake-obs.mjs` extended with fake values only.
- `test/w10.mjs`: 71 checks, in CI. `run.mjs` still 64/64.

## Tests
- `node w10.mjs`: 71 passed, 0 failed. Covers the flows, ≥ 44 px targets (desktop and phone), WCAG AA contrast measured on the page, no sideways scroll at 390 px, unmount stops polling, and the pairing code never reaches the console.
- `node run.mjs`: 64 passed, 0 failed.

## Open points
1. **Plugin gap (Lucia)**: PR #76 has `DisconnectRelay`, but not `CancelRelayPairing` and not the `RelayStatusChanged` event. Until they land, the panel:
   - falls back to `DisconnectRelay` to cancel a pairing that isn't paired yet;
   - polls every 2 s while pairing and every 5 s otherwise, instead of reacting to the event.
2. **W0**: register the 4 panels in `js/panels/index.js` and remove `loadRelay`/`loadFeeds`/`loadSync`/`loadVertical` and their sections from `app.js`/`index.html`. Confirm the token names (`--ctd-*`) and the `ctx.ui.toast`/`confirm`/`openProperties` API.
3. **W6**: the properties form needs to accept `{kind: 'output', outputName: 'vertical_canvas_stream'}`, through `ctx.ui.openProperties` or the `ctd-ui:open-properties` event.
4. **W7**: the generic Outputs/Stats should not repeat platform and stream-key settings in supervised mode. My Outputs to Relay card covers that view.
5. **Supervised flag**: read from `config.json` (`{supervised, basePath}`, Lucia's web-server), or from `ctx.store.supervised` if the shell sets it. Nothing missing.
