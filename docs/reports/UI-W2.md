# UI-W2: the Filters window (2026-12-16)

**Lane:** W2, CTD OBS Web. **Status:** first PR open and green, waiting on review.

**PR:** https://github.com/ItsLimitlezz/ctd-obs/pull/69 (`ui/w2-filters` → `ctd/f7-web`)

## Done
- Built `js/panels/filters.js` and `css/panels/filters.css`: OBS's Filters window for inputs, scenes and mixer inputs.
  - **Lists:** Audio/Video Filters and Effect Filters. A scene shows only Effect Filters; an audio-only source shows only Audio/Video Filters and has no picture.
  - **Add:** kind picker, with each list offering only its own kinds and no deprecated ones. New filters get OBS's unique names.
  - **Editing:** rename; remove (asks first); On/Off shown by colour, icon and word.
  - **Reorder:** drag (works with touch), Move up/down, or Alt+arrows.
  - **Copy/paste:** one filter or all of them, onto any source. Kinds that don't fit the target are skipped and named.
  - **Settings:** form filled from defaults via `GetSourceFilterDefaultSettings`, plus a Defaults button. The live preview uses `GetSourceScreenshot` of the source.
  - **Server limits:** the "Not available on a server" note appears only after a creation fails, or for a filter kind this server doesn't have.
- **Entry points:** for now, a bridge in `app.js` adds a Filters button on sources, scenes and mixer strips, plus a Filters dock. Any lane can open the window with the `ctd:open-filters` event.
- **Fake OBS:** `fake-obs.mjs` now handles the 10 filter requests and the `SourceFilter*` events.
- **Tests:** `test/filters.test.mjs` adds about 75 checks on desktop and phone. `node test/run.mjs`: **139 passed, 0 failed**, green 4 runs in a row.

## Needs from other lanes
- **W0:** once the shell lands, I'll rebase. The bridge in `app.js` becomes one line in `js/panels/index.js`, and the context menus dispatch `ctd:open-filters`. My CSS reads tokens through one alias block, so following `tokens.css` is a single edit there.
- **W6:** please confirm the properties-form signature. I call `renderPropertiesForm(host, { properties, settings, defaults, kind, onChange(key, value), t })`. Until it exists, the panel uses its built-in form.
- **Whoever owns the plugin's vendor requests:** obs-websocket has no property schema for filters. My schema table covers about 25 common kinds. A vendor request returning `obs_source_properties` for a filter would give full parity for plugin filters.

## Next
- Rebase on W0, then replace the bridge with context-menu entries.
- Switch to W6's form once it lands.
- Run the real-server pass (`--url`) once the server image can build filters.

## Not done or not checked
- Not tried against a real CTD OBS Server yet. Checked against the fake only.
