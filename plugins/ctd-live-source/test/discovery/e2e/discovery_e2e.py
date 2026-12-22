#!/usr/bin/env python3
"""Network discovery, end to end: drives ctd-discovery-e2e (the plugin's real announcer) and checks what another
machine would see, with avahi-browse.

  python3 -I discovery_e2e.py <path to ctd-discovery-e2e>

Needs a running avahi-daemon and avahi-browse (avahi-utils). discovery-e2e.sh builds the program and runs this.
"""
import re
import subprocess
import sys
import time

SERVICE = "_ctd-obs._tcp"
SECRET = "e2e-secret-password"
# src/obs/discovery-core.h, enum disc_state
ANNOUNCE, SWITCHED_OFF, WS_OFF = 1, 4, 5
LOOK_S = 5  # how often discovery looks at the WebSocket settings again

failures = []


def check(ok, what):
    print(("ok    " if ok else "FAIL  ") + what, flush=True)
    if not ok:
        failures.append(what)


def browse():
    """What the network sees now: {port: {"name":…, "host":…, "txt": {key: value}, "raw": line}}."""
    out = subprocess.run(
        ["avahi-browse", "-rptk", SERVICE], capture_output=True, text=True, timeout=30, check=False
    ).stdout
    found = {}
    for line in out.splitlines():
        if not line.startswith("="):
            continue
        # =;interface;protocol;name;type;domain;host;address;port;"k=v" "k=v"
        parts = line.split(";", 9)
        if len(parts) < 10 or parts[4] != SERVICE:
            continue
        txt = {}
        for entry in parts[9].split('" "'):
            key, _, value = entry.strip('"').partition("=")
            txt.setdefault(key, value)
        # avahi-browse escapes the name as DNS-SD does: "\032" is a space, "\." a dot
        name = re.sub(r"\\(\d{3})", lambda m: chr(int(m.group(1))), parts[3])
        name = re.sub(r"\\(.)", r"\1", name)
        found[int(parts[8])] = {"name": name, "host": parts[6], "txt": txt, "raw": line}
    return found


def wait_for(predicate, seconds):
    """Browses until predicate(found) holds; returns (found, seconds it took) or (last found, None)."""
    start = time.monotonic()
    found = {}
    while time.monotonic() - start < seconds:
        found = browse()
        if predicate(found):
            return found, time.monotonic() - start
        time.sleep(0.3)
    return found, None


class Obs:
    """One ctd-discovery-e2e: one OBS with the plugin."""

    def __init__(self, program):
        self.process = subprocess.Popen(
            [program], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=sys.stderr, text=True
        )
        self.expect("started")

    def expect(self, prefix):
        while True:
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError("ctd-discovery-e2e ended early")
            line = line.rstrip("\n")
            if line.startswith(prefix):
                return line
            print("      | " + line, flush=True)  # its log

    def send(self, command, answer="ok"):
        self.process.stdin.write(command + "\n")
        self.process.stdin.flush()
        return self.expect(answer)

    def status(self):
        parts = self.send("status", "status").split(" ", 2)
        return int(parts[1]), parts[2] if len(parts) > 2 else ""

    def quit(self):
        self.send("quit", "stopped")
        return self.process.wait(timeout=20)


def main():
    program = sys.argv[1]
    check(not browse(), "nothing is announced before the test starts")

    obs = Obs(program)
    # obs-websocket's server is off: on by default must not mean announced
    time.sleep(1.5)
    check(not browse(), "WebSocket server off: not announced")
    check(obs.status()[0] == WS_OFF, "WebSocket server off: Settings would say so")

    obs.send("ws 1 4455 0")
    found, took = wait_for(lambda f: 4455 in f, LOOK_S + 6)
    check(took is not None, "WebSocket server on: announced with its port, without touching the switch")
    if took is not None:
        one = found[4455]
        print("      " + one["raw"], flush=True)
        check(one["txt"] == {"v": "1", "auth": "0", "plugin": "9.8.7-e2e", "obs": one["txt"].get("obs", "")},
              "TXT is exactly v, auth, plugin, obs")
        check(one["txt"].get("obs", "") != "", "TXT obs carries OBS's version")
        check(SECRET not in one["raw"] and "pass" not in one["raw"].lower(), "the password is not announced")
        state, name = obs.status()
        check(state == ANNOUNCE and name == one["name"],
              f"Settings shows the name the network sees ({name!r} / {one['name']!r})")

    # port and password setting change: the announcement follows
    obs.send("ws 1 4466 1")
    found, took = wait_for(lambda f: 4466 in f and 4455 not in f, LOOK_S + 6)
    check(took is not None, "port changed: announced on the new port, the old one withdrawn")
    check(took is not None and found[4466]["txt"].get("auth") == "1", "password now needed: auth=1")
    check(SECRET not in "".join(one["raw"] for one in found.values()), "the password is still not announced")

    # the switch: off withdraws at once (not at the next 5 s look), on announces again
    obs.send("enable 0")
    found, took = wait_for(lambda f: not f, 3)
    check(took is not None, f"switched off: withdrawn at once ({took if took is None else round(took, 1)} s)")
    check(obs.status()[0] == SWITCHED_OFF, "switched off: Settings would say so")
    obs.send("enable 1")
    found, took = wait_for(lambda f: 4466 in f, 6)
    check(took is not None, "switched on again: announced again")

    # a second OBS on the network with the same computer name: both are listed, under different names
    second = Obs(program)
    second.send("ws 1 4477 0")
    found, took = wait_for(lambda f: 4466 in f and 4477 in f, LOOK_S + 8)
    check(took is not None, "two OBS with one computer name: both announced")
    if took is not None:
        check(found[4466]["name"] != found[4477]["name"],
              f"… under different names ({found[4466]['name']!r}, {found[4477]['name']!r})")
        state, name = second.status()
        check(state == ANNOUNCE and name == found[4477]["name"], "… and the second one knows its own name")
    check(second.quit() == 0, "second OBS closed cleanly")
    found, took = wait_for(lambda f: 4477 not in f and 4466 in f, 4)
    check(took is not None, "second OBS closed: only its announcement is gone")

    # the WebSocket server goes off: withdrawn at the next look
    obs.send("ws 0 4466 1")
    found, took = wait_for(lambda f: not f, LOOK_S + 4)
    check(took is not None, "WebSocket server turned off: withdrawn")
    obs.send("ws 1 4466 1")
    found, took = wait_for(lambda f: 4466 in f, LOOK_S + 6)
    check(took is not None, "WebSocket server turned on again: announced again")

    # OBS closes: withdrawn before it exits
    start = time.monotonic()
    code = obs.quit()
    check(code == 0, f"OBS closed cleanly (exit {code}, {time.monotonic() - start:.1f} s)")
    found, took = wait_for(lambda f: not f, 3)
    check(took is not None, "OBS closed: withdrawn")

    if failures:
        print(f"{len(failures)} check(s) failed", file=sys.stderr)
        return 1
    print("discovery e2e: all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
