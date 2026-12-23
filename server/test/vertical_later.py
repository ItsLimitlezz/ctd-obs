#!/usr/bin/env python3
"""The vertical canvas keeps its size while it is off, so what is placed in its scenes is there when it is switched on.

  python3 server/test/vertical_later.py --url ws://127.0.0.1:8080/ws --container ctd-obs-e2e      ($CTD_OBS_PASSWORD)

Switches the vertical canvas off, puts a colour that fills the picture and a moved, scaled one in a vertical scene, and
looks at both: at once, after a restart with the canvas off, and with the canvas on. Then it writes the scene into the
collection as CTD OBS saved it before this was fixed (every position lost, `scale_ref` 0) and starts again: the picture
is filled again. The container is restarted twice; about a minute. Needs `websockets` and docker.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import subprocess
import sys
import tempfile
import time

from e2e import Failure, Obs, check, png_pixels, step

VERTICAL = "aitum-vertical-canvas"  # the vertical canvas's obs-websocket vendor
FIND = "find / -path '*basic/scenes/*.json' -not -path '/proc/*' 2>/dev/null"
RED, BLUE = 0xFF0000FF, 0xFFFF0000  # ABGR


def docker(*args: str) -> str:
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True).stdout.strip()


async def connect(args: argparse.Namespace) -> Obs:
    deadline = time.monotonic() + 120
    while True:
        try:
            obs = await Obs.connect(args.url, args.password)
            await obs.request("GetSceneList")
            return obs
        except Exception as error:  # not up yet
            check(time.monotonic() < deadline, f"CTD OBS didn't answer in 120 s: {error!r}")
            await asyncio.sleep(1)


async def switch(obs: Obs, on: bool) -> bool:
    """Returns whether it was on."""
    async def vendor(request: str, data: dict) -> dict:
        reply = await obs.request("CallVendorRequest",
                                  {"vendorName": VERTICAL, "requestType": request, "requestData": data})
        return reply["responseData"]
    before = (await vendor("get_enabled", {}))["enabled"]
    if before != on:
        reply = await vendor("set_enabled", {"enabled": on})
        check(reply.get("success") is True, f"the vertical canvas couldn't be switched {'on' if on else 'off'}: {reply}")
    return before


async def look(obs: Obs, scene: str, when: str, want: list[tuple[int, dict]], colours: dict,
               size: dict | None = None) -> tuple[int, int]:
    """The items' places, and the scene's colours at points given in parts of the picture. Returns its size."""
    canvases = (await obs.request("GetCanvasList"))["canvases"]
    canvas = next((c["canvasUuid"] for c in canvases if c["canvasName"] == "Vertical"), None)
    check(canvas is not None, f"{when}: no canvas named Vertical in {canvases}")
    where = {"canvasUuid": canvas, "sceneName": scene}
    for item, transform in want:
        got = (await obs.request("GetSceneItemTransform", {**where, "sceneItemId": item}))["sceneItemTransform"]
        wrong = [f"{key}: {got[key]}, not {value}" for key, value in transform.items()
                 if not isinstance(got[key], (int, float)) or abs(got[key] - value) > 1]
        check(not wrong, f"{when}, item {item}: {'; '.join(wrong)}")
    image = (await obs.request("GetSourceScreenshot", {"canvasUuid": canvas, "sourceName": scene,
                                                       "imageFormat": "png", **(size or {})}))["imageData"]
    width, height, channels, rows = png_pixels(base64.b64decode(image.split(",", 1)[1]))
    check(height > width > 0, f"{when}: the vertical scene is {width}x{height}")
    for (x, y), colour in colours.items():
        left = min(int(x * width), width - 1) * channels
        got = tuple(rows[min(int(y * height), height - 1)][left:left + 3])
        check(all(abs(a - b) < 40 for a, b in zip(got, colour)), f"{when}: {got} at {x},{y}, not {colour}")
    return width, height


def break_file(args: argparse.Namespace, path: str, scene: str) -> None:
    """The scene's items as they were saved when the canvas had no size. The container is stopped."""
    with tempfile.TemporaryDirectory() as folder:
        file = os.path.join(folder, "collection.json")
        docker("cp", f"{args.container}:{path}", file)
        with open(file, encoding="utf-8") as opened:
            collection = json.load(opened)
        items = [item for source in collection["sources"] if source["name"] == scene
                 for item in source["settings"]["items"]]
        check(len(items) == 2, f"{len(items)} items in the saved vertical scene, not 2")
        for item in items:
            item.update({"pos": {}, "pos_rel": {}, "bounds": {}, "bounds_rel": {}, "scale_ref": {"x": 0.0, "y": 0.0}})
        with open(file, "w", encoding="utf-8") as opened:
            json.dump(collection, opened)
        os.chmod(file, 0o666)
        docker("cp", file, f"{args.container}:{path}")


async def run(args: argparse.Namespace) -> None:
    obs = await connect(args)
    was_on = await switch(obs, False)
    canvases = (await obs.request("GetCanvasList"))["canvases"]
    canvas = next((c["canvasUuid"] for c in canvases if c["canvasName"] == "Vertical"), None)
    check(canvas is not None, f"no canvas named Vertical in {canvases}")
    scene = f"vertical later {int(time.time())}"
    where = {"canvasUuid": canvas, "sceneName": scene}
    await obs.request("CreateScene", where)
    width, height = await look(obs, scene, "an empty scene, off", [], {})
    small_picture = {"imageWidth": width // 4, "imageHeight": height // 4}  # quicker to read

    async def colour(name: str, abgr: int, transform: dict) -> int:
        item = (await obs.request("CreateInput", {
            **where, "inputName": f"{scene} {name}", "inputKind": "color_source_v3",
            "inputSettings": {"color": abgr, "width": 200, "height": 200}}))["sceneItemId"]
        await obs.request("SetSceneItemTransform", {**where, "sceneItemId": item, "sceneItemTransform": transform})
        return item

    fill = {"positionX": 0, "positionY": 0, "boundsWidth": width, "boundsHeight": height}
    full = await colour("red", RED, {**fill, "boundsType": "OBS_BOUNDS_STRETCH"})
    place = {"positionX": round(width / 2), "positionY": round(height / 2), "scaleX": 1.5, "scaleY": 1.5}
    small = await colour("blue", BLUE, place)
    want = [(full, fill), (small, place)]
    colours = {(0.1, 0.1): (255, 0, 0), (0.9, 0.9): (255, 0, 0), (0.55, 0.52): (0, 0, 255)}
    await look(obs, scene, "placed while it is off", want, colours, small_picture)

    await obs.close()
    docker("restart", "-t", "60", args.container)
    obs = await connect(args)
    await look(obs, scene, "started again, off", want, colours, small_picture)
    await switch(obs, True)
    await look(obs, scene, "switched on", want, colours, small_picture)
    step(f"the vertical canvas ({width}x{height}): placed while it was off, and it is all there when it is on")

    # quitting for the restart above saved it; grep says 1 for every collection without the scene
    path = docker("exec", args.container, "sh", "-c",
                  f"{FIND} | xargs -d '\\n' grep -l '{scene}' || true").splitlines()
    check(len(path) == 1, f"the vertical scene is in {len(path)} saved collections, not 1")
    await switch(obs, False)
    await obs.close()
    docker("stop", "-t", "60", args.container)
    break_file(args, path[0], scene)
    docker("start", args.container)
    obs = await connect(args)
    await switch(obs, True)
    await look(obs, scene, "a collection saved without places", [(full, fill)],
               {(0.02, 0.02): (0, 0, 255), (0.9, 0.1): (255, 0, 0), (0.9, 0.9): (255, 0, 0)}, small_picture)
    step("a scene saved without its places: the picture is filled again")

    await obs.request("RemoveScene", where)
    await switch(obs, was_on)
    await obs.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="ws://127.0.0.1:8080/ws", help="obs-websocket")
    parser.add_argument("--password", default=os.environ.get("CTD_OBS_PASSWORD"))
    parser.add_argument("--container", required=True, help="the container to stop and start again")
    args = parser.parse_args()
    if not args.password:
        parser.error("--password or CTD_OBS_PASSWORD is needed")
    try:
        asyncio.run(run(args))
    except Exception as error:
        print(f"vertical_later: FAILED: {error if isinstance(error, Failure) else repr(error)}", file=sys.stderr,
              flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
