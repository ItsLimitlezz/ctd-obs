# UI-W10: CTD panels (2026-12-16)

Lane W10 (Mid dev, Lucia's team). Status: **merged**. ItsLimitlezz/ctd-obs#68 (the panels, ported onto W0's shell), #77 (W8 review fixes), #84 (own-files layout, Outputs to Relay panel, shared primary buttons) and #100 (GetSupervisedState checks, one look for "Sending") are all merged, each with W8 OK and green CI. `ctd/f7-web` has since been folded into `ctd/main`.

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

## Port onto W0's shell (#71)
- #68 is now stacked on `ui/w0-shell` (base `ui/w0-shell`; it moves to `ctd/f7-web` when #71 merges). It replaces W0's moved-over `relay.js`, `feeds.js` and `vertical.js` with the W10 versions, built from `ctx.ui` and `ctx.obs` with every string through `t()` and tokens only. The old IDs are kept.
- Outputs to Relay is now a card inside the CTD Relay drawer in managed mode. The shell has no conditional panels, and a separate nav entry outside Relay Pro Max would be a dead control.
- The vertical's Encoder settings button only appears once `ui.openProperties` exists (W6).
- Tests: `w10.mjs` 91/91 in the real shell (desktop and phone), `run.mjs` 114/114.
- Contrast findings sent to W0: `.btn-primary` white on #0b8fb0 is 3.77:1, `.pill-error` is 4.36:1. `w10.mjs` warns on exactly these until W0 fixes them; any other miss fails.

## After #71 merged
- #68 is based on `ctd/f7-web` again and merges #71's final version; it's mergeable. `ctd.css` uses the shared Relay token names.
- Plugin #80: there is no send-status request, so the `GetRelaySendStatus` stub is gone. Outputs to Relay reads obs-websocket's output status and never calls `SendStreamToRelay`.
- W0 fixed the `.pill-error` contrast. `.btn-primary` (white on `--brand-from` #0b8fb0, 3.77:1) is still below AA and is still a warning in `w10.mjs`.
- Tests: `w10.mjs` 91/91, `run.mjs` 122/122.

## #84 (merged)
- **Outputs to Relay** is its own nav panel, shown only on Relay Pro Max (`panel.when: store.supervised`). The CTD Relay drawer links to it. Where only the plugin says managed, the card stays in the drawer.
- **Main buttons** use the shared `.btn-primary` again, on W0's AA gradient. `w10.mjs` checks contrast with no exceptions.
- **W10's own files only:**
  - styles in `css/lanes/w10.css`;
  - fake requests in `test/fake/w10-ctd.mjs`, with core `fake-obs.mjs` back to its pre-W10 content plus `auth: false`;
  - panels registered in `js/panels/lanes/w10.js`;
  - `run.mjs` untouched.
- Tests at merge: `w10.mjs` 99/99, `run.mjs` 342/342, web-server 16/16. W0 and W8 approved.

## #100 (merged into ctd/main)
- W0's #99 shows the plugin's `GetSupervisedState` in Outputs to Relay. I reviewed it.
- #100 adds the W10 checks: Sending, stopped by a person, error with its reason, not set up, and the fallback with no answer.
- #100 also makes the fallback say "Sending" with the magenta live pill, so the same state looks the same either way.
- Tests at merge: `w10.mjs` 105/105, `run.mjs` 1118/1118, web-server 18/18. W8 approved. The first image build failed on an Ubuntu mirror mid-sync and passed on one re-run.

## Open points
1. **W6:** the shared properties form must accept kind `output` (`vertical_canvas_stream`) before the vertical Encoder settings button appears.
