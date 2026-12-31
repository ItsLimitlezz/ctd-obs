#!/bin/bash
# CTD OBS supervised mode: what Relay (in Relay Max) runs as a child process, the way it runs Overlay
# (Relay-Pro docs/relay-pro/MAX-INTEGRATION.md; hub team/plans/RELAY-PRO-MAX.md, "Build contract"). Installed as
# /opt/ctd-obs/bin/ctd-obs-server (Relay Pro's RELAY_PRO_OBS_CMD: run with no arguments), with
# /opt/ctd-obs/ctd-obs-supervised.sh a link to it.
#
# One process tree: a screen in memory (Xvfb on a free display), CTD OBS in headless mode, and CTD OBS Web's server
# (node web-server/server.mjs, which answers GET /healthz). No Caddy, no tini needed; it can be exec'd. SIGTERM or
# SIGINT quits cleanly: CTD OBS stops its outputs and saves, then the web server and the screen stop, exit 0. If CTD OBS
# doesn't quit cleanly (it crashes while stopping, or is killed after 25 s), this script exits with CTD OBS's own status
# (128 + the signal, e.g. 134 for an abort, 139 for a segfault, 137 when killed), so the supervisor counts a crash.
# stdout carries JSON log lines only (this script's lifecycle steps and the web server's); CTD OBS's own log is in
# <data dir>/ctd-obs/logs.
#
# If CTD OBS exits or crashes it is started again here with a backoff (1 s doubling to 30 s) while the web server
# keeps answering (/healthz says "crashed" meanwhile). If the web server or the screen stops, everything stops and
# the script exits 1, for the supervisor to restart it; exit 78 is a configuration error (restarting won't fix it).
#
# Environment:
#   CTD_OBS_SUPERVISED=1         set here; implies --ctd-headless
#   CTD_OBS_DATA_DIR             required: CTD OBS's config root (settings, scene collections, profiles, plugin
#                                config, logs: <dir>/ctd-obs), created 0700
#   CTD_OBS_WS_PORT              obs-websocket's port (default 4455), on CTD_OBS_WS_BIND (default 127.0.0.1)
#   CTD_OBS_WS_PASSWORD_FILE     required: obs-websocket's password, a file (0600) written by Relay Pro. Only read
#                                here; never generated or printed.
#   CTD_OBS_WEB_PORT             the web server's port (default 4860), on 127.0.0.1 only
#   CTD_OBS_WEB_BASE_PATH        the web server's base path (default /obs)
#   CTD_OBS_IDENTITY_FILE        required by the web server in supervised mode: the signed-identity secret
#   CTD_OBS_RELAY_URL, CTD_OBS_RELAY_PROFILE, CTD_OBS_RELAY_TOKEN_FILE
#                                passed through to CTD OBS (the CTD plugin's link to the local Relay)
#   CTD_OBS_RECORDINGS_DIR       recording folder of new profiles (default <data dir>/recordings)
#   CTD_OBS_SCREEN               the screen (default 1920x1080x24)
#   CTD_OBS_ARGS                 extra CTD OBS command-line arguments
#   CTD_OBS_OBS_BIN, CTD_OBS_NODE, CTD_OBS_WEB_SERVER, CTD_OBS_WEB_ROOT
#                                where CTD OBS (obs), node, server.mjs and the page are (defaults: in the installed
#                                tree next to this script, else the source tree, else PATH)
#   CTD_OBS_LOG_STDOUT=1         also print CTD OBS's own log on stdout (not JSON; debugging)
#   CTD_OBS_NO_WEB=1             run without the web server (tests only)
set -euo pipefail

json_string() {
	local s=${1//\\/\\\\}
	s=${s//\"/\\\"}
	s=${s//$'\n'/ }
	s=${s//$'\t'/ }
	printf '"%s"' "$s"
}
log_json() { # log_json <level> <event> <message> [key value]...
	local level=$1 event=$2 msg=$3 extra=""
	shift 3
	while [ $# -ge 2 ]; do
		extra+=",$(json_string "$1"):$(json_string "$2")"
		shift 2
	done
	printf '{"time":%s,"level":%s,"component":"ctd-obs-supervised","event":%s,"msg":%s%s}\n' \
		"$(json_string "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)")" "$(json_string "$level")" "$(json_string "$event")" \
		"$(json_string "$msg")" "$extra"
}
log() { log_json info "$@"; }
fail() { # configuration errors: exit 78, Relay doesn't restart
	log_json error config "$1"
	exit 78
}

export CTD_OBS_SUPERVISED=1
export CTD_OBS_HEADLESS=1

# --- settings ---------------------------------------------------------------------------------------------------------
data_dir="${CTD_OBS_DATA_DIR:-}"
[ -n "$data_dir" ] || fail "CTD_OBS_DATA_DIR isn't set"
password_file="${CTD_OBS_WS_PASSWORD_FILE:-}"
[ -n "$password_file" ] || fail "CTD_OBS_WS_PASSWORD_FILE isn't set"
ws_port="${CTD_OBS_WS_PORT:-4455}"
web_port="${CTD_OBS_WEB_PORT:-4860}"
web_host=127.0.0.1 # loopback only: Relay Pro proxies /obs/ to it
base_path="${CTD_OBS_WEB_BASE_PATH:-/obs}"
for port in "$ws_port" "$web_port"; do
	if ! [[ "$port" =~ ^[0-9]+$ ]] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
		fail "not a port: ${port}"
	fi
done
[ "$ws_port" != "$web_port" ] || fail "CTD_OBS_WS_PORT and CTD_OBS_WEB_PORT are the same port"

# Where things are: the installed tree (<prefix>/bin/ctd-obs-server, <prefix>/bin/obs,
# <prefix>/share/ctd-obs-server/{web,web-server}) or the source tree (server/ctd-obs-supervised.sh, server/web*)
self_dir="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
# installed: this script is <prefix>/bin/ctd-obs-server; in the source tree: server/ctd-obs-supervised.sh
if [ "$(basename "$self_dir")" = bin ] && [ -d "${self_dir}/../share/ctd-obs-server" ]; then
	prefix="$(cd "${self_dir}/.." && pwd)"
else
	prefix="$self_dir"
fi
share_dir="${prefix}/share/ctd-obs-server"
first_existing() {
	for candidate in "$@"; do
		if [ -e "$candidate" ]; then
			readlink -f "$candidate"
			return 0
		fi
	done
	return 1
}
if [ -n "${CTD_OBS_OBS_BIN:-}" ]; then
	obs_bin="$CTD_OBS_OBS_BIN"
elif [ -x "${prefix}/bin/obs" ]; then
	obs_bin="${prefix}/bin/obs"
else
	obs_bin="$(command -v obs || true)"
fi
{ [ -n "$obs_bin" ] && [ -x "$obs_bin" ]; } || fail "CTD OBS (obs) not found: set CTD_OBS_OBS_BIN"
# The self-contained bundle (server/bundle.sh, Relay Max's image): its own loader, libraries, Xvfb and data
xvfb_bin=Xvfb
xkb_args=()
if [ -x "${prefix}/lib/ld-linux-x86-64.so.2" ] && [ -x "${prefix}/bin/Xvfb" ]; then
	export PATH="${prefix}/bin:${PATH}"
	export LIBGL_DRIVERS_PATH="${prefix}/lib/dri"
	export __EGL_VENDOR_LIBRARY_DIRS="${prefix}/share/glvnd/egl_vendor.d"
	export __GLX_VENDOR_LIBRARY_NAME=mesa
	export QT_PLUGIN_PATH="${prefix}/lib/qt6/plugins"
	export FONTCONFIG_FILE="${prefix}/etc/fonts/fonts.conf"
	export XKB_CONFIG_ROOT="${prefix}/share/X11/xkb"
	export XLOCALEDIR="${prefix}/share/X11/locale"
	export LIBVA_DRIVERS_PATH="${prefix}/lib/dri"
	xvfb_bin="${prefix}/bin/Xvfb"
	xkb_args=(-xkbdir "${prefix}/share/X11/xkb")
fi
web_server="${CTD_OBS_WEB_SERVER:-$(first_existing "${share_dir}/web-server/server.mjs" "${self_dir}/web-server/server.mjs" || true)}"
web_root="${CTD_OBS_WEB_ROOT:-$(first_existing "${share_dir}/web" "${self_dir}/web" || true)}"
node_bin="${CTD_OBS_NODE:-$(command -v node || true)}"
if [ "${CTD_OBS_NO_WEB:-}" != "1" ]; then
	{ [ -n "$web_server" ] && [ -f "$web_server" ]; } || fail "the web server (web-server/server.mjs) not found: set CTD_OBS_WEB_SERVER"
	[ -n "$node_bin" ] || fail "node not found: set CTD_OBS_NODE"
	{ [ -n "$web_root" ] && [ -d "$web_root" ]; } || fail "CTD OBS Web's files (web/) not found: set CTD_OBS_WEB_ROOT"
fi

# --- the password file: read, never written or shown -------------------------------------------------------------------
{ [ -f "$password_file" ] && [ -r "$password_file" ]; } || fail "can't read CTD_OBS_WS_PASSWORD_FILE"
case "$(stat -c %a "$password_file")" in
*00) ;;
*) log_json warn config "CTD_OBS_WS_PASSWORD_FILE can be read by others (expected mode 0600)" ;;
esac
password="$(head -n1 "$password_file" | tr -d '\r\n')"
[ "${#password}" -ge 8 ] || fail "the password in CTD_OBS_WS_PASSWORD_FILE needs at least 8 characters"
if printf '%s' "$password" | LC_ALL=C grep -q '[[:cntrl:]]'; then
	fail "the password in CTD_OBS_WS_PASSWORD_FILE can't contain control characters"
fi

# --- the config root ---------------------------------------------------------------------------------------------------
umask 0077
mkdir -p "$data_dir" || fail "can't create CTD_OBS_DATA_DIR"
chmod 0700 "$data_dir"
data_dir="$(cd "$data_dir" && pwd)"
export HOME="${data_dir}/home"
export XDG_CONFIG_HOME="$data_dir"
export XDG_DATA_HOME="${data_dir}/data"
export XDG_CACHE_HOME="${data_dir}/cache"
export XDG_RUNTIME_DIR="${data_dir}/run"
export CTD_OBS_RECORDINGS_DIR="${CTD_OBS_RECORDINGS_DIR:-${data_dir}/recordings}"
export QT_QPA_PLATFORM=xcb
export DBUS_SESSION_BUS_ADDRESS=disabled:
export LANG="${LANG:-C.UTF-8}"
# obs-websocket listens on loopback only (CTD's obs-websocket patch, server/patches/obs-websocket-bind.patch)
export CTD_OBS_WS_BIND="${CTD_OBS_WS_BIND:-127.0.0.1}"
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_RUNTIME_DIR" "$CTD_OBS_RECORDINGS_DIR" "${data_dir}/ctd-obs"
chmod 0700 "$XDG_RUNTIME_DIR"

# obs-websocket 5 reads <plugin_config>/obs-websocket/config.json (plugins/obs-websocket/src/Config.cpp); CTD OBS's
# plugin_config is $XDG_CONFIG_HOME/ctd-obs/plugin_config. Rewritten on every start from the password file.
ws_dir="${data_dir}/ctd-obs/plugin_config/obs-websocket"
mkdir -p "$ws_dir"
json_password=${password//\\/\\\\}
json_password=${json_password//\"/\\\"}
printf '{\n  "alerts_enabled": false,\n  "auth_required": true,\n  "first_load": false,\n  "server_enabled": true,\n  "server_password": "%s",\n  "server_port": %d\n}\n' \
	"$json_password" "$ws_port" >"${ws_dir}/config.json.tmp"
mv -f "${ws_dir}/config.json.tmp" "${ws_dir}/config.json"
unset password json_password
# A graphics card passed in. Encoding: VAAPI on /dev/dri/renderD* (the render group), NVENC where the card has it.
# Drawing: Xvfb has no DRI3, so EGL on its display always draws in software (Mesa llvmpipe). With
# CTD_OBS_RENDER_DEVICE=1 OBS draws on the card itself instead, as an EGL device (libobs-opengl/gl-x11-egl.c), and goes
# back to llvmpipe by itself when the card can't be used. On by default with an NVIDIA card whose driver files are in the
# container (NVIDIA Container Toolkit, capability "graphics"); CTD_OBS_RENDER_DEVICE=0 keeps software drawing.
gpu="none"
for node in /dev/dri/renderD*; do
	if [ -r "$node" ] && [ -w "$node" ]; then
		gpu="$node"
		break
	fi
done
nvidia_egl=""
if [ -r /dev/nvidiactl ] && [ -w /dev/nvidiactl ]; then
	for lib_dir in /usr/lib/x86_64-linux-gnu /usr/lib64 /usr/lib; do
		if [ -e "${lib_dir}/libEGL_nvidia.so.0" ]; then
			nvidia_egl="${lib_dir}/libEGL_nvidia.so.0"
			break
		fi
	done
fi
if [ -n "$nvidia_egl" ]; then
	# The bundle has its own loader and libraries: give it the driver's files alone, never the image's whole library
	# folder. Mesa's vendor file stays first, so the X display remains Mesa's.
	nvidia_dir="${XDG_RUNTIME_DIR}/nvidia"
	rm -rf "$nvidia_dir"
	mkdir -p "${nvidia_dir}/lib" "${nvidia_dir}/egl_vendor.d"
	for lib in "${nvidia_egl%/*}"/libnvidia-*.so* "${nvidia_egl%/*}"/libEGL_nvidia.so* \
		"${nvidia_egl%/*}"/libcuda.so* "${nvidia_egl%/*}"/libnvcuvid.so*; do
		if [ -e "$lib" ]; then ln -sf "$lib" "${nvidia_dir}/lib/"; fi
	done
	printf '{ "file_format_version": "1.0.0", "ICD": { "library_path": "%s" } }\n' "${nvidia_dir}/lib/libEGL_nvidia.so.0" \
		>"${nvidia_dir}/egl_vendor.d/10_nvidia.json"
	export LD_LIBRARY_PATH="${LD_LIBRARY_PATH:+${LD_LIBRARY_PATH}:}${nvidia_dir}/lib"
	export __EGL_VENDOR_LIBRARY_DIRS="${__EGL_VENDOR_LIBRARY_DIRS:-/usr/share/glvnd/egl_vendor.d}:${nvidia_dir}/egl_vendor.d"
	export CTD_OBS_RENDER_DEVICE="${CTD_OBS_RENDER_DEVICE:-1}"
fi
if [ "${CTD_OBS_RENDER_DEVICE:-0}" = 1 ]; then
	drawing="the graphics card (Mesa llvmpipe if it can't be used)"
else
	drawing="Mesa llvmpipe (software)"
fi
log gpu "drawing: ${drawing}; NVIDIA driver: ${nvidia_egl:-none}; VAAPI encoding: ${gpu}" renderNode "$gpu"
log config "ready" dataDir "$data_dir" wsPort "$ws_port" webPort "$web_port" basePath "$base_path"

# --- processes ---------------------------------------------------------------------------------------------------------
xvfb_pid=""
web_pid=""
obs_pid=""
obs_stop_status=0
stopping=0

signal_name() { # 134 -> ABRT
	if [ "$1" -gt 128 ] 2>/dev/null; then
		kill -l "$(($1 - 128))" 2>/dev/null || echo "$(($1 - 128))"
	fi
}

stop_obs() {
	if [ -n "$obs_pid" ] && kill -0 "$obs_pid" 2>/dev/null; then
		log obs-stopping "stopping CTD OBS"
		kill -TERM "$obs_pid" 2>/dev/null || true
		# CTD OBS stops its outputs (at most 15 s) and saves; Relay sends SIGKILL after 30 s
		for _ in $(seq 1 50); do
			kill -0 "$obs_pid" 2>/dev/null || break
			sleep 0.5
		done
		if kill -0 "$obs_pid" 2>/dev/null; then
			log_json warn obs-killed "CTD OBS didn't quit in 25 s: killing it"
			kill -KILL "$obs_pid" 2>/dev/null || true
		fi
	fi
	if [ -n "$obs_pid" ]; then
		local status=0
		wait "$obs_pid" 2>/dev/null || status=$?
		obs_stop_status=$status
		if [ "$status" != 0 ]; then
			log_json error obs-stop-failed "CTD OBS didn't quit cleanly" status "$status" signal "$(signal_name "$status")"
		fi
	fi
	obs_pid=""
}

stop_all() {
	trap - TERM INT
	stopping=1
	stop_obs
	for pid in "$web_pid" "$xvfb_pid"; do
		if [ -n "$pid" ]; then
			kill -TERM "$pid" 2>/dev/null || true
			wait "$pid" 2>/dev/null || true
		fi
	done
	log stopped "stopped"
}

on_signal() {
	log stopping "shutting down"
	stop_all
	# CTD OBS's own status when it didn't quit cleanly: a crash while stopping counts as a crash
	exit "$obs_stop_status"
}
trap on_signal TERM INT

# Children die with this launcher: Relay Pro kills this process (SIGKILL on a hung child), and a bash script's
# children would otherwise live on, reparented, and keep sending; the next start would then meet a second OBS on
# its ports. setpriv (util-linux, in Debian and Ubuntu) sets the kernel's parent-death signal, then execs the child.
# KILL, not TERM: the ports must be free for Relay's restart a second later.
pdeath=()
if command -v setpriv >/dev/null 2>&1 && setpriv --help 2>&1 | grep -q -- '--pdeathsig'; then
	pdeath=(setpriv --pdeathsig KILL)
else
	log_json warn pdeathsig "setpriv not found: CTD OBS may outlive this launcher if it is killed"
fi

# A screen in memory, on a display Xvfb picks itself (-displayfd). X servers keep their sockets in /tmp/.X11-unix,
# which only root may create for them: make it (sticky, world-writable, as the X packages do) when it's missing.
if [ ! -d /tmp/.X11-unix ]; then
	mkdir -p /tmp/.X11-unix 2>/dev/null && chmod 1777 /tmp/.X11-unix 2>/dev/null || true
fi
display_file="${XDG_RUNTIME_DIR}/xvfb-display"
rm -f "$display_file"
"${pdeath[@]}" "$xvfb_bin" -displayfd 3 -screen 0 "${CTD_OBS_SCREEN:-1920x1080x24}" -nolisten tcp -ac +extension GLX +render -noreset \
	"${xkb_args[@]}" 3>"$display_file" >/dev/null 2>&1 &
xvfb_pid=$!
for _ in $(seq 1 100); do
	[ -s "$display_file" ] && break
	kill -0 "$xvfb_pid" 2>/dev/null || break
	sleep 0.1
done
if [ ! -s "$display_file" ]; then
	log_json error xvfb "Xvfb didn't start"
	stop_all
	exit 1
fi
export DISPLAY=":$(tr -dc '0-9' <"$display_file")"
log xvfb "screen ready" display "$DISPLAY" screen "${CTD_OBS_SCREEN:-1920x1080x24}"

# CTD OBS Web's server (logs JSON itself)
web_started=0
start_web() {
	CTD_OBS_WEB_PORT="$web_port" CTD_OBS_WEB_HOST="$web_host" CTD_OBS_WEB_BASE_PATH="$base_path" \
		CTD_OBS_IDENTITY_FILE="${CTD_OBS_IDENTITY_FILE:-}" CTD_OBS_WS_PORT="$ws_port" \
		CTD_OBS_WS_PASSWORD_FILE="$password_file" CTD_OBS_WEB_ROOT="$web_root" \
		"${pdeath[@]}" "$node_bin" "$web_server" &
	web_pid=$!
	web_started=$SECONDS
	log web-started "web server started" host "$web_host" port "$web_port"
}
if [ "${CTD_OBS_NO_WEB:-}" != "1" ]; then
	start_web
else
	log web-off "web server off (CTD_OBS_NO_WEB=1)"
fi

obs_started=0
start_obs() {
	# The browser source's profile lock names this container and process. One left by a CTD OBS that was killed in
	# another container (an update makes a new one) says "in use on another computer": browser sources stay blank.
	# Nothing else uses this data folder, so whatever lock is here now is a leftover.
	rm -f "${data_dir}"/ctd-obs/plugin_config/obs-browser/Singleton{Lock,Socket,Cookie}
	# Freed memory goes back to the system. A video encoder is some hundred MB in blocks of 1 to 12 MB, and it is closed
	# and opened again whenever an output loses its connection. glibc raises its limit for separately mapped blocks at
	# the first one that is freed, and keeps the rest for the thread that asked: about 75 MB more for every lost
	# connection on 28 cores, until CTD OBS was killed for want of memory. A fixed limit (glibc's own 128 KB) stops that.
	local -x GLIBC_TUNABLES="${GLIBC_TUNABLES:-glibc.malloc.mmap_threshold=131072}"
	if [ "${CTD_OBS_LOG_STDOUT:-}" = "1" ]; then
		# shellcheck disable=SC2086 # CTD_OBS_ARGS is a list of arguments
		"${pdeath[@]}" "$obs_bin" --ctd-headless --disable-shutdown-check --multi ${CTD_OBS_ARGS:-} &
	else
		# shellcheck disable=SC2086
		"${pdeath[@]}" "$obs_bin" --ctd-headless --disable-shutdown-check --multi ${CTD_OBS_ARGS:-} >/dev/null 2>&1 &
	fi
	obs_pid=$!
	obs_started=$SECONDS
	log obs-started "CTD OBS started" wsPort "$ws_port" log "${data_dir}/ctd-obs/logs"
}

backoff=1
start_obs
while true; do
	set +e
	exited=""
	if [ -n "$web_pid" ]; then
		wait -n -p exited "$obs_pid" "$web_pid" "$xvfb_pid"
	else
		wait -n -p exited "$obs_pid" "$xvfb_pid"
	fi
	status=$?
	set -e
	[ "$stopping" = 1 ] && break
	if [ "$exited" = "$obs_pid" ]; then
		obs_pid=""
		# a run of a minute or more starts the backoff over
		if [ $((SECONDS - obs_started)) -ge 60 ]; then
			backoff=1
		fi
		log_json error obs-exited "CTD OBS exited; starting it again" status "$status" signal "$(signal_name "$status")" \
			retryInSeconds "$backoff"
		sleep "$backoff" &
		wait $! || true
		[ "$stopping" = 1 ] && break
		backoff=$((backoff * 2 > 30 ? 30 : backoff * 2))
		start_obs
	elif [ -n "$web_pid" ] && [ "$exited" = "$web_pid" ]; then
		web_pid=""
		# a crash after it had been up: only it starts again, the stream and the recording go on
		if [ "$status" != 78 ] && [ $((SECONDS - web_started)) -ge 60 ]; then
			log_json error web-exited "the web server stopped; starting it again" status "$status"
			start_web
			continue
		fi
		log_json error web-exited "the web server stopped" status "$status"
		stop_all
		[ "$status" = 78 ] && exit 78
		exit 1
	elif [ "$exited" = "$xvfb_pid" ]; then
		xvfb_pid=""
		log_json error xvfb-exited "Xvfb stopped" status "$status"
		stop_all
		exit 1
	fi
done
