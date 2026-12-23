#!/usr/bin/env bash
# A canvas that is off keeps its size, and items placed while it had none are placed again (see test.c). A second.
# It needs CTD OBS's own libobs, built first (Ubuntu's has no canvases); no graphics card (xvfb-run for a display):
#   cmake -S . -B build-libobs -G Ninja -DOBS_VERSION_OVERRIDE=33.0.1 -DOBS_BUILD_NUMBER=1 -DENABLE_FRONTEND=OFF \
#     -DENABLE_SCRIPTING=OFF -DENABLE_CORE_MODULES=OFF -DENABLE_WAYLAND=OFF -DENABLE_PULSEAUDIO=OFF
#   ninja -C build-libobs libobs
#   plugins/ctd-vertical-canvas/tests/ctd-size-while-off/run.sh build-libobs
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
build="$(cd "${1:?the folder libobs was built in}" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
cc -std=gnu17 -g -Wall -Wextra -Werror -I"$repo/libobs" -I"$build/config" "$here/test.c" \
  -L"$build/libobs" -lobs -lm -o "$out/test"
# obs_startup wants a display for its hotkeys, nothing is drawn on it
LD_LIBRARY_PATH="$build/libobs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" xvfb-run -a "$out/test"
