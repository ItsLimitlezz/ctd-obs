#!/bin/bash
# CTD OBS supervised mode test (server/ctd-obs-supervised.sh, Relay Max): runs the image the way Relay Pro runs
# its child (as a plain user, no capabilities, no-new-privileges, loopback ports, the files Relay Pro writes) and
# checks: /healthz answers 200; obs-websocket with the password from the file (server/test/e2e.py); the page loads
# with a signed identity header and is refused without one; stdout is JSON lines only and never shows the password;
# SIGTERM stops it cleanly (exit 0), and a crash while stopping exits 134; a configuration error exits 78; if the launcher is killed, its children die too.
#
#   server/test/supervised-test.sh <image>      (PYTHON: a python3 with `websockets`; default python3)
#
# RUN_UID=568: run as that user instead of the caller (Relay Max's runtime user); the test files are handed to it
# and read back through the image, and the recording file itself isn't looked at.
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
host_tmp="$(mktemp -d)" # the test's own files, outside the folder the container gets
cp "$work/obs-config/relay-identity.key" "$host_tmp/identity.key" # the test signs with it

run_uid="${RUN_UID:-}"
user="$(id -u):$(id -g)"
if [ -n "$run_uid" ]; then
	user="${run_uid}:${run_uid}"
	docker run --rm -v "$work:/data" --user 0 --entrypoint chown "$image" -R "$user" /data
fi
# read a file in the test folder (owned by RUN_UID when it is set)
read_back() {
	if [ -n "$run_uid" ]; then
		docker run --rm -v "$work:/data" --user "$user" --entrypoint sh "$image" -c "$1"
	else
		(cd "$work" && sh -c "${1//\/data/$work}")
	fi
}
run_args=(--network host --user "$user" --shm-size 1g --cap-drop ALL --security-opt no-new-privileges
	-v "$work:/data" --entrypoint /opt/ctd-obs/bin/ctd-obs-server)
docker run -d --name "$name" "${run_args[@]}" \
	-e CTD_OBS_DATA_DIR=/data/obs \
	-e CTD_OBS_WS_PASSWORD_FILE=/data/obs-config/ws-password \
	-e CTD_OBS_IDENTITY_FILE=/data/obs-config/relay-identity.key \
	-e CTD_OBS_WS_PORT="$ws_port" -e CTD_OBS_WEB_PORT="$web_port" -e CTD_OBS_WEB_BASE_PATH=/obs \
	-e CTD_OBS_RELAY_URL=http://127.0.0.1:1 \
	"$image" >/dev/null
say "started (as ${user}, no capabilities, loopback ports ${ws_port} and ${web_port})"

# Ready: GET /healthz answers 200
deadline=$((SECONDS + 180))
until [ "$(curl -s -o "$host_tmp/healthz.json" -w '%{http_code}' "http://127.0.0.1:${web_port}/healthz" || true)" = 200 ]; do
	[ "$(docker inspect -f '{{.State.Running}}' "$name")" = true ] || die "the container stopped"
	[ $SECONDS -lt $deadline ] || die "/healthz didn't answer 200 in 180 s: $(cat "$host_tmp/healthz.json" 2>/dev/null)"
	sleep 2
done
say "/healthz 200: $(cat "$host_tmp/healthz.json")"
[ "$(read_back 'stat -c %a /data/obs')" = 700 ] || die "CTD_OBS_DATA_DIR isn't 0700"

# Loopback only: neither obs-websocket nor the web server answers on the machine's other addresses
for ip in $(hostname -I); do
	case "$ip" in 127.* | *:*) continue ;; esac
	for port in "$ws_port" "$web_port"; do
		if (exec 3<>"/dev/tcp/${ip}/${port}") 2>/dev/null; then
			die "port ${port} answers on ${ip}: it must listen on loopback only"
		fi
	done
	say "ports ${ws_port} and ${web_port} don't answer on ${ip} (loopback only)"
done

# obs-websocket with the password from the file
{
	echo '#!/bin/bash'
	declare -f read_back
	printf "run_uid='%s' user='%s' work='%s' image='%s'\n" "$run_uid" "$user" "$work" "$image"
	echo "read_back 'cat \"\$(ls -t /data/obs/ctd-obs/logs/*.txt | head -n1)\"'"
} >"$host_tmp/read-log.sh"
recordings=(--recordings-dir "$work/obs/recordings")
[ -n "$run_uid" ] && recordings=()
CTD_OBS_PASSWORD="$password" "$python" "$here/e2e.py" --skip-http --ws-url "ws://127.0.0.1:${ws_port}" \
	"${recordings[@]}" --expect-record-dir /data/obs/recordings \
	--log-command "bash $host_tmp/read-log.sh" \
	--cleanup || die "e2e against the supervised CTD OBS"

# The page: refused without an identity header, served with a signed one (and on the stripped path)
"$python" - "$host_tmp/identity.key" "$web_port" <<'EOF' || die "the page and the identity header"
import base64, hashlib, hmac, json, os, sys, time, urllib.error, urllib.request
secret = bytes.fromhex(open(sys.argv[1]).read().strip())
port = sys.argv[2]

def get(path, signed):
    headers = {}
    if signed:
        now = int(time.time() * 1000)
        claims = {"v": 1, "aud": "ctd-obs", "uid": "u1", "name": "ci", "role": "admin", "owner": True, "sid": "session-0123456789abcdef",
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

# CTD OBS runs with a fixed limit for separately mapped memory: without it, it keeps what every closed encoder frees
obs_env="$(docker exec "$name" sh -c 'for d in /proc/[0-9]*; do if [ "$(cat "$d/comm" 2>/dev/null)" = obs ]; then tr "\0" "\n" <"$d/environ"; fi; done')"
grep -q '^GLIBC_TUNABLES=.*glibc\.malloc\.mmap_threshold=' <<<"$obs_env" || die "CTD OBS runs without glibc.malloc.mmap_threshold"

# stdout: JSON lines only, and never the password
docker logs "$name" >"$host_tmp/stdout.log" 2>"$host_tmp/stderr.log"
"$python" - "$host_tmp/stdout.log" <<'EOF' || die "stdout isn't JSON lines"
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
if grep -qF "$password" "$host_tmp/stdout.log" "$host_tmp/stderr.log"; then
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

# A crash while stopping counts as a crash: a stand-in for OBS that aborts on SIGTERM makes the launcher exit 134
# (128 + SIGABRT), not 0, and say so in a JSON line
# written through the image as the test's user (the test folder belongs to RUN_UID when it is set)
docker run --rm -i -v "$work:/data" --user "$user" --entrypoint sh "$image" \
	-c 'cat >/data/abort-on-term.sh && chmod 0755 /data/abort-on-term.sh' <<'FAKE'
#!/bin/sh
trap 'trap - TERM; ulimit -c 0; kill -ABRT $$' TERM
while :; do sleep 0.2; done
FAKE
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" "${run_args[@]}" \
	-e CTD_OBS_DATA_DIR=/data/obs \
	-e CTD_OBS_WS_PASSWORD_FILE=/data/obs-config/ws-password \
	-e CTD_OBS_IDENTITY_FILE=/data/obs-config/relay-identity.key \
	-e CTD_OBS_WS_PORT="$ws_port" -e CTD_OBS_WEB_PORT="$web_port" -e CTD_OBS_WEB_BASE_PATH=/obs \
	-e CTD_OBS_OBS_BIN=/data/abort-on-term.sh \
	"$image" >/dev/null
deadline=$((SECONDS + 60))
until docker logs "$name" 2>/dev/null | grep -q '"event":"obs-started"'; do
	[ $SECONDS -lt $deadline ] || die "the stand-in OBS wasn't started in 60 s"
	sleep 1
done
sleep 2
docker stop -t 35 "$name" >/dev/null
code="$(docker inspect -f '{{.State.ExitCode}}' "$name")"
[ "$code" = 134 ] || die "a crash while stopping exited ${code}, not 134"
docker logs "$name" 2>/dev/null | grep '"event":"obs-stop-failed"' | grep -q '"signal":"ABRT"' ||
	die "no obs-stop-failed line naming ABRT"
say "a crash while stopping: exit 134 and an obs-stop-failed line"

# Killed launcher (Relay Pro SIGKILLs a hung child): OBS, Xvfb and the web server die with it, so the next start
# doesn't meet a second OBS on its ports. A shell is PID 1 here (as tini is in Relay Pro's image) and reaps them.
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" "${run_args[@]}" --entrypoint sh \
	-e CTD_OBS_DATA_DIR=/data/obs \
	-e CTD_OBS_WS_PASSWORD_FILE=/data/obs-config/ws-password \
	-e CTD_OBS_IDENTITY_FILE=/data/obs-config/relay-identity.key \
	-e CTD_OBS_WS_PORT="$ws_port" -e CTD_OBS_WEB_PORT="$web_port" -e CTD_OBS_WEB_BASE_PATH=/obs \
	"$image" -c '/opt/ctd-obs/bin/ctd-obs-server & echo $! >/tmp/launcher.pid; while :; do wait; sleep 1; done' >/dev/null
deadline=$((SECONDS + 180))
until [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${web_port}/healthz" || true)" = 200 ]; do
	[ $SECONDS -lt $deadline ] || die "after a restart, /healthz didn't answer 200 in 180 s"
	sleep 2
done
children() { # names of the launcher's children still alive (no ps in the image: read /proc)
	docker exec "$name" sh -c 'for d in /proc/[0-9]*; do c=$(cat "$d/comm" 2>/dev/null); case "$c" in obs|Xvfb|node|ld-linux*) echo "$c";; esac; done' | sort -u | tr '\n' ' '
}
[ -n "$(children)" ] || die "no OBS, Xvfb or node process found before the kill"
docker exec "$name" sh -c 'kill -KILL "$(cat /tmp/launcher.pid)"'
sleep 3
left="$(children)"
[ -z "$left" ] || die "still running 3 s after the launcher was killed: ${left}"
say "SIGKILL of the launcher: OBS, Xvfb and the web server died with it"
say "all checks passed"
