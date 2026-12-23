/*
 * Network discovery: the rules, without libobs or any network code, so they are unit-tested on their own
 * (test/discovery). What is decided here: whether this OBS is announced at all (disc_decide), what the TXT record
 * says (disc_txt_build, disc_txt_wire), the instance name and its fallbacks when the name is taken
 * (disc_instance_label), and which of this computer's addresses is announced (disc_pick_address). The announcing
 * itself is src/obs/discovery.c.
 *
 * The wire format is a contract with the CTD apps (docs/api.md, "Finding OBS on the network"):
 *   service  _ctd-obs._tcp.local, instance = this computer's name, port = obs-websocket's port
 *   TXT      v=1, auth=1|0, plugin=<version>, obs=<OBS version>, in that order. Never the password.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DISC_SERVICE_TYPE "_ctd-obs._tcp"
#define DISC_TXT_FORMAT "1"   /* TXT v */
#define DISC_TXT_PAIRS 4      /* v, auth, plugin, obs */
#define DISC_TXT_VALUE_MAX 63 /* a version longer than this is cut (one TXT string holds 255 bytes at most) */
#define DISC_TXT_WIRE_MAX (DISC_TXT_PAIRS * (1 + 6 + 1 + DISC_TXT_VALUE_MAX))
#define DISC_LABEL_MAX 63 /* a DNS label, in bytes */
#define DISC_NAME_TRIES 4 /* the computer's name, then "name (2)" to "name (4)" */

/* Why this OBS is or isn't announced. Also what Settings ▸ CTD shows under the switch. */
enum disc_state {
	DISC_STARTING,     /* nothing decided yet */
	DISC_ANNOUNCE,     /* announce it (discovery.c: it is announced) */
	DISC_UNSUPPORTED,  /* this system can't announce (Linux for now, Windows before 10 1809) */
	DISC_SERVER_MODE,  /* CTD OBS Server or supervised by Relay Pro: never announced */
	DISC_SWITCHED_OFF, /* the switch in Settings ▸ CTD is off */
	DISC_WS_OFF,       /* obs-websocket's server is off, or obs-websocket is missing */
	DISC_WS_LOOPBACK,  /* obs-websocket only listens on this computer (CTD_OBS_WS_BIND) */
	DISC_NO_NETWORK,   /* no address to announce */
	DISC_FAILED,       /* the system refused the announcement (discovery.c only; the log says why) */
};

struct disc_inputs {
	bool supported;     /* this build and system can announce */
	bool server_mode;   /* disc_server_mode */
	bool enabled;       /* the switch */
	bool ws_found;      /* obs-websocket's settings file is there */
	bool ws_enabled;    /* its server is on */
	int ws_port;        /* 1 to 65535 */
	const char *bind;   /* CTD_OBS_WS_BIND, or NULL */
	bool needs_address; /* the system wants an address to announce (Windows; Bonjour finds its own) */
	const char *address;
};

/* DISC_ANNOUNCE, or the first reason not to. */
enum disc_state disc_decide(const struct disc_inputs *in);
/* The reason in plain words, for the log (English). */
const char *disc_state_text(enum disc_state state);

typedef const char *(*disc_getenv_fn)(const char *name);
/* CTD OBS Server and supervised mode (docs/ctd/headless.md): --ctd-headless (headless_flag), CTD_OBS_HEADLESS or
 * CTD_OBS_SUPERVISED set to "1" or "true", as frontend/ctd/ctd-headless.cpp reads them. */
bool disc_server_mode(disc_getenv_fn get, bool headless_flag);
/* An address that only this computer reaches: 127.0.0.0/8, ::1 (with or without brackets), ::ffff:127.x, localhost. */
bool disc_bind_is_loopback(const char *bind);

/* What is announced; a change to any of it announces again. */
struct disc_announcement {
	int port;
	bool auth;
	char address[64]; /* "" where the system needs none */
};
bool disc_announcement_same(const struct disc_announcement *a, const struct disc_announcement *b);

struct disc_txt {
	size_t count;
	const char *keys[DISC_TXT_PAIRS];
	char values[DISC_TXT_PAIRS][DISC_TXT_VALUE_MAX + 1];
};

/* v, auth, plugin, obs. A version keeps its printable ASCII only, cut to DISC_TXT_VALUE_MAX; an empty one is left
 * out (the apps read a missing version as unknown). */
void disc_txt_build(struct disc_txt *txt, bool auth, const char *plugin_version, const char *obs_version);
/* The TXT record as it goes on the network: each pair as one length byte and "key=value". Returns its length, or 0
 * if out is too small (DISC_TXT_WIRE_MAX always fits). */
size_t disc_txt_wire(const struct disc_txt *txt, uint8_t *out, size_t size);

/* The instance name to try: attempt 0 is the computer's name, attempt n is "name (n+1)", which is how Bonjour renames
 * a name another machine on the network already uses. Cut to DISC_LABEL_MAX bytes without splitting a UTF-8
 * character. False for an empty name, a negative attempt or a buffer smaller than DISC_LABEL_MAX + 1. */
bool disc_instance_label(const char *host, int attempt, char *out, size_t size);

/* Which of this computer's IPv4 addresses ("192.168.1.20") to announce: the first that isn't loopback, unset or
 * unreadable, preferring one that isn't link-local (169.254.x.x). The index, or -1 if there is none. */
int disc_pick_address(const char *const *addresses, size_t count);

#ifdef __cplusplus
}
#endif
