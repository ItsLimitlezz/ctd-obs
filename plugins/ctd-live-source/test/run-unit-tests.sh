#!/usr/bin/env bash
# Builds and runs every unit test of the CTD plugin that needs neither OBS nor Qt, as CI does
# (.github/workflows/ctd-plugin-tests.yaml).
#   test/run-unit-tests.sh [<build folder>] [<test folder name>...]
set -euo pipefail
cd "$(dirname "$0")/.."
build="${1:-build-tests}"
[ $# -gt 0 ] && shift
tests=("$@")
[ ${#tests[@]} -gt 0 ] || tests=(clock-steps discovery failover far-behind keep-live lip-sync nextcloud overlay-scenes overlay-source overlays-dock producer
  props-schema relay-encoder relay-feed show signal-back supervised sync uplink)
failed=()
for name in "${tests[@]}"; do
  echo "::group::$name"
  # these two folders also hold end-to-end programs, which need libcurl
  target=()
  case "$name" in nextcloud | uplink) target=(--target "ctd-$name-tests") ;; esac
  if ! { cmake -S "test/$name" -B "$build/$name" -DCMAKE_BUILD_TYPE=Debug &&
    cmake --build "$build/$name" --config Debug ${target[@]+"${target[@]}"} &&
    ctest --test-dir "$build/$name" -C Debug --output-on-failure --no-tests=error; }; then
    failed+=("$name")
  fi
  echo "::endgroup::"
done
if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}" >&2
  exit 1
fi
echo "All passed: ${tests[*]}"
