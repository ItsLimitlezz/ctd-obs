#!/usr/bin/env python3
"""What is changed over obs-websocket survives a crash of CTD OBS Server (frontend/ctd/ctd-headless.cpp).

  python3 server/test/saving.py --url ws://127.0.0.1:8080/ws --container ctd-obs-e2e      ($CTD_OBS_PASSWORD)

Changes the scene on Program, an item (hidden, moved, scaled, locked), a source's setting, its volume and mute, and adds
a filter; waits 5 s; kills the container (`docker kill`: SIGKILL, as an OOM kill or a power cut) and starts it again.
Then the same with a fader that keeps moving until the kill. Last: reading alone never writes the file. About a minute.
Needs `websockets` and docker.
"""

import argparse
import asyncio
import os
import subprocess
import sys
import time

from e2e import Failure, Obs, check, step

FIND = "find / -path '*basic/scenes/*.json' -not -path '/proc/*' 2>/dev/null"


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


async def crash(args: argparse.Namespace, obs: Obs) -> Obs:
    docker("kill", args.container)
    try:
        await obs.close()
    except Exception:  # it is gone
        pass
    docker("start", args.container)
    return await connect(args)


async def look(obs: Obs, names: dict, item: int) -> dict:
    where = {"sceneName": names["one"], "sceneItemId": item}
    transform = (await obs.request("GetSceneItemTransform", where))["sceneItemTransform"]
    return {
        "scene on Program": (await obs.request("GetCurrentProgramScene"))["currentProgramSceneName"],
        "item shown": (await obs.request("GetSceneItemEnabled", where))["sceneItemEnabled"],
        "item locked": (await obs.request("GetSceneItemLocked", where))["sceneItemLocked"],
        "position": round(transform["positionX"]),
        "scale": round(transform["scaleX"], 2),
        "colour": (await obs.request("GetInputSettings", {"inputName": names["colour"]}))["inputSettings"].get("color"),
        "volume": round((await obs.request("GetInputVolume", {"inputName": names["sound"]}))["inputVolumeDb"]),
        "muted": (await obs.request("GetInputMute", {"inputName": names["sound"]}))["inputMuted"],
        "filters": [f["filterName"] for f in
                    (await obs.request("GetSourceFilterList", {"sourceName": names["colour"]}))["filters"]],
    }


def compare(want: dict, got: dict, when: str) -> None:
    lost = [f"{key}: {got[key]!r}, not {want[key]!r}" for key in want if got[key] != want[key]]
    check(not lost, f"{when}, lost: {'; '.join(lost)}")


async def run(args: argparse.Namespace) -> None:
    obs = await connect(args)
    tag = f"saving {int(time.time())}"
    names = {"one": f"{tag} one", "two": f"{tag} two", "colour": f"{tag} colour", "sound": f"{tag} sound"}
    await obs.request("CreateScene", {"sceneName": names["two"]})
    await obs.request("CreateScene", {"sceneName": names["one"]})
    await obs.request("SetCurrentProgramScene", {"sceneName": names["one"]})
    item = (await obs.request("CreateInput", {
        "sceneName": names["one"], "inputName": names["colour"], "inputKind": "color_source_v3",
        "inputSettings": {"color": 0xFF0000FF, "width": 640, "height": 360}, "sceneItemEnabled": True}))["sceneItemId"]
    await obs.request("CreateInput", {"sceneName": names["one"], "inputName": names["sound"],
                                      "inputKind": "ffmpeg_source", "inputSettings": {}, "sceneItemEnabled": True})
    await asyncio.sleep(4)  # these are saved by OBS itself

    # 1. changes, then quiet
    where = {"sceneName": names["one"], "sceneItemId": item}
    await obs.request("SetSceneItemEnabled", {**where, "sceneItemEnabled": False})
    await obs.request("SetSceneItemTransform", {**where, "sceneItemTransform": {"positionX": 300, "scaleX": 0.5}})
    await obs.request("SetSceneItemLocked", {**where, "sceneItemLocked": True})
    await obs.request("SetInputSettings", {"inputName": names["colour"], "inputSettings": {"color": 0xFF00FF00}})
    await obs.request("SetInputVolume", {"inputName": names["sound"], "inputVolumeDb": -12})
    await obs.request("SetInputMute", {"inputName": names["sound"], "inputMuted": True})
    await obs.request("CreateSourceFilter", {"sourceName": names["colour"], "filterName": "Tint",
                                             "filterKind": "color_filter_v2", "filterSettings": {}})
    await obs.request("SetCurrentProgramScene", {"sceneName": names["two"]})
    want = {"scene on Program": names["two"], "item shown": False, "item locked": True, "position": 300, "scale": 0.5,
            "colour": 0xFF00FF00, "volume": -12, "muted": True, "filters": ["Tint"]}
    compare(want, await look(obs, names, item), "before the crash")
    await asyncio.sleep(5)
    obs = await crash(args, obs)
    compare(want, await look(obs, names, item), "changed, 5 s of quiet, crash")
    step(f"changed, 5 s of quiet, crash: all {len(want)} changes are there")

    # 2. a fader that never stands still: saved every 10 s all the same
    await obs.request("SetSceneItemTransform", {**where, "sceneItemTransform": {"positionX": 400}})
    start = time.monotonic()
    volume = -60.0
    while time.monotonic() - start < 13:
        volume = -60.0 + (time.monotonic() - start) * 4  # 4 dB a second
        await obs.request("SetInputVolume", {"inputName": names["sound"], "inputVolumeDb": volume})
        await asyncio.sleep(0.2)
    obs = await crash(args, obs)
    got = await look(obs, names, item)
    check(got["volume"] >= -26, f"a moving fader wasn't saved within 10 s: {got['volume']} dB, it was at {volume:.0f} dB")
    compare({**want, "position": 400, "volume": got["volume"]}, got, "while a fader moved, crash")
    step(f"a fader that kept moving: saved at {got['volume']} dB, crash at {volume:.0f} dB")

    # 3. reading alone writes nothing (the web page asks for these all the time)
    await asyncio.sleep(5)
    stamp = f"{FIND} | xargs -d '\\n' stat -c '%Y.%y %n'"
    before = docker("exec", args.container, "sh", "-c", stamp)
    check(before != "", "no scene collection file in the container")
    end = time.monotonic() + 12
    while time.monotonic() < end:
        await look(obs, names, item)
        for request in ("GetFeeds", "GetCapabilities"):
            await obs.request("CallVendorRequest", {"vendorName": "ctd", "requestType": request}, ok=False)
        await asyncio.sleep(0.3)
    check(docker("exec", args.container, "sh", "-c", stamp) == before, "the scene collection was written by reads alone")
    step("12 s of reads: the file wasn't written")

    for name in ("one", "two"):
        await obs.request("RemoveScene", {"sceneName": names[name]})
    await obs.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="ws://127.0.0.1:8080/ws", help="obs-websocket")
    parser.add_argument("--password", default=os.environ.get("CTD_OBS_PASSWORD"))
    parser.add_argument("--container", required=True, help="the container to kill and start again")
    args = parser.parse_args()
    if not args.password:
        parser.error("--password or CTD_OBS_PASSWORD is needed")
    try:
        asyncio.run(run(args))
    except Exception as error:
        print(f"saving: FAILED: {error if isinstance(error, Failure) else repr(error)}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
