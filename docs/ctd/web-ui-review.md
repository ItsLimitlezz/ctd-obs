# CTD OBS Web: review checklists (OBS parity, UX and brand)

Lane W8 (UX and brand quality), 2026-12-16. This is the checklist every CTD OBS Web PR (base `ctd/f7-web`) and every
Relay Pro Max `/obs/` screen (relay-pro, base `max`) is reviewed against.

Juan's bar, verbatim: *"make sure the UI is clean, makes sense and is easy to use. It must have all the funtionality of
obs too. Also must be on brand".*

The **brand source of truth** is the hub, CTD-Software-Suite: `CONVENTIONS.md` § "Branding & icons", `Logo/`,
`Icons/OBS/`. Relay's `relay/web/src/styles.css` already implements the Night tokens. Part 3 lists the tokens both
products should share.

How to read Part 1:

- **Lane**: who builds it. W0 shell and design system · W1 scenes, sources, transforms · W2 filters · W3 audio ·
  W4 settings, profiles, collections · W5 plugin properties schema and parity vendor requests · W6 properties form ·
  W7 controls, transitions, stats, logs.
- **Server?** says whether it belongs on a headless server:
  - **Yes**: build it.
  - **Adapt**: build it, but its desktop meaning changes on a server (said how).
  - **Not on a server**: leave it out *and* say so in the UI where an OBS user would look for it (see U-9).
- **API** names what obs-websocket 5 offers. "W5" means a CTD vendor request is needed, because obs-websocket has no
  request for it.
- **Status**: W8 fills this in as PRs land: ☐ not started · ◐ partial · ☑ done and reviewed · — not on a server.

---

## Part 1. OBS 33 parity

### 1.1 Main window: docks

| # | OBS feature | Lane | Server? | API | Status |
|---|---|---|---|---|---|
| D-1 | **Scenes** dock: list, select (program or preview in Studio Mode), add `+`, remove `−`, move up/down, drag reorder | W1 | Yes | Get/SetCurrentProgramScene, Get/SetCurrentPreviewScene, CreateScene, RemoveScene, SetSceneName; reorder needs W5 | ☐ |
| D-2 | Scenes dock grid mode (tiles) | W1 | Yes (phone-friendly) | client | ☐ |
| D-3 | **Sources** dock: list for current scene, add `+` (source type menu: new or add existing), remove, properties ⚙, filters, move up/down, drag reorder, eye (visibility), lock | W1 | Yes | GetSceneItemList, CreateInput, CreateSceneItem, RemoveSceneItem, SetSceneItemIndex, SetSceneItemEnabled, SetSceneItemLocked, GetInputKindList | ☐ |
| D-4 | Sources dock: groups (expand/collapse, nested items) | W1 | Yes | GetGroupList, GetGroupSceneItemList; creating a group needs W5 | ☐ |
| D-5 | **Audio Mixer** dock: per-source meter (peak, magnitude, input peak), fader in dB, mute, ⚙ menu; horizontal/vertical layout | W3 | Yes | InputVolumeMeters event, SetInputVolume, SetInputMute | ☐ |
| D-6 | **Scene Transitions** dock: transition picker, `+`/`−`/⚙ (add, remove, rename, properties), duration | W7 | Yes | Get/SetCurrentSceneTransition, SetCurrentSceneTransitionDuration, SetCurrentSceneTransitionSettings, GetSceneTransitionList; add/remove need W5 | ☐ |
| D-7 | **Controls** dock: Start/Stop Streaming, Start/Stop Recording (+ pause, split, chapter), Start Replay Buffer (+ save), Start Virtual Camera, Studio Mode, Settings, Exit | W7 | Adapt: virtual camera is not on a server; Exit becomes "Sign out" | StartStream, StopStream, StartRecord, StopRecord, PauseRecord, ResumeRecord, SplitRecordFile, CreateRecordChapter, Start/Stop/SaveReplayBuffer | ☐ |
| D-8 | **Stats** dock: CPU, memory, disk, FPS, render/encode lag, missed/skipped frames, per-output dropped frames, bitrate, total data; Reset | W7 | Yes | GetStats, GetStreamStatus, GetRecordStatus, GetOutputStatus | ☐ |
| D-9 | **Media controls** (media source in the preview): play/pause, restart, stop, next/prev, seek bar, time | W7 | Yes | TriggerMediaInputAction, GetMediaInputStatus, SetMediaInputCursor, OffsetMediaInputCursor | ☐ |
| D-10 | Custom browser docks | — | Not on a server (no CEF in v1) | — | — |
| D-11 | CTD docks: **CTD Relay** (pairing, profile), **Feeds and sync** | W0 (existing) | Yes | CTD vendor requests | ◐ |
| D-12 | Dock layout: lock docks, reset docks, show/hide each dock | W0 | Adapt: show/hide panels, remembered per browser | client | ☐ |

### 1.2 Main window: preview and program

| # | OBS feature | Lane | Server? | API | Status |
|---|---|---|---|---|---|
| P-1 | Program monitor (live picture) | W0 | Yes (screenshots at a few fps) | GetSourceScreenshot | ◐ |
| P-2 | Studio Mode: preview + program, Transition button, quick transitions, T-bar, swap scenes, duplicate scene | W7 | Yes | SetStudioModeEnabled, TriggerStudioModeTransition, SetTBarPosition | ◐ |
| P-3 | Vertical canvas monitor (CTD) | W0 | Yes | CTD vendor requests | ◐ |
| P-4 | **Edit sources on the preview**: select, drag to move, corner/edge handles to scale, Alt-drag crop, rotation, snapping, red bounding box | W1 | Yes | Get/SetSceneItemTransform | ☐ |
| P-5 | Preview context menu: Enable Preview, Lock Preview, Preview Scaling (canvas, window, output), Projector, Screenshot | W1 | Adapt: projectors are not on a server; Screenshot downloads the image to the browser | SaveSourceScreenshot / GetSourceScreenshot | ☐ |
| P-6 | Safe areas, spacing helpers | W1 | Yes | client | ☐ |
| P-7 | Multiview | W7 | Adapt: a grid of scene screenshots in the page | GetSourceScreenshot ×N | ☐ |

### 1.3 Menus

**File**

| # | Item | Lane | Server? | Notes | Status |
|---|---|---|---|---|---|
| M-F1 | Show Recordings | W7 | Adapt: a list of files in `/recordings` with download | needs W5 (file list); GetRecordDirectory | ☐ |
| M-F2 | Remux Recordings | W7 | Adapt: remux a server file | needs W5 | ☐ |
| M-F3 | Settings | W4 | Yes | see 1.4 | ☐ |
| M-F4 | Show Settings Folder / Show Profile Folder | — | Not on a server | — | — |
| M-F5 | Always On Top | — | Not on a server | — | — |
| M-F6 | Exit | W0 | Adapt: "Sign out" | — | ◐ |

**Edit**

| # | Item | Lane | Server? | Notes | Status |
|---|---|---|---|---|---|
| M-E1 | Undo / Redo | W1 | Yes, at least for scene/source edits | client-side history; desktop undo is not in obs-websocket | ☐ |
| M-E2 | Copy / Paste (reference) / Paste (duplicate) sources | W1 | Yes | client clipboard + CreateSceneItem / DuplicateSceneItem / CreateInput | ☐ |
| M-E3 | Copy Filters / Paste Filters | W2 | Yes | GetSourceFilterList + CreateSourceFilter | ☐ |
| M-E4 | Transform submenu (see C-S5) | W1 | Yes | — | ☐ |
| M-E5 | Order: Move Up / Down / To Top / To Bottom | W1 | Yes | SetSceneItemIndex | ☐ |
| M-E6 | Lock Preview | W1 | Yes | client | ☐ |
| M-E7 | Preview Scaling | W1 | Yes | client | ☐ |
| M-E8 | Advanced Audio Properties | W3 | Yes | see W-7 | ☐ |

**View**

| # | Item | Lane | Server? | Notes | Status |
|---|---|---|---|---|---|
| M-V1 | Fullscreen Interface | W0 | Adapt: browser fullscreen | Fullscreen API | ☐ |
| M-V2 | Docks submenu (show/hide, lock, reset) | W0 | Adapt | client | ☐ |
| M-V3 | Toolbars: Scene Collection / Source toolbar / Status bar | W0 | Adapt: status bar = header stats | client | ☐ |
| M-V4 | Multiview (Windowed) | W7 | Adapt (P-7) | — | ☐ |
| M-V5 | Stats | W7 | Yes (D-8) | — | ☐ |

**Docks**: the same items as M-V2, W0.

**Profile**

| # | Item | Lane | Server? | API | Status |
|---|---|---|---|---|---|
| M-P1 | Switch profile (list) | W4 | Yes | GetProfileList, SetCurrentProfile | ☐ |
| M-P2 | New / Remove | W4 | Yes | CreateProfile, RemoveProfile | ☐ |
| M-P3 | Duplicate / Rename | W4 | Yes | needs W5 | ☐ |
| M-P4 | Import / Export | W4 | Adapt: upload/download a zip | needs W5 | ☐ |

**Scene Collection**

| # | Item | Lane | Server? | API | Status |
|---|---|---|---|---|---|
| M-C1 | Switch collection | W4 | Yes | GetSceneCollectionList, SetCurrentSceneCollection | ☐ |
| M-C2 | New | W4 | Yes | CreateSceneCollection | ☐ |
| M-C3 | Duplicate / Rename / Remove | W4 | Yes | needs W5 | ☐ |
| M-C4 | Import / Export (JSON) | W4 | Adapt: upload/download | needs W5 | ☐ |
| M-C5 | Show Missing Files | W4 | Yes (paths on the server) | needs W5 | ☐ |

**Tools**

| # | Item | Lane | Server? | Notes | Status |
|---|---|---|---|---|---|
| M-T1 | Auto-Configuration Wizard | W4 | Adapt: the bandwidth test and encoder pick still make sense; the "for recording" path does too | needs W5 | ☐ |
| M-T2 | Output Timer (stop stream/record after N) | W7 | Yes | client timer or W5 | ☐ |
| M-T3 | Scripts | — | Not in v1 (a script runs code on the server: security review first) | — | — |
| M-T4 | WebSocket Server Settings | — | Not on a server (the page *is* the websocket client; the password is set by the image) | — | — |
| M-T5 | Captions (where available) | — | Not on a server (Windows only) | — | — |
| M-T6 | CTD Relay (the dock's settings) | W0 | Yes | D-11 | ◐ |

**Help**

| # | Item | Lane | Server? | Notes | Status |
|---|---|---|---|---|---|
| M-H1 | Help portal / website / Discord | W0 | Adapt: one Help link (CTD docs) | — | ☐ |
| M-H2 | Log files: Show / Upload current / Upload last / View current log | W7 | Adapt: **View current log** in the page (secrets redacted); "Upload" means download | needs W5 | ☐ |
| M-H3 | Crash reports | — | Not on a server (container logs) | — | — |
| M-H4 | Check for updates | — | Not on a server (image updates) | — | — |
| M-H5 | About (version, licences, source) | W0 | Yes (GPL notice and source link) | GetVersion | ◐ |
| M-H6 | Release notes / What's new | — | Not needed | — | — |

### 1.4 Windows and dialogs

| # | Window | Lane | Server? | API | Status |
|---|---|---|---|---|---|
| W-1 | **Settings › General**: language, theme, output confirmations (confirm start/stop streaming and recording), auto-record when streaming, keep recording when stream stops, replay buffer with stream, snapping, overflow, multiview layout, system tray | W4 | Adapt: the confirmations, auto-record and snapping options are kept; theme, tray and language are page settings or dropped | Get/SetProfileParameter; global config needs W5 | ☐ |
| W-2 | **Settings › Stream**: service, server, stream key (masked, with reveal), use auth, bandwidth test mode | W4 | Yes | Get/SetStreamServiceSettings | ◐ |
| W-3 | **Settings › Output**: Simple and Advanced; streaming encoder and its settings, rescale, audio track; recording path, format, encoder, tracks, split; replay buffer; audio track bitrates | W4 (+W6 encoder props) | Yes | Get/SetProfileParameter; encoder properties need W5 | ☐ |
| W-4 | **Settings › Audio**: sample rate, channels, global devices (Desktop/Mic: not on a server), meter decay, peak meter type, monitoring device, push-to-talk | W4 | Adapt: devices and monitoring are not on a server; rate, channels and meters are kept | profile params | ☐ |
| W-5 | **Settings › Video**: base canvas, output (scaled) resolution, downscale filter, FPS (common/integer/fractional) | W4 | Yes | Get/SetVideoSettings | ☐ |
| W-6 | **Settings › Hotkeys** | W4/W7 | Adapt: "Trigger" buttons for each hotkey; keyboard shortcuts in the page | GetHotkeyList, TriggerHotkeyByName | ☐ |
| W-7 | **Settings › Accessibility** (selection colours) / **Appearance** | W0 | Adapt: page colours meet AA already; reduced-motion respected | client | ☐ |
| W-8 | **Settings › Advanced**: process priority, color format/space/range, SDR white level, recording filename format, overwrite, replay buffer prefix/suffix, stream delay (+ preserve cutoff), auto-reconnect (retry delay, max retries), network bind IP, dynamic bitrate, new networking code, low-latency mode | W4 | Yes (except process priority, which is Windows only) | profile params + W5 | ☐ |
| W-9 | **Properties** window for every source, filter and transition (all OBS property kinds: bool, int, float, text, path, list, color, font, button, editable list, frame rate, group) with live preview | W6 (schema W5) | Yes; "path" is a server path, with a file picker over the server's media folder | GetInputSettings, SetInputSettings, GetInputPropertiesListPropertyItems, PressInputPropertiesButton; full schema needs W5 | ☐ |
| W-10 | **Filters** window: audio/video filters and effect filters lists, add/remove/rename/reorder/enable, properties pane, preview | W2 (+W6) | Yes | GetSourceFilterList, CreateSourceFilter, RemoveSourceFilter, SetSourceFilterName, SetSourceFilterIndex, SetSourceFilterEnabled, SetSourceFilterSettings, GetSourceFilterKindList | ☐ |
| W-11 | **Edit Transform** window: position, rotation, size, alignment, bounding box type/alignment/size, crop, crop to bounds | W1 | Yes | Get/SetSceneItemTransform | ☐ |
| W-12 | **Advanced Audio Properties**: name, volume (dB/%), mono, balance, sync offset, monitoring, tracks 1-6, active only | W3 | Adapt: monitoring is not on a server | SetInputVolume, SetInputAudioBalance, SetInputAudioSyncOffset, SetInputAudioTracks, SetInputAudioMonitorType | ☐ |
| W-13 | Projectors (fullscreen/windowed: preview, program, source, scene, multiview) | — | Not on a server. Nearest equivalent: open the monitor in its own browser tab | — | — |
| W-14 | Interact (browser source) | — | Not on a server in v1 (no CEF) | — | — |
| W-15 | Rename dialogs (scene, source, filter, transition) | W1/W2/W7 | Yes: inline edit, Enter saves, Esc cancels | SetSceneName, SetInputName, SetSourceFilterName | ☐ |
| W-16 | Remove confirmation dialogs | W0 component | Yes | — | ☐ |
| W-17 | Missing Files dialog | W4 | Yes | needs W5 | ☐ |
| W-18 | Auto-Config Wizard | W4 | Adapt (M-T1) | — | ☐ |
| W-19 | Log viewer | W7 | Adapt (M-H2) | needs W5 | ☐ |
| W-20 | Scene/transition override ("Show/Hide transition" for items; per-scene transition override) | W7 | Yes | SetSceneSceneTransitionOverride; item show/hide transitions need W5 | ☐ |
| W-21 | Sign in (CTD) | W0 | Yes | obs-websocket auth | ◐ |

### 1.5 Context menus

**Scenes list (right-click / long-press)**

| # | Action | Lane | Server? | Status |
|---|---|---|---|---|
| C-SC1 | Add, Duplicate, Rename, Remove | W1 | Yes | ☐ |
| C-SC2 | Order: Move Up / Down / Top / Bottom | W1 | Yes (W5 for reorder) | ☐ |
| C-SC3 | Filters (scene filters), Copy Filters, Paste Filters | W2 | Yes | ☐ |
| C-SC4 | Projector (fullscreen/windowed) | — | Not on a server | — |
| C-SC5 | Screenshot (scene) | W1 | Adapt: download | ☐ |
| C-SC6 | Show in Multiview | W7 | Adapt (P-7) | ☐ |
| C-SC7 | Transition override (per scene: transition + duration) | W7 | Yes | ☐ |
| C-SC8 | Grid mode / list mode | W1 | Yes | ☐ |

**Sources list and preview item**

| # | Action | Lane | Server? | Status |
|---|---|---|---|---|
| C-S1 | Add (+ type menu), Copy, Paste (reference), Paste (duplicate) | W1 | Yes | ☐ |
| C-S2 | Copy Filters, Paste Filters, Filters | W2 | Yes | ☐ |
| C-S3 | Rename, Remove | W1 | Yes | ☐ |
| C-S4 | Order (up, down, top, bottom) | W1 | Yes | ☐ |
| C-S5 | Transform: Edit Transform, Copy/Paste Transform, Reset, Rotate 90° CW / 90° CCW / 180°, Flip Horizontal / Vertical, Fit to screen, Stretch to screen, Center to screen, Center vertically / horizontally | W1 | Yes | ☐ |
| C-S6 | Hide in Mixer | W3 | Yes (W5 if not exposed) | ☐ |
| C-S7 | Deinterlacing (mode, field order) | W1 | Yes (needs W5) | ☐ |
| C-S8 | Scale Filtering (disable, point, bicubic, bilinear, lanczos, area) | W1 | Yes (needs W5) | ☐ |
| C-S9 | Blending Mode / Blending Method | W1 | Yes | SetSceneItemBlendMode; method needs W5 | ☐ |
| C-S10 | Show Transition / Hide Transition | W7 | Yes (needs W5) | ☐ |
| C-S11 | Resize output (source size) | W4 | Yes | SetVideoSettings | ☐ |
| C-S12 | Projector (source) | — | Not on a server | — |
| C-S13 | Screenshot (source) | W1 | Adapt: download | ☐ |
| C-S14 | Interact | — | Not on a server (v1) | — |
| C-S15 | Properties | W6 | Yes | ☐ |
| C-S16 | Group Selected Items / Ungroup | W1 | Yes (needs W5) | ☐ |
| C-S17 | Lock, Visible (eye) | W1 | Yes | ☐ |
| C-S18 | Source colour tag (OBS 30+) | W1 | Yes (needs W5) | ☐ |
| C-S19 | Multi-select (Shift/Ctrl click) | W1 | Yes | ☐ |

**Audio mixer channel (⚙ / right-click)**

| # | Action | Lane | Server? | Status |
|---|---|---|---|---|
| C-A1 | Unhide All, Hide | W3 | Yes | ☐ |
| C-A2 | Rename, Filters, Copy/Paste Filters, Properties | W3/W2/W6 | Yes | ☐ |
| C-A3 | Lock Volume | W3 | Yes (client) | ☐ |
| C-A4 | Advanced Audio Properties | W3 | Yes | ☐ |
| C-A5 | Vertical layout | W3 | Yes | ☐ |
| C-A6 | Monitor (headphones) toggle | — | Not on a server (no speakers); hide the button and mention it in Advanced Audio Properties | — |

**Transitions**

| # | Action | Lane | Server? | Status |
|---|---|---|---|---|
| C-T1 | Add, Remove, Rename, Properties | W7 | Yes (W5 for add/remove/rename) | ☐ |
| C-T2 | Quick transitions (Studio Mode) | W7 | Yes | ☐ |

**Status bar**

| # | Item | Lane | Server? | Status |
|---|---|---|---|---|
| S-1 | Stream state, duration, dropped frames %, kb/s, CPU, FPS, record state + duration, disk space warning, reconnecting countdown | W7 | Yes | ◐ |

### 1.6 Sources that do and don't belong on a server

Show these in the "Add source" menu: Image, Image Slide Show, Media Source, VLC Video Source (if built), Color Source,
Text (FreeType 2), Scene, Group, CTD Live, CTD Relay Feed, and any plugin source the server has loaded. Leave out, or
show greyed out with *"Not on a server"*: Display Capture, Window Capture, Game Capture, Video Capture Device, Audio
Input/Output Capture, Application Audio Capture, macOS Screen Capture, Browser (v1: no CEF). The list comes from
`GetInputKindList`, so this is mostly automatic. The greyed entries exist so an OBS user isn't left wondering where
the source went.

---

## Part 2. UX and brand acceptance

Every item must pass on **phone 390×844** and **desktop 1440×900**, on the Night (dark) theme. "Fail" on any **bold**
item blocks merge.

### 2.1 Brand (Night Stage)

| # | Check |
|---|---|
| **B-1** | **Tokens, not hex.** Colours come from the shared tokens (Part 3). No stray hex in panel CSS. |
| **B-2** | **Void ground.** The page background is `void` `#04070C`. Panels are `surface` `#08111A` / `raised` `#0B1821`. Text is `ink` `#F2FBFF`. Not `#0b0d12` / `#e6e9f2` (the old F7 shell). |
| B-3 | Faint grid: the void shows the Night Stage grid (`#0B1821` lines on a 64px pitch, low opacity) behind the header or the sign-in screen. It must not sit behind dense controls. |
| B-4 | Stripe: the cyan / ink / magenta corner stripe (`#39E7FF` / `#F2FBFF` / `#FF00B8`) appears once, in the header or the sign-in card. It is decoration only. |
| **B-5** | **OBS gradient** `#0B8FB0 → #C2008C` is the product accent: on the wordmark/app mark and the primary brand moments (sign-in button, the active-tab underline). It is not the cyan→pink `#22d3ee → #e879f9` of the old shell. |
| **B-6** | **Logo.** The CTD wordmark is from the hub `Logo/White.svg` (inline SVG or a copied file), not typed text. The favicon/app icon is `Icons/OBS/OBS Dark.svg` (or a crop of its mark). |
| **B-7** | **Type.** Display (wordmark lockup, page and dialog titles, dock titles) is **Chakra Petch Bold**, self-hosted woff2 (CSP is `'self'`), with the OFL licence in NOTICES. Body and controls use a clean sans: **Space Grotesk**, falling back to `system-ui`. Monospace (**Space Mono**) is for **numbers only**: timecode, dB, kb/s, fps, %, resolution. Use `font-variant-numeric: tabular-nums` so numbers don't jitter. |
| B-8 | Corners are square or 4px; depth comes from hard 1px lines and offsets, not blur shadows (matches Relay). |
| B-9 | Cyan is for focus, selection and the primary action. **Magenta is the on-air colour only**: never a decorative magenta on a non-live element. |
| B-10 | Iconography: one icon set, a single stroke weight, drawn at 16/20px, `currentColor`. No emoji as icons. |
| B-11 | Naming in copy: "CTD OBS" (the app), "CTD OBS Web" (the page), "CTD Relay". OBS terms are kept exactly so OBS users find things: Scenes, Sources, Audio Mixer, Scene Transitions, Controls, Studio Mode, Filters, Properties. |

### 2.2 Status (shown three ways)

**S-0: every state is shown with colour + shape/icon + a text label.** Colour alone never carries meaning.

| State | Colour token | Shape/icon | Label |
|---|---|---|---|
| On air (streaming) | `magenta` `#FF00B8` fill with **`void` text** (5.7:1; ink on magenta is only 3.4:1) | filled dot ● | `LIVE` + timecode |
| Recording | `rec` `#FF3B4E` (as text/border on void 5.8:1; as a fill, `void` text) | filled circle ⬤ | `REC` + timecode |
| Recording paused | `warn` `#F2AA3C` | two bars ❚❚ | `PAUSED` |
| Replay buffer on | `accent` cyan | ring ◯ | `REPLAY` |
| Reconnecting | `warn` | rotating arrows (static under reduced-motion) | `RECONNECTING 3s` |
| Healthy / connected | `success` `#23D161` | check ✓ | `Connected` |
| Error / dropped frames over threshold | `danger` `#FF5A6E` | triangle ⚠ | the actual words, e.g. `12% frames dropped` |
| Offline / signed out | `text-muted` | hollow dot ○ | `Offline` |

Also: the program monitor carries the on-air frame (magenta border + `LIVE` tag) **only while streaming**. Preview has
no live frame. Hover/selected/disabled states are distinct from status colours.

### 2.3 Layout and clarity ("clean, makes sense, easy to use")

| # | Check |
|---|---|
| **U-1** | **Desktop 1440×900:** header (brand, live status, Controls) → monitors (preview/program, vertical) → docks in OBS order: Scenes · Sources · Audio Mixer · Scene Transitions · Controls. CTD docks come after. The whole main view fits without page scroll at 1440×900; docks scroll inside themselves. |
| **U-2** | **Phone 390×844:** one column, **no horizontal page scroll**, 16px gutters. Program monitor first, then a sticky bottom bar or header with Stream / Record / scene switcher in thumb reach. Docks become collapsible sections or tabs. Dialogs become full-screen sheets. |
| **U-3** | **One header pattern** (the same as Relay Pro Max, Part 3): left = wordmark + product name; centre/right = status chips; far right = primary actions + account menu. |
| **U-4** | **Every dock has the same anatomy:** title (Chakra Petch), a toolbar of icon buttons with labels/tooltips (`+`, `−`, ⚙, ↑, ↓), the list, and an empty state that says what to do ("No sources yet. Add one with +"). |
| U-5 | No more than one primary (filled) button per view. Secondary actions are outline or ghost. Destructive actions are text in `danger`, never a filled red button next to a primary. |
| U-6 | Dialogs: a title, the body, then Cancel on the left and the primary action on the right with a verb label ("Add filter", not "OK"). Esc closes, Enter submits, focus is trapped while open and returns to the opener on close. |
| U-7 | Forms: a label above each field, help text under it, errors inline in words next to the field. Numbers carry their unit (ms, dB, px, kb/s). Changes apply live where OBS applies them live (properties with preview) and otherwise behind OK/Apply. Behave the same in every panel. |
| U-8 | Lists: the selected item is clear (cyan bar + raised background), hover is subtle, and long names truncate with an ellipsis plus a full-name tooltip. Drag reorder also has keyboard (Alt+↑/↓) and buttons. |
| U-9 | **Not-on-a-server items are explained**, not silently missing: one muted line in the place an OBS user would look (e.g. Audio › Monitoring: "No speakers on a server: monitoring is off"). |
| U-10 | Loading, empty, error and disconnected states exist for every panel. A lost websocket shows one banner ("Connection lost, reconnecting…") and disables controls; it never leaves a half-working page. |
| U-11 | Copy: sentence case, plain words, no internal jargon ("vendor request", "obs-websocket", "inputKind") in the UI. Toasts confirm what happened in past tense ("Recording saved"). |
| U-12 | Performance: the page stays responsive with 50 scenes / 200 sources; meters animate smoothly (rAF, not one DOM write per event); screenshots don't stack requests. |

### 2.4 Live safety

| # | Check |
|---|---|
| **L-1** | **Start Streaming confirms** with the destination's *service name* (never the key or the full URL) unless the user turned confirmations off in Settings › General (OBS parity). **Stop Streaming always confirms** while live. |
| **L-2** | **Nothing goes live by itself:** no auto-start on page load or reconnect, and no stream start in tests except against `fake-obs.mjs`. Never stream to real audiences. |
| **L-3** | Destructive edits to what is on air (remove the program scene, remove a visible source in program, switch scene collection or profile while streaming/recording) show a confirmation that says it affects the live output. |
| L-4 | The Stream and Record buttons are big, far apart from each other and from Sign out, and never move when their state changes. Width is stable between "Start streaming" and "Stop streaming". |
| **L-5** | **Secrets:** the stream key is masked by default, revealed only by an explicit eye toggle, never logged, never put in a URL, toast or `title`, and not in the DOM while masked (use an empty value plus "set" state, or a password field). No addresses, keys, tokens, pairing codes or emails in screenshots or test fixtures. |
| L-6 | A second browser tab or user changing things shows up live (events), so two operators don't fight blindly. |
| L-7 | Sign out never stops the stream; the page says so ("Signing out leaves the stream running"). |

### 2.5 Accessibility (WCAG 2.2 AA)

| # | Check |
|---|---|
| **A-1** | **axe-core: 0 serious/critical violations** on every panel and dialog, at both sizes (W8 adds this to `server/web/test/`). |
| **A-2** | **Contrast:** text ≥ 4.5:1 (≥ 3:1 for ≥ 18.66px bold / 24px); UI component boundaries and focus rings ≥ 3:1 against their background. Measured traps: `--border` / `--border-strong` are 1.2–1.6:1, fine for panel dividers but **not** for an input or button outline (use `--border-control`). Ink on magenta or on `rec` fills is 3.4:1 (use void text). Text on the OBS gradient passes only when large and bold (ink 3.6:1 at the cyan end), so keep body text off it. |
| **A-3** | **Focus:** every control is reachable by Tab in a sensible order, with a visible 2px cyan focus ring (`:focus-visible`), never `outline: none` without a replacement. |
| **A-4** | **Targets:** ≥ 24×24 CSS px everywhere (2.5.8). On phone, primary controls (Stream, Record, scene buttons, mute, fader thumb) are ≥ 44×44. |
| **A-5** | **Names:** every input has a `<label>`; every icon button has an accessible name (`aria-label` or visually hidden text); images and monitors have alt text that names the scene. |
| A-6 | Live regions: status changes (LIVE, REC, connection) announce once via `aria-live="polite"`; meters are *not* live regions. |
| A-7 | Faders are `<input type="range">` (or `role="slider"` with `aria-valuetext="-12.0 dB"`), operable by arrow keys and PgUp/PgDn. |
| A-8 | `prefers-reduced-motion` stops spinners, pulsing and animated transitions; meters may still move. |
| A-9 | Zoom to 200% and a 320px-wide viewport still work without loss of content (reflow, 1.4.10). |
| A-10 | `lang="en"`, one `<h1>` per view, landmarks (`header`, `main`, `nav`), and dialogs use `<dialog>` or `role="dialog"` + `aria-modal` + a labelled title. |

### 2.6 How W8 checks a PR

1. Check out the PR. Run `server/web/test` (`npm test`) and the page against `fake-obs.mjs`.
2. Take Playwright screenshots at 390×844 and 1440×900 (deviceScaleFactor 1) of every panel the PR touches, its
   empty/error states, and its dialogs.
3. Run axe on the same states.
4. Leave one PR review in this shape: **Blocking** (bold items above, numbered) · **Should fix** · **Nice to have** ·
   **Parity ticks** (the Part 1 rows this PR completes).

---

## Part 3. One product: shared tokens with Relay Pro Max

Relay's `relay/web/src/styles.css` (branch `max`) already uses the Night palette from the brand system. CTD OBS Web
adopts the **same token names and values**, so `/obs/` inside Relay Pro Max and the standalone CTD OBS Web look like one
product. Proposed `tokens.css` (a copy in each repo; Relay's file stays the reference until a shared package exists):

```css
:root {
  color-scheme: dark;
  /* Night Stage ground */
  --bg: #04070c;          /* void */
  --bg-elev: #08111a;     /* surface */
  --bg-elev-2: #0b1821;   /* raised; also the grid line colour */
  --bg-hover: #10222c;
  --border: #1a2127;
  --border-strong: #2a3540;
  /* ink */
  --text: #f2fbff;
  --text-muted: #8ba3af;
  --text-faint: #6f8794;  /* 5.4:1 on --bg, 4.8:1 on --bg-elev-2: the floor for any text */
  --border-control: #5a6c78; /* new: input/button outlines, ≥ 3:1 on every ground (1.4.11) */
  /* accents */
  --accent: #39e7ff;      /* cyan: focus, selection, primary */
  --accent-fg: #04070c;
  --accent-soft: #0d2b33;
  --magenta: #ff00b8;     /* on air only */
  --success: #23d161;
  --warn: #f2aa3c;
  --danger: #ff5a6e;
  --rec: #ff3b4e;         /* new: recording (OBS mark's red dot, tuned for AA on void) */
  /* product gradient (OBS) */
  --brand-from: #0b8fb0;
  --brand-to: #c2008c;
  --brand-gradient: linear-gradient(135deg, var(--brand-from), var(--brand-to));
  /* type */
  --font-display: 'Chakra Petch', 'Space Grotesk', system-ui, sans-serif;
  --font-body: 'Space Grotesk', system-ui, -apple-system, 'Segoe UI', sans-serif;
  --font-num: 'Space Mono', ui-monospace, 'SF Mono', Menlo, monospace;
  --radius: 4px;
}
```

**One difference to settle with Relay (Lester):** Relay sets Space Mono for "everything you read or act on". The
brief for this work says monospace is for numbers only. W8 proposes Space Grotesk for body/controls in both products
and Space Mono only for numbers. This changes Relay's body font, so it is Lester's call. Until then, `/obs/` inside
Relay uses the CTD OBS Web rule, and the header pattern (U-3) is the same in both.
