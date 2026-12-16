# CTD OBS Web gallery: round 1 (first look)

W8, 2026-12-16. Captured from `ctd/f7-web` after these merges: W0 shell (#71) and its follow-up (#76), W9 transforms (#73), W10 CTD panels (#68, #77). The fake obs-websocket (`fake-obs.mjs`) supplies the data; the scene names are made up and the pairing code is masked. Desktop 1440×900 and phone 390×844, deviceScaleFactor 2.

**Not in this round yet** (their PRs are open): Audio Mixer details and Advanced Audio (W3 #67), Controls/Transitions/Stats/Logs (W7 #66), Filters (W2 #69), the full Settings pages (W4 #70), Properties dialogs (W6 #72), Scenes/Sources editing and context menus (W1 #74), and the Relay Pro Max screens.

**Known issues visible here** (with the lanes): PROGRAM shows magenta even while not streaming (magenta should mean on air only); the editor hint uses monospace for text.

| # | Screen | Desktop | Phone |
|---|---|---|---|
| 01 | Sign in: the obs-websocket password, checked in the browser. | ![](01-sign-in-desktop.png) | ![](01-sign-in-phone.png) |
| 02 | Sign in with a wrong password: the error in words. | ![](02-sign-in-error-desktop.png) | ![](02-sign-in-error-phone.png) |
| 03 | The main view: Program on top, docks in OBS order (Scenes, Sources, Audio Mixer, Scene Transitions, Controls), the CTD panels in the left rail. | ![](03-main-desktop.png) | ![](03-main-phone.png) |
| 04 | Studio Mode: preview and program side by side, Transition between them. | ![](04-studio-mode-desktop.png) | — |
| 05 | Settings (the OBS Settings window as a drawer). | ![](05-panel-settings-desktop.png) | ![](05-panel-settings-phone.png) |
| 06 | Transform (W9): Edit transform, fit/stretch/centre, flip, rotate, copy/paste transform. | ![](06-panel-transform-desktop.png) | ![](06-panel-transform-phone.png) |
| 07 | CTD Relay: pair this CTD OBS with CTD Relay. | ![](07-panel-ctd-relay-desktop.png) | ![](07-panel-ctd-relay-phone.png) |
| 08 | Feeds and sync: CTD Live feeds and timecode sync groups. | ![](08-panel-feeds-desktop.png) | ![](08-panel-feeds-phone.png) |
| 09 | Vertical canvas: the vertical program and its stream. | ![](09-panel-vertical-desktop.png) | ![](09-panel-vertical-phone.png) |
| 10 | Keyboard shortcuts. | ![](10-panel-keyboard-shortcuts-desktop.png) | — |
| 11 | Right-click (long-press on phone) menu on a scene. | ![](11-context-menu-scene-desktop.png) | — |
| 12 | Right-click (long-press on phone) menu on a source. | ![](12-context-menu-source-desktop.png) | — |
| 13 | Go live? Starting the stream always asks first. | ![](13-confirm-go-live-desktop.png) | ![](13-confirm-go-live-phone.png) |
| 14 | Live and recording: LIVE and REC with timecode, shown with colour, shape and words. | ![](14-live-desktop.png) | ![](14-live-phone.png) |
| 15 | Stop streaming? Stopping while live always asks first. | ![](15-confirm-stop-stream-desktop.png) | ![](15-confirm-stop-stream-phone.png) |
| 16 | Connection lost: the page says so and waits to reconnect. | ![](16-offline-desktop.png) | ![](16-offline-phone.png) |
| 17 | Phone: Scenes tab. | — | ![](17-panel-scenes-phone.png) |
| 18 | Phone: Sources tab. | — | ![](18-panel-sources-phone.png) |
| 19 | Phone: Audio Mixer tab. | — | ![](19-panel-mixer-phone.png) |
| 20 | Phone: Controls tab. | — | ![](20-panel-controls-phone.png) |
| 21 | Phone: More, with the CTD panels and Settings. | — | ![](21-more-menu-phone.png) |
