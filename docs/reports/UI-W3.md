# UI W3: Audio Mixer and Advanced Audio Properties (2026-12-16)

PR: https://github.com/ItsLimitlezz/ctd-obs/pull/67 (`ui/w3-audio` into `ctd/f7-web`). Status: W8 OK, mergeable and clean, waiting on green CI and Lucia's merge.

## Done
- `js/panels/mixer.js`: the Audio Mixer dock (replaces W0's basic one, same `#mixer .strip[data-input]` hooks). Per input: two-channel canvas meter (peak hold, latched CLIP button), a native `input[type=range]` fader on OBS's taper from -inf to +26 dB (arrows step in dB, Home/End, double-click or Enter to type a value), mute with icon + label + colour, a gear menu (Properties from W6, Filters/Copy/Paste Filters from W2, Rename, Hide, Advanced Audio Properties), a horizontal/vertical layout toggle, and Hidden (n) / Show all. One requestAnimationFrame loop for all meters; it stops when they are silent.
- `js/panels/advanced-audio.js`: Advanced Audio Properties as a nav panel (volume dB and %, mono, balance, sync offset, tracks 1-6, monitoring read-only with "No speakers on a server: monitoring is off."), and `mountAudioSettings` (sample rate, channels, meter decay; global audio devices as "Not on a server") which W4's Settings > Audio embeds.
- `css/panels/audio.css` (tokens only), `css/lanes/w3.css`, `js/panels/lanes/w3.js`, `test/fake/w3-audio.mjs`, `test/suites/w3-audio.mjs`. One edit to a shared file: the core mixer checks in `test/run.mjs` (accepted by W0).

## Checks
`node test/run.mjs`: 1061 passed here; the one failure is the `ws` package missing for `server/web-server` in the sandbox. `ux-audit --strict`: 0 serious or critical. `w10.mjs` 93/0, `settings.mjs` 133/0. 16 inputs at 50 Hz: no layout reads, no long frames.

## Follow-up PR (agreed with W8)
1. Lock volume per input. 2. Hide all / unhide all. 3. dB / % switch. 4. 24 px checkboxes for Mono and the tracks in Advanced Audio.

## Notes
- Mono is not in obs-websocket 5. The UI uses the CTD plugin's `GetInputMono` / `SetInputMono` and `InputMonoChanged` (W5, ctd-obs-plugin PR #82) and hides the column if the request is missing.
- Hidden inputs, layout and meter decay are stored per browser (localStorage).
- Sample rate and channels are written with `SetProfileParameter` and apply on the next CTD OBS start.
