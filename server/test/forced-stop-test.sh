#!/usr/bin/env bash
# A forced stop of a stream output (SRT, RTMP) always ends: builds forced-stop-test.c against the libobs of a CTD OBS
# Server image (or Relay Max's) and runs it in that image. Needs Docker and a C compiler (x86).
#   server/test/forced-stop-test.sh <image>
set -euo pipefail
image="${1:?usage: forced-stop-test.sh <image>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
chmod 755 "$work"
trap 'rm -rf "$work"' EXIT
in_image() { docker run --rm --network none --memory 500m --entrypoint "$1" "$image" "${@:2}"; }
# the path of a file of CTD OBS in the image
path_of() { in_image find /opt/ctd-obs/lib -name "$1" | sort | sed -n 1p; }

lib="$(path_of libobs.so.30)"
in_image cat "$lib" >"$work/libobs.so.30"
# two headers the build makes or downloads; nothing of them matters here
mkdir -p "$work/include/simde/x86"
printf '#pragma once\n#define OBS_RELEASE_CANDIDATE 0\n#define OBS_BETA 0\n' >"$work/include/obsconfig.h"
printf '#pragma once\n#include <emmintrin.h>\n' >"$work/include/simde/x86/sse2.h"
"${CC:-cc}" -std=gnu17 -O1 -Wall "$root/server/test/forced-stop-test.c" -isystem "$root/libobs" -isystem "$work/include" \
	"$work/libobs.so.30" -Wl,--allow-shlib-undefined -lpthread -o "$work/forced-stop-test"
# in the image: a virtual screen (libobs doesn't start without one), then the test. The bundle Relay Max copies in brings
# its own C library, and so its own loader.
cat >"$work/in-image.sh" <<'IN'
libs="/opt/ctd-obs/lib:$(dirname "$1")"; shift
xkb=/opt/ctd-obs/share/X11/xkb; [ -d "$xkb" ] || xkb=/usr/share/X11/xkb
PATH="/opt/ctd-obs/bin:$PATH" Xvfb :97 -screen 0 320x240x24 -nolisten tcp -xkbdir "$xkb" >/dev/null 2>&1 &
i=0; while [ ! -S /tmp/.X11-unix/X97 ] && [ "$i" -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
export DISPLAY=:97
ld=/opt/ctd-obs/lib/ld-linux-x86-64.so.2
if [ -e "$ld" ]; then exec "$ld" --library-path "$libs" /test/forced-stop-test "$@"; fi
LD_LIBRARY_PATH="$libs" exec /test/forced-stop-test "$@"
IN
fail=0
while read -r module id; do
	docker run --rm --init --network none --memory 500m -v "$work:/test:ro" --entrypoint sh "$image" /test/in-image.sh \
		"$lib" "$(path_of "$module")" "$id" </dev/null >"$work/out" 2>&1 || fail=1
	grep -E '^(ok|FAIL) ' "$work/out" || { fail=1; tail -5 "$work/out"; }
done <<'LIST'
obs-ffmpeg.so ffmpeg_mpegts_muxer
obs-outputs.so rtmp_output
LIST
exit $fail
