#!/bin/bash
# CTD OBS Server: starts the screen in memory (Xvfb), CTD OBS in headless mode and the web server (Caddy), and stops
# them cleanly (docs/ctd/headless.md, server/README.md). tini (PID 1) runs this script; on SIGTERM CTD OBS quits first
# (it saves its settings and scenes), then Caddy and Xvfb.
#
#   ctd-obs-server          run (the image's entrypoint)
#   ctd-obs-server health   exit 0 when obs-websocket and the web server answer (the image's HEALTHCHECK)
#
# Environment:
#   CTD_OBS_PASSWORD     obs-websocket's password (the web page's sign-in), at least 8 characters. Unset: one is
#                        generated on first start, printed once to the log and kept in /config/obs-websocket-password.
#   CTD_OBS_WEB_PORT     the web server's port without CTD_OBS_DOMAIN (default 8080)
#   CTD_OBS_DOMAIN       a domain name: Caddy gets a certificate for it and serves HTTPS on 443 (and redirects 80)
#   CTD_OBS_SCREEN       Xvfb's screen (default 1920x1080x24)
#   CTD_OBS_ARGS         extra CTD OBS command-line arguments
set -euo pipefail

readonly CONFIG_DIR=/config
readonly RECORDINGS_DIR=/recordings
readonly WS_PORT=4455
readonly PASSWORD_FILE="${CONFIG_DIR}/obs-websocket-password"
readonly DISPLAY_NUM=99

log() {
	echo "[ctd-obs-server] $*"
}

health() {
	exec 3<>"/dev/tcp/127.0.0.1/${WS_PORT}" || exit 1
	if [ -n "${CTD_OBS_DOMAIN:-}" ]; then
		exec 4<>/dev/tcp/127.0.0.1/443 || exit 1
	else
		exec 4<>"/dev/tcp/127.0.0.1/${CTD_OBS_WEB_PORT:-8080}" || exit 1
	fi
	exit 0
}

if [ "${1:-}" = "health" ]; then
	health
fi

# --- run as the unprivileged user ctd ---------------------------------------------------------------------------------
# Started as root (the default): make the volumes ctd's, then run again as ctd. Started with --user: as given.
if [ "$(id -u)" = "0" ] && id ctd >/dev/null 2>&1; then
	ctd_uid="$(id -u ctd)"
	for dir in "$CONFIG_DIR" "$RECORDINGS_DIR"; do
		mkdir -p "$dir"
		if [ "$(stat -c %u "$dir")" != "$ctd_uid" ]; then
			chown ctd:ctd "$dir" || log "warning: couldn't give ${dir} to the user ctd"
		fi
	done
	# files in the config volume left by a start as another user
	find "$CONFIG_DIR" -xdev ! -user ctd -exec chown ctd:ctd {} + 2>/dev/null || true
	exec setpriv --reuid=ctd --regid=ctd --init-groups --inh-caps=-all -- "$0" "$@"
fi

# --- where everything lives -------------------------------------------------------------------------------------------
# CTD OBS keeps its settings in $XDG_CONFIG_HOME/ctd-obs (scenes, profiles, logs, plugin_config/), Caddy its
# certificates in $XDG_DATA_HOME/caddy; both under /config
export HOME="${CONFIG_DIR}/home"
export XDG_CONFIG_HOME="$CONFIG_DIR"
export XDG_DATA_HOME="${CONFIG_DIR}/data"
export XDG_CACHE_HOME="${CONFIG_DIR}/cache"
export XDG_RUNTIME_DIR="/tmp/runtime-$(id -u)"
# New profiles record to /recordings (frontend/utility/platform-x11.cpp)
export CTD_OBS_RECORDINGS_DIR="$RECORDINGS_DIR"
export CTD_OBS_HEADLESS=1
export DISPLAY=":${DISPLAY_NUM}"
export QT_QPA_PLATFORM=xcb
# obs-websocket on loopback only: Caddy reaches it there (server/patches/obs-websocket-bind.patch)
export CTD_OBS_WS_BIND=127.0.0.1
# no session bus in the container (Qt would try one for desktop portals)
export DBUS_SESSION_BUS_ADDRESS=disabled:
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR" "${CONFIG_DIR}/ctd-obs"
chmod 0700 "$XDG_RUNTIME_DIR"
# the config holds the password and the CTD plugin's tokens: for ctd only
chmod 0700 "$CONFIG_DIR" 2>/dev/null || true

if [ ! -w "$RECORDINGS_DIR" ]; then
	log "warning: ${RECORDINGS_DIR} isn't writable for uid $(id -u): recordings will fail"
fi

# --- obs-websocket: on, port 4455, password required ------------------------------------------------------------------
# obs-websocket 5 reads <plugin_config>/obs-websocket/config.json (plugins/obs-websocket/src/Config.cpp, through
# obs_module_get_config_path); CTD OBS's plugin_config is $XDG_CONFIG_HOME/ctd-obs/plugin_config (frontend/OBSApp.cpp)
if [ -n "${CTD_OBS_PASSWORD:-}" ]; then
	password="$CTD_OBS_PASSWORD"
	log "obs-websocket password: from CTD_OBS_PASSWORD"
elif [ -s "$PASSWORD_FILE" ]; then
	password="$(cat "$PASSWORD_FILE")"
	log "obs-websocket password: the one generated on first start (kept in ${PASSWORD_FILE})"
else
	password="$(openssl rand -base64 32 | tr -d '/+=\n' | cut -c1-24)"
	(umask 0077 && printf '%s' "$password" >"$PASSWORD_FILE")
	log "obs-websocket password generated; shown this once (it is kept in ${PASSWORD_FILE}):"
	log "    ${password}"
fi
if [ "${#password}" -lt 8 ]; then
	log "error: the obs-websocket password needs at least 8 characters"
	exit 1
fi
if printf '%s' "$password" | LC_ALL=C grep -q '[[:cntrl:]]'; then
	log "error: the obs-websocket password can't contain control characters"
	exit 1
fi

ws_dir="${CONFIG_DIR}/ctd-obs/plugin_config/obs-websocket"
mkdir -p "$ws_dir"
json_password=${password//\\/\\\\}
json_password=${json_password//\"/\\\"}
printf '{\n  "alerts_enabled": false,\n  "auth_required": true,\n  "first_load": false,\n  "server_enabled": true,\n  "server_password": "%s",\n  "server_port": %d\n}\n' \
	"$json_password" "$WS_PORT" >"${ws_dir}/config.json.tmp"
chmod 0600 "${ws_dir}/config.json.tmp"
mv -f "${ws_dir}/config.json.tmp" "${ws_dir}/config.json"
unset password json_password CTD_OBS_PASSWORD

# --- processes --------------------------------------------------------------------------------------------------------
xvfb_pid=""
caddy_pid=""
obs_pid=""

stop_all() {
	trap - TERM INT
	if [ -n "$obs_pid" ] && kill -0 "$obs_pid" 2>/dev/null; then
		log "stopping CTD OBS"
		kill -TERM "$obs_pid" 2>/dev/null || true
		# CTD OBS saves and quits (stop_grace_period in docker-compose.yml is longer than this)
		for _ in $(seq 1 50); do
			kill -0 "$obs_pid" 2>/dev/null || break
			sleep 0.5
		done
		if kill -0 "$obs_pid" 2>/dev/null; then
			log "CTD OBS didn't quit in 25 s: killing it"
			kill -KILL "$obs_pid" 2>/dev/null || true
		fi
	fi
	[ -n "$obs_pid" ] && { wait "$obs_pid" 2>/dev/null || true; }
	if [ -n "$caddy_pid" ]; then
		kill -TERM "$caddy_pid" 2>/dev/null || true
		wait "$caddy_pid" 2>/dev/null || true
	fi
	if [ -n "$xvfb_pid" ]; then
		kill -TERM "$xvfb_pid" 2>/dev/null || true
		wait "$xvfb_pid" 2>/dev/null || true
	fi
	log "stopped"
}

on_signal() {
	log "shutting down"
	stop_all
	exit 0
}
trap on_signal TERM INT

# A screen in memory. A stale lock from a container that was killed would stop Xvfb from starting.
rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}"
Xvfb "$DISPLAY" -screen 0 "${CTD_OBS_SCREEN:-1920x1080x24}" -nolisten tcp -ac +extension GLX +render -noreset \
	>/dev/null 2>&1 &
xvfb_pid=$!
for _ in $(seq 1 100); do
	[ -e "/tmp/.X11-unix/X${DISPLAY_NUM}" ] && break
	kill -0 "$xvfb_pid" 2>/dev/null || break
	sleep 0.1
done
if ! kill -0 "$xvfb_pid" 2>/dev/null || [ ! -e "/tmp/.X11-unix/X${DISPLAY_NUM}" ]; then
	log "error: Xvfb didn't start"
	exit 1
fi
log "Xvfb on ${DISPLAY} (${CTD_OBS_SCREEN:-1920x1080x24})"

# The web server: plain HTTP on CTD_OBS_WEB_PORT, or HTTPS for CTD_OBS_DOMAIN (Caddyfile)
if [ -n "${CTD_OBS_DOMAIN:-}" ]; then
	export CTD_OBS_SITE_ADDRESS="$CTD_OBS_DOMAIN"
else
	export CTD_OBS_SITE_ADDRESS=":${CTD_OBS_WEB_PORT:-8080}"
fi
# Its log lines are prefixed. Process substitution keeps $! Caddy's own pid.
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile > >(sed -u 's/^/[caddy] /') 2>&1 &
caddy_pid=$!
if [ -n "${CTD_OBS_DOMAIN:-}" ]; then
	log "web server: https://${CTD_OBS_DOMAIN} (port 443; port 80 redirects)"
else
	log "web server: plain HTTP on port ${CTD_OBS_WEB_PORT:-8080} (a private network, an SSH tunnel or your own HTTPS proxy only)"
fi

# CTD OBS, headless. Its log also goes to /config/ctd-obs/logs. GLIBC_TUNABLES: freed memory goes back to the system
# (ctd-obs-supervised.sh, start_obs).
# shellcheck disable=SC2086 # CTD_OBS_ARGS is a list of arguments
GLIBC_TUNABLES="${GLIBC_TUNABLES:-glibc.malloc.mmap_threshold=131072}" \
	obs --ctd-headless --disable-shutdown-check ${CTD_OBS_ARGS:-} &
obs_pid=$!
log "CTD OBS started"

# Run until one of them stops (or a signal comes), then stop the rest
set +e
wait -n "$obs_pid" "$caddy_pid" "$xvfb_pid"
status=$?
set -e
if ! kill -0 "$obs_pid" 2>/dev/null; then
	log "CTD OBS exited (status ${status})"
elif ! kill -0 "$caddy_pid" 2>/dev/null; then
	log "error: the web server stopped (status ${status})"
	status=1
else
	log "error: Xvfb stopped (status ${status})"
	status=1
fi
stop_all
exit "$status"
