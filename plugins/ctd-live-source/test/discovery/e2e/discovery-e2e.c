/*
 * ctd-discovery-e2e: the real announcer (src/obs/discovery.c, its Bonjour half) on Linux, against Avahi's dns_sd
 * library, driven by discovery_e2e.py, which checks what the network sees with avahi-browse. obs-websocket's settings
 * are stood in for here (the "ws" command), so the test can turn its server on and off and change its port.
 *
 * Commands on stdin, one per line; each answers one line on stdout:
 *   ws <enabled 0|1> <port> <auth 0|1>   obs-websocket's settings from now on (discovery looks every 5 s)
 *   enable <0|1>                         the switch in Settings ▸ CTD
 *   status                               "status <state number> <name>"
 *   quit                                 stops discovery (withdrawing the announcement) and exits
 */

#include "obs/discovery.h"
#include "obsws-config.h"

#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/bmem.h>
#include <util/threading.h>

#include <stdio.h>
#include <string.h>

const char *PLUGIN_NAME = "ctd-discovery-e2e";
const char *PLUGIN_VERSION = "9.8.7-e2e";

/* ---- stand-ins for what discovery.c reads ---- */

static pthread_mutex_t ws_lock = PTHREAD_MUTEX_INITIALIZER;
static bool ws_enabled;
static int ws_port = 4455;
static bool ws_auth;

void obsws_config_read(struct obsws_config *out)
{
	memset(out, 0, sizeof(*out));
	pthread_mutex_lock(&ws_lock);
	out->found = true;
	out->enabled = ws_enabled;
	out->port = ws_port;
	out->auth_required = ws_auth;
	pthread_mutex_unlock(&ws_lock);
	/* a password that must never show up on the network (discovery_e2e.py looks for it) */
	out->password = bstrdup("e2e-secret-password");
}

void obsws_config_free(struct obsws_config *config)
{
	bfree(config->password);
	memset(config, 0, sizeof(*config));
}

bool obsws_local_address(const char *host, char *out, size_t size)
{
	UNUSED_PARAMETER(host);
	snprintf(out, size, "192.0.2.10");
	return true;
}

/* no user config here: the switch starts on (its default) and isn't saved */
config_t *obs_frontend_get_user_config(void)
{
	return NULL;
}

int main(void)
{
	char line[128];
	setvbuf(stdout, NULL, _IOLBF, 0);
	discovery_start();
	printf("started\n");
	while (fgets(line, sizeof(line), stdin)) {
		int a = 0, b = 0, c = 0;
		if (sscanf(line, "ws %d %d %d", &a, &b, &c) == 3) {
			pthread_mutex_lock(&ws_lock);
			ws_enabled = a != 0;
			ws_port = b;
			ws_auth = c != 0;
			pthread_mutex_unlock(&ws_lock);
			printf("ok\n");
		} else if (sscanf(line, "enable %d", &a) == 1) {
			discovery_set_enabled(a != 0);
			printf("ok\n");
		} else if (strncmp(line, "status", 6) == 0) {
			char name[128];
			const enum disc_state state = discovery_status(name, sizeof(name));
			printf("status %d %s\n", (int)state, name);
		} else if (strncmp(line, "quit", 4) == 0) {
			break;
		} else {
			printf("unknown\n");
		}
	}
	discovery_stop();
	printf("stopped\n");
	return 0;
}
