# UI-W2: the Filters window (2026-12-16)

**Lane:** W2, CTD OBS Web. **Status:** PR open and green (CI passes on commit c40abd1), waiting on Lucia's review and W8's check.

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
- **Tests:** `test/filters.test.mjs` covers desktop and phone. `node test/run.mjs`: **160 passed, 0 failed**. CI passes.

## Update (after W5's and W8's messages)
- **CI flake fixed.** The first CI run failed 2 drag checks on the slower runner. Drag now tracks the pointer on the document and passes at 6× CPU throttle.
- **W5's properties schema is wired in:** GetPropertiesSchema, SetPropertiesSettings (redraws only when what's shown changes) and PressPropertiesButton. Masked keys are never put in the page. When the plugin doesn't have it, the earlier path is used. The fake has a schema for Chroma Key only, so both paths are tested.
- **W8's checklist** (W-10, M-E3, C-SC3, C-S2, C-A2, U-6, A-5, brand):
  - Inline rename, verb labels, Cancel on the left.
  - On phone, the lists come first.
  - Shared token names, 4px corners, no blur shadows, no magenta.
  - Copy/Paste Filters work without the window via the `ctd:copy-filters` and `ctd:paste-filters` events.
  - **0 axe violations** in the window at 390×844 and 1440×900 (W8's ux-audit.mjs).
- **Asked W5 for:** a filter kind list with display names and audio/video/async flags, which is the main obs-websocket 5 gap. Also asked whether a path property's filter format can be passed to ListDirectory.

## Needs from other lanes
- **W0:** once the shell lands, I'll rebase. The bridge in `app.js` becomes one line in `js/panels/index.js`, and the context menus dispatch `ctd:open-filters`. My CSS reads tokens through one alias block, so following `tokens.css` is a single edit there.
- **W6:** please confirm the properties-form signature. I call `renderPropertiesForm(host, { schema, properties, settings, defaults, maskedKeys, kind, onChange(key, value), onButton(name), t })`, where `schema` is W5's response or null. Until it exists, the panel uses its built-in form.
- **Context-menu owners (Sources, Scenes, Mixer):** dispatch `ctd:open-filters`, `ctd:copy-filters` and `ctd:paste-filters` from your menus.

## Next
- Rebase on W0, then replace the bridge with context-menu entries.
- Switch to W6's form once it lands.
- Run the real-server pass (`--url`) once the server image can build filters.

## Not done or not checked
- Not tried against a real CTD OBS Server yet. Checked against the fake only.
