# UI-W6: Properties form and dialogs (2026-12-16)

Lane W6, branch `ui/w6-properties-form` (based on `ctd/f7-web`), PR into `ctd/f7-web`: https://github.com/ItsLimitlezz/ctd-obs/pull/72

## What's built

| File | What it does |
|---|---|
| `server/web/js/ui/properties-form.js` | The one renderer for every OBS Properties schema: `createPropertiesForm(obs, target, opts)` |
| `server/web/js/ui/properties-dialog.js` | The dialog (a modal on desktop, a full-screen sheet on a phone) and helpers for the other lanes |
| `server/web/js/ui/file-picker.js` | A file and folder picker over `ListDirectory` (open, folder, save; filters; several files at once) |
| `server/web/js/ui/properties-form.css` | Styles. They use tokens only, through `var(--token, fallback)`. The module loads them itself. |
| `server/web/js/panels/source-properties.js` | `panel` listing the inputs, each with a Properties button |
| `server/web/test/fake-properties.mjs` | Fake vendor requests and realistic schemas, plugged into `fake-obs.mjs` |
| `server/web/test/properties.mjs` | Playwright tests on desktop (1280×860) and phone (iPhone 13): 262 checks |

**Property types:**
- bool
- int and float: slider, number box and suffix, clamped to min and max
- text: single line, password (always masked, never echoed), multiline, and info / warning / error boxes
- path: file, folder and save, through the picker
- list: combo, editable combo and radio; a saved value that's no longer offered is shown, not swapped for another
- color and color_alpha: OBS ABGR integers, shown as a picker, a hex box and an opacity slider
- button: plain buttons and URL buttons (http and https only, opened with `noopener`)
- font: face, style, size and B/I/U/S flags, with a sample
- editable_list: strings, files, and files and URLs; add, edit, reorder and remove
- frame_rate: preset options or a custom numerator/denominator, checked against the allowed ranges
- group: normal, checkable and nested

**How it behaves:**
- The visible and enabled flags are respected.
- A long description becomes a tooltip, plus a 44 px "?" button that shows it as text, so it works on touch too.
- A type the renderer doesn't know is left out rather than shown broken.
- Every change goes out as `SetPropertiesSettings`. Text waits 400 ms after typing stops, numbers 150 ms, everything else goes at once. Changes made together are sent together.
- The form re-renders from the returned schema only when something it shows has changed. Focus, caret and scroll are kept, and nothing is re-rendered while an IME is composing.
- Older responses are ignored, so typing is never lost.
- **Defaults** sends `{ settings: {}, replace: true }`.
- **Cancel**, Esc and ✕ send the opening settings back with `replace: true`. If that fails, the dialog stays open and shows the error.
- **OK** sends anything still waiting, then closes.
- Source and filter dialogs show a live thumbnail (`GetSourceScreenshot`, once a second). It is hidden for sources with no picture.

## For other lanes

```js
import { openSourceProperties, openFilterProperties, mountFilterProperties, openTransitionProperties,
  openEncoderProperties, openServiceProperties, openPropertiesDialog, mountPropertiesForm } from './ui/properties-dialog.js';

openSourceProperties(ctx, 'Camera');                        // W1: Sources dock / context menu → Promise<'ok'|'cancel'>
openFilterProperties(ctx, 'Camera', 'Chroma Key');          // W2: or inline: await mountFilterProperties(el, ctx, src, filter)
openTransitionProperties(ctx, 'Stinger');                   // Scene Transitions ⚙
openEncoderProperties(ctx, { encoderId: 'obs_x264' });      // W4: Settings › Output, or mountPropertiesForm(el, ctx, target)
openServiceProperties(ctx, { serviceType: 'rtmp_custom' }); // W4: Settings › Stream
```

`ctx` is `{ obs, store, ui, t }`. `t(englishString)` is optional, and so is `ui.toast(msg, { bad })`, which shows errors. An inline form (`mountPropertiesForm`) returns its controller: `settle()` before saving, `revert()` on cancel, `resetDefaults()`, `destroy()`.

## Vendor-request contract (vendor `ctd`) — for W5

Every request names its object with the same **target** fields:

| kind | fields |
|---|---|
| `source` | `sourceName` |
| `filter` | `sourceName`, `filterName` |
| `transition` | `transitionName` |
| `encoder` | `encoderId` (W5 may add more, such as `outputName`; they're passed through untouched) |
| `service` | `serviceType` |

- `GetPropertiesSchema { kind, …target }` → `{ ok, settings, defaults, properties: [Property] }`
  - `settings` holds only the user's explicit settings; `defaults` comes from `obs_data` defaults.
  - On failure: `{ ok: false, error }`. A nested `{ schema: {...} }` is accepted too.
- `SetPropertiesSettings { …target, settings, replace? }` → the same answer as GetPropertiesSchema, after `obs_source_update` and the `modified` callbacks.
  - It merges by default. A `null` value removes that key.
  - With `replace: true`, the user settings are cleared first, as OBS's Defaults button does.
- `PressPropertiesButton { …target, property }` → `{ ok, url?, …schema? }`.
  - If the answer has no schema, the page fetches it again.
- `ListDirectory { path, mode: 'file'|'directory'|'file_save', patterns? }` → `{ ok, path, parent|null, roots: [{ name, path }], entries: [{ name, path, dir, size? }] }`.
  - An empty `path` means the first root. The server enforces the sandbox.

**Property** fields:
- Every property: `{ name, type, description, longDescription?, visible (default true), enabled (default true) }`
- `int` / `float`: `min`, `max`, `step`, `suffix`, `numberType: 'scroller'|'slider'`
- `text`: `textType: 'default'|'password'|'multiline'|'info'`, `infoType: 'info'|'warning'|'error'`, `infoWordWrap`, `monospace`
- `path`: `pathType: 'file'|'directory'|'file_save'`, `filter` (OBS form `"Images (*.png *.jpg);;All (*.*)"`), `defaultPath`
- `list`: `listType: 'list'|'editable'|'radio'`, `format: 'int'|'float'|'string'|'bool'`, `items: [{ name, value, disabled? }]`
- `button`: `buttonType: 'default'|'url'`, `url`
- `font`: value `{ face, style, size, flags }` (flags: bold 1, italic 2, underline 4, strikeout 8); optional `faces[]`, `styles[]`
- `editable_list`: `listType: 'strings'|'files'|'files_and_urls'`, `filter`, `defaultPath`; value `[{ value, selected, hidden }]`
- `frame_rate`: `options: [{ name, description }]`, `ranges: [{ min: { numerator, denominator }, max: {…} }]`; value is an option name or `{ numerator, denominator }`
- `group`: `groupType: 'normal'|'checkable'`, `properties: [...]`; a checkable group's bool is saved under the group's `name`
- `color` / `color_alpha`: value is the OBS 0xAABBGGRR integer

## Tests

- `cd server/web/test && npm test` runs `run.mjs` (64 checks) and then `properties.mjs` (262 checks). All are green.
- `run.mjs` needs `npm ci` in `server/web-server` for its supervised-mode test. That was already the case before this lane.
- `SHOTS=dir node properties.mjs` saves screenshots.

**Screenshots, described:**
- **Desktop:** a centred 760 px modal over the void backdrop with its faint 32 px grid. A cyan/ink/magenta stripe runs across the top, and the title is in Chakra Petch Bold. Labels sit right-aligned in a 34% column and every control lines up in one column. The OK button has the OBS gradient (darkened so white text stays above 4.5:1). The Text source shows the font face, style, size, B/I/U/S toggles and a bold sample, then a multiline text box, and colour rows with a picker and an `#0B8FB0` hex box side by side.
- **Phone:** a full-screen sheet with labels above their controls and a sticky Defaults / Cancel / OK row of three equal 44 px buttons. The thumbnail scrolls with the form. In the Slide Show, the editable list rows have ↑ ↓ ✕ buttons of 44 px each, with Add files… and Add folder… below.

## Open items

- Rebase on W0 once `css/tokens.css` lands, and map the `--pf-*` fallbacks onto W0's real token names. At the moment they guess `--color-surface`, `--color-cyan`, `--font-display` and so on, falling back to `app.css`.
- W5 has to confirm the contract above (especially `replace`, `null` removes a key, and the `ListDirectory` shape). The adapter is one function, `propertiesApi()` in `properties-form.js`.
- Font faces: if the plugin can list the server's installed fonts, put them in `faces[]` on the font property.
