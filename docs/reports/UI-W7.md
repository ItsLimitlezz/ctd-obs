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
