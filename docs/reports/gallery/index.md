# CTD OBS Web gallery: final round (5)

W8, 2026-12-16 08:45 UTC. Captured from `ctd/f7-web` at 6400034, with **every lane merged** (W0 to W4, W6, W7, W9, W10). The fake obs-websocket supplies the data; scene names are made up, the stream key is masked, and the server is a placeholder (`example.invalid`). Desktop 1440×900 and phone 390×844 @2x. Walkthrough order: sign in, the main view, every panel, Settings pages, menus and dialogs, then going live, stopping and losing the connection.

**New in the final round:** the Audio Mixer (native faders, Mute shown three ways, horizontal and vertical layouts), Advanced Audio Properties, and the mixer channel menu.

| # | Screen | Desktop | Phone |
|---|---|---|---|
| 01 | Sign in: the obs-websocket password, checked in the browser. | ![](01-sign-in-desktop.png) | ![](01-sign-in-phone.png) |
| 02 | Sign in with a wrong password: the error in words. | ![](02-sign-in-error-desktop.png) | ![](02-sign-in-error-phone.png) |
| 03 | The main view: Program on top; docks in OBS order (Scenes, Sources, Audio Mixer, Scene Transitions, Controls); CTD panels in the left rail. | ![](03-main-desktop.png) | ![](03-main-phone.png) |
| 04 | Studio Mode: Preview and Program aligned, Transition between them. | ![](04-studio-mode-desktop.png) | — |
| 05 | Settings opens as a drawer. | ![](05-panel-settings-desktop.png) | ![](05-panel-settings-phone.png) |
| 06 | Profiles: switch, new, duplicate, rename, import/export. | ![](06-panel-profiles-desktop.png) | ![](06-panel-profiles-phone.png) |
| 07 | Scene Collections: switch, new, duplicate, import/export. | ![](07-panel-scene-collections-desktop.png) | ![](07-panel-scene-collections-phone.png) |
| 08 | Transform: Edit transform, fit/stretch/centre, flip, rotate, copy/paste. | ![](08-panel-transform-desktop.png) | ![](08-panel-transform-phone.png) |
| 09 | Filters: pick a source or scene (filter counts shown). | ![](09-panel-filters-desktop.png) | ![](09-panel-filters-phone.png) |
| 10 | Studio settings: swap after transition, double-click to Program, Duplicate scene. | ![](10-panel-studio-settings-desktop.png) | ![](10-panel-studio-settings-phone.png) |
| 11 | Advanced Audio Properties: volume in dB and %, mono, balance, sync offset, tracks; monitoring explained as not on a server. | ![](11-panel-advanced-audio-properties-desktop.png) | ![](11-panel-advanced-audio-properties-phone.png) |
| 12 | Stats: CPU, memory, disk, FPS, render time, skipped/missed/dropped frames, outputs. | ![](12-panel-stats-desktop.png) | ![](12-panel-stats-phone.png) |
| 13 | CTD Relay: pair this CTD OBS with CTD Relay. | ![](13-panel-ctd-relay-desktop.png) | ![](13-panel-ctd-relay-phone.png) |
| 14 | Outputs: every output and its state. | ![](14-panel-outputs-desktop.png) | ![](14-panel-outputs-phone.png) |
| 15 | Logs: the current CTD OBS log, with keys, tokens and addresses hidden. | ![](15-panel-logs-desktop.png) | ![](15-panel-logs-phone.png) |
| 16 | Feeds and sync: CTD Live feeds and timecode sync groups. | ![](16-panel-feeds-desktop.png) | ![](16-panel-feeds-phone.png) |
| 17 | Vertical canvas: the vertical program and its stream. | ![](17-panel-vertical-desktop.png) | ![](17-panel-vertical-phone.png) |
| 18 | Keyboard shortcuts. | ![](18-panel-keyboard-shortcuts-desktop.png) | — |
| 19 | Settings › General. | ![](19-settings-general-desktop.png) | ![](19-settings-general-phone.png) |
| 20 | Settings › Stream. | ![](20-settings-stream-desktop.png) | ![](20-settings-stream-phone.png) |
| 21 | Settings › Output. | ![](21-settings-output-desktop.png) | ![](21-settings-output-phone.png) |
| 22 | Settings › Audio. | ![](22-settings-audio-desktop.png) | ![](22-settings-audio-phone.png) |
| 23 | Settings › Video. | ![](23-settings-video-desktop.png) | ![](23-settings-video-phone.png) |
| 24 | Settings › Hotkeys. | ![](24-settings-hotkeys-desktop.png) | ![](24-settings-hotkeys-phone.png) |
| 25 | Settings › Advanced. | ![](25-settings-advanced-desktop.png) | ![](25-settings-advanced-phone.png) |
| 26 | Right-click menu on a scene. | ![](26-context-menu-scene-desktop.png) | — |
| 27 | Right-click menu on a source (OBS order, with Transform ▸ and Order ▸). | ![](27-context-menu-source-desktop.png) | — |
| 28 | Right-click menu on an Audio Mixer channel. | ![](28-context-menu-mixer-desktop.png) | — |
| 29 | Filters window: Audio/Video and Effect filters, live preview, properties form. | ![](29-filters-window-desktop.png) | ![](29-filters-window-phone.png) |
| 30 | Properties for a source (from its right-click menu). | ![](30-properties-source-desktop.png) | — |
| 31 | Filters for a scene (from its right-click menu). | ![](31-filters-scene-desktop.png) | — |
| 32 | Go live? Starting the stream always asks first. | ![](32-confirm-go-live-desktop.png) | ![](32-confirm-go-live-phone.png) |
| 33 | Live and recording: LIVE and REC with timecode, shown with colour, shape and words. | ![](33-live-desktop.png) | ![](33-live-phone.png) |
| 34 | Stop streaming? Stopping while live always asks first. | ![](34-confirm-stop-stream-desktop.png) | ![](34-confirm-stop-stream-phone.png) |
| 35 | Connection lost: the page says so and waits to reconnect. | ![](35-offline-desktop.png) | ![](35-offline-phone.png) |
| 36 | Phone: Scenes tab. | — | ![](36-panel-scenes-phone.png) |
| 37 | Phone: Sources tab. | — | ![](37-panel-sources-phone.png) |
| 38 | Phone: Audio Mixer tab. | — | ![](38-panel-mixer-phone.png) |
| 39 | Phone: Controls tab. | — | ![](39-panel-controls-phone.png) |
| 40 | Phone: More, with the CTD panels and Settings. | — | ![](40-more-menu-phone.png) |
| 41 | Outputs to Relay (only when running under Relay Pro Max). | — | ![](41-panel-outputs-to-relay-phone.png) |

## Relay Pro Max: CTD OBS on this server (relay-pro #6, open)

Captured from relay-pro branch `r6-server-obs-ui` on a local dev Relay with throwaway data. CTD OBS's status is mocked: one state where it's sending, one where it has stopped. No real addresses or keys appear.

| Screen | Desktop | Phone |
|---|---|---|
| Dashboard: the card with CTD OBS running and sending | ![](relay/relay-dashboard-sending-desktop.png) | ![](relay/relay-dashboard-sending-phone.png) |
| Dashboard: CTD OBS stopped, with the reason in words | ![](relay/relay-dashboard-stopped-desktop.png) | ![](relay/relay-dashboard-stopped-phone.png) |
| Settings › OBS: CTD OBS on this server (running) | ![](relay/relay-settings-obs-sending-desktop.png) | ![](relay/relay-settings-obs-sending-phone.png) |
| Settings › OBS: stopped | ![](relay/relay-settings-obs-stopped-desktop.png) | ![](relay/relay-settings-obs-stopped-phone.png) |
| Turning it off while it's sending asks first | ![](relay/relay-confirm-off-desktop.png) | ![](relay/relay-confirm-off-phone.png) |

## CTD OBS inside Relay Pro Max (`/obs/`, ctd-obs #96)

Under Relay Pro Max, CTD OBS Web wears **Relay Pro's header, menu and look** (Lester's call): one product, with "CTD OBS" as a menu item. CTD OBS's own bar stays under the header with its live controls. Here, its button reads **"Send to Relay"**, and its chip reads **SENDING**: Relay's LIVE pill means the show is on air to platforms, and going live is Relay's button. The standalone page (above) keeps its own look and "Start streaming".

Captured from ctd-obs #96 (e47383e, W8 OK) with the test's mocked Relay shell. Scene names are made up, and the pairing code is masked (••••). 1440×900 and 390×844 @2x.

| Screen | Image |
|---|---|
| `/obs/` under Relay Pro, Night (most operators) | ![](obs/obs-under-relay-night-desktop.png) |
| `/obs/` under Relay Pro, Paper (light) | ![](obs/obs-under-relay-paper-desktop.png) |
| `/obs/` on a phone (Paper) | ![](obs/obs-under-relay-phone.png) |
