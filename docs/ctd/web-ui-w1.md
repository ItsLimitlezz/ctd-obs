# CTD OBS Web: Scenes and Sources editing (lane W1)

This lane extends W0's `js/panels/scenes.js` and `js/panels/sources.js`. Shared helpers live in
`js/panels/scene-tools.js`, styles in `css/panels/{scenes,sources}.css` (tokens only), and tests in
`server/web/test/w1.test.mjs`. Transform and the Preview editor belong to lane W9.

## Hooks into other lanes

All of them are loaded with a dynamic import. A menu item appears only once its module has landed.

| Lane | Module | Used for |
|---|---|---|
| W6 | `ctx.ui.openSourceProperties(ctx, sourceName)` (or `js/ui/properties-dialog.js`) | Properties…; a new source opens its Properties, as in OBS |
| W2 | `js/panels/filters.js` → `filterMenuItems(ctx, { sourceName, sourceType })` | Filters, Copy Filters, Paste Filters in the Scenes and Sources menus (W1's built-in copy until then) |
| W9 | `js/panels/transform.js` → `transformMenuItems(ctx, sceneName, [id])`, `openTransform(ctx, sceneName, id)` | the Transform ▸ submenu |

Selection is shared as `ctx.store` key `selectedSceneItem` = `{ sceneName, sceneItemIds, sceneItemId }`. The Sources
dock writes it and follows it. For a source inside a group, `sceneName` is the group's name, as obs-websocket expects.

## Needs the CTD plugin (W5, ctd-obs-plugin #82)

obs-websocket 5 has none of these, so W1 uses W5's vendor requests (vendor `ctd`). The page asks `GetCapabilities`
once, and each item stays disabled with "(needs a newer CTD plugin)" until its request is listed:

- `SetSceneIndex {sceneName, index}`, with 0 at the top: drag, buttons, Alt+↑/↓ and Order ▸ for scenes. Also needs `hooks.sceneReorder` (CTD OBS's frontend hook).
- `CreateGroup {sceneName, groupName, sceneItemIds: [{sceneItemId}]}`: ids go as objects. Then `UngroupSceneItem {sceneName, sceneItemId}`.
- `SetSceneItemOptions {sceneName, sceneItemId, scaleFilter? | blendingMethod?}`, with current values from `GetSceneItemOptionsList {sceneName}`. These drive Scale filtering ▸ and Blending method ▸. Blending *mode* is obs-websocket's own `SetSceneItemBlendMode`.

Also from #82, in the Sources menu:
- **Set Color ▸** (`colorTag`): None, eight presets and Custom Color…. Preset 0 is none, 1 is custom `#rrggbb`, and 2–9 are OBS's presets. The row shows the tag as a bar, with presets drawn using W0's tokens; OBS's own swatches are unnamed, and the page names them so screen readers have labels.
- **Show transition… / Hide transition…** (`showTransition` / `hideTransition`): a kind from obs-websocket's `GetTransitionKindList` plus a duration, sent as `{ kind, duration }`. **None** sends `{ kind: "" }`: the plugin ignores `null` ("not given"), and reads back `{ kind: "", duration }` for none. Lucia checked this against the plugin in her #117 review. Stingers aren't offered, because they need their settings (a file).
- **Deinterlacing ▸** (`Get/SetSourceDeinterlace {sourceName, mode?, fieldOrder?}`), for inputs only. It reads the current value first; when the plugin refuses (not an async video source), a toast explains instead of showing a menu.

## Where the pieces live (W0's lane layout, #80)

- Panels: `js/panels/scenes.js` and `sources.js`, registered by W0 in `js/panels/lanes/w0.js`.
- Styles: `css/lanes/w1.css`, which imports `css/panels/{scenes,sources}.css`.
- Fake obs-websocket: `test/fake/w1-scenes.mjs`. It holds scenes, inputs, items and groups, plus W5's requests. Helpers `seed()`, `snapshot()` and `restore()`.
- Tests: `test/suites/w1-scenes-sources.mjs`. The fake plugin announces W5's requests through `capabilities` (W0 #86). The scene-reorder hook is off unless a test turns it on, so the "needs a newer CTD plugin" case is tested too.

## Safety

- The scene on Program can't be removed, and the dock says why. The last scene can't be removed either.
- Removing a scene or source uses `ui.confirm({ danger: true })`. Removing a visible source from the Program scene says it leaves the show at once.
- Capture source types (screen, window, game, audio output) are listed greyed out as "not on a server" under **More ▸** and are never created. Relay Max leaves them out.
- Capture devices (ALSA, PulseAudio, V4L2, JACK, Blackmagic) only work with a device passed into the server's container:
  - Relay Max: all of them are under **More ▸**, and the engine is never asked for devices.
  - Standalone: they stay on the main list unless the engine says it has no such device. Only ALSA and PulseAudio are asked (their device list, by kind, each time the menu opens). V4L2 is never asked by kind, because that ended OBS on engines before the plugin's check, so it stays on the main list. JACK has nothing to ask and is under **More ▸**.
- A CTD Relay Feed source with no feed has a **Choose camera** button on its row (and in Feeds): the cameras from the plugin's `GetRelayFeedChoices`, the ones sending now first. With a plugin that has no such request the button opens the source's Properties.
