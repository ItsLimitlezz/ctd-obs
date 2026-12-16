# CTD OBS Web: Scenes, Sources, Transform, Preview editor (lane W1)

What the Scenes and Sources docks do, how they talk to the shell and the other lanes, and what needs the CTD plugin.

## Files

| File | What |
|---|---|
| `server/web/js/panels/scenes.js` | Scenes dock (`panel`, id `scenes`) |
| `server/web/js/panels/sources.js` | Sources dock (`panel`, id `sources`) |
| `server/web/js/panels/transform.js` | Transform dock (`panel`, id `transform`), the Edit Transform dialog, OBS's Transform menu, transform geometry |
| `server/web/js/ui/preview-editor.js` | `attachPreviewEditor(img, ctx, opts)`: editing on the Preview picture |
| `server/web/js/panels/w1-kit.js` | W1's helpers: DOM, shared store, dialogs, context menus, drag reorder, throttle |
| `server/web/css/panels/{w1-kit,scenes,sources,transform}.css`, `server/web/css/ui/preview-editor.css` | styles (tokens only) |

Registering in `js/panels/index.js` (W0) is one line per panel:

```js
export { panel as scenes } from './scenes.js'; // likewise sources, transform
```

The shell attaches the editor to whatever `<img>` shows the scene being edited (Preview in Studio Mode, Program
otherwise): `attachPreviewEditor(previewImg, ctx)`; it returns `{ detach(), refresh() }`.

## Shared state (`ctx.store`, or W1's own store until W0's lands)

| Key | Value |
|---|---|
| `w1.scene` | the scene the Sources dock edits (Preview in Studio Mode, Program otherwise) |
| `w1.item` | the selected source `{ sceneName, sceneItemId, sourceName, locked }` (`sceneName` is the group for a source in a group) |
| `w1.program`, `w1.preview`, `w1.studio` | as the Scenes dock last saw them |
| `w1.clipboard`, `w1.filtersClipboard`, `w1.transformClipboard` | Copy / Copy Filters / Copy Transform |
| `w1.transformTick` | bumped after any transform change, so the docks and the editor re-read |

`ctx.store` is used when it has `get(key)`, `set(key, value)` and `on(key, fn) → off`.

## Other lanes

- **Properties (W6)**: `sources.js` imports `../ui/properties-form.js` and calls its `openPropertiesDialog(ctx, inputName)`
  (or `openProperties`). Until it lands, a plain settings editor opens instead (booleans, numbers, text; keys that look
  like secrets are masked).
- **Filters (W2)**: the Filters… menu item appears only when `./filters.js` exports `openFilters(ctx, sourceName)`.

## What needs the CTD plugin (obs-websocket 5 has no request for it)

The page asks once with the vendor request `GetWebCapabilities` (vendor `ctd`) and shows these controls only when the
answer says so; with an older plugin they are simply not there.

| Capability | Vendor request | Data |
|---|---|---|
| `sceneOrder` | `SetSceneOrder` | `{ scenes: [names, top first] }` → `{ ok }` |
| `groups` | `GroupSceneItems` | `{ sceneName, sceneItemIds: [], groupName }` → `{ ok, sceneItemId }` (empty list = an empty group) |
| `groups` | `UngroupSceneItem` | `{ sceneName, sceneItemId }` → `{ ok }` |
| `scaleFilter` | `SetSceneItemScaleFilter` | `{ sceneName, sceneItemId, scaleFilter: disable/point/bicubic/bilinear/lanczos/area }` → `{ ok }` |

Errors come back as `{ ok: false, error }`.

## Left out on purpose

- Source types that mean nothing on a server are never offered: desktop/window/game/screen capture, audio output
  capture (no speakers), the virtual camera.
- obs-websocket can't put a group in a second scene: Duplicate scene leaves groups out and says so; Paste and Add
  reference are refused for groups with an explanation.
- Not in obs-websocket 5 and not asked of the plugin yet: deinterlacing, "Hide in Mixer", Resize output (source size),
  Interact, projectors (excluded for a headless server anyway).

## Safety

- The scene on Program can't be removed: the dock explains why. The last scene can't be removed either.
- Removing a scene or a source always confirms; removing a source from the scene on Program says it leaves the show at once.
- Editing the layout of the Program scene shows "Editing Program: changes are on air" on the picture.
- On a phone, layout editing on the picture is switched on with "Edit layout", so scrolling the page can't move a source.
- Locked sources can be selected but not moved, scaled or cropped.
