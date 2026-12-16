# CTD OBS Web gallery: round 4

W8, 2026-12-16 07:55 UTC. Captured from `ctd/f7-web` with every lane merged except W3 Audio: W0 shell, W1 Scenes/Sources, W2 Filters, W4 Settings, W6 Properties, W7 Controls/Transitions/Stats/Logs, W9 Transform and groups, W10 CTD panels. The fake obs-websocket supplies the data; scene names are made up, the stream key is masked, and the server is a placeholder. Desktop 1440×900 and phone 390×844 @2x.

**New in round 4:** Stats, Logs, Outputs, Studio settings, the aligned Studio Mode with the compact Controls dock, the full source and scene right-click menus, and Properties and Filters opened from those menus.

**Still to come:** Audio Mixer details and Advanced Audio Properties (W3 #67, open), Relay Pro Max screens.

| # | Screen | Desktop | Phone |
|---|---|---|---|
| 01 | Sign in: the obs-websocket password, checked in the browser. | ![](01-sign-in-desktop.png) | ![](01-sign-in-phone.png) |
| 02 | Sign in with a wrong password: the error in words. | ![](02-sign-in-error-desktop.png) | ![](02-sign-in-error-phone.png) |
| 03 | The main view: Program on top; docks in OBS order (Scenes, Sources, Audio Mixer, Scene Transitions, Controls); CTD panels in the left rail. | ![](03-main-desktop.png) | ![](03-main-phone.png) |
| 04 | Studio Mode: Preview and Program aligned, Transition between them; Controls with stream/record time, bitrate, dropped frames. | ![](04-studio-mode-desktop.png) | — |
| 05 | Settings opens as a drawer. | ![](05-panel-settings-desktop.png) | ![](05-panel-settings-phone.png) |
| 06 | Profiles: switch, new, duplicate, rename, import/export. | ![](06-panel-profiles-desktop.png) | ![](06-panel-profiles-phone.png) |
| 07 | Scene Collections: switch, new, duplicate, import/export. | ![](07-panel-scene-collections-desktop.png) | ![](07-panel-scene-collections-phone.png) |
| 08 | Transform: Edit transform, fit/stretch/centre, flip, rotate, copy/paste. | ![](08-panel-transform-desktop.png) | ![](08-panel-transform-phone.png) |
| 09 | Filters: pick a source or scene (filter counts shown). | ![](09-panel-filters-desktop.png) | ![](09-panel-filters-phone.png) |
| 10 | Studio settings: swap after transition, double-click to Program, Duplicate scene. | ![](10-panel-studio-settings-desktop.png) | ![](10-panel-studio-settings-phone.png) |
| 11 | Stats: CPU, memory, disk, FPS, render time, skipped/missed/dropped frames, outputs. | ![](11-panel-stats-desktop.png) | ![](11-panel-stats-phone.png) |
| 12 | CTD Relay: pair this CTD OBS with CTD Relay. | ![](12-panel-ctd-relay-desktop.png) | ![](12-panel-ctd-relay-phone.png) |
| 13 | Outputs: every output and its state. | ![](13-panel-outputs-desktop.png) | ![](13-panel-outputs-phone.png) |
| 14 | Logs: the current CTD OBS log, with keys, tokens and addresses hidden. | ![](14-panel-logs-desktop.png) | ![](14-panel-logs-phone.png) |
| 15 | Feeds and sync: CTD Live feeds and timecode sync groups. | ![](15-panel-feeds-desktop.png) | ![](15-panel-feeds-phone.png) |
| 16 | Vertical canvas: the vertical program and its stream. | ![](16-panel-vertical-desktop.png) | ![](16-panel-vertical-phone.png) |
| 17 | Keyboard shortcuts. | ![](17-panel-keyboard-shortcuts-desktop.png) | — |
| 18 | Settings › General. | ![](18-settings-general-desktop.png) | ![](18-settings-general-phone.png) |
| 19 | Settings › Stream. | ![](19-settings-stream-desktop.png) | ![](19-settings-stream-phone.png) |
| 20 | Settings › Output. | ![](20-settings-output-desktop.png) | ![](20-settings-output-phone.png) |
| 21 | Settings › Audio. | ![](21-settings-audio-desktop.png) | ![](21-settings-audio-phone.png) |
| 22 | Settings › Video. | ![](22-settings-video-desktop.png) | ![](22-settings-video-phone.png) |
| 23 | Settings › Hotkeys. | ![](23-settings-hotkeys-desktop.png) | ![](23-settings-hotkeys-phone.png) |
| 24 | Settings › Advanced. | ![](24-settings-advanced-desktop.png) | ![](24-settings-advanced-phone.png) |
| 25 | Right-click menu on a scene. | ![](25-context-menu-scene-desktop.png) | — |
| 26 | Right-click menu on a source (OBS order, with Transform ▸ and Order ▸). | ![](26-context-menu-source-desktop.png) | — |
| 27 | Filters window: Audio/Video and Effect filters, live preview, properties form. | ![](27-filters-window-desktop.png) | ![](27-filters-window-phone.png) |
| 28 | Properties for a source (opened from its right-click menu). | ![](28-properties-source-desktop.png) | — |
| 29 | Filters for a scene (opened from its right-click menu). | ![](29-filters-scene-desktop.png) | — |
| 30 | Go live? Starting the stream always asks first. | ![](30-confirm-go-live-desktop.png) | ![](30-confirm-go-live-phone.png) |
| 31 | Live and recording: LIVE and REC with timecode, shown with colour, shape and words. | ![](31-live-desktop.png) | ![](31-live-phone.png) |
| 32 | Stop streaming? Stopping while live always asks first. | ![](32-confirm-stop-stream-desktop.png) | ![](32-confirm-stop-stream-phone.png) |
| 33 | Connection lost: the page says so and waits to reconnect. | ![](33-offline-desktop.png) | ![](33-offline-phone.png) |
| 34 | Phone: Scenes tab. | — | ![](34-panel-scenes-phone.png) |
| 35 | Phone: Sources tab. | — | ![](35-panel-sources-phone.png) |
| 36 | Phone: Audio Mixer tab. | — | ![](36-panel-mixer-phone.png) |
| 37 | Phone: Controls tab. | — | ![](37-panel-controls-phone.png) |
| 38 | Phone: More, with the CTD panels and Settings. | — | ![](38-more-menu-phone.png) |
| 39 | Outputs to Relay (only when running under Relay Pro Max). | — | ![](39-panel-outputs-to-relay-phone.png) |

## Relay Pro Max: CTD OBS on this server (relay-pro #6, open)

Captured from relay-pro branch `r6-server-obs-ui` on a local dev Relay with throwaway data. CTD OBS's status is mocked: one state where it's sending, one where it has stopped. No real addresses or keys appear.

| Screen | Desktop | Phone |
|---|---|---|
| Dashboard: the card with CTD OBS running and sending | ![](relay/relay-dashboard-sending-desktop.png) | ![](relay/relay-dashboard-sending-phone.png) |
| Dashboard: CTD OBS stopped, with the reason in words | ![](relay/relay-dashboard-stopped-desktop.png) | ![](relay/relay-dashboard-stopped-phone.png) |
| Settings › OBS: CTD OBS on this server (running) | ![](relay/relay-settings-obs-sending-desktop.png) | ![](relay/relay-settings-obs-sending-phone.png) |
| Settings › OBS: stopped | ![](relay/relay-settings-obs-stopped-desktop.png) | ![](relay/relay-settings-obs-stopped-phone.png) |
| Turning it off while it's sending asks first | ![](relay/relay-confirm-off-desktop.png) | ![](relay/relay-confirm-off-phone.png) |
