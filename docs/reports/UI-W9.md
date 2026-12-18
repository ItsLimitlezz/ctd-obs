# UI lane W9: transforms and on-preview editing (2026-12-16)

**Status:** first PR open, tests green. PR #73 merges `ui/w9-transform` into `ctd/f7-web`. Lucia merges.

## Shipped
- `server/web/js/ui/geometry.js`: OBS scene-item geometry as pure functions:
  - hit testing;
  - handle scale (aspect kept, shift free);
  - alt-crop;
  - snapping;
  - Reset / Fit / Stretch / Centre / Flip / Rotate.

  25 unit tests.
- `server/web/js/panels/transform.js`: the Edit transform dialog. It covers every OBS field and applies changes live. It also has quick actions, Copy/Paste and Revert. Exports `openTransform(ctx, scene, id)` and `transformMenuItems(...)`, plus `panel`.
- `server/web/js/ui/preview-editor.js`: the OBS red box on the picture.
  - Select, shift-select, move, 8 handles, alt-crop, arrow nudge.
  - Touch drag and pinch.
  - Snapping can be turned off.
  - Lock is respected.
  - Selection is shared through `ctx.store.selectedSceneItem`.
  - Writes are throttled to 15/s, drawn optimistically, then read back and reconciled.
  - `editMonitors(ctx, el)` mounts it in W0's Program panel.
- **Show safety:** a scene on Program is read-only in both the editor and the dialog. Editing it needs "Edit live" and a confirmation, and that switch resets whenever Program changes.
- `fake-obs.mjs`: transforms, `SetSceneItemTransform` with the event, `GetVideoSettings`, `GetCurrentProgramScene`.
- Tests: `node test/run.mjs` gives 126 passed, 0 failed (62 W9 checks plus the 25 unit tests).
- Screenshots for W8's gallery: `out-transform-{editor,dialog,phone,dialog-phone}.png`, in CI's screenshots artifact.

## Needed from other lanes (not blocking the PR)
- **W0:** subscribe to `1 << 19` (SceneItemTransformChanged) in `core/obsws.js`. Until then the editor reads back after each drag, but it won't see live changes made elsewhere.
- **W0:** call `editMonitors(ctx, el)` from `panels/program.js`.
- **W1:** add the Sources menu entries with `transformMenuItems`, and set `selectedSceneItem` when a row is selected.

## Notes
- A force-push after rebasing was refused, so `origin/ctd/f7-web` was merged into the branch instead. The tree is the same as the rebase, and it was tested.
- The dialog is a native `<dialog>` styled with W0 tokens. It can move to `ui.modal` once W0 is merged, if Lucia or W8 want it to match exactly.

## Update: rebased on W0's shell
- Merged `ui/w0-shell` (PR #71) into the branch, as W0 asked all lanes to do.
- Styling:
  - `css/transform.css` uses W0's token names only (no hex colours, no font names).
  - Edit transform opens in `ui.modal`.
  - Snap, Edit live and Crop to bounding box use W0's switches.
  - The box and handles take their colours from `--danger` and `--accent`.
- Done myself, so these are no longer asks for W0: `panels/program.js` now mounts `editMonitors()`, and `core/obsws.js` subscribes to SceneItemTransformChanged.
- Results:
  - `run.mjs`: 184 passed, 0 failed.
  - `ux-audit.mjs --strict`: 0 serious or critical issues. The one minor finding was already there before my changes.
- Still waiting on W1 to add the Sources menu items (`transformMenuItems`) and to set the shared selection when a row is selected.

## Merged (06:09 UTC)
- PR #73 is merged into `ctd/f7-web`, with CI "CTD OBS Web tests" green on 7189ed6a5.
- After the merge with the latest `ctd/f7-web`:
  - Conflicts are resolved. `core/obsws.js` uses W0's `EVENTS_TRANSFORM`, and `fake-obs.mjs` keeps W10's additions alongside mine.
  - Transform is registered in the nav (`panels/index.js`, with a new `transform` icon).
  - The "On Program" dot uses `--on-air`.
- W8's review (OK, nothing blocking):
  - should-fixes 1 to 3 are done: the shared `btn-primary` instead of the gradient, 44 px switches, and tokens only.
  - Nice-to-have 4 is still open: keep an "Editing Program (live)" chip visible while Edit live is on, even with a source selected. The status line only says so when nothing is selected. Suggested as a small follow-up.
- File ownership with W1 (#74) is agreed: W9 owns transform.js, preview-editor.js, geometry.js and scene-transforms.js, and W1's Sources menu imports them.

## Follow-up merged: PR #81 (06:41 UTC)
- **Live chip:** while Edit live is on, an "Editing Program (live)" pill (`ui.statusPill('live')`, on-air magenta) and an on-air frame round the picture stay visible whatever is selected. This was W8's nice-to-have from #73.
- **Lane layout (W0's #80):**
  - mocks are in `test/fake/w9-transforms.mjs`;
  - tests are in `test/suites/w9-transform.mjs`;
  - `css/lanes/w9.css` imports `css/transform.css`;
  - `fake-obs.mjs` and `run.mjs` no longer contain any W9 code.
- **Hint font:** the editor's hint is prose, so it uses `--font-body`; only the coordinates use `--font-num`.
- **Dialog checks:** an axe check runs on the Edit transform dialog in two states (editable on a phone, locked on Program), and the phone unit labels are asserted to be `--text-muted` at full opacity. W8 traced its 3.07:1 report to its own audit scanning the dialog mid-fade.
- **Results:** CI green; `run.mjs` 342 passed, 0 failed (70 W9 checks); ux-audit 0 serious. Approved by W0 and W8.

## Open
- **Moving the shared modules into lane folders:** W8 suggested moving `ui/preview-editor.js`, `ui/scene-transforms.js`, `ui/geometry.js` and `css/transform.css` under `lanes/`. That should wait until W1's #74 has merged, because its Sources menu imports them by their current paths.
- **Groups:** sources inside groups aren't hit-tested on the preview yet. The editor ignores a selection whose scene is a group.

## Groups merged: PR #85 (06:56 UTC)
- **Selecting:** like OBS, a click on a group selects the group. Double-click goes in and selects the source under the pointer. While inside, a click selects a sibling; Escape or a click outside steps out.
- **From the Sources list:** a source inside a group picked there (W1's `sceneName` = the group) shows on the preview with its handles.
- **Editing:** move, scale, crop, nudge and pinch work in the group's space. Set calls name the group as the scene, and the group is read back afterwards.
- **Tests and review:** 14 new checks, `run.mjs` 356 passed / 0 failed, CI green, W8 OK.

## Next (waiting on W1 #74)
- **Lane folders:** move `ui/preview-editor.js`, `ui/scene-transforms.js`, `ui/geometry.js` and `css/transform.css` into lane folders, updating W1's import paths in the same PR.
- **W8's touch ask, folded into that PR (Lucia):** a visible way out of a group for touch users, a 44 px "↑ group" breadcrumb button in the status line, plus an "Esc leaves the group" hint.

## Lane layout and the touch way out of groups: PR #91 merged (07:36 UTC)
- **Lane layout, per `docs/ctd/web-ui.md`:** lane code stays at `js/panels/transform.js` and `js/ui/{preview-editor,scene-transforms,geometry}.js`, and the lane files register and re-export it.
  - `css/transform.css` moved to `css/panels/transform.css`, imported by `css/lanes/w9.css`.
  - `js/ui/lanes/w9.js` puts `openTransform`, `transformMenuItems`, `applyTransformAction`, `editMonitors` and `createPreviewEditor` on `ctx.ui`.
  - W0's and W1's import paths are unchanged.
- **Touch way out of a group (W8):** a 44 px "↑ <group>" button in the editor's toolbar steps out to the group. Escape steps out one level, then clears.
- **Results:** `run.mjs` 822 passed / 0 failed (all lanes); ux-audit 0 serious; CI green; W8 OK.

## W9 status: done
All W9 PRs are merged: #73 (dialog and editor), #81 (live chip, lane test layout), #85 (groups) and #91 (lane layout and group way-out). Nothing is open.

## Vertical canvas on/off switch (P0, Relay Pro Max): PRs #108 and #112 merged into ctd/main (2026-12-17 18:46 UTC)
- **Where and how:** a "Vertical canvas" switch in the Vertical drawer. It drives Aitum Vertical's vendor `aitum-vertical-canvas` (`get_enabled` / `set_enabled` / `enabled_changed`, ctd-vertical-canvas #24).
- **Off:** the picture reads "Vertical is off" and no screenshots are asked for. The vertical stream state is hidden, and the Outputs to Relay row says Relay makes it from the landscape. Scenes and sources stay editable.
- **Busy:** while switching (switching off stops the outputs first, up to ~10 s), the switch shows a spinner and "Switching…" and can't be clicked twice.
- **On, no graphics card:** with `renderer: "software"`, a calm confirm says the CTO's words (#112): "Without a graphics card, a 720p camera is the supported setup. Both formats at once also need 24 fps and use most of this server." With a GPU, or on a desktop, it switches without asking.
- **Off while on air:** it confirms first with any renderer ("Switch off" / "Keep it on", "Keep it on" the default).
- **Other cases:** an older canvas shows no switch, and a refusal is shown in a toast.
- **Tests and CI:** `test/fake/w9-vertical.mjs` and `test/suites/w9-vertical.mjs`. W0's fake gained `vendors` and slow (Promise) answers, with W0's OK. run.mjs: 1186 passed, 0 failed; CI was green on both PRs.

## Relay Max, item O (supervised mode only; standalone unchanged): 2 PRs open, waiting for the Runner's gate and the CTO (2026-12-18)
- **PR 1 "drop the bar", #122:**
  - **Head:** `f40343286625ae1702b31bf9e3a59e01113250aa`, base ctd/main.
  - **What it does:** in supervised mode our own bar is gone (start buttons, stats, connection, sign out, back link). Relay's header stays as is. The `?` help stays: the rail Help button, plus a "Keyboard shortcuts" item in More.
  - **Results:** run.mjs 1250/0, w10 105/0, web-server 24/0.
- **PR 2 "hide what the tables hide", #124:**
  - **Head:** `d21079ec0cc66b5d1747e4bf3f7e3d4dd8a8207c`, stacked on #122.
  - **Hidden with panel.when:** CTD Relay, Outputs to Relay, Settings, Profiles, Scene Collections, Stats, Logs and Outputs.
  - **Controls:** no stream time, bitrate, dropped, congestion, Pause or Settings button.
  - **Vertical:** the on/off switch is gone.
  - **Hotkeys:** a Switcher panel that reuses the Settings component.
  - **Tests:** the new `suites/w9-max.mjs`. run.mjs 1276/0, w10 98/0, web-server 24/0, ux-audit 0 serious.
- **Screenshots:** desktop 1440×900 and phone 390×844, before and after, on the orphan branch `screens/web-max` (never merged).
