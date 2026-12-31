#!/usr/bin/env bash
# Failover's OBS side in a real libobs with a real "Vertical" canvas: builds ctd-failover-obs-test (failover.c, the
# rules and the settings, with stand-ins for the feeds, the frontend and the vertical canvas plugin; see the top of
# failover-obs-test.c) with ASan and UBSan and runs it. About three minutes: the waits are the real ones.
# TEST=failure-picture builds and runs ctd-failure-picture-obs-test instead (failure-picture-obs-test.c): capture cards
# and their failure pictures, and how many frames of one viewers see. About a minute and a half.
#
# It needs CTD OBS's own libobs (Ubuntu's libobs-dev is older and has no canvases), built first, with its OpenGL
# renderer. For example, in an ubuntu:26.04 container with OBS's build packages (FFmpeg 8 or newer):
#   cmake -S . -B build-libobs -G Ninja -DOBS_VERSION_OVERRIDE=33.0.1 -DOBS_BUILD_NUMBER=1 -DENABLE_FRONTEND=OFF \
#     -DENABLE_SCRIPTING=OFF -DENABLE_CORE_MODULES=OFF -DENABLE_WAYLAND=OFF -DENABLE_PULSEAUDIO=OFF \
#     -DCMAKE_BUILD_TYPE=Debug
#   ninja -C build-libobs libobs libobs-opengl
#   plugins/ctd-live-source/test/failover/obs/failover-obs-test.sh build-libobs
# Linux only. Needs a C compiler, xvfb-run and Mesa's software GL (libgl1-mesa-dri, libegl-mesa0).
#   failover-obs-test.sh <libobs build folder> [<folder for the program>]
# SANITIZE=thread runs it with the thread sanitizer instead. That one runs with address randomisation off (setarch
# -R; in Docker: --security-opt seccomp=unconfined).
#
# A sanitizer only sees what the plugin does inside libobs (reading a scene's settings while the UI thread edits
# them, say) when libobs is built with it too: add to the cmake line above
#   -DCMAKE_C_FLAGS="-fsanitize=thread -g" -DCMAKE_CXX_FLAGS="-fsanitize=thread -g" \
#   -DCMAKE_SHARED_LINKER_FLAGS=-fsanitize=thread -DCMAKE_MODULE_LINKER_FLAGS=-fsanitize=thread
# (or address). The thread sanitizer then also reports libobs's own races (its graphics and audio threads against
# the thread that starts a transition or removes a source) and Mesa's, and exits with 66 for them: what matters
# here is that no report names the thread "ctd-failover".
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
plugin="$(cd "$here/../../.." && pwd)"
repo="$(cd "$plugin/../.." && pwd)"
obs_build="$(cd "${1:?the folder libobs was built in}" && pwd)"
out="${2:-$(mktemp -d)}"
mkdir -p "$out"
# libobs as its build left it: the library, the OpenGL renderer it loads by name, and its effects
obs_lib="$(find "$obs_build/libobs" -maxdepth 1 -name 'libobs.so' | head -n 1)"
gl_lib="$(find "$obs_build/libobs-opengl" -maxdepth 1 -name 'libobs-opengl.so' | head -n 1)"
effects="$(find "$obs_build/rundir" -path '*libobs/default.effect' | head -n 1)"
if [ -z "$obs_lib" ] || [ -z "$gl_lib" ] || [ -z "$effects" ]; then
  echo "no libobs with its OpenGL renderer in $obs_build (see the top of this script)" >&2
  exit 2
fi
libs="$(dirname "$obs_lib"):$(dirname "$gl_lib")"

test="${TEST:-failover}"
cc -std=gnu17 -g -Wall -Wextra -Werror -fsanitize="${SANITIZE:-address,undefined}" -fno-omit-frame-pointer \
  -I"$repo/libobs" -I"$obs_build/config" -I"$repo/frontend/api" -I"$plugin/src/obs" \
  "$here/$test-obs-test.c" "$plugin/src/obs/failover.c" "$plugin/src/obs/failover-core.c" \
  "$plugin/src/obs/failover-settings.c" "$plugin/src/obs/failure-picture.c" "$plugin/src/obs/failure-probe.c" \
  "$obs_lib" -lm -lpthread -o "$out/ctd-$test-obs-test"

# libobs looks for its effects in share/obs/libobs under the folder it runs in.
# leaks: Mesa keeps its own until exit; libobs's own allocations are counted by the test
cd "$(dirname "$effects")/../../.."
run=(xvfb-run -a "$out/ctd-$test-obs-test" "$plugin/data/locale/en-US.ini")
if [ "${SANITIZE:-}" = thread ]; then run=(setarch "$(uname -m)" -R "${run[@]}"); fi
ASAN_OPTIONS=detect_leaks=0 UBSAN_OPTIONS=halt_on_error=1 LD_LIBRARY_PATH="$libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
  "${run[@]}"
