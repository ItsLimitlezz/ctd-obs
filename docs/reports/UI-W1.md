# UI lane W1 report: Scenes, Sources, Transform, Preview editor (2026-12-16)

**Status:** first PR open, waiting for review. PR #74 `ui/w1-scenes-sources` → `ctd/f7-web`.
**Tests:** `node server/web/test/run.mjs` gives 142 passed, 0 failed (64 existing + 78 new), green 6 runs in a row.

## Done (in PR #74)
- **Scenes dock**:
  - add, rename, duplicate (references with their transforms), remove (asks first);
  - reorder by drag, buttons or the Order menu;
  - per-scene transition override;
  - removing the Program scene is blocked, with the reason shown;
  - the last scene can't be removed.
- **Sources dock**:
  - a type picker from `GetInputKindList` (types that mean nothing on a headless server are left out), with Create new / Add existing;
  - rename, remove (asks first, with an on-air warning), duplicate, reference;
  - show/hide, lock;
  - drag and button reorder;
  - groups: expand, plus group/ungroup through the plugin;
  - copy/paste with transform, copy/paste filters;
  - blending mode, scale filtering (plugin);
  - Properties (W6 form or a basic stand-in), Filters (W2, when present);
  - an OBS-order context menu, opened by right-click, long-press, ⋯ or the keyboard.
- **Transform**: the Edit Transform dialog (applies live, Cancel restores), the full Transform menu, and a Transform dock.
- **Preview editor**:
  - select by clicking, move by dragging, scale with the handles (aspect kept), Alt-drag to crop;
  - snapping, arrow-key nudge, the OBS red box;
  - throttled Set calls;
  - an on-air chip when editing the Program scene, and an "Edit layout" switch on phones.
- `fake-obs.mjs` answers every request used. Docs are in `docs/ctd/web-ui-w1.md`.

## Blocked / needs others
- **CTD plugin**: obs-websocket 5 can't reorder scenes, make or break groups, or set scale filtering. The page uses vendor requests for these (`GetWebCapabilities`, `SetSceneOrder`, `GroupSceneItems`, `UngroupSceneItem`, `SetSceneItemScaleFilter`; the contract is in `docs/ctd/web-ui-w1.md`). The controls show only when the plugin reports support, so nothing is broken without them. Someone needs to implement these in ctd-obs-plugin.
- **W0 shell**: not pushed when I started. The panels are new files; registering them takes one line each in `js/panels/index.js`. I'll rebase and switch to `ctx.ui`, `ctx.store` and the token names once W0's PR is up.
- **W6 / W2**: I call `ui/properties-form.js` → `openPropertiesDialog(ctx, inputName)` and `panels/filters.js` → `openFilters(ctx, sourceName)`. Please confirm those names, or tell me yours.
- **CI**: no workflow runs `server/web/test` (as far as I can see); the tests were run locally.

## Next
- Rebase on W0, register the panels, attach the editor to the shell's Preview, and remove the test harness.
- Follow-ups not in obs-websocket 5: deinterlacing, Hide in Mixer, Resize output.
