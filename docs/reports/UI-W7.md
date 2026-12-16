# UI-W7: Controls, Scene Transitions, Studio Mode, Stats, Logs, Outputs

Branch `ui/w7-controls` (off `ctd/f7-web`). Files: `js/panels/{controls,transitions,studio,stats,logs,outputs}.js`, `js/panels/_w7.js` (shared helpers), `css/w7.css`, `test/w7.mjs`, `test/fake-obs.mjs` (extended).

## Done
- **Controls**: start/stop stream (start asks; stop needs a 1.5 s hold or typing STOP; Escape/Cancel safe, Cancel has focus), record (stop asks), pause/resume, replay buffer start/stop/save, Studio toggle, Settings shortcut. Stream time, record time, bitrate (from bytes sent), dropped %, congestion in words. LIVE/REC/PAUSED/REPLAY chips are colour + shape + word.
- **Transitions**: list, duration (hidden for fixed ones like Cut), add/rename/remove, Quick Transitions, T-bar (`SetTBarPosition` with `release:false`, then `ReleaseTBar`; mouse, touch, keyboard).
- **Studio**: Preview | Transition | Program, click = Preview, double-click = Program (setting), swap-after-transition (setting), duplicate scene (CreateScene + CreateSceneItem + transform copy).
- **Stats**: CPU, memory, disk, FPS, render time, encoder skipped, render missed, network dropped, per-output bitrate; status as word + mark.
- **Outputs**: CTD outputs (name matches ctd/vertical/landscape) first, others folded.
- **Logs**: tail, follow, search with highlight, copy; redacted (URLs, keys, tokens, IPs); no upload button.
- 129 checks in `test/w7.mjs` (desktop + phone, touch T-bar, 44 px targets, old-server behaviour). Screenshots: run `node test/w7.mjs --shots DIR`.

## Needs other lanes
- **W5 (vendor requests)**: `GetCtdCapabilities` -> `{requests:[names]}`; `GetCurrentLog {tail}` / `{sinceOffset}` -> `{lines, offset, reset?}`; `CreateTransition {transitionName, transitionKind}`, `RemoveTransition {transitionName}`, `RenameTransition {transitionName, newTransitionName}`. Without them the log shows "needs a newer server" and add/rename/remove are hidden (no dead controls).
- **W6**: transition Properties button appears when `ctx.ui.propertiesForm.open({kind:'transition', name})` exists. Hidden until then.
- **W0**: the shell wasn't on `ctd/f7-web` yet. I assumed `ctx.ui.toast(text)`; Settings opens via `ctx.ui.openPanel('settings')` (else a `ctd:open-panel` DOM event). `css/w7.css` reads token names I guessed (`--text`, `--surface`, `--cyan`...) with Night Stage fallbacks; rename to the real tokens on rebase. Panels need registering in `panels/index.js` (one line each). `ctx.t` and `ctx.store` are unused (English strings; settings in localStorage).

## Limits
- Quick Transitions live in this browser (OBS config isn't reachable over obs-websocket).
- "Missed frames" = renderSkippedFrames, "skipped (encoder)" = outputSkippedFrames, per OBS's Stats window.
- `test/run.mjs` has a failure unrelated to W7 here (`ws` not installed for `server/web-server`).

## After the W0 shell (PR #66 merged with #71)
- Panels use the shell's ctx (`obs.on/onConnect/every`, `store`, `ui.confirm/toast/attempt/modal/toggle/button/statusPill`) and register in `js/panels/index.js`: `controls` and `transitions` (docks; they replace W0's smaller versions and keep its ids `#studio-mode`, `#pause-btn`, `#replay-btn`, `#transition-select`, `#transition-duration`), plus nav drawers `studio`, `stats`, `logs`, `outputs`.
- `ui.confirm` has a `hold` option (hold 1.5 s, or type the word). The top bar and the Controls dock both call `toggleStream` / `toggleRecord` in `js/panels/_w7.js`: one confirm path. Start names the service only; Stop needs the hold. `test/run.mjs`'s `answer()` now holds the button to stop a stream.
- `obs-state.js` stores `stream.congestion`.
- Studio Mode: the Preview | Transition | Program monitors stay W0's `program.js`. My drawer has Duplicate scene and the swap / double-click settings. Double-click is a delegated listener in Controls on `#scenes [data-scene]` (W1's `scenes.js` is untouched); swap-off is handled in Controls.
- CSS reads `css/tokens.css` names only (no hex, no font-family). The log view uses `--font-num` although a log isn't numbers-only; W8 may prefer otherwise.
- Tests: `test/w7.mjs` drives the real app (130 checks); `run.mjs` 122/0; `ux-audit.mjs --strict` 0 serious. The 22 px `#studio-mode` switch input comes from W0's `ui.toggle`.
