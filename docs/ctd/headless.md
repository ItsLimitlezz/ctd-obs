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

- **Image**: Ubuntu 26.04 (planned as 24.04; OBS Studio 33 needs FFmpeg 8, which Ubuntu ships from 26.04 on, and
  upstream OBS builds on 26.04 too). CTD OBS is built from this repository for Linux x86_64 (`cmake --preset ubuntu`,
  with the CTD plugin and the vertical canvas) into a relocatable `/opt/ctd-obs`. The Dockerfile's `ctd-obs`
  stage makes it a self-contained bundle (`server/bundle.sh`: every library down to glibc and its loader, Xvfb, Mesa,
  Qt's plugins, CEF, patched to load only from `/opt/ctd-obs`) that Relay Max's runtime (Debian 12,
  node:24-bookworm-slim) copies in unchanged. Runtime parts (`server/runtime-packages.sh`, the one list): Xvfb (a screen in
  memory), Mesa (OpenGL on the CPU, llvmpipe; an NVIDIA card draws instead when one is passed in, see "Drawing on a
  graphics card"), fonts, Node.js (supervised mode);
  the standalone image adds Caddy (web server) and tini.
- **Browser source: on.** CEF 7871 for linux_x86_64, the version and checksum OBS's own build spec names
  (`CMakePresets.json`). It renders in software in headless mode (CEF's GPU compositing paints nothing on llvmpipe;
  `CTD_OBS_BROWSER_GPU=1` keeps it when a GPU is passed in), without CEF's sandbox (obs-browser's `no_sandbox`).
  OBS's build spec also names CEF for linux aarch64, so an arm64 image is possible later. NVENC/VAAPI encoders are
  used only if the host passes a GPU and drivers in.
  CTD's patch `server/patches/obs-browser-first-paint.patch` holds a page back until it has painted by itself: CEF's
  first paint of a new page can be opaque white over the whole picture. The desktop apps are built with it too.
- **Headless mode** (`--ctd-headless`, set by the image): CTD OBS starts with nobody to answer it:
  - no first-run welcome, no Auto-Configuration Wizard, no What's New, no update check, no crash-report prompt
    (`--disable-shutdown-check`);
  - any window that would wait for an answer (a message box, a modal dialog) is answered with its default/cancel
    within a second and logged with its title and text (`[CTD] headless: answered "…"`), so nothing can hang;
  - the main window stays minimized in the virtual screen;
  - what is changed over obs-websocket is saved 3 s after the last change, and every 10 s while changes keep coming
    (OBS itself saves only when scenes or items are added, removed or reordered), so a crash loses seconds at most.
    The image's obs-websocket reports the changes (`server/patches/obs-websocket-changes.patch`);
  - SIGTERM (`docker stop`) stops streaming and recording, waits for them (at most 15 s), saves and quits, never
    asking to confirm.
- **obs-websocket**: on, port 4455, password required. The entrypoint writes obs-websocket's config: the password
  comes from `CTD_OBS_PASSWORD`, or one is generated on first start and printed once to the container log and kept
  in the config volume. The port is **not published**: only the web server inside the container reaches it.
  CTD OBS Server is never announced on the network either: the CTD plugin's network discovery (`_ctd-obs._tcp`,
  plugin `docs/api.md`) stays off in headless and supervised mode, and whenever obs-websocket is bound to loopback.
- **Web server (Caddy)**: serves CTD OBS Web and passes `/ws` to obs-websocket on `127.0.0.1:4455`. Listens on
  `CTD_OBS_WEB_PORT` (8080). With `CTD_OBS_DOMAIN` set, Caddy gets a certificate for that name and serves HTTPS on 443
  (redirecting 80). Without it: plain HTTP, meant for a private network, an SSH tunnel or the user's own reverse
  proxy; the README says so plainly.
- **Volumes**: `/config` (CTD OBS's settings, scenes, profiles, the plugin's settings, obs-websocket's password),
  `/recordings` (the default recording folder of new profiles).
- **Run**: `docker run -d -v ctd-obs:/config -v ./recordings:/recordings -p 8080:8080 ctd-obs-server` (a compose
  file too). Feeds come in the usual ways: CTD Live sources pull from the feed servers, CTD Relay Feed sources pull
  from CTD Relay; nothing needs to reach into the container except the web page.
- **Supervised mode (Relay Max)**: `/opt/ctd-obs/bin/ctd-obs-server` (no arguments;
  `/opt/ctd-obs/ctd-obs-supervised.sh` links to it)
  is what Relay Pro runs as a child: Xvfb on a free display, CTD OBS headless, and CTD OBS Web's Node server
  (`server/web-server`, `/healthz`, the page under `/obs/` behind Relay Pro's signed identity, the `/ws` proxy). No
  Caddy, no tini. Environment: `CTD_OBS_SUPERVISED=1` (implies headless), `CTD_OBS_DATA_DIR` (config root, 0700),
  `CTD_OBS_WS_PORT` (4455, on 127.0.0.1 only: CTD's obs-websocket patch, `CTD_OBS_WS_BIND`), `CTD_OBS_WS_PASSWORD_FILE` (0600, written by Relay Pro, only read), `CTD_OBS_WEB_PORT`
  (4860), `CTD_OBS_WEB_BASE_PATH` (`/obs`), `CTD_OBS_IDENTITY_FILE`; `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_PROFILE` and
  `CTD_OBS_RELAY_TOKEN_FILE` pass through to CTD OBS. JSON log lines on stdout; SIGTERM quits cleanly (exit 0); a
  configuration error exits 78; if CTD OBS crashes it is restarted with a backoff while `/healthz` reports it.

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
  in CTD Relay; there's no separate cancel. No token ever reaches the page. In Relay Max the link is managed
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
  `/obs/` behind Relay Pro's sign-in in Relay Max (supervised mode, `server/web-server`).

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
- `server/test/vertical_later.py` (same workflow): the vertical canvas switched on after its scenes were made while it
  was off, and a scene collection saved without its places by a version from before December 2026.
- `server/test/desktop.py` (the Windows and macOS builds): the packaged desktop app, started headless, draws pages in a
  browser source and none flashes white as it opens.
- `server/web/test/`: Playwright against a fake obs-websocket (Node), for the page on its own: sign-in challenge,
  wrong password, scenes and Studio Mode, mixer, CTD Relay pairing flow with the new vendor requests, phone layout.
- The plugin's vendor requests for CTD Relay get unit tests where they're pure (status → JSON).

## Measured

`server/test/measure.py`, run by the **CTD OBS Server** workflow (its job summary has each run's numbers): the
landscape canvas at 1920x1080, 30 fps, showing a moving test video (with noise) and an animated browser source
overlay; the vertical canvas at 1080x1920 showing the same video; both recorded at once with x264 veryfast (CBR
6000 kb/s); 60 s. Software rendering (Mesa llvmpipe), no GPU.

<!-- measured:start -->
| Run | CPUs | Container CPU | Active fps (of 30) | Avg render time | Render skipped (lagged) | Encoder skipped (landscape / vertical) |
|---|---|---|---|---|---|---|
| CI runner (GitHub ubuntu-24.04), run 49739543974, 2026-12-16 | 4 (AMD EPYC), 15 GB | 381% avg, 391% peak (of 400%) | 10.3 | 98 ms | 1194 of 1800 (66%) | 0 / 0 |
| CI runner (GitHub ubuntu-24.04), run 49728046980, 2026-12-16 | 4 (AMD EPYC 9V45), 15 GB | 375% avg, 385% peak (of 400%) | 13.4 | 76 ms | 1032 of 1801 (57%) | 0 / 0 |
| Dev VM, 2026-12-16 | 4 (Xeon 2.1 GHz) | 319% avg, 349% peak (of 400%) | 7.7 | 134 ms | 1295 of 1780 (73%) | 0 / 0 |
<!-- measured:end -->

Memory: about 1.3 GB. What it says: on 4 CPU cores without a GPU, rendering both canvases in software is the
bottleneck, not x264: OBS renders 8 to 13 of the 30 frames a second and repeats the rest (the encoders keep up: no
encoder skips), with all 4 cores busy. One
1080p30 canvas plus a 1080x1920 vertical canvas in software needs more cores, or an NVIDIA card (below), or a lower
output resolution. Juan's check 3 (streaming for ten
minutes, watching dropped frames and CPU on the page) is where a real server's numbers come from.

### Drawing on a graphics card

Xvfb has no DRI3, so EGL on its display never reaches a card: Mesa draws in software there, whatever is passed in. With
`CTD_OBS_RENDER_DEVICE=1` libobs-opengl draws on an EGL device instead, which is the card itself
(`gl_context_create_on_device` in `libobs-opengl/gl-x11-egl.c`). The supervised launcher sets it when an NVIDIA card and
its driver files are in the container. Windows still live on Xvfb, but nothing is drawn in them. The browser source
stays in software; its pictures are uploaded to the card.

Encoding is separate: a card without NVENC draws, and x264 encodes on the CPU.

Measured on 2026-12-30: NVIDIA P104-100 (driver 580.196.11, no video encoder, PCIe 1.0 x4), 28 cores of a Xeon E5-2697 v3
that also did other work. Supervised in Relay Max, sending 1920x1080 and 1080x1920 at 30 fps to Relay with x264, a
moving video and an animated browser source: 30.0 fps, 0 of 602 frames late, 6.2 ms to draw a frame, 6.0 cores for the
whole container, 2.6 GB of memory for OBS. A still picture with a scaled, rotated, half transparent source is the same as
from llvmpipe (PSNR 65 dB).

## Juan's checks

1. On a Linux server with Docker: `docker run` as in the README; open `http://<server>:8080`, sign in with the
   password from the container log.
2. Add a scene with a CTD Relay Feed source (pair from the page first); switch scenes; start a recording and stop it;
   the file is in the recordings folder.
3. Stream to a test destination for ten minutes from the page; watch dropped frames and CPU on the page.
4. Open the page on your phone: same controls, one column.
