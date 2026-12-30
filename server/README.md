# CTD OBS Server

CTD OBS for Linux in a container, with nobody at it: the same CTD OBS (libobs, the CTD plugin, the vertical canvas,
obs-websocket) started in **headless mode**, plus **CTD OBS Web**, the web page that runs it from a browser. Design:
[`docs/ctd/headless.md`](../docs/ctd/headless.md).

```
browser ──HTTP(S)──▶ Caddy :8080 ──┬── /      CTD OBS Web (/srv/web, from server/web/)
                                   └── /ws ─▶ obs-websocket 127.0.0.1:4455 ─▶ CTD OBS (headless, Xvfb :99)
```

## Build

The build context is the repository root, with its submodules:

```sh
git submodule update --init --recursive
docker build -f server/Dockerfile -t ctd-obs-server .
```

The image is Ubuntu 26.04 (OBS Studio 33 needs FFmpeg 8, which Ubuntu ships from 26.04 on). CTD OBS is built from this
repository with the `ubuntu` CMake preset into a relocatable `/opt/ctd-obs`, **with the browser source** (CEF 7871,
the version and checksum OBS's build spec names) and without Wayland, PipeWire, VLC and scripting. The first build
takes a while (15 to 60 minutes depending on the cores). The image isn't published anywhere yet. Publishing it is a
public release, and Juan decides when that happens.

Build arguments: `CTD_OBS_COMMIT` (short commit for the version string), and `CTD_OBS_REVISION` (full commit for the
licence notices in `/usr/share/doc/ctd-obs` and the image's OCI labels; `server/NOTICES.md`). Behind a proxy that
intercepts TLS, pass its CA for npm: `--secret id=extra_ca,src=<ca.pem>`.

```sh
docker build -f server/Dockerfile -t ctd-obs-server \
  --build-arg CTD_OBS_COMMIT=$(git rev-parse --short=7 HEAD) \
  --build-arg CTD_OBS_REVISION=$(git rev-parse HEAD) .
```

## Run

```sh
mkdir -p recordings
docker run -d --name ctd-obs --stop-timeout 40 --shm-size 1g \
  -v ctd-obs:/config -v "$PWD/recordings":/recordings \
  -p 127.0.0.1:8080:8080 \
  ctd-obs-server
docker logs ctd-obs        # on first start: the generated password
```

Open `http://127.0.0.1:8080` (through an SSH tunnel from your computer: `ssh -L 8080:127.0.0.1:8080 <server>`), and
sign in with the password. With compose: `docker compose -f server/docker-compose.yml up -d --build`.

| Setting | |
|---|---|
| `CTD_OBS_PASSWORD` | obs-websocket's password, the page's sign-in (8+ characters). Unset: one is generated on first start, printed **once** to the log, and kept in `/config/obs-websocket-password`. Setting it later replaces it. |
| `CTD_OBS_WEB_PORT` | the web server's port (default `8080`), plain HTTP |
| `CTD_OBS_DOMAIN` | a domain name pointed at this server: Caddy gets a certificate for it and serves HTTPS on 443 (80 redirects). Publish `-p 80:80 -p 443:443` instead of 8080. |
| `CTD_OBS_SCREEN` | the virtual screen, default `1920x1080x24` (CTD OBS's default canvas follows it on a fresh config) |
| `CTD_OBS_ARGS` | extra CTD OBS command-line arguments, e.g. `--verbose` |
| `CTD_OBS_BROWSER_GPU=1` | keep the browser source's GPU compositing (only with a GPU passed in; in software otherwise) |

| Volume | |
|---|---|
| `/config` | CTD OBS's settings, scenes, profiles and logs (`/config/ctd-obs`), the CTD plugin's settings (`/config/ctd-obs/ctd`), obs-websocket's config and the generated password, Caddy's certificates (`/config/data/caddy`) |
| `/recordings` | the default recording folder of new profiles. It must be writable by uid 1000 (the container makes a fresh mount point its own when it starts as root). |

Ports: only the web server's (`8080`, or `80`/`443` with `CTD_OBS_DOMAIN`). obs-websocket's 4455 isn't published:
the page reaches it through `/ws`.

CTD OBS runs as the user `ctd` (uid 1000). `docker stop` lets it quit cleanly: it saves its scenes and settings, then
the web server and the screen stop (allow it 30 s or more: `--stop-timeout 40`, or `stop_grace_period` in compose).

Feeds come in the usual ways: CTD Live sources pull from the feed servers, CTD Relay Feed sources pull from CTD Relay.
Nothing needs to reach into the container but the web page. With a GPU and drivers passed in (NVIDIA Container
Toolkit), NVENC can be used; otherwise everything, drawing included, runs on the CPU (Mesa llvmpipe, x264).

## NDI® send

CTD OBS Server can send NDI: the program, the vertical canvas, and any source with an **NDI® Output** filter. The rules
are the desktop's (`docs/ctd/ndi.md`): off until switched on, only an approved NDI library, and only CTD OBS's own
verified copy of it is ever loaded. x86_64 only.

**1. The NDI library.** NDI ships it for Linux only inside the NDI SDK for Linux, under NDI's licence, so it isn't in
the image. Download the SDK on the host (<https://ndi.video/for-developers/ndi-sdk/>), run its installer to accept the
licence, and mount its library folder:

```sh
docker run ... \
  --network host \
  -v "$HOME/NDI SDK for Linux":/ndi:ro \
  -e NDI_RUNTIME_DIR_V6=/ndi/lib/x86_64-linux-gnu \
  -e CTD_OBS_NDI=send \
  ctd-obs-server
```

On first use CTD OBS hashes `libndi.so.6` there (without loading it). If it's NDI 6.4.0.2, CTD OBS copies it, with the
SDK's `licenses/libndi_licenses.txt`, to `/config/ctd-obs/plugin_config/ctd-ndi/runtime/`, and from then on loads only
that copy. The mount is only needed for that first set-up. Any other version: "isn't a version approved for CTD OBS",
and NDI stays off.

**2. Switching it on.**
- `CTD_OBS_NDI=send` (or `off`) in the environment sets the mode at launch; choosing a mode later (Relay, CTD OBS Web, or Settings) takes over from it.
- Or, over obs-websocket, the vendor `ctd-ndi`: `GetNdiStatus`, `SetNdiMode {mode, program?, vertical?}`,
  `SetupNdi`, `SetNdiPaused {paused}` (every sender off at once, the setting kept) and `GetNdiFilters`. Per-source
  senders are obs-websocket's own `CreateSourceFilter` / `RemoveSourceFilter` with `filterKind: "ctd_ndi_filter"`.
- In Relay Max, Relay owns these (its web app's NDI controls), like streaming and recording.
- `CTD_OBS_ARGS=--ctd-no-ndi` starts with NDI off whatever the setting says.

**3. The network.** Receivers have to find the senders and connect to them, which Docker's bridge network prevents:
the container advertises its internal address. Use the host's network (`--network host`, or `network_mode: host` in
compose). Then:
- **mDNS** (NDI's default, same subnet): the library talks to an Avahi daemon over D-Bus. Use the host's: install
  `avahi-daemon` on the host and add `-v /run/dbus/system_bus_socket:/run/dbus/system_bus_socket:ro`.
- **NDI Discovery Server** (venues, other subnets, no mDNS): run `ndi-discovery-server` from the SDK's `bin/` on a
  machine everyone can reach, and give CTD OBS an NDI config with its address. Put
  `{"ndi": {"networks": {"discovery": "192.0.2.10:5959"}}}` in `ndi-config.v1.json` in a folder you mount, and set
  `NDI_CONFIG_DIR` to that folder.

With `--network host`, the web server's port is on the host's interfaces directly (`-p` is ignored): keep
`CTD_OBS_WEB_PORT` behind a firewall, or use `CTD_OBS_DOMAIN` for HTTPS.

## Supervised mode (Relay Max)

In Relay Max, Relay Pro runs CTD OBS as a child process: `/opt/ctd-obs/bin/ctd-obs-server` (no arguments;
`/opt/ctd-obs/ctd-obs-supervised.sh` links to it), source `server/ctd-obs-supervised.sh`. It starts a screen in memory on a free
display, CTD OBS in headless mode and CTD OBS Web's server (`node web-server/server.mjs`: the page, `/healthz`, the
signed identity check, the `/ws` proxy). No Caddy and no tini; it can be exec'd.

| Environment | |
|---|---|
| `CTD_OBS_DATA_DIR` | required: CTD OBS's config root (settings, scene collections, profiles, plugin config, logs in `<dir>/ctd-obs`), created 0700 |
| `CTD_OBS_WS_PASSWORD_FILE` | required: obs-websocket's password (0600, written by Relay Pro). Only read: never generated or printed |
| `CTD_OBS_IDENTITY_FILE` | required by the web server: Relay Pro's signed-identity secret |
| `CTD_OBS_WS_PORT` | obs-websocket's port, default `4455`, on 127.0.0.1 only (`CTD_OBS_WS_BIND`, CTD's obs-websocket patch) |
| `CTD_OBS_WEB_PORT`, `CTD_OBS_WEB_BASE_PATH` | the web server: `4860` (on 127.0.0.1 only), `/obs` |
| `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_PROFILE`, `CTD_OBS_RELAY_TOKEN_FILE` | passed through to CTD OBS (the CTD plugin's link to the local Relay) |
| `CTD_OBS_RECORDINGS_DIR` | recording folder of new profiles, default `<data dir>/recordings` |
| `CTD_OBS_SCREEN`, `CTD_OBS_ARGS` | the screen (`1920x1080x24`), extra CTD OBS arguments |
| `CTD_OBS_OBS_BIN`, `CTD_OBS_NODE`, `CTD_OBS_WEB_SERVER`, `CTD_OBS_WEB_ROOT` | where things are, when not in the installed tree |
| `CTD_OBS_BROWSER_GPU=1` | keep the browser source's GPU compositing (only with a GPU passed in) |

Behaviour: ready when `GET /healthz` on the web port answers 200. stdout is JSON lines only (the script's lifecycle
steps and the web server's lines); CTD OBS's own log is in `<data dir>/ctd-obs/logs`. SIGTERM: CTD OBS stops its
outputs, saves and quits, then the web server and the screen; exit 0 (well within Relay Pro's 30 s). If CTD OBS
crashes, it is started again with a backoff (1 s doubling to 30 s) while `/healthz` reports it. If CTD OBS hangs (12 s
without an answer or a new frame), `/healthz` gives no answer, which Relay Pro takes for a hung child. If the web
server stops after a minute or more, only it is started again; if it stops sooner, or the screen stops, the script exits 1; a configuration error exits 78 (don't restart). It runs as any user, with no
capabilities and no-new-privileges; give the container 1 GB of `/dev/shm` for the browser source.

**The seam (Relay Max).** In supervised mode the web server also answers calls from Relay's own server, never from
the browser. Each needs loopback and the same signed identity as `/obs/`; outside supervised mode they don't exist
(404). Relay-Pro `docs/relay-pro/ONE-APP.md` has the contract.

- `GET /healthz`, which also gives `renderTimeMs`, `renderLagged`, `encodeLagged`, `memoryMb` and
  `record: {active, paused, timecode, bytes, lastFile?}`. `lastFile` is the last recording's name, never its folder.
  - `bytes` is OBS's `outputBytes` for the recording: what this recording has been given to write so far, from 0
    at its start. It is `null` when nothing is recording or OBS doesn't say.
  - It counts data handed to the recording's file writer, **not** data that has reached the disk. So it stands still
    when no data reaches the recording (as the timecode does), but with a disk that stopped answering it keeps
    growing until OBS gives up on the disk (`docs/ctd/recording-errors.md`). To see what is on the disk, use the
    file's `size` in `GET <base>/api/recordings`.
- `POST <base>/api/record` with `{"action": "start" | "stop" | "pause" | "resume"}`:
  - 200 `{ok, record}` (`record` as in `/healthz`, `bytes` included);
  - 409 `{error}` when OBS says no;
  - 503 when CTD OBS isn't running.
- `GET <base>/api/video` → `{video, encoder, audio, recording, vertical, sending, resetNeeded}`.
  - `recording` is `{format, quality, formats, qualities}`.
    - format is OBS's RecFormat2, and quality (Simple output only) is `Stream`, `Small` or `HQ`.
    - The choices come with labels a person reads (`[{value, label}]`).
    - It needs only no recording running (`stop-recording`).
    - With Advanced output's Custom Output (FFmpeg) the file type is OBS's FFExtension, which isn't set here: `format`
      is null, `formats` is empty, and a format change is a 409.
  - `stop` (picture, encoder) means nothing sending and no recording running. A recording can share the stream's
    encoder, and OBS can't reset the video while any output runs. While only a recording runs, the 409's words say
    to stop the recording.
  - `sending.recording` says whether one is.
  - `sending.ndi` says whether NDI sends a picture (`sending.ndiVertical`: the vertical). OBS can't change the picture
    size or frame rate then either; the 409's words say to pause NDI or turn it off.
  - The landscape is OBS's own video plus the profile's Simple-output stream encoder.
  - The vertical canvas has its own size and shares that encoder.
  - `resetNeeded` says what each group needs before it can change: `stop` (both outputs stopped), `stop-vertical`,
    `restart` (applies after Restart video) or `none`.
- `PUT <base>/api/video` takes any part of that (admin only). Every value is checked first (400), then:
  - 409 `{error, group, groups}` names, in words, what needs the show stopped. Nothing is ever stopped to apply a
    change.
  - Changing the vertical switch needs no stop.
  - In Advanced output mode the encoder is read-only (409, also only after every value is checked).
- **Recordings** (Relay Max's Recordings page): the files in `CTD_OBS_RECORDINGS_DIR`, by name only, never a path.
  - `GET <base>/api/recordings` → `{recordings: [{name, size, duration, created, recording}], freeBytes, totalBytes}`.
    - Only regular files with a recording's extension are listed; links and other files are left out.
    - `duration` is read from the file (Matroska, MP4), or null.
    - `recording: true` marks the file still being written: the newest one while OBS records, or one written in
      the last 5 s.
  - `GET <base>/api/recordings/<name>`: the file, with single byte ranges (206/416), so downloads resume.
  - `DELETE <base>/api/recordings/<name>`: admin only.
  - A name is accepted only if the folder lists it right now, and its real path must stay inside the folder.
    Anything else is 404.
  - A file still being recorded can't be downloaded or deleted (409).
- `GET <base>/api/logs?tail=N`: the last N lines of CTD OBS's log (1–5000, default 500), as text, each line with its
  time. It's masked with the Logs panel's rules (`web/js/core/redact.js`, one source). If those rules can't be loaded,
  it answers 503 rather than sending anything unmasked. The lines come from the last 1 MiB of the log at most, so with
  very long lines fewer than N can come back; `x-log-truncated: 1` then says so, and `x-log-lines` gives the count.

**GPU:** with a GPU passed in (`devices: [/dev/dri]` and the render group, e.g. `group_add: ["<render gid>"]`), the
VAAPI encoders (Intel through the bundled iHD and Mesa drivers, AMD through Mesa's radeonsi) can encode; the launcher
logs the render node it found.

Drawing is separate from encoding, and it is what costs most without a card. Xvfb has no DRI3, so EGL on its display
always draws in software (Mesa llvmpipe). With an NVIDIA card passed in (NVIDIA Container Toolkit, with the capability
`graphics` beside `compute`, `video` and `utility`) CTD OBS draws on the card itself instead, as an EGL device, and
`/healthz` says `renderer: "gpu"` with the card's name. A card without a video encoder can do this too. When the card
can't be used, CTD OBS says so in its log and draws in software.

| Variable | What it does |
|---|---|
| `CTD_OBS_RENDER_DEVICE=0` | draw in software although an NVIDIA card is there |
| `CTD_OBS_RENDER_DEVICE=1` | try the card also when it isn't NVIDIA (Mesa's EGL devices for AMD and Intel; not tested yet) |

Try it with this image: `server/test/supervised-test.sh ctd-obs-server` runs it the way Relay Pro does and checks
all of the above.

## Using CTD OBS in another image

The Dockerfile's `ctd-obs` stage (`FROM scratch`) is CTD OBS as a **self-contained bundle** (`server/bundle.sh`):

- `/out/opt/ctd-obs`: CTD OBS, the browser source with CEF, the vertical canvas, obs-websocket, the supervised-mode
  launcher (`bin/ctd-obs-server`, `ctd-obs-supervised.sh` links to it), CTD OBS Web and its server (with `node_modules`),
  Xvfb and xkbcomp, Mesa's software OpenGL (llvmpipe), Qt's plugins, fonts, X keyboard data, and every shared
  library they use down to glibc and its loader. Every ELF file is patched to load from `/opt/ctd-obs` only
  (interpreter `/opt/ctd-obs/lib/ld-linux-x86-64.so.2`, RPATH into the bundle), so it runs on another distribution
  as it is: nothing is needed from the image's `/usr` but `/bin/sh`, coreutils and **Node.js 20+** (for CTD OBS Web's
  server). It must sit at `/opt/ctd-obs`.
- `/out/usr/share/doc/ctd-obs`: the licence notices and source list (`server/NOTICES.md`, `write-notices.sh`).

CI runs it on Relay Max's runtime base, `node:24.24.0-bookworm-slim` (Debian 12, glibc 2.36), unchanged, as
uid 568 (stage `bookworm-test`, `RUN_UID=568 server/test/supervised-test.sh`).

From the product repository (ctd-live-server-pro, ctd-obs as a submodule at `ctd-obs/`):

```sh
docker build --target ctd-obs -f ctd-obs/server/Dockerfile -t ctd-obs-bundle \
  --build-arg CTD_OBS_COMMIT=$(git -C ctd-obs rev-parse --short=7 HEAD) \
  --build-arg CTD_OBS_REVISION=$(git -C ctd-obs rev-parse HEAD) \
  ctd-obs
docker build --build-context ctd-obs=docker-image://ctd-obs-bundle -t product .
```

```dockerfile
FROM node:24.24.0-bookworm-slim
COPY --from=ctd-obs /out/ /
# Relay Pro runs /opt/ctd-obs/bin/ctd-obs-server (RELAY_PRO_OBS_CMD); give the container 1 GB of /dev/shm
```

Build args: `CTD_OBS_COMMIT` (version string), `CTD_OBS_REVISION` (notices and labels); optional
secret `extra_ca` (a TLS-intercepting proxy's CA, for npm).
The build context must be the ctd-obs checkout with its submodules. In bake or compose, the same stage is a named
context (`contexts: { ctd-obs: "target:ctd-obs" }` with the ctd-obs Dockerfile as another target). amd64 for now;
OBS's build spec names CEF for linux aarch64 too, so arm64 can follow. The bundle is about 1 GB (CEF and LLVM are most
of it).

The standalone image's own runtime stage uses the same tree without bundling (stage `assemble`, on Ubuntu 26.04 with
`server/runtime-packages.sh`, the one list of runtime packages, which the build checks against what the tree links).

## Security

- **Plain HTTP is for a private network only.** Without `CTD_OBS_DOMAIN` the page and the password challenge go over
  plain HTTP. Use it on a private network, through an SSH tunnel, or behind your own HTTPS reverse proxy; don't
  publish port 8080 on the internet. The compose file binds it to `127.0.0.1` for that reason.
- For access over the internet, set `CTD_OBS_DOMAIN` (a DNS name pointing at the server, ports 80 and 443 open) and
  Caddy serves HTTPS with an automatic certificate.
- Anyone with the password controls CTD OBS: streams, recordings, the stream key. Use a long generated one; the
  password never appears in a URL, and obs-websocket's challenge means it isn't sent as is.
- The web server sends `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, a Content-Security-Policy
  with `frame-ancestors 'none'` (and `X-Frame-Options: DENY`), and no `Server` header. Its admin API is off.
- obs-websocket listens on 127.0.0.1:4455 only, inside the container (CTD's obs-websocket patch,
  `server/patches/obs-websocket-bind.patch`, `CTD_OBS_WS_BIND`; CI checks the container's own address is closed).
  Only the web server reaches it.
- A desktop CTD OBS is unchanged: headless mode and the web server exist only in this image.

## Headless mode

`--ctd-headless` (or `CTD_OBS_HEADLESS=1`; the image sets both): no splash, first-run welcome, setup wizard, update
check, crash prompt (`--disable-shutdown-check`), stock plugins notice or missing files dialog; the main window starts
minimized on the virtual screen; and any modal window that still opens is answered within a second (a message box with
its escape/default button, a dialog with Cancel) and logged as `[CTD] headless: answered "<title>": <text>`. A `docker stop` (SIGTERM) quits without asking, stopping any stream or recording cleanly. Code:
`frontend/ctd/ctd-headless.cpp`.

## Tests

`server/test/e2e.py` (Python 3 and `pip install websockets`) runs against a running server, through `/ws` as the page
does: a wrong password is refused, the right one accepted; `GetVersion`; the CTD plugin's vendor `ctd` (a CTD Relay
Feed source in `GetFeeds`, `GetRelayFeedChoices`, and Properties by kind refused for `v4l2_input` and `xshm_input`; in
a supervised engine the Overlay source: its kind, its Properties by kind, and what it says without a Relay); a
scene with a colour source on program; a screenshot of it; a 3 s recording that lands in the recordings folder; and the
log (headless on, CTD plugin loaded, no dialog left waiting).

```sh
CTD_OBS_PASSWORD=<password> python3 server/test/e2e.py --url http://127.0.0.1:8080 \
  --recordings-dir ./recordings --expect-record-dir /recordings --log-command "docker logs ctd-obs"
```

CI: the workflow **CTD OBS Server** (`.github/workflows/ctd-server.yaml`) builds the image, starts it, runs this test
and, when `server/web/test/` exists, the web page's Playwright test against it.
