# UI W3: Audio Mixer and Advanced Audio Properties (2026-12-16)

PR: https://github.com/ItsLimitlezz/ctd-obs/pull/67 (`ui/w3-audio` into `ctd/f7-web`). Status: first PR open, tests green (`node test/audio.mjs`).

## Done
- `js/panels/mixer.js`: mixer panel, meters with peak hold and CLIP, dB faders, mute, gear menu, layout toggle, hide / show all.
- `js/panels/advanced-audio.js`: Advanced Audio Properties panel and dialog; `mountAudioSettings` / `audioSettings` for W4.
- `css/audio.css`, `fake-obs.mjs` audio requests and events, `test/audio.mjs`.

## Open items and assumptions
1. Mono is not an obs-websocket 5 request. The UI calls CTD vendor `GetInputMono` / `SetInputMono` and listens for `ctd:InputMonoChanged`. The plugin side needs building (CTO to assign); until then the column hides itself.
2. Properties / Filters menu items need `ctx.ui.openPanel(id, { inputName })` from W0's shell (ids `properties`, `filters`). They are left out when it is missing.
3. Hidden inputs, layout and meter decay are stored per browser (localStorage), as obs-websocket has no "hidden in mixer" flag.
4. Sample rate and channels are written to the profile with `SetProfileParameter`; OBS applies them on next start, and the UI says so.
5. Styles use private `--mx-*` properties with Night Stage fallbacks. W0's tokens were not in `ctd/f7-web` yet; remap when it lands. `ctx.t` is used through a guarded wrapper (English text is the key).
6. `app.js`'s old mixer is untouched; W0 replaces it.
7. `run.mjs` has one failure on the base too: `ws` is not installed for `server/web-server` in this sandbox.
