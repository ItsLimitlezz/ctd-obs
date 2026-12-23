#!/usr/bin/env python3
"""The desktop app draws a page in a browser source, and a page that opens never flashes white.

  python3 server/test/desktop.py --app <folder of the unpacked package>      (Windows: the zip; macOS: with CTD OBS.app)

Starts the packaged app in headless mode (no window waits for anybody) with obs-websocket on a port of its own, once
with browser sources drawn on the graphics card (the default) and once without, and runs e2e.py's checks of a browser
source. For a machine nobody uses: on Windows the settings go into the folder (--portable), on macOS into the user's
own. Needs `websockets`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from e2e import Failure, Obs, check, draws_page, no_flash, step

PASSWORD = "desktop-test-only"
PORT = 14466


def write_settings(settings: Path, way: str) -> None:
    websocket = settings / "plugin_config" / "obs-websocket"
    websocket.mkdir(parents=True, exist_ok=True)
    (websocket / "config.json").write_text(json.dumps({
        "alerts_enabled": False, "auth_required": True, "first_load": False, "server_enabled": True,
        "server_password": PASSWORD, "server_port": PORT}), encoding="utf-8")
    (settings / "global.ini").write_text("[General]\nBrowserHWAccel=" + ("false" if way == "processor" else "true") + "\n"
                                         + ("[Video]\nRenderer=Metal\n" if way == "metal" else ""), encoding="utf-8")


def start(app: Path, way: str) -> tuple[subprocess.Popen, Path]:
    arguments = ["--ctd-headless", "--multi", "--disable-shutdown-check", "--disable-updater"]
    if sys.platform == "win32":
        programs = sorted((app / "bin" / "64bit").glob("ctd-obs64.exe"))
        settings, folder = app / "config" / "ctd-obs", app / "bin" / "64bit"
        arguments.append("--portable")
    else:
        programs = sorted(app.glob("CTD OBS.app/Contents/MacOS/OBS"))
        settings, folder = Path.home() / "Library" / "Application Support" / "ctd-obs", app
    check(len(programs) == 1, f"{len(programs)} programs in {app}, not 1")
    write_settings(settings, way)
    # headless mode draws pages on the processor, whatever the setting, unless it is told that there is a card
    environment = {**os.environ, "CTD_OBS_BROWSER_GPU": "0" if way == "processor" else "1"}
    return subprocess.Popen([str(programs[0]), *arguments], cwd=folder, env=environment), settings


async def connect(process: subprocess.Popen) -> Obs:
    deadline = time.monotonic() + 120
    while True:
        check(process.poll() is None, f"CTD OBS quit while it started (code {process.returncode})")
        try:
            obs = await Obs.connect(f"ws://127.0.0.1:{PORT}", PASSWORD)
            await obs.request("GetSceneList")
            return obs
        except Exception as error:  # not up yet
            check(time.monotonic() < deadline, f"CTD OBS didn't answer in 120 s: {error!r}")
            await asyncio.sleep(1)


async def pages(process: subprocess.Popen, settings: Path, way: str) -> None:
    obs = await connect(process)
    log = sorted((settings / "logs").glob("*.txt"))[-1].read_text(encoding="utf-8", errors="replace")
    drawn = f"Browser Hardware Acceleration: {'false' if way == 'processor' else 'true'}"
    check(drawn in log, f"the log doesn't say \"{drawn}\"")
    await asyncio.sleep(5)  # a scene that is added while CTD OBS still starts can freeze it (a known fault, not this one)
    scene = f"desktop {int(time.time())}"
    await obs.request("CreateScene", {"sceneName": scene})
    await draws_page(obs, scene, f"{scene} page")
    await no_flash(obs, scene, f"{scene} see-through")
    await obs.close()


async def warm_up(process: subprocess.Popen) -> None:
    obs = await connect(process)
    await asyncio.sleep(5)  # as in pages
    scene = f"warm-up {int(time.time())}"
    await obs.request("CreateScene", {"sceneName": scene})
    await obs.request("SetCurrentProgramScene", {"sceneName": scene})
    await obs.request("CreateInput", {"sceneName": scene, "inputName": f"{scene} page", "inputKind": "browser_source",
                                      "inputSettings": {"url": "about:blank"}, "sceneItemEnabled": True})
    await asyncio.sleep(10)
    await obs.request("RemoveInput", {"inputName": f"{scene} page"})
    await obs.close()


def stop(process: subprocess.Popen) -> None:
    if process.poll() is None:
        process.send_signal(signal.SIGTERM)  # Windows: ends it at once
        try:
            process.wait(30)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(30)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--app", required=True, type=Path)
    parser.add_argument("--warm-up", action="store_true",
                        help="start once before the checks and open a page without judging it: on a Mac where CTD OBS "
                             "never ran, the first page of the first start isn't drawn (a known fault)")
    parser.add_argument("--ways", nargs="+", choices=["card", "metal", "processor"], default=["card", "processor"],
                        help="how browser sources are drawn; metal: on the card, with CTD OBS's Metal renderer (macOS)")
    args = parser.parse_args()
    failed = False
    if args.warm_up:
        process, settings = start(args.app.resolve(), args.ways[0])
        try:
            asyncio.run(asyncio.wait_for(warm_up(process), 150))
        finally:
            stop(process)
    for way in args.ways:
        process, settings = start(args.app.resolve(), way)
        try:
            asyncio.run(asyncio.wait_for(pages(process, settings, way), 400))
            step(f"{way}: pages draw and never cover the picture")
        except Exception as error:
            failed = True
            print(f"desktop ({way}): FAILED: {error if isinstance(error, Failure) else repr(error)}", flush=True)
            for log in sorted((settings / "logs").glob("*.txt"))[-1:]:
                print(f"--- {log.name}\n" + "\n".join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-150:]),
                      flush=True)
        finally:
            stop(process)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
