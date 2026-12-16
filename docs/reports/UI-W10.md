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
- `test/w10.mjs`: 83 checks, in CI. `run.mjs` still 64/64.

## Tests
- `node w10.mjs`: 83 passed, 0 failed. Covers the flows, ≥ 44 px targets (desktop and phone), WCAG AA contrast measured on the page, no sideways scroll at 390 px, unmount stops polling, and the pairing code never reaches the console.
- `node run.mjs`: 64 passed, 0 failed.

## Updates (same day)
- **Lucia (plugin as shipped, #76, spec 2dd73fa):** there is no `CancelRelayPairing` and no `RelayStatusChanged`. The panel now offers **Get a new code**, plus **Disconnect** while not yet paired or **Unpair** during a re-pair. During a re-pair the old token keeps working until the new code is approved, and the help text says so. `GetRelayStatus` is polled every 2 s while pairing and every 5 s otherwise.
- **Managed mode:** supervised is now detected from `config.json` (or `ctx.store`) or from `GetRelayStatus` `managed: true`. It shows "Linked to this server's Relay" with the profile name read-only and sends no changing requests. `fake-obs` refuses those requests with "managed by Relay Pro".
- **Outputs to Relay:** the plugin's Send status is stubbed as `GetRelaySendStatus`, asked once, with a fallback to obs-websocket's outputs.
- **W7:** no platform or stream-key settings to hide in supervised mode. Its `_w7.js` `fmt.kbps` (PR #66) uses the same bitrate formula as mine; I'll switch to it once #66 merges.

## Open points
1. **W0:** register the 4 panels in `js/panels/index.js`, remove the old relay/feeds/sync/vertical code from `app.js` and `index.html`, put `supervised` in the store, and confirm the `--ctd-*` tokens and the `ctx.ui` API. #68 merges after W0's shell, rebased on it.
2. **W6:** the properties form needs to accept `{kind: 'output', outputName: 'vertical_canvas_stream'}`.
3. **Plugin:** the real name and shape of the supervised Send status request (`docs/supervised.md` on lucia/supervised-mode).
