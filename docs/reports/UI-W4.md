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
    - The Advanced encoders' own settings (rate control, bitrate, keyframe interval, preset, profile) from the plugin's Properties schema (`GetPropertiesSchema` / `SetPropertiesSettings`, target encoder).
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
  - Switching is blocked while anything is live, with the reason.
  - Rename, duplicate, import and export show only when the plugin has them; rename and remove collection wait for CTD OBS's hooks. Every changing action is off while live.
- **Tests**
  - `server/web/test/settings.mjs`, run by `run.mjs`: 110 checks, 174 for the whole suite, all green.
  - axe-core WCAG 2.2 AA finds 0 serious or critical issues on every section, at phone and desktop sizes, and on the dialogs.
  - On a phone, every control is at least 44 px and there is no sideways scroll.
  - The suite also runs against an older plugin with no new vendor requests.

## CTD plugin requests in use (W5, ctd-obs-plugin #81)

The page detects the plugin with `GetKinds` and never probes a request that changes something. It uses:
- `GetKinds {target: "encoder"}` for the encoder pickers;
- `GetPropertiesSchema` and `SetPropertiesSettings {target: "encoder", outputName: "adv_stream" | "adv_file_output"}` for the Advanced encoders' settings, drawn by W6's form when it's present;
- `RenameProfile`, `DuplicateProfile`, `ExportProfile` and `ImportProfile` (exported files keep the key masked);
- `DuplicateSceneCollection`, `ExportSceneCollection` and `ImportSceneCollection`.

`fake-obs.mjs` answers them as documented; turn them off with `state.w4vendor = false`.

## Status (06:45)

- Merged into `ctd/f7-web`: #70 (Settings, Profiles, Scene Collections) and #82 (W0's per-lane files from #80, and the shell's wide drawer).
- W4's files: `js/panels/lanes/w4.js`, `css/lanes/w4.css` → `css/settings.css`, `test/fake/w4-settings.mjs`, `test/suites/w4-settings.mjs` → `test/settings.mjs`.
- With W6's #72 merged, Settings › Output draws the encoders' settings with W6's form; all W4 checks pass against it (W6: 639/639).
- Lit up already: W5's #81/#82 requests (named services, encoder settings, global config, profile and collection actions), gated on `GetCapabilities`. Rename and remove collection and ResetOutputs appear once CTD OBS ships Lucia's #75 hooks.

## Update (06:10)

- Built on the merged shell (#71, #76): stream keys use `ui.secretInput`, and dialogs use the shell's modals. Closing the Settings drawer with unapplied changes asks first.
- Named streaming services are picked by name, from the plugin's Properties schema for `rtmp_common`.
- Collection rename and remove are gated on `GetCapabilities.hooks`.
- Tests: 254/254; `ux-audit --strict` shows 0 serious.

## Gaps still open for W5 (W5 is doing these in a follow-up PR) (obs-websocket and the plugin can't do these yet)

| Need | Why | Until then |
|---|---|---|
| `GetGlobalConfig` / `SetGlobalConfig` `{items: [{section, name, value?}]}`, allowlisted (BasicWindow/SwapScenesMode, SceneDuplicationMode, EditPropertiesMode) | OBS's global Studio Mode options live in user.ini | rows hidden, with a note |
| Reset outputs after an Output mode change (OBSBasic::ResetOutputs) | switching Simple ↔ Advanced with SetProfileParameter takes effect only when OBS rebuilds its outputs | a note asks the user to restart the server if the encoder settings don't appear |
| Does `SetPropertiesSettings` on `adv_stream`'s encoder save `streamEncoder.json` / `recordEncoder.json`? | otherwise the change is lost at the next output reset or restart | asked W5 |
| Custom Output (FFmpeg) recording settings | the `ffmpeg_output` schema | a plain note if a profile uses it |

## Notes for other lanes

- **W0**: register the three panels with one import line each in `js/panels/index.js`. Call `panel.beforeLeave()` before switching away from Settings; `ctx.ui.toast/confirm/closePanel` are used when present. The CSS uses the Part 3 token names (`--bg`, `--bg-elev`, `--accent`, `--border-control`, `--brand-gradient`, `--font-*`).
- **W7**: read `ctd-obs-web.prefs` (`confirmStartStream`, `confirmStopRecord`, `studioDoubleClick`; `confirmStopStream` is always true) and listen for `window` `ctd:prefs`.
- **W3**: your Audio settings save on change; Settings shows them as they are. If you add `dirty/apply/reset`, Settings can put them behind Apply.
- **W6**: Settings › Output imports `../ui/properties-form.js` and calls `createPropertiesForm(obs, {target: "encoder", outputName}, {t, onChange, onError})`. It uses `dirty`, `revert()` (on Cancel), `settle()` (on Apply) and `destroy()`. Without the form, plain fields are drawn from the same schema.

## Not done / blocked

- Nothing is blocked. The gap rows above light up in the UI when W5 ships them, with no page change if the names match.
- I couldn't force-push a rebase, so the branch merges `ctd/f7-web` in instead.
