#!/usr/bin/env bash
# CTD: checks the vertical stream's keyframe rule (ctd_stream_keyint_sec in vertical-canvas.hpp) against real libobs
# obs_data: for an output that feeds CTD Relay, 2 s when no value is set (an encoder default of 0 doesn't count) and
# never 0 (auto); without CTD Relay, the user's own value or 0 (leave the encoder's default) and nothing saved.
# Not part of the plugin build. Needs g++ and libobs dev files (Ubuntu: apt-get install libobs-dev), or a libobs build as
# for tests/ctd-encoder-refs (its run.sh header has the cmake line); no display needed.
#
#   [OBS_SRC=<ctd-obs or obs-studio 33.0.1> OBS_BUILD=<build>] tests/ctd-keyint/run.sh
set -euo pipefail
libobs=(-I/usr/include/obs -lobs)
if [[ -n "${OBS_SRC:-}" ]]; then
	: "${OBS_BUILD:?set OBS_BUILD to the cmake build directory of OBS_SRC (ninja libobs)}"
	libobs=(-I"$OBS_SRC/libobs" -I"$OBS_BUILD/config" -L"$OBS_BUILD/libobs" -lobs -Wl,-rpath,"$OBS_BUILD/libobs")
fi
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
{
	grep '^#define CTD_DEFAULT_KEYINT_SEC' "$here/../../vertical-canvas.hpp"
	awk '/^static inline int ctd_stream_keyint_sec/,/^}/' "$here/../../vertical-canvas.hpp"
} >"$work/keyint.inc"
grep -q 'ctd_stream_keyint_sec' "$work/keyint.inc"
g++ -std=c++17 -Wall -I"$work" "$here/test.cpp" "${libobs[@]}" -o "$work/test"
"$work/test"
