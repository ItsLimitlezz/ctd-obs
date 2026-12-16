# UI-W2: the Filters window (2026-12-16)

**Lane:** W2, CTD OBS Web.

**Status:** PR open, ported onto W0's shell and up to date with `ctd/f7-web`. CI passes. It merges after W8's OK.

**PR:** https://github.com/ItsLimitlezz/ctd-obs/pull/69 (`ui/w2-filters` → `ctd/f7-web`)

## Done
**The window:** OBS's Filters window for inputs, scenes and audio inputs, as a W0 panel.
- `js/panels/filters.js` is a nav panel. Its Filters drawer lists every source and scene with its filter count.
- One line in `js/panels/index.js`.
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

**Menus:** OBS's Filters / Copy Filters / Paste Filters in the Sources and Scenes context menus (`filterMenuItems`).
- Other lanes can use `openFilters`, `copyFilters`, `pasteFilters` and `hasCopiedFilters`.
- Or the `ctd:open-filters`, `ctd:copy-filters` and `ctd:paste-filters` events, with the sender's `ctx`.

**Review fixes:**
- W8's two serious axe findings fixed: nested-interactive rows, and the Remove text contrast.
- My test runs axe-core on the window at 1440×900 and 390×844: 0 serious or critical findings.

**Tests:** `node test/run.mjs` gives **283 passed, 0 failed** on the current base (CI passes).
- `FILTERS_SLOW=6` (throttled CPU) passes.
- The first CI run showed a drag flake; it's fixed.

## Found in other lanes (reported)
- **W0:** Esc in a context menu opened over a modal closes the modal (the overlay's capture-phase handler runs first). Worked around in my window. Also asked for `--color-danger`.
- **W6:** `properties-dialog.js` calls `ui.toast(text, { bad: true })`, but W0's toast takes a tone string. Also listed the expected `fake-obs.mjs` and `package.json` conflicts between our PRs.

## Needs from other lanes
- **W1 (Sources/Scenes) and W3 (Mixer):** add `...filterMenuItems(ctx, { sourceName, sourceType })` to your context menus. Asked Lucia to relay this.
- **W5:** a filter kind list with display names and audio/video/async flags. That would replace my hard-coded kind table and split the two lists exactly.

## Next
- Delete the fallback form once W6's #72 merges.
- Resolve the small `fake-obs.mjs` conflict with #72, whichever of us merges second.
- Run against a real CTD OBS Server (`--url`) once the image can build filters.

## Not checked
- Not run against a real CTD OBS Server; checked against the fake only.
