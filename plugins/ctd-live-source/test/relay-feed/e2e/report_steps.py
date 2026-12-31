#!/usr/bin/env python3
"""An RTSP server whose sender reports move a track's clock while it plays (clock-steps-e2e.sh).

  report_steps.py PORT UPSTREAM_PORT TRACK:SECONDS:MS...

Passes one RTSP/TCP connection on to the server on UPSTREAM_PORT (127.0.0.1). SECONDS after the first media packet it
sends TRACK's (audio or video) last RTCP sender report again, its wall clock time moved by MS more; that track's later
reports are moved too. FFmpeg moves the track's timestamps with it, as with a phone whose network got better. A
picture's step never comes on a keyframe (one every 120 pictures). Tracks are the channels in SDP order: video, audio.

slow:SECONDS:MS[:SECONDS] instead makes the network slower from then on (until the second SECONDS): everything comes MS
later, and up to 20 ms unevenly.

late:SECONDS:SECONDS:SECONDS instead makes the camera go away at the first SECONDS. At the second ones a single picture
comes through, and at the third ones the camera is back.
"""
import queue
import random
import socket
import struct
import sys
import threading
import time


def pump(a, b):
    try:
        while data := a.recv(65536):
            b.sendall(data)
    except OSError:
        pass
    for s in (a, b):
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def send_later(out, waiting):
    try:
        while True:
            due, data = waiting.get()
            time.sleep(max(0.0, due - time.monotonic()))
            out.sendall(data)
    except OSError:
        pass


def moved(report, ms):
    ntp = struct.unpack_from(">Q", report, 8)[0] + (ms * (1 << 32)) // 1000
    return report[:8] + struct.pack(">Q", ntp % (1 << 64)) + report[16:]


def is_key(rtp):
    kind = rtp[12] & 31
    return kind == 5 or (kind == 28 and rtp[13] & 31 == 5)


def main():
    args = [a for a in sys.argv[3:] if not a.startswith(("slow:", "late:"))]
    away = [a.split(":")[1:] for a in sys.argv[3:] if a.startswith("late:")]
    gone, once, returns = (float(s) for s in away[0]) if away else (1e9, 1e9, 0.0)
    came = 0  # pictures' ends seen since `once`: the picture between the first two goes through
    slow = [a.split(":")[1:] for a in sys.argv[3:] if a.startswith("slow:")]
    slow_from, slow_s = (float(slow[0][0]), int(slow[0][1]) / 1000) if slow else (1e9, 0.0)
    slow_until = float(slow[0][2]) if slow and len(slow[0]) > 2 else 1e9
    steps = [(("video", "audio").index(t), float(s), int(ms)) for t, s, ms in (a.split(":") for a in args)]
    listener = socket.create_server(("127.0.0.1", int(sys.argv[1])))
    client, _ = listener.accept()
    server = socket.create_connection(("127.0.0.1", int(sys.argv[2])))
    threading.Thread(target=pump, args=(client, server), daemon=True).start()
    stream = server.makefile("rb")
    waiting = queue.Queue()
    threading.Thread(target=send_later, args=(client, waiting), daemon=True).start()
    last, by, since_key, first = {}, [0, 0], 99, None
    try:
        while head := stream.read(1):
            if head != b"$":  # an answer: its lines, then its body
                line = head + stream.readline()
                length = 0
                while line:
                    client.sendall(line)
                    if line.lower().startswith(b"content-length:"):
                        length = int(line.split(b":")[1])
                    if line == b"\r\n":
                        break
                    line = stream.readline()
                client.sendall(stream.read(length))
                continue
            channel, size = struct.unpack(">BH", stream.read(3))
            data = stream.read(size)
            track, report = channel // 2, channel % 2 == 1
            if report and data[1] == 200:
                last[track] = data
                data = moved(data, by[track])
            now = time.monotonic()
            if first and gone <= now - first < returns:
                if track or report or now - first < once or came > 1:
                    continue
                came += data[1] >> 7
                if came == 0 or (came == 1 and data[1] & 128):
                    continue
            late = slow_s + random.random() * 0.02 if first and slow_from <= now - first < slow_until else 0.0
            waiting.put((now + late, b"$" + struct.pack(">BH", channel, len(data)) + data))
            if report:
                continue
            first = first or time.monotonic()
            if track == 0 and data[1] & 128:  # a picture's last packet
                since_key = 0 if is_key(data) else since_key + 1
            for step in [s for s in steps if s[0] == track and track in last]:
                if time.monotonic() - first < step[1] or (track == 0 and not 2 <= since_key <= 100):
                    continue
                steps.remove(step)
                by[track] += step[2]
                data = moved(last[track], by[track])
                waiting.put((now + late, b"$" + struct.pack(">BH", channel + 1, len(data)) + data))
                break
    except (OSError, struct.error):
        pass


main()
