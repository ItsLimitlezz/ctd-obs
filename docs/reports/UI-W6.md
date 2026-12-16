# UI-W6: Properties form and dialogs (2026-12-16)

Lane W6. Branch `ui/w6-properties-form`, PR #72 into `ctd/f7-web`, up to date with it after W0's #71 / #76 / #80 and W4's #70. W8 OK, Lucia approved; it merges once CI is green.

## Status

- Usable and green: `run.mjs` 114/114, `properties.mjs` 282/282 (desktop 1440×900 and phone 390×844, under the page's CSP).
- It follows **W5's final contract** (ctd-obs-plugin PR `ui/w5-properties-schema`, docs/api.md) and **W8's checklist** (docs/ctd/web-ui-review.md, row W-9).

## Files

| File | What |
|---|---|
| `js/ui/properties-form.js` | The renderer; keeps `ctx.ui.propertiesForm`. `propertiesApi()` is the only place the vendor requests are named |
| `js/ui/properties-dialog.js` | Dialogs on the shell's `modal()` and the helpers below |
| `js/ui/file-picker.js` | `pickPath(api, opts)`: file / folder / save, over `ListDirectory` |
| `js/ui/lanes/w6.js` | W6's `ctx.ui` exports (W0's lane layout, #80) |
| `css/lanes/w6.css` | Styles, tokens only |
| `js/panels/source-properties.js` | Optional nav panel listing the inputs (not registered) |
| `test/fake/w6-properties.mjs` | Fake plugin (W5 #81/#82 contract). It answers for its own objects and hands the rest to `next` |
| `test/suites/w6-properties.mjs` | Suite run by `run.mjs`: desktop + phone, real page under its CSP, axe on every dialog (310 checks) |
| `test/fake-obs.mjs` | One shared line: plugin handlers get the handler they replace as `next` |

## API (on `ctx.ui`)

```js
ui.openSourceProperties(ctx, sourceName)                     // → 'ok' | 'cancel'
ui.openFilterProperties(ctx, sourceName, filterName)
await ui.mountFilterProperties(el, ctx, sourceName, filterName)  // inline; controller: settle/revert/resetDefaults/destroy
ui.openTransitionProperties(ctx, transitionName)
ui.openEncoderProperties(ctx, { outputName, audioTrack })
ui.openServiceProperties(ctx, { name })                      // {} = the current stream service
ui.openOutputProperties(ctx, outputName)
await ui.mountPropertiesForm(el, ctx, { target, ... })
```

## How it behaves

- **Changes:** debounced (text 400 ms, numbers 150 ms) and batched into `SetPropertiesSettings`. The form re-renders from every answer, keeping focus, caret, scroll and anything still being typed.
- **`deferUpdate`:** nothing is sent until OK. Meanwhile `GetPropertiesSchema { target, kind, settings }` (kind mode) refreshes the properties, so visibility and lists still follow the form.
- **Defaults** sends `defaults`. **Cancel**, Esc and ✕ send the settings the form opened with.
- **Secrets:**
  - A masked value is never placed in the DOM: the field is empty with the placeholder "Saved. Type to replace it".
  - Show/Hide reveals what you typed.
  - For the service `key`, Show calls `RevealStreamKey`. Other saved secrets can only be replaced.
- **Errors:** "`<prop>` is outside the server's folders" (or any error that starts with a property name) shows under that field with `aria-invalid`. OK stays blocked while it's there.

**Cancel / OK / Defaults (W5 #82):** the form opens with `beginEdit`, Cancel sends `revertEdit` (an exact revert, secrets included), OK sends `endEdit`, and Defaults sends the defaults with `replace: true`. Typed secrets are only sent on OK. Each property's main control carries `data-key="<object>-<property>"` (the Settings convention).

## Open items

1. ~~**A secret can't be reverted on Cancel.**~~ Solved by W5's edit snapshots (#82). Cancel resends the opening settings, but a saved secret reads back as the mask, which the plugin ignores. So if you type over a stream key and then Cancel, the key stays changed. Asked W5 for a fix: a per-key restore, or keeping the old value server-side for a revert.
2. **Frame-rate value shape:** I write `{ option }` for a preset and `{ numerator, denominator }` for a custom rate, and read a bare string too. W5 to confirm what `obs_data` round-trips.
3. **`ListDirectory` `filter`:** I send the patterns as a space-separated string (`"*.png *.jpg"`), and the picker also filters on the client side.
4. **Font faces:** if the plugin can list the server's installed fonts, put them in `faces[]` on the font property.
