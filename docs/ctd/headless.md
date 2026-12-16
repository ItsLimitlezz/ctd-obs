# CTD OBS F7: CTD OBS Server (headless) and CTD OBS Web

Lucia (VP of Production Software), 2026-12-16. Roadmap item CTD OBS F7: "Headless web port of the UI: install on a
server, run remote". A step toward CTD Server.

## What it is

- **CTD OBS Server**: CTD OBS for Linux in a container image, running with no screen and no person at it. It is the
  same CTD OBS (libobs, the CTD plugin, the vertical canvas, obs-websocket), started in **headless mode**.
- **CTD OBS Web**: a web page served by the same container. In a browser on any computer or phone, it runs that
  CTD OBS: scenes, preview and program, transitions, streaming and recording, the audio mixer, the CTD Relay
  connection, CTD feeds and sync groups, the vertical preview.

## v1

### S. The server (ctd-obs `server/`)

- **Image**: Ubuntu 24.04. CTD OBS is built from this repository for Linux x86_64 (`cmake --preset ubuntu`, with the
  CTD plugin and vertical canvas submodules). Runtime parts: Xvfb (a screen in memory), Mesa (OpenGL on the CPU,
  llvmpipe; a GPU is used when one is passed in), fonts, Caddy (web server).
- **Not in v1**: the browser source (CEF), so CTD Overlay overlays don't draw on the server yet; NVENC/VAAPI
  encoders are used only if the host passes a GPU and drivers in.
- **Headless mode** (`--ctd-headless`, set by the image): CTD OBS starts with nobody to answer it:
  - no first-run welcome, no Auto-Configuration Wizard, no What's New, no update check, no crash-report prompt
    (`--disable-shutdown-check`);
  - any window that would wait for an answer (a message box, a modal dialog) is answered with its default/cancel
    within a second and logged with its title and text (`[CTD] headless: answered "…"`), so nothing can hang;
  - the main window stays minimized in the virtual screen.
- **obs-websocket**: on, port 4455, password required. The entrypoint writes obs-websocket's config: the password
  comes from `CTD_OBS_PASSWORD`, or one is generated on first start and printed once to the container log and kept
  in the config volume. The port is **not published**: only the web server inside the container reaches it.
- **Web server (Caddy)**: serves CTD OBS Web and passes `/ws` to obs-websocket on `127.0.0.1:4455`. Listens on
  `CTD_OBS_WEB_PORT` (8080). With `CTD_OBS_DOMAIN` set, Caddy gets a certificate for that name and serves HTTPS on 443
  (redirecting 80). Without it: plain HTTP, meant for a private network, an SSH tunnel or the user's own reverse
  proxy; the README says so plainly.
- **Volumes**: `/config` (CTD OBS's settings, scenes, profiles, the plugin's settings, obs-websocket's password),
  `/recordings` (the default recording folder of new profiles).
- **Run**: `docker run -d -v ctd-obs:/config -v ./recordings:/recordings -p 8080:8080 ctd-obs-server` (a compose
  file too). Feeds come in the usual ways: CTD Live sources pull from the feed servers, CTD Relay Feed sources pull
  from CTD Relay; nothing needs to reach into the container except the web page.

### W. The web page (ctd-obs `server/web/`)

Plain HTML, CSS and JavaScript modules (no build step), CTD Night look. It speaks obs-websocket 5 (and the CTD
plugin's vendor requests) over `/ws`.

- **Sign in**: the obs-websocket password (obs-websocket's own challenge, SHA-256 in the browser). Kept for the tab
  only (sessionStorage), never in the URL.
- **Program and preview**: pictures of program and (in Studio Mode) preview, a few times a second
  (`GetSourceScreenshot`, JPEG), paused while the tab is hidden. Studio Mode on/off, **Transition**, the current
  transition and its duration.
- **Scenes**: the list; a click sends it to preview (Studio Mode) or program. **Sources** of the selected scene with
  their visibility (eye) and lock.
- **Streaming and recording**: start/stop, time, bitrate, dropped frames; record pause; replay buffer save when on.
- **Audio mixer**: every audio source with a live meter (`InputVolumeMeters`), volume slider and mute.
- **Stats**: CPU, memory, FPS, render/encode lag (`GetStats`).
- **Vertical**: the vertical canvas's picture (preview only: the vertical canvas follows the landscape scene; there
  is no vertical switching, Juan 2026-12-16).
- **CTD Relay**: whether CTD OBS is paired; pair it from the page (CTD Relay's address, then the pairing code and
  approve link to approve in CTD Relay, exactly as in the dock); pick this OBS's profile. New plugin vendor requests:
  `GetRelayStatus`, `SetRelayServer`, `StartRelayPairing`, `DisconnectRelay`, `SetRelayProfile` (plugin #76; the page
  asks `GetRelayStatus` again every 2 s while pairing, every 5 s otherwise). A code nobody approves expires by itself
  in CTD Relay; there's no separate cancel. No token ever reaches the page. In Relay Pro Max the link is managed
  (`managed: true`, "Linked to this server's Relay") and the changing requests answer "managed by Relay Pro".
- **Feeds and sync**: CTD Live / CTD Relay Feed sources with their state (`GetFeeds`), reconnect; sync groups with
  Sync all and nudges (`GetSyncGroups`, `SyncGroupNow`, `NudgeSyncSource`), as in the Feeds dock.
- **Stream settings**: the stream service (server, stream key, shown masked) through `Get/SetStreamServiceSettings`.
- Works on a phone (one column) and a laptop (preview/program on top, docks below).

### Full OBS on the page (Juan, 2026-12-16)

Juan, 2026-12-16: *"make sure the UI is clean, makes sense and is easy to use. It must have all the functionality of
OBS too. Also must be on brand."* That replaces this section's old "not in v1" list. CTD OBS Web has **everything a
person does in OBS on a server**:
- adding, editing and arranging scenes, sources (properties, transform, order, groups) and filters;
- scene collections and profiles;
- the Settings window (output, video, audio, hotkeys where they mean something on a server, advanced);
- transitions, Studio Mode, stats, logs and outputs;
- the advanced audio properties;
- the browser source.

All of it sits in the CTD Night look, and it stays easy to use on a laptop and a phone. The work is split into lanes
(hub `team/plans/RELAY-PRO-MAX-UI.md`).
- **Still left out on purpose:** audio monitoring, since a server has no speakers.
- **Serving:** the page is served from the server's own port (standalone F7, HTTPS when a domain is set), or under
  `/obs/` behind Relay Pro's sign-in in Relay Pro Max (supervised mode, `server/web-server`).

## Rules this keeps

- The OBS computer of a studio still never opens a port: headless mode and the web server exist only in the server
  image. A desktop CTD OBS is unchanged.
- Nothing changes stream behaviour unless someone asks for it on the page.
- No secrets in logs, URLs or the repository; the stream key is masked on the page.
- Publishing the image (GHCR) is a public release: Juan decides. Until then CI builds and tests it, and anyone can
  build it from this repository (`docker build -f server/Dockerfile .`).

## Tests

- `server/test/` (CI workflow **CTD OBS Server**): builds the image; starts it; checks CTD OBS came up headless (no
  dialog waiting, `[CTD] headless` lines, plugin loaded); drives obs-websocket through the web server's `/ws` with the
  password (wrong password refused): create a scene with a colour source, switch scenes, start and stop a recording
  (file appears in `/recordings`), take a screenshot; then Playwright runs the web page against it: sign in, scenes,
  switching, program picture, record start/stop, mixer mute, stats.
- `server/web/test/`: Playwright against a fake obs-websocket (Node), for the page on its own: sign-in challenge,
  wrong password, scenes and Studio Mode, mixer, CTD Relay pairing flow with the new vendor requests, phone layout.
- The plugin's vendor requests for CTD Relay get unit tests where they're pure (status → JSON).

## Juan's checks

1. On a Linux server with Docker: `docker run` as in the README; open `http://<server>:8080`, sign in with the
   password from the container log.
2. Add a scene with a CTD Relay Feed source (pair from the page first); switch scenes; start a recording and stop it;
   the file is in the recordings folder.
3. Stream to a test destination for ten minutes from the page; watch dropped frames and CPU on the page.
4. Open the page on your phone: same controls, one column.
