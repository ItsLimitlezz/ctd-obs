#!/usr/bin/env python3
"""CTD OBS Server load measurement (docs/ctd/headless.md, "Measured").

Against a running CTD OBS (the container, through obs-websocket), for a fixed time (default 60 s):
  landscape  1920x1080 at 30 fps: a moving test video (--media, a file CTD OBS can read) or a colour source, plus an
             animated browser source (CEF) as an overlay; recorded with x264 veryfast, CBR 6000 kb/s
  vertical   the vertical canvas, 1080x1920 at 30 fps, showing the same video; recorded too (it follows OBS's
             encoder settings: x264 veryfast)
Both encode at once. Published: CPU (CTD OBS's own GetStats, and `docker stats` for the whole container when
--container is given), average frame render time, active fps, render skipped frames and encoder skipped frames for
the landscape canvas, and the vertical output's frames and skipped frames.

  python3 server/test/measure.py --url ws://127.0.0.1:8080/ws --password ... --media /media/test.mp4 \
      --container ctd-obs-e2e --json measure.json --markdown measure.md

Needs Python 3.9+ and `websockets`. Exits 1 when the run fails (not when the numbers are poor: they are reported).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import platform
import statistics
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from e2e import Failure, Obs, check, step  # noqa: E402

VERTICAL_VENDOR = "aitum-vertical-canvas"
OVERLAY = ("data:text/html,<html><body style='margin:0;background:transparent'>"
           "<div style='position:absolute;left:5%25;bottom:8%25;padding:24px 48px;font:bold 64px sans-serif;"
           "color:white;background:%23d0006f;animation:s 2s linear infinite alternate'>CTD OBS Server</div>"
           "<style>@keyframes s{from{transform:translateX(0)}to{transform:translateX(600px)}}</style></body></html>")


def docker_cpu(container: str) -> float | None:
    try:
        out = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.CPUPerc}}", container],
                             capture_output=True, text=True, timeout=20, check=True).stdout.strip()
        return float(out.rstrip("%"))
    except (subprocess.SubprocessError, ValueError, OSError):
        return None


async def vendor(obs: Obs, request_type: str, data: dict | None = None) -> dict:
    reply = await obs.request("CallVendorRequest", {"vendorName": VERTICAL_VENDOR, "requestType": request_type,
                                                    "requestData": data or {}})
    return reply.get("responseData") or {}


async def run(args: argparse.Namespace) -> dict:
    obs = await Obs.connect(args.url, args.password)
    try:
        # 1080p30 landscape, x264 veryfast for streaming and recording ("Same as stream")
        await obs.request("SetVideoSettings", {"baseWidth": 1920, "baseHeight": 1080, "outputWidth": 1920,
                                               "outputHeight": 1080, "fpsNumerator": 30, "fpsDenominator": 1})
        for category, name, value in [("Output", "Mode", "Simple"), ("SimpleOutput", "StreamEncoder", "x264"),
                                      ("SimpleOutput", "Preset", "veryfast"), ("SimpleOutput", "VBitrate", "6000"),
                                      ("SimpleOutput", "RecQuality", "Stream"),
                                      ("SimpleOutput", "RecFormat2", "mkv")]:
            await obs.request("SetProfileParameter", {"parameterCategory": category, "parameterName": name,
                                                      "parameterValue": value})

        scene = f"Measure {int(time.time())}"
        await obs.request("CreateScene", {"sceneName": scene})
        if args.media:
            created = await obs.request("CreateInput", {
                "sceneName": scene, "inputName": f"{scene} video", "inputKind": "ffmpeg_source",
                "inputSettings": {"local_file": args.media, "looping": True, "is_local_file": True,
                                  "restart_on_activate": False, "hw_decode": False},
                "sceneItemEnabled": True})
        else:
            created = await obs.request("CreateInput", {
                "sceneName": scene, "inputName": f"{scene} video", "inputKind": "color_source_v3",
                "inputSettings": {"color": 0xFF6F00D0, "width": 1920, "height": 1080}, "sceneItemEnabled": True})
        video_uuid = created["inputUuid"]
        if not args.no_browser:
            await obs.request("CreateInput", {
                "sceneName": scene, "inputName": f"{scene} overlay", "inputKind": "browser_source",
                "inputSettings": {"url": OVERLAY, "width": 1920, "height": 1080, "fps": 30},
                "sceneItemEnabled": True})
        await obs.request("SetCurrentProgramScene", {"sceneName": scene})

        # the vertical canvas: 1080x1920, showing the same video
        canvases = (await obs.request("GetCanvasList")).get("canvases", [])
        vertical = [c for c in canvases if not c.get("canvasFlags", {}).get("MAIN")]
        check(vertical != [], f"no vertical canvas (canvases: {[c.get('canvasName') for c in canvases]})")
        canvas = vertical[0]
        vs = canvas.get("canvasVideoSettings", {})
        step(f"vertical canvas '{canvas.get('canvasName')}': {vs.get('baseWidth')}x{vs.get('baseHeight')}")
        vscenes = (await obs.request("GetSceneList", {"canvasUuid": canvas["canvasUuid"]})).get("scenes", [])
        check(vscenes != [], "the vertical canvas has no scene")
        vscene = vscenes[0]
        await obs.request("CreateSceneItem", {"sceneUuid": vscene["sceneUuid"], "sourceUuid": video_uuid,
                                              "sceneItemEnabled": True})
        step(f"vertical scene '{vscene.get('sceneName')}' shows the video")

        await asyncio.sleep(3)
        before = await obs.request("GetStats")
        await obs.request("StartRecord")
        started = await vendor(obs, "start_recording")
        check(started.get("success") is True, f"the vertical canvas didn't start recording: {started}")
        await asyncio.sleep(2)
        check((await obs.request("GetRecordStatus")).get("outputActive") is True, "the landscape recording didn't start")
        status = await vendor(obs, "status")
        check(status.get("recording") is True, f"the vertical recording didn't start: {status}")
        step(f"recording landscape and vertical for {args.seconds} s")

        start_stats = await obs.request("GetStats")
        samples, docker_samples = [], []
        t0 = time.monotonic()
        while time.monotonic() - t0 < args.seconds:
            await asyncio.sleep(min(5, max(0.5, args.seconds - (time.monotonic() - t0))))
            samples.append(await obs.request("GetStats"))
            if args.container:
                cpu = docker_cpu(args.container)
                if cpu is not None:
                    docker_samples.append(cpu)
        elapsed = time.monotonic() - t0
        end_stats = samples[-1]

        outputs = (await obs.request("GetOutputList")).get("outputs", [])
        output_status = {}
        for output in outputs:
            if output.get("outputActive"):
                st = await obs.request("GetOutputStatus", {"outputName": output["outputName"]}, ok=False)
                output_status[output["outputName"]] = {"kind": output.get("outputKind"),
                                                       "width": output.get("outputWidth"),
                                                       "height": output.get("outputHeight"), **st}

        await obs.request("StopRecord")
        await vendor(obs, "stop_recording")
        await obs.request("SetCurrentProgramScene", {"sceneName": (await obs.request("GetSceneList"))
                                                     ["scenes"][-1]["sceneName"]})
    finally:
        await obs.close()

    def delta(key: str) -> int:
        return int(end_stats.get(key, 0)) - int(start_stats.get(key, 0))

    vertical_outputs = {n: s for n, s in output_status.items() if (s.get("height") or 0) > (s.get("width") or 0)}
    landscape_outputs = {n: s for n, s in output_status.items() if n not in vertical_outputs}
    result = {
        "seconds": round(elapsed, 1),
        "host": {"cpus": os.cpu_count(), "machine": platform.machine(), "runner": os.environ.get("RUNNER_NAME", "")},
        "content": {"media": bool(args.media), "browserOverlay": not args.no_browser},
        "cpu": {
            "obsPercentAvg": round(statistics.mean(s["cpuUsage"] for s in samples), 1),
            "containerPercentAvg": round(statistics.mean(docker_samples), 1) if docker_samples else None,
            "containerPercentMax": round(max(docker_samples), 1) if docker_samples else None,
        },
        "landscape": {
            "resolution": "1920x1080", "fpsTarget": 30,
            "activeFpsAvg": round(statistics.mean(s["activeFps"] for s in samples), 2),
            "renderTimeAvgMs": round(statistics.mean(s["averageFrameRenderTime"] for s in samples), 2),
            "renderSkippedFrames": delta("renderSkippedFrames"), "renderTotalFrames": delta("renderTotalFrames"),
            "encoderSkippedFrames": delta("outputSkippedFrames"), "encoderTotalFrames": delta("outputTotalFrames"),
            "outputs": landscape_outputs,
        },
        "vertical": {"resolution": f"{vs.get('baseWidth')}x{vs.get('baseHeight')}", "outputs": vertical_outputs},
        "memoryMb": round(end_stats.get("memoryUsage", 0)),
        "before": {"renderSkippedFrames": before.get("renderSkippedFrames")},
    }
    return result


def markdown(r: dict) -> str:
    def pct(skipped, total):
        return f"{skipped} of {total} ({100.0 * skipped / total:.1f}%)" if total else f"{skipped} of {total}"

    land = r["landscape"]
    lines = [
        f"### CTD OBS Server load: landscape 1080p30 + vertical {r['vertical']['resolution']}, x264 veryfast, "
        f"{r['seconds']:.0f} s",
        "",
        f"Host: {r['host']['cpus']} CPUs ({r['host']['machine']}), software rendering (Mesa llvmpipe). Content: "
        f"{'moving test video' if r['content']['media'] else 'colour source'}"
        f"{' + animated browser source overlay' if r['content']['browserOverlay'] else ''}.",
        "",
        "| | Landscape 1920x1080 | Vertical " + r["vertical"]["resolution"] + " |",
        "|---|---|---|",
    ]
    vout = next(iter(r["vertical"]["outputs"].values()), {})
    lout = next(iter(land["outputs"].values()), {})
    lines += [
        f"| Encoder | x264 veryfast, CBR 6000 kb/s, recording | x264 (OBS's settings: veryfast), recording |",
        f"| Frames encoded | {lout.get('outputTotalFrames', land['encoderTotalFrames'])} | "
        f"{vout.get('outputTotalFrames', 'n/a')} |",
        f"| Encoder skipped frames | {pct(land['encoderSkippedFrames'], land['encoderTotalFrames'])} | "
        f"{pct(vout.get('outputSkippedFrames', 0), vout.get('outputTotalFrames', 0)) if vout else 'n/a'} |",
        f"| Render skipped (lagged) frames | {pct(land['renderSkippedFrames'], land['renderTotalFrames'])} | "
        f"(shared render thread) |",
        f"| Active fps | {land['activeFpsAvg']} of 30 | |",
        f"| Average frame render time | {land['renderTimeAvgMs']} ms | (included) |",
        "",
        f"CPU: CTD OBS {r['cpu']['obsPercentAvg']}% of all cores (GetStats)"
        + (f"; whole container {r['cpu']['containerPercentAvg']}% average, {r['cpu']['containerPercentMax']}% peak "
           f"(docker stats, {r['host']['cpus']} cores = {100 * r['host']['cpus']}%)"
           if r["cpu"]["containerPercentAvg"] is not None else "")
        + f". Memory: {r['memoryMb']} MB.",
    ]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="ws://127.0.0.1:8080/ws", help="obs-websocket (through /ws or direct)")
    parser.add_argument("--password", default=os.environ.get("CTD_OBS_PASSWORD"))
    parser.add_argument("--media", help="a video file path as CTD OBS sees it (looped), for moving content")
    parser.add_argument("--no-browser", action="store_true", help="no browser source overlay")
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--container", help="docker container name, for docker stats")
    parser.add_argument("--json", help="write the result as JSON here")
    parser.add_argument("--markdown", help="write the result as Markdown here")
    args = parser.parse_args()
    if not args.password:
        parser.error("--password or CTD_OBS_PASSWORD is needed")
    try:
        result = asyncio.run(run(args))
    except Failure as failure:
        print(f"measure: FAILED: {failure}", file=sys.stderr)
        return 1
    except Exception as error:
        print(f"measure: FAILED: {error!r}", file=sys.stderr)
        return 1
    text = markdown(result)
    print(text)
    print(json.dumps(result, indent=1))
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(result, handle, indent=1)
    if args.markdown:
        with open(args.markdown, "w", encoding="utf-8") as handle:
            handle.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
