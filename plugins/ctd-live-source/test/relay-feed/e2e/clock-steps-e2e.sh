#!/usr/bin/env bash
# An RTSP server that corrects the tracks' clocks while a camera plays (src/engine/clock-steps.h), on Linux, without OBS:
#   ffmpeg → MediaMTX → report_steps.py (moves the sender reports, as MediaMTX's do when a phone's network gets
#   better) → the engine over RTSP/TCP (hls-play).
# A second player reads the camera without corrections: its pictures have to be ready when OBS plays their sound
# (src/engine/av-lead.h).
# A third one's network gets 300 ms slower after 11 s (the first 8 s are the start; more than the room it may have left
# from there): its pictures are shown later, evenly, not as they come.
# A fourth one's network gets 1500 ms slower after 9 s, for 9 s: OBS drops sound that late, so sound and picture have to
# play later, and be live again after it (src/engine/far-behind.h).
# A fifth one goes away after 5 s; a single late picture 4 s later is not the camera coming back (src/engine/signal-back.h),
# what comes from 10.5 s on is.
# The picture must go on: not stand still until the next keyframe, 4 s apart here.
# Needs what supervised-e2e.sh needs (no libobs, no libcurl).
#   test/relay-feed/e2e/clock-steps-e2e.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
WORK="$(mktemp -d)"
RTSP_PORT="${RTSP_PORT:-18992}"
STEPS_PORT="${STEPS_PORT:-18993}"
SLOW_PORT="${SLOW_PORT:-18994}"
FAR_PORT="${FAR_PORT:-18995}"
LATE_PORT="${LATE_PORT:-18996}"
MEDIAMTX="${MEDIAMTX:-$(command -v mediamtx || true)}"
[ -x "$MEDIAMTX" ] || { echo "FAIL MediaMTX not found: set MEDIAMTX or put mediamtx on the PATH"; exit 1; }
trap 'kill ${FF:-} ${MTX:-} ${STEPS:-} ${SYNC:-} ${SLOW:-} ${SLOWER:-} ${FAR:-} ${FARTHER:-} ${LATE:-} ${LATER:-} 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$WORK"' EXIT

E="$ROOT/src/engine"
gcc -std=gnu11 -O1 -Wall -Wextra -I"$E" -I"$ROOT/src/obs" -o "$WORK/hls-play" "$HERE/hls-play.c" "$E/engine.c" \
	"$E/audio-norm.c" "$E/hw-decode.c" "$E/delay-queue.c" "$E/ltc.c" "$E/sync-group.c" "$E/tc-text.c" \
	"$ROOT/src/obs/relay-feed-core.c" $(pkg-config --cflags --libs libavformat libavcodec libavutil libswresample) \
	-lpthread -lm

gcc -std=gnu11 -O1 -Wall -Wextra -I"$E" -o "$WORK/lead-cap" "$HERE/lead-cap-test.c" "$E/audio-norm.c" "$E/hw-decode.c" \
	"$E/delay-queue.c" "$E/ltc.c" "$E/sync-group.c" "$E/tc-text.c" \
	$(pkg-config --cflags --libs libavformat libavcodec libavutil libswresample) -lpthread -lm

cat >"$WORK/mediamtx.yml" <<YML
logLevel: warn
logDestinations: [stdout]
rtmp: false
hls: false
webrtc: false
srt: false
rtsp: true
rtspAddress: 127.0.0.1:$RTSP_PORT
protocols: [tcp]
paths:
  all_others:
YML
"$MEDIAMTX" "$WORK/mediamtx.yml" >"$WORK/mediamtx.log" 2>&1 &
MTX=$!
sleep 1
# made first and sent as it is: a phone sends steadily, also when this machine is busy
ffmpeg -loglevel error -f lavfi -i "testsrc2=size=1280x720:rate=30" -f lavfi -i "sine=frequency=440:sample_rate=48000" \
	-c:v libx264 -preset ultrafast -tune zerolatency -g 120 -pix_fmt yuv420p -c:a aac -b:a 128k -t 30 "$WORK/cam.mkv"
ffmpeg -loglevel error -re -i "$WORK/cam.mkv" -c copy -f rtsp -rtsp_transport tcp "rtsp://127.0.0.1:$RTSP_PORT/cam" \
	2>"$WORK/ffmpeg.log" &
FF=$!
sleep 2
# the steps of a phone on an improving network, then the network gets worse again; a picture's step under one frame
# (-21) is no step back
python3 -I "$HERE/report_steps.py" "$STEPS_PORT" "$RTSP_PORT" \
	audio:3:-363 video:5:-375 audio:8:-111 video:9:-21 audio:10:300 video:11:300 &
STEPS=$!
python3 -I "$HERE/report_steps.py" "$SLOW_PORT" "$RTSP_PORT" slow:11:300 &
SLOWER=$!
python3 -I "$HERE/report_steps.py" "$FAR_PORT" "$RTSP_PORT" slow:9:1500:18 &
FARTHER=$!
python3 -I "$HERE/report_steps.py" "$LATE_PORT" "$RTSP_PORT" late:5:9:10.5 &
LATER=$!
sleep 0.5
"$WORK/hls-play" "rtsp://127.0.0.1:$FAR_PORT/cam" unused 24 >"$WORK/far.out" 2>"$WORK/far.log" &
FAR=$!
"$WORK/hls-play" "rtsp://127.0.0.1:$LATE_PORT/cam" unused 18 >"$WORK/late.out" 2>"$WORK/late.log" &
LATE=$!
"$WORK/hls-play" "rtsp://127.0.0.1:$SLOW_PORT/cam" unused 16 >"$WORK/slow.out" 2>"$WORK/slow.log" &
SLOW=$!
# the same camera without corrections, at the same time: lip sync, also with "fill gaps" off
"$WORK/hls-play" "rtsp://127.0.0.1:$RTSP_PORT/cam" unused 12 nofill >"$WORK/sync.out" 2>"$WORK/sync.log" &
SYNC=$!
play="$("$WORK/hls-play" "rtsp://127.0.0.1:$STEPS_PORT/cam" unused 14 2>"$WORK/play.log")" || true
echo "     player: $play"
grep -e corrected -e discontinuity -e drift -e 'lip sync' -e 'went back' "$WORK/play.log" | sed 's/^/     /' || true

fail=0
cap="$("$WORK/lead-cap")" && echo "ok   lip sync: with a drift cap of 100 ms the clock doesn't start over ($cap)" || { echo "FAIL lip sync with a drift cap of 100 ms: $cap"; fail=1; }
taken="$(grep -c "the server corrected" "$WORK/play.log" || true)"
# MediaMTX may make one of its own as well, right after the connection
[ "$taken" -ge 5 ] && echo "ok   $taken corrections seen, 5 of them ours" || { echo "FAIL only $taken of our 5 corrections seen"; fail=1; }
grep -q discontinuity "$WORK/play.log" && { echo "FAIL the decoders were flushed"; fail=1; } || echo "ok   no decoder flushed"
still=$(sed -n 's/.*still_max_ms=\([0-9]*\).*/\1/p' <<<"$play")
[ "${still:-9999}" -le 700 ] && echo "ok   the picture never stood still for more than $still ms" || { echo "FAIL the picture stood still for ${still:-?} ms"; fail=1; }
[[ "$play" == *" back=0 "* ]] && echo "ok   no picture or sound went back in time" || { echo "FAIL a picture or sound went back in time"; fail=1; }
# lip sync: OBS plays the sound at its time, so the pictures have to be there at theirs
wait "$SYNC" || true
sync="$(cat "$WORK/sync.out")"
echo "     player without corrections: $sync"
grep -e 'lip sync' -e 'went back' "$WORK/sync.log" | sed 's/^/     /' || true
unready=$(sed -n 's/.*unready=\([-0-9]*\).*/\1/p' <<<"$sync")
[ "${unready:--1}" -ge 0 ] && [ "$unready" -le 20 ] && echo "ok   lip sync: the pictures were ready in time ($unready % not)" || { echo "FAIL lip sync: ${unready:-?} % of the pictures came after their time"; fail=1; }
# OBS closes a hole under 70 ms: the sound would stay where it was and only the picture move
[[ "$sync" == *" holes=0 "* ]] && echo "ok   lip sync: the sound moved with the picture, without a hole" || { echo "FAIL lip sync: a hole in the sound's times"; fail=1; }
wait "$SLOW" || true
slow="$(cat "$WORK/slow.out")"
echo "     player on a slower network: $slow"
grep -e 'lip sync' -e 'went back' "$WORK/slow.log" | sed 's/^/     /' || true
unready=$(sed -n 's/.*unready=\([-0-9]*\).*/\1/p' <<<"$slow")
[ "${unready:--1}" -ge 0 ] && [ "$unready" -le 25 ] && echo "ok   a slower network: the pictures are shown evenly ($unready % not in time)" || { echo "FAIL a slower network: ${unready:-?} % of the pictures came after their time"; fail=1; }
[[ "$slow" == *" back=0 "* ]] && echo "ok   a slower network: nothing went back in time" || { echo "FAIL a slower network: a picture or sound went back in time"; fail=1; }
wait "$FAR" || true
far="$(cat "$WORK/far.out")"
echo "     player on a network 1500 ms slower: $far"
grep -e 'lip sync' -e 'went back' -e corrected -e network -e drift "$WORK/far.log" | sed 's/^/     /' || true
unheard=$(sed -n 's/.*unheard_ms=\([0-9]*\).*/\1/p' <<<"$far")
[ "${unheard:-9999}" -le 4000 ] && echo "ok   far behind: the sound was back after $unheard ms, of 9 s" || { echo "FAIL far behind: OBS dropped ${unheard:-?} ms of the sound"; fail=1; }
behind=$(sed -n 's/.*behind_ms=\([-0-9]*\).*/\1/p' <<<"$far")
grep -q "back to live" "$WORK/far.log" && [ "${behind:-9999}" -ge -250 ] && [ "$behind" -le 250 ] && echo "ok   far behind: live again after it" || { echo "FAIL far behind: not live again (${behind:-?} ms)"; fail=1; }
[[ "$far" == *" back=0 "* ]] && echo "ok   far behind: nothing went back in time" || { echo "FAIL far behind: a picture or sound went back in time"; fail=1; }
wait "$LATE" || true
echo "     player whose camera goes away: $(cat "$WORK/late.out")"
grep -e signal -e live "$WORK/late.log" | sed 's/^/     /' || true
grep -q "no signal for" "$WORK/late.log" && echo "ok   gone: the loss is seen" || { echo "FAIL gone: no loss seen"; fail=1; }
back="$(sed -n 's/.*back live after \([0-9]*\)\..*/\1/p' "$WORK/late.log" | tr '\n' ' ')"
[ "$back" = "5 " ] || [ "$back" = "6 " ] || [ "$back" = "7 " ] && echo "ok   gone: live again when it is back, not with one late picture" || { echo "FAIL gone: back live after: ${back:-never} s"; fail=1; }
exit $fail
