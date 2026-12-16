# UI-W4 report: Settings window, Profiles, Scene Collections (2026-12-16)

Lane W4 of the CTD OBS Web parity work. PR: **#70** `ui/w4-settings` → `ctd/f7-web`. Status: **ready for review**.

## Done

- **Settings window** (`server/web/js/panels/settings.js` + `settings-*.js`, `css/settings.css`)
  - Seven sections: General, Stream, Output, Audio, Video, Hotkeys, Advanced. Tabs on a desktop; list → detail on a phone.
  - Apply / OK / Cancel like OBS. Unsaved changes are marked; leaving asks Apply / Discard / Keep editing (`panel.beforeLeave()` for the shell, `beforeunload` for the tab).
  - Inline validation in plain words.
  - Sections OBS locks while live are read-only, with a banner naming what is live.
  - **Stream**: Custom, WHIP and the current named service, plus auth.
    - The key is masked and shows only while "Hold to show" is held. It never reaches a log, toast or title.
    - Relay Pro Max (`supervised`) locks the target and says that CTD Relay sends the show on.
  - **Output**
    - Simple and Advanced modes.
    - Recording path through `Get/SetRecordDirectory`; format, quality, encoder and the six tracks (saved as a bitmask); replay buffer.
    - The Advanced encoder's own settings (rate control, bitrate/CRF, keyframe interval, preset, profile, tune) through W5's proposed requests.
  - **Video**: canvas size, output size, downscale filter, FPS (exact NTSC fractions).
  - **Advanced**: colour format, space and range, SDR/HDR levels (applied with a video reset); filename format, overwrite, stream delay and auto-reconnect. Process priority shows as "not on a server".
  - **General**
    - The theme is fixed to CTD Night.
    - The page's confirmations live in `localStorage` key `ctd-obs-web.prefs` and fire a `ctd:prefs` event; stop-stream always confirms.
    - Studio Mode double-click, and OBS's global swap/duplicate options through W5.
  - **Audio** embeds W3's `mountAudioSettings` (`advanced-audio.js`, #67), with a fallback until it merges.
  - **Hotkeys**: "not on a server", pointing at `?`.
- **Profiles / Scene Collections** (`profiles.js`, `collections.js`, shared `settings-namedlist.js`)
  - List, switch, new, and Remove profile (with a confirmation).
  - Switching is blocked while live, with the reason. Profiles are blocked while any output is on; collections while streaming or recording.
  - Rename, duplicate, import, export and Remove collection show only when the plugin lists them in `GetCapabilities`.
- **Tests**
  - `server/web/test/settings.mjs`, run by `run.mjs`: 105 checks, 169 for the whole suite, all green.
  - axe-core WCAG 2.2 AA finds 0 serious or critical issues on every section, at phone and desktop sizes, and on the dialogs.
  - On a phone, every control is at least 44 px and there is no sideways scroll.
  - The suite also runs against an older plugin with no new vendor requests.

## Vendor-request gaps for W5 (obs-websocket can't do these)

The page hides each control until the plugin has the request, so nothing is broken either way. `fake-obs.mjs` implements them as proposed (switch off with `state.w4vendor = false`).

| Request | Data → answer | For |
|---|---|---|
| `GetCapabilities` | → `{requests: [names]}` | lets the page show rename, remove and the other changing actions without probing them |
| `GetEncoderList` | → `{encoders: [{id, name, codec, type: video\|audio}]}` | encoder pickers (GPU encoders only when present) |
| `GetOutputEncoderSettings` | `{output: stream\|record}` → `{encoderId, settings}` | Advanced encoder settings (streamEncoder.json / recordEncoder.json) |
| `SetOutputEncoderSettings` | `{output, encoderId, settings}` | same, refused while outputs are active |
| `GetStreamServiceList` | → services.json names + servers | picking a named service (Twitch, YouTube…) by name |
| `GetGlobalConfig` / `SetGlobalConfig` | `{items: [{section, name, value?}]}`, allowlist | BasicWindow/SwapScenesMode, SceneDuplicationMode, EditPropertiesMode (and later WarnBeforeStarting/StoppingStream if the desktop's prompts should follow) |
| `RenameProfile` / `DuplicateProfile` | `{name, newName}` | Profiles |
| `ExportProfile` / `ImportProfile` | `{name}` → `{fileName, mimeType, data(base64 zip)}` / `{name, fileName, data}` | Profiles |
| `RemoveSceneCollection` | `{name}` | Collections (switch away first if current) |
| `RenameSceneCollection` / `DuplicateSceneCollection` | `{name, newName}` | Collections |
| `ExportSceneCollection` / `ImportSceneCollection` | as profiles, JSON | Collections |

Also not on the page yet: the "Custom Output (FFmpeg)" recording type's settings, which get a plain note if a profile uses it. That needs a GetPropertiesSchema for the ffmpeg output, or the W6 form.

## Notes for other lanes

- **W0**: register the three panels with one import line each in `js/panels/index.js`. Call `panel.beforeLeave()` before switching away from Settings; `ctx.ui.toast/confirm/closePanel` are used when present. The CSS uses the Part 3 token names (`--bg`, `--bg-elev`, `--accent`, `--border-control`, `--brand-gradient`, `--font-*`).
- **W7**: read `ctd-obs-web.prefs` (`confirmStartStream`, `confirmStopRecord`, `studioDoubleClick`; `confirmStopStream` is always true) and listen for `window` `ctd:prefs`.
- **W3**: your Audio settings save on change; Settings shows them as they are. If you add `dirty/apply/reset`, Settings can put them behind Apply.
- **W6**: the encoder settings use built-in fields for x264, plus generic fields for other encoders. They can switch to your form, from `GetPropertiesSchema {kind: "encoder"}`, once it's merged.

## Not done / blocked

- Nothing is blocked. The gap rows above light up in the UI when W5 ships them, with no page change if the names match.
- I couldn't force-push a rebase, so the branch merges `ctd/f7-web` in instead.
