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
repository with the `ubuntu` CMake preset, without the browser source (CEF), Wayland, PipeWire, VLC and scripting. The
first build takes a while (about an hour on 4 cores). The image isn't published anywhere yet. Publishing it is a
public release, and Juan decides when that happens.

## Run

```sh
mkdir -p recordings
docker run -d --name ctd-obs --stop-timeout 40 \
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
- obs-websocket listens inside the container on port 4455 (all of the container's interfaces: it has no
  bind-address setting). It isn't published, but other containers on the same Docker network could reach it, and it
  still asks for the password there. Keep CTD OBS Server on its own network.
- A desktop CTD OBS is unchanged: headless mode and the web server exist only in this image.

## Headless mode

`--ctd-headless` (or `CTD_OBS_HEADLESS=1`; the image sets both): no splash, first-run welcome, setup wizard, update
check, crash prompt (`--disable-shutdown-check`), stock plugins notice or missing files dialog; the main window starts
minimized on the virtual screen; and any modal window that still opens is answered within a second (a message box with
its escape/default button, a dialog with Cancel) and logged as `[CTD] headless: answered "<title>": <text>`. A `docker stop` (SIGTERM) quits without asking, stopping any stream or recording cleanly. Code:
`frontend/ctd/ctd-headless.cpp`.

## Tests

`server/test/e2e.py` (Python 3 and `pip install websockets`) runs against a running server, through `/ws` as the page
does: a wrong password is refused, the right one accepted; `GetVersion`; the CTD plugin's vendor `ctd`; a scene with a
colour source on program; a screenshot of it; a 3 s recording that lands in the recordings folder; and the log
(headless on, CTD plugin loaded, no dialog left waiting).

```sh
CTD_OBS_PASSWORD=<password> python3 server/test/e2e.py --url http://127.0.0.1:8080 \
  --recordings-dir ./recordings --expect-record-dir /recordings --log-command "docker logs ctd-obs"
```

CI: the workflow **CTD OBS Server** (`.github/workflows/ctd-server.yaml`) builds the image, starts it, runs this test
and, when `server/web/test/` exists, the web page's Playwright test against it.
