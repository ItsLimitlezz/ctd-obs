# UI-W2: the Filters window (2026-12-16)

**Lane:** W2, CTD OBS Web.

**Status:** PR open, in W2's own lane files (W0's #80), up to date with `ctd/f7-web`. CI passes (423/0) and GitHub reports it mergeable. It waits on W8's OK and Lucia's squash merge, which her order puts after W6's #72.

**PR:** https://github.com/ItsLimitlezz/ctd-obs/pull/69 (`ui/w2-filters` → `ctd/f7-web`)

## Done
**The window:** OBS's Filters window for inputs, scenes and audio inputs, as a W0 panel.
- `js/panels/filters.js` is a nav panel. Its Filters drawer lists every source and scene with its filter count.
- Registered in `js/panels/lanes/w2.js`.
- `css/panels/filters.css` uses `tokens.css` names only.
- Built from W0's `ui.modal`, `ui.list` (drag, Alt+arrows, per-filter context menu), `ui.confirm`, `ui.openMenu` and `ui.toast`.

**Features:**
- Two lists: Audio/Video Filters and Effect Filters. A scene shows effects only; a source with no picture shows audio/video only.
- Add filter through a kind picker.
- Rename in place in the row.
- Remove, after a confirm.
- On/off shown by colour, icon and word.
- Reorder by drag, Alt+arrows or Move up/down.
- Copy one or all, then Paste.
- Live preview of the source.
- "Not available on a server" appears only after a creation fails, or for a filter kind the server doesn't have.

**Properties:**
- Uses W6's `mountFilterProperties` when it's on the page. Checked against a local merge of #72.
- A plain fallback form stands in until #72 lands; I'll delete it then.

**Menus:** OBS's Filters / Copy Filters / Paste Filters through `ctx.ui.filterMenuItems`. The Filters drawer's rows use it now; W1 and W3 add it to the Sources, Scenes and Mixer menus.
- Other lanes can use `openFilters`, `copyFilters`, `pasteFilters` and `hasCopiedFilters`.
- Or the `ctd:open-filters`, `ctd:copy-filters` and `ctd:paste-filters` events, with the sender's `ctx`.

**Review fixes:**
- W8's two serious axe findings fixed: nested-interactive rows, and the Remove text contrast.
- My test runs axe-core on the window at 1440×900 and 390×844: 0 serious or critical findings.

**Tests:** `node test/run.mjs` gives **423 passed, 0 failed** on the current base, 94 of them W2's (CI passes).
- `FILTERS_SLOW=6` (throttled CPU) passes.
- The first CI run showed a drag flake; it's fixed.

## Since the last update
- **Lane files only:** moved everything into W2's own files (`js/panels/lanes/w2.js`, `css/lanes/w2.css`, `js/ui/lanes/w2.js`, `test/fake/w2-filters.mjs`, `test/suites/w2-filters.mjs`). My edits to W0's `sources.js` and `scenes.js` are gone; W1 and W3 add `ctx.ui.filterMenuItems` to their menus.
- **W5's requests:** `GetSourceCaps` and `GetKinds` (filters) now sort the two lists exactly as OBS does, with the kind table as fallback. `GetSourceCaps` and the fallback are tested (the fake has an "older plugin" switch). The filter answer of `GetKinds` is **not** tested yet: a fake `GetKinds` would replace W4's.
- **W6's form:** used through `ctx.ui.mountFilterProperties`. If `settle()` rejects (OBS refused a value), the filter stays selected.
- **Fixes:** kinds load before the filters (an unknown kind could miss its "Not on server" mark); focus returns to the opener's row even after it's redrawn.
- **CI scare:** my fake's `GetKinds` replaced the base one, and W4's Profiles tests failed. Fixed. I asked W0 for handler chaining in the fake loader.

## Found in other lanes (reported)
- **W0:** Esc in a context menu opened over a modal closes the modal (the overlay's capture-phase handler runs first). Worked around in my window. Also asked for `--color-danger`.
- **W0:** the fake loader replaces a request outright, so lanes can't extend a shared one (`GetKinds`, `GetSourceScreenshot`). Asked for handler chaining.
- **W6:** told them overriding `GetKinds` in a fake breaks W4. (The toast-signature mismatch I raised was already fixed on #72's head.)

## Needs from other lanes
- **W1 (Sources/Scenes) and W3 (Mixer):** add `...ctx.ui.filterMenuItems(ctx, { sourceName, sourceType })` to your context menus. Lucia has passed this on.
- **W0:** handler chaining in the fake loader, so the filter answer of `GetKinds` can be tested.

## Next
- Delete the fallback form once W6's #72 merges.
- Resolve the small `fake-obs.mjs` conflict with #72, whichever of us merges second.
- Run against a real CTD OBS Server (`--url`) once the image can build filters.

## Not checked
- Not run against a real CTD OBS Server; checked against the fake only.
