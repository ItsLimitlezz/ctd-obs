#!/bin/bash
# CTD OBS supervised mode test (server/ctd-obs-supervised.sh, Relay Pro Max): runs the image the way Relay Pro runs
# its child (as a plain user, no capabilities, no-new-privileges, loopback ports, the files Relay Pro writes) and
# checks: /healthz answers 200; obs-websocket with the password from the file (server/test/e2e.py); the page loads
# with a signed identity header and is refused without one; stdout is JSON lines only and never shows the password;
# SIGTERM stops it cleanly (exit 0); a configuration error exits 78.
#
#   server/test/supervised-test.sh <image>      (PYTHON: a python3 with `websockets`; default python3)
set -euo pipefail

image="${1:?usage: supervised-test.sh <image>}"
python="${PYTHON:-python3}"
here="$(cd "$(dirname "$0")" && pwd)"
name=ctd-obs-supervised-test
ws_port=14455
web_port=14860
work="$(mktemp -d)"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

say() { echo "supervised: $*"; }
die() {
	echo "supervised: FAILED: $*" >&2
	docker logs "$name" 2>&1 | tail -n 40 >&2 || true
	exit 1
}

# What Relay Pro writes: $DATA_DIR/obs-config/ (0700) with the password and the identity secret (0600)
mkdir -p "$work/obs-config"
chmod 0700 "$work/obs-config"
password="$(openssl rand -hex 16)"
(umask 0077 && printf '%s\n' "$password" >"$work/obs-config/ws-password" && openssl rand -hex 32 >"$work/obs-config/relay-identity.key")

run_args=(--network host --user "$(id -u):$(id -g)" --shm-size 1g --cap-drop ALL --security-opt no-new-privileges
	-v "$work:/data" --entrypoint /opt/ctd-obs/bin/ctd-obs-server)
docker run -d --name "$name" "${run_args[@]}" \
	-e CTD_OBS_DATA_DIR=/data/obs \
	-e CTD_OBS_WS_PASSWORD_FILE=/data/obs-config/ws-password \
	-e CTD_OBS_IDENTITY_FILE=/data/obs-config/relay-identity.key \
	-e CTD_OBS_WS_PORT="$ws_port" -e CTD_OBS_WEB_PORT="$web_port" -e CTD_OBS_WEB_BASE_PATH=/obs \
	-e CTD_OBS_RELAY_URL=http://127.0.0.1:1 \
	"$image" >/dev/null
say "started (as uid $(id -u), no capabilities, loopback ports ${ws_port} and ${web_port})"

# Ready: GET /healthz answers 200
deadline=$((SECONDS + 180))
until [ "$(curl -s -o "$work/healthz.json" -w '%{http_code}' "http://127.0.0.1:${web_port}/healthz" || true)" = 200 ]; do
	[ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || die "the container stopped"
	[ $SECONDS -lt $deadline ] || die "/healthz didn't answer 200 in 180 s: $(cat "$work/healthz.json" 2>/dev/null)"
	sleep 2
done
say "/healthz 200: $(cat "$work/healthz.json")"
[ "$(stat -c %a "$work/obs")" = 700 ] || die "CTD_OBS_DATA_DIR isn't 0700"

# obs-websocket with the password from the file
log_file="$(ls -t "$work"/obs/ctd-obs/logs/*.txt | head -n1)"
CTD_OBS_PASSWORD="$password" "$python" "$here/e2e.py" --skip-http --ws-url "ws://127.0.0.1:${ws_port}" \
	--recordings-dir "$work/obs/recordings" --expect-record-dir /data/obs/recordings \
	--log-file "$log_file" --cleanup || die "e2e against the supervised CTD OBS"

# The page: refused without an identity header, served with a signed one (and on the stripped path)
"$python" - "$work/obs-config/relay-identity.key" "$web_port" <<'EOF' || die "the page and the identity header"
import base64, hashlib, hmac, json, os, sys, time, urllib.error, urllib.request
secret = bytes.fromhex(open(sys.argv[1]).read().strip())
port = sys.argv[2]

def get(path, signed):
    headers = {}
    if signed:
        now = int(time.time() * 1000)
        claims = {"v": 1, "uid": "u1", "name": "ci", "role": "admin", "owner": True, "sid": "session-0123456789abcdef",
                  "iat": now, "exp": now + 30000, "jti": base64.urlsafe_b64encode(os.urandom(16)).decode().rstrip("="),
                  "m": "GET", "p": path}
        body = "v1." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        mac = base64.urlsafe_b64encode(hmac.new(secret, body.encode(), hashlib.sha256).digest()).decode().rstrip("=")
        headers["x-relaypro-identity"] = f"{body}.{mac}"
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

status, _ = get("/obs/", False)
assert status == 401, f"without an identity header: {status}"
status, body = get("/obs/", True)
assert status == 200 and b"<html" in body.lower(), f"with a signed header: {status}"
status, body = get("/", True)
assert status == 200 and b"<html" in body.lower(), f"on the stripped path: {status}"
print("supervised: the page: 401 without an identity header, 200 with a signed one (/obs/ and /)")
EOF

# stdout: JSON lines only, and never the password
docker logs "$name" >"$work/stdout.log" 2>"$work/stderr.log"
"$python" - "$work/stdout.log" <<'EOF' || die "stdout isn't JSON lines"
import json, sys
lines = [l for l in open(sys.argv[1], encoding="utf-8", errors="replace").read().splitlines() if l.strip()]
bad = []
for line in lines:
    try:
        json.loads(line)
    except ValueError:
        bad.append(line)
assert not bad, f"{len(bad)} non-JSON line(s) on stdout, e.g. {bad[:3]}"
print(f"supervised: stdout is {len(lines)} JSON lines")
EOF
if grep -qF "$password" "$work/stdout.log" "$work/stderr.log"; then
	die "the password appears in the output"
fi

# SIGTERM: a clean stop, exit 0
docker stop -t 35 "$name" >/dev/null
code="$(docker inspect -f '{{.State.ExitCode}}' "$name")"
[ "$code" = 0 ] || die "exit code ${code} after SIGTERM"
docker logs "$name" 2>/dev/null | tail -n1 | grep -q '"event":"stopped"' || die "no 'stopped' line at the end"
if docker logs "$name" 2>/dev/null | grep -q '"event":"obs-killed"'; then
	die "CTD OBS had to be killed"
fi
say "SIGTERM: stopped cleanly (exit 0)"

# A configuration error (no CTD_OBS_DATA_DIR): exit 78, so Relay Pro doesn't restart it
set +e
docker run --rm "${run_args[@]}" -e CTD_OBS_WS_PASSWORD_FILE=/data/obs-config/ws-password "$image" >/dev/null 2>&1
code=$?
set -e
[ "$code" = 78 ] || die "a configuration error exited ${code}, not 78"
say "configuration error: exit 78"
say "all checks passed"
