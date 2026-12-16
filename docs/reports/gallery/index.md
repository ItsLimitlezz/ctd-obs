# CTD OBS Web gallery: round 2

W8, 2026-12-16. Captured from `ctd/f7-web` after these merges: W0 shell (#71) with follow-ups #76 and #79, W9 transforms (#73), W10 CTD panels (#68, #77), W4 Settings/Profiles/Collections (#70), and the lane file split (#80). The fake obs-websocket supplies the data; the scene names are made up, the stream key is masked, and the server shown is a placeholder (`example.invalid`). Desktop 1440×900 and phone 390×844, deviceScaleFactor 2.

**New since round 1:** every Settings page, Profiles, Scene Collections. PROGRAM is now neutral off air and turns magenta only when live (compare 03 with 23).

**Still to come** (PRs open or in review): Filters (W2 #69), Properties dialogs (W6 #72), Audio Mixer details and Advanced Audio (W3 #67), Controls/Transitions/Stats/Logs (W7 #66), Scenes/Sources editing and full context menus (W1 #74), Relay Pro Max screens.

| # | Screen | Desktop | Phone |
|---|---|---|---|
| 01 | Sign in: the obs-websocket password, checked in the browser. | ![](01-sign-in-desktop.png) | ![](01-sign-in-phone.png) |
| 02 | Sign in with a wrong password: the error in words. | ![](02-sign-in-error-desktop.png) | ![](02-sign-in-error-phone.png) |
| 03 | The main view: Program on top; docks in OBS order (Scenes, Sources, Audio Mixer, Scene Transitions, Controls); CTD panels in the left rail. | ![](03-main-desktop.png) | ![](03-main-phone.png) |
| 04 | Studio Mode: preview and program side by side, with Transition. | ![](04-studio-mode-desktop.png) | — |
| 05 | Settings opens as a drawer (General shown). | ![](05-panel-settings-desktop.png) | ![](05-panel-settings-phone.png) |
| 06 | Profiles: switch, new, duplicate, rename, import/export. | ![](06-panel-profiles-desktop.png) | ![](06-panel-profiles-phone.png) |
| 07 | Scene Collections: switch, new, duplicate, import/export. | ![](07-panel-scene-collections-desktop.png) | ![](07-panel-scene-collections-phone.png) |
| 08 | Transform (select a source first): Edit transform, fit/stretch/centre, flip, rotate, copy/paste. | ![](08-panel-transform-desktop.png) | ![](08-panel-transform-phone.png) |
| 09 | CTD Relay: pair this CTD OBS with CTD Relay. | ![](09-panel-ctd-relay-desktop.png) | ![](09-panel-ctd-relay-phone.png) |
| 10 | Feeds and sync: CTD Live feeds and timecode sync groups. | ![](10-panel-feeds-desktop.png) | ![](10-panel-feeds-phone.png) |
| 11 | Vertical canvas: the vertical program and its stream. | ![](11-panel-vertical-desktop.png) | ![](11-panel-vertical-phone.png) |
| 12 | Keyboard shortcuts. | ![](12-panel-keyboard-shortcuts-desktop.png) | — |
| 13 | Settings › General. | ![](13-settings-general-desktop.png) | ![](13-settings-general-phone.png) |
| 14 | Settings › Stream. | ![](14-settings-stream-desktop.png) | ![](14-settings-stream-phone.png) |
| 15 | Settings › Output. | ![](15-settings-output-desktop.png) | ![](15-settings-output-phone.png) |
| 16 | Settings › Audio. | ![](16-settings-audio-desktop.png) | ![](16-settings-audio-phone.png) |
| 17 | Settings › Video. | ![](17-settings-video-desktop.png) | ![](17-settings-video-phone.png) |
| 18 | Settings › Hotkeys. | ![](18-settings-hotkeys-desktop.png) | ![](18-settings-hotkeys-phone.png) |
| 19 | Settings › Advanced. | ![](19-settings-advanced-desktop.png) | ![](19-settings-advanced-phone.png) |
| 20 | Right-click (long-press on phone) menu on a scene. | ![](20-context-menu-scene-desktop.png) | — |
| 21 | Right-click (long-press on phone) menu on a source. | ![](21-context-menu-source-desktop.png) | — |
| 22 | Go live? Starting the stream always asks first. | ![](22-confirm-go-live-desktop.png) | ![](22-confirm-go-live-phone.png) |
| 23 | Live and recording: LIVE and REC with timecode, shown with colour, shape and words. | ![](23-live-desktop.png) | ![](23-live-phone.png) |
| 24 | Stop streaming? Stopping while live always asks first. | ![](24-confirm-stop-stream-desktop.png) | ![](24-confirm-stop-stream-phone.png) |
| 25 | Connection lost: the page says so and waits to reconnect. | ![](25-offline-desktop.png) | ![](25-offline-phone.png) |
| 26 | Phone: Scenes tab. | — | ![](26-panel-scenes-phone.png) |
| 27 | Phone: Sources tab. | — | ![](27-panel-sources-phone.png) |
| 28 | Phone: Audio Mixer tab. | — | ![](28-panel-mixer-phone.png) |
| 29 | Phone: Controls tab. | — | ![](29-panel-controls-phone.png) |
| 30 | Phone: More, with the CTD panels and Settings. | — | ![](30-more-menu-phone.png) |
