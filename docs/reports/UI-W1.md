# UI lane W1 report: Scenes and Sources editing (2026-12-16)

**Status:** **PR #74 merged** into `ctd/f7-web` (2026-12-16 07:21). Follow-up **PR #89** is open: test fake only, it announces W5's requests through W0's plugin capabilities (#86).

**Tests:** 815 passed, 0 failed locally on #89's tree. CI "CTD OBS Web tests" was green on #74's final head, dd95d0f. W8's `ux-audit.mjs --strict`: 0 serious.

## Since the last report
- Moved into W0's lane layout (#80): `css/lanes/w1.css`, `test/fake/w1-scenes.mjs`, `test/suites/w1-scenes-sources.mjs`. Shared files are untouched except two core-check fixes in `run.mjs` (Order ▸ in the source menu; the proxy socket error handler).
- Switched to W5's real API (#82): GetCapabilities, SetSceneIndex, CreateGroup (ids as objects), UngroupSceneItem, Get/SetSceneItemOptions(List). New Blending method ▸ menu.
- Hooks now in use: W2's `filterMenuItems` (Filters / Copy / Paste in both menus), W6's `ctx.ui.openSourceProperties` (a new source opens Properties), W9's `transformMenuItems`.
- The fake follows W9's group model; transforms are left to W9 and filters to W2.
- W8's items: submenus open in place of the parent with "‹ back" (phone drill-down); statusPill; no nested-interactive left (0 serious). Also: a hidden source's name collapsed to 0 px in a narrow dock (fixed).

## What changed since the first push
- **Rebuilt on W0's shell (#71).** W1 now extends `js/panels/scenes.js` and `js/panels/sources.js` with `ctx.ui` and W0's tokens. W1's own kit, the test harness and the parallel panels are gone.
- **The CTO split the lane.** Transform and the Preview editor belong to W9 (#73, merged), and I removed my versions. The Sources menu uses W9's `transformMenuItems` for **Transform ▸**. Selection is shared as `store.selectedSceneItem`.
- **W8's review rows:** grid view for scenes; plugin-only items shown disabled with a reason; capture types greyed out "not on a server"; an empty-state message; danger confirms; ⋯ on every row; 44 px targets on phone.
- **Merges:** the base was merged three times (W0, W9/W10, W4). In `fake-obs.mjs`, W1 now uses W9's `sceneItemTransform` model.
- **Force-push:** auto mode blocked it, so I used fast-forward merges instead. No history was rewritten.

## Done
- **Scenes:**
  - add, rename, duplicate, remove (confirmed, never the Program scene, never the last scene);
  - reorder (plugin);
  - transition override;
  - grid view.
- **Sources:**
  - add new or existing by type;
  - rename, remove (on-air warning), duplicate, reference;
  - show/hide, lock;
  - reorder by drag, buttons, keyboard or menu;
  - groups (expand; group/ungroup with the plugin), multi-select;
  - copy/paste with transform, copy/paste filters;
  - blending mode, scale filtering (plugin);
  - Transform ▸ (W9), Filters (W2) and Properties (W6), each when its module is present;
  - the context menu in OBS's order.

## Waiting on others
- **W5 (plugin):** `GetWebCapabilities`, `SetSceneOrder`, `GroupSceneItems`, `UngroupSceneItem`, `SetSceneItemScaleFilter`, plus deinterlace, blend method and colour tags. Requested with shapes; until then those items show "needs a newer CTD plugin".
- **W6 (#72) / W2 (#69):** Properties… and Filters… appear in the menu as soon as their modules merge. No change is needed on my side.
- **Fake server:** `GetVideoSettings` is defined twice in `fake-obs.mjs` upstream (W9's and W4's, not mine). The later one wins. Worth tidying up.

## Next
- Once W5's requests land: deinterlacing, blend method and colour-tag menus.
- Once W6 and W2 merge: re-run the tests with Properties and Filters present.
