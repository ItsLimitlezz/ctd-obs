#!/usr/bin/env bash
# CTD: checks against real libobs what the NDI module's unit tests can't (test.cpp says what each part proves and what
# it doesn't). Not part of the build, and not run in CI: Ubuntu's libobs-dev is 30.0, which has no canvases. Linux only.
#
# Needs g++, an X display (xvfb-run is used when there is none) and a libobs built from ctd-obs:
#
#   cmake -S <ctd-obs> -B <build> -G Ninja -DOBS_VERSION_OVERRIDE=33.0.1 -DENABLE_FRONTEND=OFF -DENABLE_PLUGINS=OFF \
#     -DENABLE_SCRIPTING=OFF -DENABLE_WAYLAND=OFF -DENABLE_PULSEAUDIO=OFF -DENABLE_BROWSER=OFF
#   ninja -C <build> libobs libobs-opengl
#   OBS_SRC=<ctd-obs> OBS_BUILD=<build> test/ctd-ndi/libobs/run.sh
#
# With OUT=<file> it only builds the program there; run it as: <file> <libobs data folder> <path to libobs-opengl.so>
# (for a libobs that is installed somewhere else than where it was built, such as inside a CTD OBS Server image).
set -euo pipefail
: "${OBS_SRC:?set OBS_SRC to a ctd-obs checkout and OBS_BUILD to its cmake build directory}"
: "${OBS_BUILD:?set OBS_BUILD to the cmake build directory of OBS_SRC (ninja libobs libobs-opengl)}"
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/../../../plugins/ctd-ndi/src"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# the module's own code, cut out of its sources, so the program runs what the module runs
for fn in OnSourceRename FilterAdd FilterRemove; do
	awk -v re="^static void $fn[(]" '$0 ~ re, /^}/' "$src/ndi-filter.cpp"
done >"$work/filter.inc"
grep '^static constexpr uint32_t kFilterFlags = ' "$src/ndi-filter.cpp" >>"$work/filter.inc"
awk '/^static void StopSend[(]/, /^}/' "$src/ndi-plugin.cpp" >"$work/stopsend.inc"
grep -q signal_handler_connect "$work/filter.inc"
grep -q signal_handler_disconnect "$work/filter.inc"
grep -q obs_output_force_stop "$work/stopsend.inc"
out="${OUT:-$work/test}"
g++ -std=c++17 -g -Wall -Wextra -pthread -I"$OBS_SRC/libobs" -I"$OBS_BUILD/config" -I"$work" "$here/test.cpp" \
	-L"$OBS_BUILD/libobs" -lobs -Wl,-rpath,"$OBS_BUILD/libobs" ${LDFLAGS:-} -o "$out"
if [[ -n "${OUT:-}" ]]; then
	exit 0
fi
gl="$(ls "$OBS_BUILD"/libobs-opengl/libobs-opengl.so* | head -1)"
if [[ -n "${DISPLAY:-}" ]]; then
	"$out" "$OBS_SRC/libobs/data" "$gl"
else
	xvfb-run -a "$out" "$OBS_SRC/libobs/data" "$gl"
fi
