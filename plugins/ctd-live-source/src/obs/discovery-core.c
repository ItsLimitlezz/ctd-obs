/*
 * Network discovery: the rules. See discovery-core.h.
 */

#include "discovery-core.h"

#include <stdio.h>
#include <string.h>

enum disc_state disc_decide(const struct disc_inputs *in)
{
	if (!in->supported)
		return DISC_UNSUPPORTED;
	if (in->server_mode)
		return DISC_SERVER_MODE;
	if (!in->enabled)
		return DISC_SWITCHED_OFF;
	if (!in->ws_found || !in->ws_enabled || in->ws_port < 1 || in->ws_port > 65535)
		return DISC_WS_OFF;
	if (disc_bind_is_loopback(in->bind))
		return DISC_WS_LOOPBACK;
	if (in->needs_address && (!in->address || !*in->address))
		return DISC_NO_NETWORK;
	return DISC_ANNOUNCE;
}

const char *disc_state_text(enum disc_state state)
{
	switch (state) {
	case DISC_STARTING:
		return "starting";
	case DISC_ANNOUNCE:
		return "announced";
	case DISC_UNSUPPORTED:
		return "not available on this system";
	case DISC_SERVER_MODE:
		return "this CTD OBS runs as a server (headless or supervised), which is never announced";
	case DISC_SWITCHED_OFF:
		return "switched off in Settings > CTD";
	case DISC_WS_OFF:
		return "OBS's WebSocket server is off (WebSocket Server Settings)";
	case DISC_WS_LOOPBACK:
		return "OBS's WebSocket server only listens on this computer (CTD_OBS_WS_BIND)";
	case DISC_NO_NETWORK:
		return "this computer isn't on a network";
	case DISC_FAILED:
		return "the system refused the announcement";
	}
	return "unknown";
}

static bool env_on(disc_getenv_fn get, const char *name)
{
	const char *value = get ? get(name) : NULL;
	return value && (strcmp(value, "1") == 0 || strcmp(value, "true") == 0);
}

bool disc_server_mode(disc_getenv_fn get, bool headless_flag)
{
	return headless_flag || env_on(get, "CTD_OBS_HEADLESS") || env_on(get, "CTD_OBS_SUPERVISED");
}

static char lower(char c)
{
	return c >= 'A' && c <= 'Z' ? (char)(c - 'A' + 'a') : c;
}

static bool starts_with(const char *text, const char *prefix)
{
	while (*prefix) {
		if (lower(*text++) != *prefix++)
			return false;
	}
	return true;
}

bool disc_bind_is_loopback(const char *bind)
{
	if (!bind)
		return false;
	char text[64];
	size_t n = 0;
	while (*bind == ' ' || *bind == '\t' || *bind == '[')
		bind++;
	while (*bind && *bind != ']' && *bind != ' ' && *bind != '\t' && *bind != '\r' && *bind != '\n' &&
	       n + 1 < sizeof(text))
		text[n++] = lower(*bind++);
	text[n] = '\0';
	return starts_with(text, "127.") || strcmp(text, "::1") == 0 || starts_with(text, "::ffff:127.") ||
	       strcmp(text, "localhost") == 0;
}

bool disc_announcement_same(const struct disc_announcement *a, const struct disc_announcement *b)
{
	return a->port == b->port && a->auth == b->auth && strcmp(a->address, b->address) == 0;
}

static void txt_add(struct disc_txt *txt, const char *key, const char *value)
{
	char *out = txt->values[txt->count];
	size_t n = 0;
	for (; value && *value && n < DISC_TXT_VALUE_MAX; value++) {
		if (*value >= 0x20 && *value <= 0x7e)
			out[n++] = *value;
	}
	while (n && out[n - 1] == ' ')
		n--;
	out[n] = '\0';
	if (!n)
		return;
	txt->keys[txt->count++] = key;
}

void disc_txt_build(struct disc_txt *txt, bool auth, const char *plugin_version, const char *obs_version)
{
	memset(txt, 0, sizeof(*txt));
	txt_add(txt, "v", DISC_TXT_FORMAT);
	txt_add(txt, "auth", auth ? "1" : "0");
	txt_add(txt, "plugin", plugin_version);
	txt_add(txt, "obs", obs_version);
}

size_t disc_txt_wire(const struct disc_txt *txt, uint8_t *out, size_t size)
{
	size_t used = 0;
	for (size_t i = 0; i < txt->count; i++) {
		const size_t key = strlen(txt->keys[i]), value = strlen(txt->values[i]);
		const size_t length = key + 1 + value;
		if (length > 255 || used + 1 + length > size)
			return 0;
		out[used++] = (uint8_t)length;
		memcpy(out + used, txt->keys[i], key);
		used += key;
		out[used++] = '=';
		memcpy(out + used, txt->values[i], value);
		used += value;
	}
	return used;
}

bool disc_instance_label(const char *host, int attempt, char *out, size_t size)
{
	if (!host || !*host || attempt < 0 || !out || size < DISC_LABEL_MAX + 1)
		return false;
	char suffix[16] = "";
	if (attempt > 0)
		snprintf(suffix, sizeof(suffix), " (%d)", attempt + 1);
	const size_t room = DISC_LABEL_MAX - strlen(suffix);
	size_t n = strlen(host);
	if (n > room) {
		n = room;
		/* not in the middle of a UTF-8 character */
		while (n && ((unsigned char)host[n] & 0xc0) == 0x80)
			n--;
	}
	if (!n)
		return false;
	memcpy(out, host, n);
	memcpy(out + n, suffix, strlen(suffix) + 1);
	return true;
}

/* 0 unusable, 1 link-local, 2 anything else */
static int address_rank(const char *address)
{
	unsigned a, b, c, d;
	char rest;
	if (!address || sscanf(address, "%3u.%3u.%3u.%3u%c", &a, &b, &c, &d, &rest) != 4)
		return 0;
	if (a > 255 || b > 255 || c > 255 || d > 255 || a == 0 || a == 127)
		return 0;
	return a == 169 && b == 254 ? 1 : 2;
}

int disc_pick_address(const char *const *addresses, size_t count)
{
	int best = -1, best_rank = 0;
	for (size_t i = 0; addresses && i < count; i++) {
		const int rank = address_rank(addresses[i]);
		if (rank > best_rank) {
			best = (int)i;
			best_rank = rank;
		}
	}
	return best;
}
