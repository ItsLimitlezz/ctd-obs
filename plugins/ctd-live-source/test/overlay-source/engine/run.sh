#!/usr/bin/env bash
# Runs engine-test.mjs in a container: the engine of an image that has it at /opt/ctd-obs (Relay Max, CTD OBS
# Server), with a CTD plugin built from this checkout put in its place.
#   test/overlay-source/engine/run.sh <image> <ctd-live-source.so> [--no-browser]
# <ctd-live-source.so> must be built against that engine's libobs and FFmpeg (the server image's own build is; see
# server/Dockerfile). --no-browser hides the browser source's module, to see the Overlay source say so (needs a C
# compiler here, for a stand-in library).
# OVS_CONTAINER names the container (default ctd-overlay-source-test); OVS_OUT is where a failed run leaves the
# engine's log (default: a new folder under $TMPDIR). Nothing is published: every port stays inside the container.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
image="${1:?the image}"
plugin="$(readlink -f "${2:?the plugin}")"
out="${OVS_OUT:-$(mktemp -d)}"
mkdir -p "$out" && chmod 0777 "$out"
modules=/opt/ctd-obs/lib/x86_64-linux-gnu/obs-modules/core
args=(--rm --name "${OVS_CONTAINER:-ctd-overlay-source-test}" --entrypoint node
	-v "$plugin:$modules/ctd-live-source.so:ro"
	-v "$ROOT/data/locale/en-US.ini:/opt/ctd-obs/share/obs/obs-modules/core/ctd-live-source/locale/en-US.ini:ro"
	-v "$HERE/engine-test.mjs:/test/engine-test.mjs:ro" -v "$out:/out" -e OVS_WORK=/out/run)
if [ "${3:-}" = --no-browser ]; then
	# a library that is no OBS module in the browser source's place: the engine skips it (a file it can't open at
	# all would stop the engine: obs-browser is one of its core modules)
	echo 'int ovs_not_a_module;' | "${CC:-cc}" -shared -fPIC -o "$out/not-a-module.so" -x c -
	args+=(-v "$out/not-a-module.so:$modules/obs-browser.so:ro" -e OVS_NO_BROWSER=1)
fi
docker run "${args[@]}" ${OVS_DOCKER_ARGS:-} "$image" /test/engine-test.mjs
