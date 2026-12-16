# CTD OBS Web: Scenes and Sources editing (lane W1)

This lane extends W0's `js/panels/scenes.js` and `js/panels/sources.js`. Shared helpers live in
`js/panels/scene-tools.js`, styles in `css/panels/{scenes,sources}.css` (tokens only), and tests in
`server/web/test/w1.test.mjs`. Transform and the Preview editor belong to lane W9.

## Hooks into other lanes

All of them are loaded with a dynamic import. A menu item appears only once its module has landed.

| Lane | Module | Used for |
|---|---|---|
| W6 | `js/ui/properties-dialog.js` → `openSourceProperties(ctx, sourceName)` | Properties…; a new source opens its Properties, as in OBS |
| W2 | `js/panels/filters.js` → `openFilters(ctx, { sourceName, sourceType })`, `copyFilters`, `pasteFilters`, `hasCopiedFilters` | Filters…, Copy/Paste Filters (otherwise a built-in copy) |
| W9 | `js/panels/transform.js` → `transformMenuItems(ctx, sceneName, [id])`, `openTransform(ctx, sceneName, id)` | the Transform ▸ submenu |

Selection is shared as `ctx.store` key `selectedSceneItem` = `{ sceneName, sceneItemIds, sceneItemId }`. The Sources
dock writes it and follows it. For a source inside a group, `sceneName` is the group's name, as obs-websocket expects.

## Needs the CTD plugin (lane W5)

obs-websocket 5 has none of these, so they use vendor requests (vendor `ctd`). The page asks `GetWebCapabilities`
once. Until the plugin reports a capability, its items show "(needs a newer CTD plugin)", disabled.

- `SetSceneOrder {scenes: [top first]}` (capability `sceneOrder`): drag, buttons, Alt+↑/↓ and the Order menu for scenes.
- `GroupSceneItems {sceneName, sceneItemIds, groupName}` and `UngroupSceneItem {sceneName, sceneItemId}` (capability `groups`).
- `SetSceneItemScaleFilter {sceneName, sceneItemId, scaleFilter}` (capability `scaleFilter`).

`test/fake-obs.mjs` implements these with the shapes above. Also asked of W5: deinterlacing, blend method, colour tags.

## Safety

- The scene on Program can't be removed, and the dock says why. The last scene can't be removed either.
- Removing a scene or source uses `ui.confirm({ danger: true })`. Removing a visible source from the Program scene says it leaves the show at once.
- Capture source types (screen, window, game, audio output) are listed greyed out as "not on a server" and are never created.
