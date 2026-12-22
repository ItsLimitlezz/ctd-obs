#!/usr/bin/env bash
# Network discovery, end to end (CI job "Network discovery, end to end"): builds ctd-discovery-e2e (the plugin's real
# announcer, with sanitizers) and runs discovery_e2e.py, which checks with avahi-browse what the network sees. Linux
# only. Needs cmake, a C compiler, libobs (dev), libavahi-compat-libdnssd-dev, avahi-daemon, avahi-utils, python3.
# Run from anywhere. Without a reachable avahi-daemon it starts one when run as root (a container); otherwise it
# skips, saying so (CTD_DISCOVERY_E2E_REQUIRED=1 makes that a failure).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

avahi_up() { avahi-browse -at >/dev/null 2>&1; }
if ! avahi_up && [ "$(id -u)" = 0 ]; then
  mkdir -p /run/dbus
  [ -S /run/dbus/system_bus_socket ] || dbus-daemon --system --fork
  avahi-daemon --daemonize --no-drop-root --no-chroot || true
  for _ in $(seq 1 30); do
    if avahi_up; then break; fi
    sleep 0.2
  done
fi
if ! avahi_up; then
  message="network discovery e2e skipped: no avahi-daemon to talk to"
  if [ "${CTD_DISCOVERY_E2E_REQUIRED:-0}" = 1 ]; then
    echo "$message" >&2
    exit 1
  fi
  echo "::warning::$message"
  exit 0
fi

cmake -S "$here/.." -B "$work/build" -DCMAKE_BUILD_TYPE=Debug -DCTD_DISCOVERY_E2E=ON \
  -DCMAKE_C_FLAGS="-fsanitize=address,undefined -fno-sanitize-recover=undefined -fno-omit-frame-pointer" >/dev/null
cmake --build "$work/build" --target ctd-discovery-e2e >"$work/build.log" 2>&1 || { cat "$work/build.log"; exit 1; }

# libobs and Avahi's library keep a few allocations for the life of the process: not what this test is about
export ASAN_OPTIONS="detect_leaks=0:${ASAN_OPTIONS:-}"
python3 -I "$here/discovery_e2e.py" "$work/build/ctd-discovery-e2e"
