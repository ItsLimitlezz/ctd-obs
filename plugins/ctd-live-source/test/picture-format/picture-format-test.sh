#!/usr/bin/env bash
# What OBS is told about a camera's pictures (src/obs/picture-format.c), for the video phones and cameras send: 8-bit and
# 10-bit, HLG and PQ, and a format OBS can't show. Needs ffmpeg (libx264, libx265), pkg-config and FFmpeg's libraries.
#   test/picture-format/picture-format-test.sh
set -euo pipefail
cd "$(dirname "$0")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cmake -S . -B "$WORK/build" -DCMAKE_BUILD_TYPE=Debug >/dev/null
cmake --build "$WORK/build" >/dev/null

clip() { # name, pixel format, encoder options…
	local name="$1" pix="$2"
	shift 2
	ffmpeg -hide_banner -loglevel error -y -f lavfi -i testsrc2=size=320x180:rate=10 -frames:v 3 -pix_fmt "$pix" "$@" "$WORK/$name.mkv" </dev/null
}
BT2020="colorprim=bt2020:colormatrix=bt2020nc:log-level=error"
clip h264 yuv420p -c:v libx264
clip bt601 yuv420p -c:v libx264 -colorspace smpte170m
clip sdr10 yuv420p10le -c:v libx265 -x265-params log-level=error
clip hlg yuv420p10le -c:v libx265 -x265-params "$BT2020:transfer=arib-std-b67"
clip pq yuv420p10le -c:v libx265 -x265-params "$BT2020:transfer=smpte2084:hdr10=1:max-cll=1000,400"
clip sdr2020 yuv420p10le -c:v libx265 -x265-params "$BT2020:transfer=bt2020-10"
clip camera422 yuv422p10le -c:v libx265 -x265-params log-level=error
clip gray gray -c:v libx265 -x265-params log-level=error

fail=0
check() { # clip, expected line
	local got
	got="$("$WORK/build/ctd-picture-format-tests" "$WORK/$1.mkv")"
	if [ "$got" = "$2" ]; then echo "ok   $1: $got"; else echo "FAIL $1: expected '$2', got '$got'"; fail=1; fi
}
check h264 "shown format=I420 space=default trc=default nits=0"
check bt601 "shown format=I420 space=default trc=default nits=0"
check sdr10 "shown format=I010 space=default trc=default nits=0"
check hlg "shown format=I010 space=hlg trc=hlg nits=0"
check pq "shown format=I010 space=pq trc=pq nits=1000"
check sdr2020 "shown format=I010 space=pq trc=default nits=0"
check camera422 "shown format=I210 space=default trc=default nits=0"
check gray "refused format=None space=default trc=default nits=0"
exit $fail
