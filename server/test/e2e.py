#!/usr/bin/env python3
"""CTD OBS Server end-to-end test (docs/ctd/headless.md, Tests).

Runs against a running CTD OBS Server (the container, or CTD OBS started by hand with --ctd-headless) through the web
server's /ws, exactly as CTD OBS Web connects:

  python3 server/test/e2e.py --url http://127.0.0.1:8080 --password "$CTD_OBS_PASSWORD" \
      --recordings-dir ./recordings --log-command "docker logs ctd-obs-e2e"

Checks: the page and its security headers; obs-websocket refuses a wrong password and accepts the right one (v5
challenge); GetVersion; the CTD plugin's vendor "ctd", with a CTD Relay Feed source in its feed list and Properties by
kind refused for a V4L2 device; in a supervised engine the Overlay source (the kind, its Properties by kind, what it
says without a Relay); a scene with a colour source; switching the program scene;
a screenshot of it that shows the colour; a browser source (CEF) that draws a page; a 3 s recording whose file lands in the recordings folder; and in CTD OBS's
log: headless mode on, the CTD plugin loaded, no dialog left unanswered.

Needs Python 3.9+ and `websockets` (pip install websockets). Exits 1 with a message on the first failure.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import json
import os
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zlib

try:
    import websockets
except ImportError:  # pragma: no cover
    sys.exit("e2e: needs the Python package 'websockets' (pip install websockets)")

RPC_VERSION = 1
AUTH_FAILED = 4009  # obs-websocket WebSocketCloseCode::AuthenticationFailed
VENDOR = "ctd"  # the CTD plugin's obs-websocket vendor (plugins/ctd-live-source/src/obs/ws-vendor.c)


class Failure(Exception):
    pass


def step(text: str) -> None:
    print(f"e2e: {text}", flush=True)


def check(condition: bool, message: str) -> None:
    if not condition:
        raise Failure(message)


def auth_string(password: str, salt: str, challenge: str) -> str:
    secret = base64.b64encode(hashlib.sha256((password + salt).encode()).digest()).decode()
    return base64.b64encode(hashlib.sha256((secret + challenge).encode()).digest()).decode()


def close_code(exc: Exception) -> int | None:
    rcvd = getattr(exc, "rcvd", None)
    if rcvd is not None:
        return rcvd.code
    return getattr(exc, "code", None)


class Obs:
    """A minimal obs-websocket 5 client."""

    def __init__(self, ws):
        self.ws = ws

    @classmethod
    async def connect(cls, url: str, password: str) -> "Obs":
        ws = await websockets.connect(url, subprotocols=["obswebsocket.json"], max_size=64 * 1024 * 1024,
                                      open_timeout=10)
        hello = json.loads(await asyncio.wait_for(ws.recv(), 10))
        check(hello.get("op") == 0, f"expected Hello (op 0), got {hello}")
        identify = {"rpcVersion": RPC_VERSION, "eventSubscriptions": 0}
        auth = hello["d"].get("authentication")
        if auth:
            identify["authentication"] = auth_string(password, auth["salt"], auth["challenge"])
        await ws.send(json.dumps({"op": 1, "d": identify}))
        identified = json.loads(await asyncio.wait_for(ws.recv(), 10))
        check(identified.get("op") == 2, f"expected Identified (op 2), got {identified}")
        obs = cls(ws)
        obs.hello = hello
        return obs

    async def request(self, request_type: str, data: dict | None = None, ok: bool = True, timeout: float = 20) -> dict:
        request_id = str(uuid.uuid4())
        message = {"op": 6, "d": {"requestType": request_type, "requestId": request_id}}
        if data is not None:
            message["d"]["requestData"] = data
        await self.ws.send(json.dumps(message))
        deadline = time.monotonic() + timeout
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise Failure(f"{request_type}: no answer in {timeout:.0f} s")
            reply = json.loads(await asyncio.wait_for(self.ws.recv(), left))
            if reply.get("op") == 7 and reply["d"].get("requestId") == request_id:
                break
        status = reply["d"]["requestStatus"]
        if ok:
            check(status.get("result") is True,
                  f"{request_type} failed: code {status.get('code')} {status.get('comment', '')}")
        return reply["d"].get("responseData") or {}

    async def close(self) -> None:
        await self.ws.close()


# --- a small PNG reader (8-bit RGB/RGBA, not interlaced): enough to look at a screenshot's colour -----------------------

def png_pixels(data: bytes) -> tuple[int, int, int, list[bytes]]:
    check(data[:8] == b"\x89PNG\r\n\x1a\n", "the screenshot isn't a PNG")
    pos, idat, width, height, channels = 8, b"", 0, 0, 0
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
            check(depth == 8 and color in (2, 6) and interlace == 0, f"unexpected PNG format {depth}/{color}")
            channels = 3 if color == 2 else 4
        elif kind == b"IDAT":
            idat += body
        elif kind == b"IEND":
            break
    raw = zlib.decompress(idat)
    stride = width * channels
    rows, prev = [], bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind, line = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride):
            a = line[i - channels] if i >= channels else 0
            b = prev[i]
            c = prev[i - channels] if i >= channels else 0
            if kind == 1:
                line[i] = (line[i] + a) & 0xFF
            elif kind == 2:
                line[i] = (line[i] + b) & 0xFF
            elif kind == 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 0xFF
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 0xFF
        rows.append(bytes(line))
        prev = line
    return width, height, channels, rows


def http_get(url: str) -> tuple[int, dict, bytes]:
    request = urllib.request.Request(url, headers={"User-Agent": "ctd-obs-e2e"})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()
    except urllib.error.HTTPError as error:
        return error.code, {k.lower(): v for k, v in error.headers.items()}, error.read()


def read_log(command: str | None, path: str | None) -> str:
    if command:
        result = subprocess.run(command, shell=True, capture_output=True, text=True, errors="replace", check=False)
        return result.stdout + result.stderr
    if path:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    return ""


async def draws_page(obs, scene, name):
    """A browser source (CEF) with a red page, in the program scene: the picture turns red."""
    page = "data:text/html,<html><body style='margin:0;background:%23ff0000'></body></html>"
    await obs.request("CreateInput", {
        "sceneName": scene, "inputName": name, "inputKind": "browser_source",
        "inputSettings": {"url": page, "width": 1920, "height": 1080},
        "sceneItemEnabled": True,
    })
    # a browser source paints while it is shown: put it on program for the check
    await obs.request("SetCurrentProgramScene", {"sceneName": scene})
    deadline = time.monotonic() + 30
    while True:
        shot = await obs.request("GetSourceScreenshot", {"sourceName": scene, "imageFormat": "png",
                                                         "imageWidth": 160, "imageHeight": 90})
        width, height, channels, rows = png_pixels(base64.b64decode(shot["imageData"].split(",", 1)[1]))
        middle = rows[height // 2][(width // 2) * channels:(width // 2) * channels + 3]
        if middle[0] > 200 and middle[1] < 60 and middle[2] < 60:
            break
        check(time.monotonic() < deadline,
              f"the browser source didn't draw its red page in 30 s: rgb{tuple(middle)}")
        await asyncio.sleep(1)


async def no_flash(obs, scene, name):
    """CEF's first paint of a new page can be opaque white. A page with a red left edge that is see-through elsewhere is
    opened a few times and loaded again: in no picture on the way may the see-through part be anything else."""
    page = ("data:text/html,<html><style>html,body{margin:0;height:100%25;background:transparent}"
            "div{width:20%25;height:100%25;background:%23ff0000}</style><body><div></div></body></html>")
    pictures = 0
    seen = []

    async def watch(what, red_already):
        """Until the red edge is there (loading again: for 2 s, as it never goes away)."""
        nonlocal pictures
        start = time.monotonic()
        while True:
            shot = await obs.request("GetSourceScreenshot", {"sourceName": name, "imageFormat": "png",
                                                             "imageWidth": 64, "imageHeight": 36})
            width, height, channels, rows = png_pixels(base64.b64decode(shot["imageData"].split(",", 1)[1]))
            check(channels == 4, f"the browser source's picture has {channels} channels, not RGBA")
            pictures += 1
            row = rows[height // 2]
            at = time.monotonic() - start
            clear = row[(width * 3 // 4) * channels:(width * 3 // 4) * channels + 4]
            if clear[3] > 20:
                seen.append(f"{what}: rgba{tuple(clear)} after {at * 1000:.0f} ms")
            edge = row[(width // 20) * channels:(width // 20) * channels + 4]
            red = edge[0] > 200 and edge[1] < 60 and edge[2] < 60 and edge[3] > 200
            if red_already and at > 2:
                check(red, f"{what}: the page isn't drawn any more: rgba{tuple(edge)}")
                return
            if red and not red_already:
                return
            check(at < 30, f"{what}: the page wasn't drawn in 30 s: rgba{tuple(edge)}")

    for i in range(6):
        await obs.request("CreateInput", {
            "sceneName": scene, "inputName": name, "inputKind": "browser_source",
            "inputSettings": {"url": page, "width": 1920, "height": 1080}, "sceneItemEnabled": True,
        })
        await watch(f"opened, time {i + 1}", False)
        if i < 2:
            await obs.request("PressInputPropertiesButton", {"inputName": name, "propertyName": "refreshnocache"})
            await watch(f"loaded again, time {i + 1}", True)
        await obs.request("RemoveInput", {"inputName": name})
        await asyncio.sleep(0.5)
    check(not seen, f"a page that should be see-through covered the picture ({pictures} pictures): {'; '.join(seen)}")
    print(f"     {pictures} pictures while pages opened, none covered")


async def run(args: argparse.Namespace) -> None:
    base = args.url.rstrip("/")
    ws_url = ("wss" if base.startswith("https") else "ws") + base[base.index(":"):] + "/ws"
    if args.ws_url:
        ws_url = args.ws_url

    # 1. the web server, then obs-websocket behind it
    if not args.skip_http:
        step(f"waiting for the web server at {base}/")
        deadline = time.monotonic() + args.timeout
        while True:
            try:
                status, headers, _ = http_get(base + "/")
                if status == 200:
                    break
            except OSError:
                pass
            check(time.monotonic() < deadline, f"the web server at {base}/ didn't answer in {args.timeout} s")
            await asyncio.sleep(1)
        check(headers.get("referrer-policy") == "no-referrer", f"Referrer-Policy is {headers.get('referrer-policy')}")
        check(headers.get("x-content-type-options") == "nosniff", "X-Content-Type-Options isn't nosniff")
        check("frame-ancestors 'none'" in headers.get("content-security-policy", ""),
              "Content-Security-Policy has no frame-ancestors 'none'")
        step("web page served with its security headers")

    step(f"waiting for obs-websocket at {ws_url}")
    deadline = time.monotonic() + args.timeout
    obs = None
    while obs is None:
        try:
            obs = await Obs.connect(ws_url, args.password)
        except Failure:
            raise
        except Exception as error:  # not up yet (502 from Caddy, refused, closed)
            if close_code(error) == AUTH_FAILED:
                raise Failure("obs-websocket refused the password given to the test") from error
            check(time.monotonic() < deadline, f"obs-websocket didn't answer through {ws_url} in {args.timeout} s "
                                               f"(last error: {error!r})")
            await asyncio.sleep(2)
    check(obs.hello["d"].get("authentication") is not None, "obs-websocket doesn't ask for a password")
    step("signed in with the password (authentication required)")

    # 2. a wrong password is refused
    try:
        bad = await Obs.connect(ws_url, args.password + "-wrong")
        await bad.close()
        raise Failure("obs-websocket accepted a wrong password")
    except Failure:
        raise
    except Exception as error:
        check(close_code(error) == AUTH_FAILED, f"wrong password: expected close code {AUTH_FAILED}, got {error!r}")
    step("a wrong password is refused (4009)")

    try:
        # 3. versions
        # obs-websocket lets people in while CTD OBS still loads its scenes, and answers 207 "not ready" until then
        ready_by = time.monotonic() + 30
        while not (version := await obs.request("GetVersion", ok=time.monotonic() > ready_by)):
            await asyncio.sleep(0.25)
        step(f"GetVersion: OBS {version.get('obsVersion')}, obs-websocket {version.get('obsWebSocketVersion')}, "
             f"{version.get('platformDescription')}")
        check("CallVendorRequest" in version.get("availableRequests", []), "no CallVendorRequest")

        # 4. the CTD plugin's vendor requests
        vendor = await obs.request("CallVendorRequest", {"vendorName": VENDOR, "requestType": "GetFeeds",
                                                         "requestData": {}})
        feeds = (vendor.get("responseData") or {}).get("feeds")
        check(isinstance(feeds, list), f"vendor {VENDOR} GetFeeds: no feeds list in {vendor}")
        step(f"CTD plugin vendor '{VENDOR}' answers (GetFeeds: {len(feeds)} feeds)")

        # 4b. a CTD Relay Feed source is in that list (kind "relay") with nothing guessed, the requests that are only
        # for CTD Live sources say so, and its cameras can be asked for (plugins/ctd-live-source/docs/api.md)
        async def ctd(request_type: str, data: dict) -> dict:
            answer = await obs.request("CallVendorRequest", {"vendorName": VENDOR, "requestType": request_type,
                                                             "requestData": data})
            return answer.get("responseData") or {}

        relay = f"CTD e2e relay feed {int(time.time())}"
        relay_scene = f"{relay} scene"  # never on program: nothing shows the source, so nothing plays
        await obs.request("CreateScene", {"sceneName": relay_scene})
        await obs.request("CreateInput", {"sceneName": relay_scene, "inputName": relay,
                                          "inputKind": "ctd_relay_feed_source", "inputSettings": {"feed": ""},
                                          "sceneItemEnabled": True})
        rows = [f for f in (await ctd("GetFeeds", {})).get("feeds") or [] if f.get("sourceName") == relay]
        check(len(rows) == 1, f"GetFeeds: the relay feed source isn't listed once: {rows}")
        row = rows[0]
        check(row.get("kind") == "relay" and row.get("state") == "DISCONNECTED" and row.get("relayState") == "hidden",
              f"GetFeeds: a relay feed no scene shows should be kind relay, DISCONNECTED, hidden: {row}")
        check(row.get("feed") == "" and not row.get("width") and not row.get("height") and not row.get("fps")
              and row.get("transport") == "", f"GetFeeds: a relay feed that isn't playing has a size or a feed: {row}")
        one = (await ctd("GetFeed", {"sourceName": relay})).get("feed") or {}
        check(one.get("kind") == "relay" and one.get("sourceName") == relay, f"GetFeed: not the relay feed: {one}")
        choices = await ctd("GetRelayFeedChoices", {"sourceName": relay})
        check(choices.get("ok") is True and isinstance(choices.get("choices"), list) and choices.get("feed") == "",
              f"GetRelayFeedChoices: {choices}")
        other = await ctd("GetRelayFeedChoices", {"sourceName": f"{relay} (none)"})
        check(other.get("ok") is False and other.get("error") == "no such CTD Relay Feed source",
              f"GetRelayFeedChoices for a source that isn't there: {other}")
        for request_type, data in (("SetAudioRepair", {"fillGaps": True}), ("ResetAudio", {}),
                                   ("SetDelays", {"videoMs": 10}), ("StartSyncCheck", {})):
            refused = await ctd(request_type, {"sourceName": relay, **data})
            check(refused.get("ok") is False and refused.get("error") == "not for a CTD Relay Feed source",
                  f"{request_type} on a relay feed source: {refused}")
        await obs.request("RemoveInput", {"inputName": relay})
        await obs.request("RemoveScene", {"sceneName": relay_scene})
        step(f"a CTD Relay Feed source is in GetFeeds (kind relay, {row.get('state')}); its cameras can be asked "
             f"({len(choices['choices'])} now); CTD Live-only requests refuse it")

        # 4c. Properties by kind for a V4L2 device or an X screen capture are refused, not asked of libobs: that ended
        # CTD OBS
        kinds = (await obs.request("GetInputKindList", {"unversioned": False})).get("inputKinds") or []
        for kind in ("v4l2_input", "xshm_input", "xshm_input_v2"):
            if kind not in kinds:
                step(f"no {kind} in this build: its Properties-by-kind check is skipped")
                continue
            schema = await ctd("GetPropertiesSchema", {"target": "input", "kind": kind})
            check(schema.get("ok") is False and "need a source" in str(schema.get("error")),
                  f"GetPropertiesSchema by kind for {kind} wasn't refused: {str(schema)[:200]}")
            await obs.request("GetVersion")
            step(f"GetPropertiesSchema by kind for {kind} is refused, and CTD OBS still answers")

        # 4d. The Overlay source (plugins/ctd-live-source/docs/supervised.md, section 9): only a supervised engine has
        # the kind. Without a Relay it has nothing to draw, but it must exist, say why, and keep to its three settings.
        overlay_kind = "ctd_overlay_source"
        if overlay_kind in kinds:
            schema = await ctd("GetPropertiesSchema", {"target": "input", "kind": overlay_kind})
            names = [p.get("name") for p in schema.get("properties") or []]
            check(schema.get("ok") is not False and "overlay_id" in names,
                  f"GetPropertiesSchema by kind for {overlay_kind}: {str(schema)[:200]}")
            choices = await ctd("GetOverlayChoices", {})
            check(choices.get("ok") is True and isinstance(choices.get("overlays"), list) and "known" in choices,
                  f"GetOverlayChoices: {str(choices)[:200]}")
            overlay = f"CTD e2e overlay {int(time.time())}"
            overlay_scene = f"{overlay} scene"
            await obs.request("CreateScene", {"sceneName": overlay_scene})
            await obs.request("CreateInput", {"sceneName": overlay_scene, "inputName": overlay, "inputKind": overlay_kind,
                                              "inputSettings": {"overlay_id": "ctd-e2e-none"}})
            said = await ctd("GetOverlayState", {"sourceName": overlay})
            check(said.get("ok") is True and said.get("overlayId") == "ctd-e2e-none" and said.get("text")
                  and said.get("state") in ("loading", "waiting", "removed", "problem"), f"GetOverlayState: {said}")
            settings = (await obs.request("GetInputSettings", {"inputName": overlay})).get("inputSettings") or {}
            check(set(settings) <= {"overlay_id", "canvas", "overlay_name"}, f"an Overlay source's settings: {settings}")
            inputs = [i.get("inputName") for i in (await obs.request("GetInputList")).get("inputs") or []]
            check(inputs.count(overlay) == 1 and not [i for i in inputs if i != overlay and overlay in str(i)],
                  f"the Overlay source's page is in the input list: {inputs}")
            other = await ctd("GetOverlayState", {"sourceName": f"{overlay} (none)"})
            check(other.get("ok") is False, f"GetOverlayState for a source that isn't there: {other}")
            await obs.request("RemoveInput", {"inputName": overlay})
            await obs.request("RemoveScene", {"sceneName": overlay_scene})
            await obs.request("GetVersion")
            step(f"the Overlay source: Properties by kind, GetOverlayChoices ({len(choices['overlays'])} overlays), a "
                 f"source that says \"{said.get('state')}\" with only its own settings; CTD OBS still answers")
        else:
            step("no Overlay source in this engine (it is not supervised): its checks are skipped")

        # 5. a scene with a colour source, on program
        scene = f"CTD e2e {int(time.time())}"
        await obs.request("CreateScene", {"sceneName": scene})
        await obs.request("CreateInput", {
            "sceneName": scene, "inputName": f"{scene} colour", "inputKind": "color_source_v3",
            "inputSettings": {"color": 0xFF00FF00, "width": 1920, "height": 1080},  # ABGR: opaque green
            "sceneItemEnabled": True,
        })
        await obs.request("SetCurrentProgramScene", {"sceneName": scene})
        current = await obs.request("GetCurrentProgramScene")
        check(current.get("currentProgramSceneName", current.get("sceneName")) == scene,
              f"program scene is {current}, not {scene}")
        step(f"created '{scene}' with a colour source and put it on program")

        # 6. a screenshot shows it
        await asyncio.sleep(0.5)
        shot = await obs.request("GetSourceScreenshot", {"sourceName": scene, "imageFormat": "png",
                                                         "imageWidth": 160, "imageHeight": 90})
        image = shot.get("imageData", "")
        check(image.startswith("data:image/png;base64,"), f"GetSourceScreenshot: no PNG data URL ({image[:40]!r})")
        width, height, channels, rows = png_pixels(base64.b64decode(image.split(",", 1)[1]))
        middle = rows[height // 2][(width // 2) * channels:(width // 2) * channels + 3]
        red, green, blue = middle[0], middle[1], middle[2]
        check(green > 200 and red < 60 and blue < 60, f"the screenshot isn't green in the middle: rgb{tuple(middle)}")
        step(f"GetSourceScreenshot: {width}x{height} PNG, green as set")

        # 6b. the browser source (CEF) draws a page
        if not args.no_browser:
            browser_scene = f"{scene} browser"
            await obs.request("CreateScene", {"sceneName": browser_scene})
            await draws_page(obs, browser_scene, f"{scene} page")
            step("browser source (CEF) draws a page")
            await no_flash(obs, browser_scene, f"{scene} see-through")
            step("a page that opens, or is loaded again, never covers the picture (server/patches/obs-browser-first-paint.patch)")
            await obs.request("SetCurrentProgramScene", {"sceneName": scene})
            await obs.request("RemoveScene", {"sceneName": browser_scene})

        # 7. a recording lands in the recordings folder
        record_dir = (await obs.request("GetRecordDirectory")).get("recordDirectory")
        step(f"recording folder: {record_dir}")
        if args.expect_record_dir:
            check(record_dir == args.expect_record_dir,
                  f"the recording folder is {record_dir}, not {args.expect_record_dir}")
        status = await obs.request("GetRecordStatus")
        check(not status.get("outputActive"), "a recording is already running")
        await obs.request("StartRecord")
        await asyncio.sleep(3)
        status = await obs.request("GetRecordStatus")
        check(status.get("outputActive") is True, f"the recording didn't start: {status}")
        stopped = await obs.request("StopRecord")
        output_path = stopped.get("outputPath", "")
        check(output_path != "", "StopRecord gave no outputPath")
        deadline = time.monotonic() + 10
        while (await obs.request("GetRecordStatus")).get("outputActive"):
            check(time.monotonic() < deadline, "the recording didn't stop in 10 s")
            await asyncio.sleep(0.25)
        name = os.path.basename(output_path)
        if args.recordings_dir:
            host_path = os.path.join(args.recordings_dir, name)
            deadline = time.monotonic() + 10
            while not (os.path.exists(host_path) and os.path.getsize(host_path) > 10_000):
                check(time.monotonic() < deadline, f"the recording {name} isn't in {args.recordings_dir} "
                                                   f"(or is nearly empty)")
                await asyncio.sleep(0.5)
            step(f"recorded {output_path}: {os.path.getsize(host_path)} bytes in {args.recordings_dir}")
        else:
            step(f"recorded {output_path} (no --recordings-dir: file not checked)")

        # the UI thread answers (frontend requests run on it): no dialog is holding CTD OBS
        studio = await obs.request("GetStudioModeEnabled")
        await obs.request("SetStudioModeEnabled", {"studioModeEnabled": not studio.get("studioModeEnabled")})
        await obs.request("SetStudioModeEnabled", {"studioModeEnabled": bool(studio.get("studioModeEnabled"))})
        step("the UI thread answers (Studio Mode on/off)")

        if args.cleanup:
            await obs.request("RemoveScene", {"sceneName": scene})

        if args.leave_recording:
            await obs.request("StartRecord")
            await asyncio.sleep(2)
            check((await obs.request("GetRecordStatus")).get("outputActive") is True, "the recording didn't start")
            step("left a recording running (for a stop test)")
    finally:
        await obs.close()

    # 8. CTD OBS's log
    log = read_log(args.log_command, args.log_file)
    if args.log_command or args.log_file:
        check(log.strip() != "", "the log is empty")
        # the log file starts after the first lines, so it may only have the command line
        check("[CTD] headless: on" in log or ("Command Line Arguments:" in log and "--ctd-headless" in log),
              "the log has no '[CTD] headless: on' nor --ctd-headless: not started in headless mode?")
        check("plugin loaded" in log, "the log has no 'plugin loaded' from the CTD plugin")
        answered = [line for line in log.splitlines() if "[CTD] headless: answered" in line]
        for line in answered:
            step(f"log: {line.strip()}")
        stuck = [line for line in answered if line.rstrip().endswith(" closed")]
        check(not stuck, f"a dialog didn't close when answered: {stuck}")
        check("[CTD] The last session didn't shut down cleanly" not in log or args.allow_unclean,
              "CTD OBS reported an unclean shutdown of the last session")
        step(f"log: headless on, CTD plugin loaded, {len(answered)} dialog(s) answered, none left waiting")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default=os.environ.get("CTD_OBS_URL", "http://127.0.0.1:8080"),
                        help="the web server (default http://127.0.0.1:8080); obs-websocket is <url>/ws")
    parser.add_argument("--ws-url", help="obs-websocket's URL instead of <url>/ws (e.g. ws://127.0.0.1:4455)")
    parser.add_argument("--skip-http", action="store_true", help="don't check the web page (with --ws-url)")
    parser.add_argument("--password", default=os.environ.get("CTD_OBS_PASSWORD"), help="obs-websocket's password "
                        "(default: $CTD_OBS_PASSWORD)")
    parser.add_argument("--recordings-dir", help="the host folder mounted at /recordings, to find the recording in")
    parser.add_argument("--expect-record-dir", default=None,
                        help="the recording folder CTD OBS must report (e.g. /recordings)")
    parser.add_argument("--log-command", help="prints CTD OBS's log (e.g. 'docker logs ctd-obs-e2e')")
    parser.add_argument("--log-file", help="CTD OBS's log file")
    parser.add_argument("--allow-unclean", action="store_true", help="don't fail on an unclean-shutdown warning")
    parser.add_argument("--no-browser", action="store_true", help="skip the browser source check")
    parser.add_argument("--cleanup", action="store_true", help="remove the test scene at the end")
    parser.add_argument("--leave-recording", action="store_true",
                        help="start a recording at the end and leave it running (to test a stop while recording)")
    parser.add_argument("--timeout", type=int, default=180, help="seconds to wait for the server (default 180)")
    args = parser.parse_args()
    if not args.password:
        parser.error("--password or CTD_OBS_PASSWORD is needed")
    try:
        asyncio.run(run(args))
    except Failure as failure:
        print(f"e2e: FAILED: {failure}", file=sys.stderr, flush=True)
        return 1
    except Exception as error:  # an unexpected error is a failure too, with its type
        print(f"e2e: FAILED: {error!r}", file=sys.stderr, flush=True)
        return 1
    print("e2e: all checks passed", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
