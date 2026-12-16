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
