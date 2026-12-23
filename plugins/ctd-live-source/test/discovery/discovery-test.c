/*
 * Tests for network discovery's rules (src/obs/discovery-core.c): when this OBS is announced and when it never is,
 * what the TXT record says (read back the way CTD Live Studio reads it), the instance names and the address that is
 * announced. C only: see CMakeLists.txt.
 */

#include "discovery-core.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                                        \
	do {                                                                               \
		if (!(cond)) {                                                             \
			fprintf(stderr, "%s:%d: FAILED: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                                        \
		}                                                                          \
	} while (0)

/* ---- a fake environment ---- */

static const char *env_names[8], *env_values[8];
static size_t env_count;

static void env_clear(void)
{
	env_count = 0;
}

static void env_set(const char *name, const char *value)
{
	env_names[env_count] = name;
	env_values[env_count++] = value;
}

static const char *env_get(const char *name)
{
	for (size_t i = 0; i < env_count; i++) {
		if (strcmp(env_names[i], name) == 0)
			return env_values[i];
	}
	return NULL;
}

/* ---- deciding ---- */

/* a desktop CTD OBS with obs-websocket's server on: announced */
static struct disc_inputs desktop(void)
{
	struct disc_inputs in = {0};
	in.supported = true;
	in.enabled = true;
	in.ws_found = true;
	in.ws_enabled = true;
	in.ws_port = 4455;
	in.needs_address = true;
	in.address = "192.168.1.20";
	return in;
}

static void test_decide(void)
{
	struct disc_inputs in = desktop();
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);

	/* on by default means: announced as soon as the server is on, with nothing else set */
	in = desktop();
	in.bind = NULL;
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);

	in = desktop();
	in.supported = false;
	CHECK(disc_decide(&in) == DISC_UNSUPPORTED);

	in = desktop();
	in.enabled = false;
	CHECK(disc_decide(&in) == DISC_SWITCHED_OFF);

	/* the WebSocket server: off, missing, or with a port that can't be */
	in = desktop();
	in.ws_enabled = false;
	CHECK(disc_decide(&in) == DISC_WS_OFF);
	in = desktop();
	in.ws_found = false;
	CHECK(disc_decide(&in) == DISC_WS_OFF);
	in = desktop();
	in.ws_port = 0;
	CHECK(disc_decide(&in) == DISC_WS_OFF);
	in.ws_port = 65536;
	CHECK(disc_decide(&in) == DISC_WS_OFF);
	in.ws_port = 65535;
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);

	/* a server that only answers this computer is never announced */
	in = desktop();
	in.bind = "127.0.0.1";
	CHECK(disc_decide(&in) == DISC_WS_LOOPBACK);
	in.bind = "0.0.0.0";
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);
	in.bind = "192.168.1.20";
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);
	in.bind = "";
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);

	/* no address: only matters where the system needs one */
	in = desktop();
	in.address = "";
	CHECK(disc_decide(&in) == DISC_NO_NETWORK);
	in.address = NULL;
	CHECK(disc_decide(&in) == DISC_NO_NETWORK);
	in.needs_address = false;
	CHECK(disc_decide(&in) == DISC_ANNOUNCE);

	/* server mode wins over everything a person could set */
	in = desktop();
	in.server_mode = true;
	CHECK(disc_decide(&in) == DISC_SERVER_MODE);
	in.bind = "0.0.0.0";
	in.enabled = true;
	CHECK(disc_decide(&in) == DISC_SERVER_MODE);

	/* the order of the reasons: the one a person can't change first */
	in = desktop();
	in.supported = false;
	in.server_mode = true;
	in.enabled = false;
	CHECK(disc_decide(&in) == DISC_UNSUPPORTED);
	in.supported = true;
	CHECK(disc_decide(&in) == DISC_SERVER_MODE);
	in.server_mode = false;
	in.ws_enabled = false;
	CHECK(disc_decide(&in) == DISC_SWITCHED_OFF);

	/* every state has words for the log */
	for (int s = DISC_STARTING; s <= DISC_FAILED; s++)
		CHECK(disc_state_text((enum disc_state)s)[0] != '\0');
}

static void test_server_mode(void)
{
	env_clear();
	CHECK(!disc_server_mode(env_get, false));
	CHECK(!disc_server_mode(NULL, false));
	CHECK(disc_server_mode(env_get, true)); /* --ctd-headless */
	CHECK(disc_server_mode(NULL, true));

	env_set("CTD_OBS_SUPERVISED", "1");
	CHECK(disc_server_mode(env_get, false));
	env_clear();
	env_set("CTD_OBS_HEADLESS", "1");
	CHECK(disc_server_mode(env_get, false));
	env_clear();
	env_set("CTD_OBS_HEADLESS", "true");
	CHECK(disc_server_mode(env_get, false));

	/* as CTD OBS itself reads them: anything else is a normal desktop */
	env_clear();
	env_set("CTD_OBS_SUPERVISED", "0");
	env_set("CTD_OBS_HEADLESS", "");
	CHECK(!disc_server_mode(env_get, false));
	env_clear();
	env_set("CTD_OBS_SUPERVISED", "yes");
	CHECK(!disc_server_mode(env_get, false));
}

static void test_loopback(void)
{
	CHECK(disc_bind_is_loopback("127.0.0.1"));
	CHECK(disc_bind_is_loopback("127.1.2.3"));
	CHECK(disc_bind_is_loopback(" 127.0.0.1 "));
	CHECK(disc_bind_is_loopback("127.0.0.1\n"));
	CHECK(disc_bind_is_loopback("::1"));
	CHECK(disc_bind_is_loopback("[::1]"));
	CHECK(disc_bind_is_loopback("::ffff:127.0.0.1"));
	CHECK(disc_bind_is_loopback("localhost"));
	CHECK(disc_bind_is_loopback("LocalHost"));

	CHECK(!disc_bind_is_loopback(NULL));
	CHECK(!disc_bind_is_loopback(""));
	CHECK(!disc_bind_is_loopback("0.0.0.0"));
	CHECK(!disc_bind_is_loopback("::"));
	CHECK(!disc_bind_is_loopback("192.168.1.20"));
	CHECK(!disc_bind_is_loopback("12.7.0.1"));
	CHECK(!disc_bind_is_loopback("1270.0.0.1"));
	CHECK(!disc_bind_is_loopback("::10"));
	CHECK(!disc_bind_is_loopback("localhost.example"));
}

static void test_same(void)
{
	struct disc_announcement a = {4455, true, "192.168.1.20"}, b = a;
	CHECK(disc_announcement_same(&a, &b));
	b.port = 4456;
	CHECK(!disc_announcement_same(&a, &b));
	b = a;
	b.auth = false;
	CHECK(!disc_announcement_same(&a, &b));
	b = a;
	snprintf(b.address, sizeof(b.address), "10.0.0.5");
	CHECK(!disc_announcement_same(&a, &b));
}

/* ---- the TXT record ---- */

/* Reads raw TXT data the way CTD Live Studio does (ObsTxtRecord.ParseWire): a run of length-prefixed "key=value"
 * strings; the first of a repeated key wins. Returns the value, or NULL. */
static const char *wire_get(const uint8_t *wire, size_t size, const char *key)
{
	static char value[256];
	size_t i = 0;
	while (i < size) {
		const size_t length = wire[i++];
		if (i + length > size)
			break;
		const size_t key_length = strlen(key);
		if (length > key_length && memcmp(wire + i, key, key_length) == 0 && wire[i + key_length] == '=') {
			memcpy(value, wire + i + key_length + 1, length - key_length - 1);
			value[length - key_length - 1] = '\0';
			return value;
		}
		i += length;
	}
	return NULL;
}

static bool wire_contains(const uint8_t *wire, size_t size, const char *text)
{
	const size_t n = strlen(text);
	for (size_t i = 0; i + n <= size; i++) {
		if (memcmp(wire + i, text, n) == 0)
			return true;
	}
	return false;
}

static void test_txt(void)
{
	struct disc_txt txt;
	uint8_t wire[DISC_TXT_WIRE_MAX];

	/* the contract: v, auth, plugin, obs, in that order */
	disc_txt_build(&txt, true, "0.1.0", "33.0.1");
	CHECK(txt.count == 4);
	CHECK(strcmp(txt.keys[0], "v") == 0 && strcmp(txt.values[0], "1") == 0);
	CHECK(strcmp(txt.keys[1], "auth") == 0 && strcmp(txt.values[1], "1") == 0);
	CHECK(strcmp(txt.keys[2], "plugin") == 0 && strcmp(txt.values[2], "0.1.0") == 0);
	CHECK(strcmp(txt.keys[3], "obs") == 0 && strcmp(txt.values[3], "33.0.1") == 0);
	size_t size = disc_txt_wire(&txt, wire, sizeof(wire));
	const uint8_t expected[] = "\x03v=1\x06"
				   "auth=1\x0cplugin=0.1.0\x0aobs=33.0.1";
	CHECK(size == sizeof(expected) - 1);
	CHECK(memcmp(wire, expected, sizeof(expected) - 1) == 0);
	CHECK(strcmp(wire_get(wire, size, "v"), "1") == 0);
	CHECK(strcmp(wire_get(wire, size, "auth"), "1") == 0);
	CHECK(strcmp(wire_get(wire, size, "plugin"), "0.1.0") == 0);
	CHECK(strcmp(wire_get(wire, size, "obs"), "33.0.1") == 0);

	disc_txt_build(&txt, false, "0.1.0", "33.0.1");
	size = disc_txt_wire(&txt, wire, sizeof(wire));
	CHECK(strcmp(wire_get(wire, size, "auth"), "0") == 0);

	/* nothing but those four keys: there is no way to hand a password in, and none goes out */
	CHECK(!wire_contains(wire, size, "pass"));
	CHECK(!wire_contains(wire, size, "secret"));
	for (size_t i = 0; i < txt.count; i++)
		CHECK(strcmp(txt.keys[i], "v") == 0 || strcmp(txt.keys[i], "auth") == 0 ||
		      strcmp(txt.keys[i], "plugin") == 0 || strcmp(txt.keys[i], "obs") == 0);

	/* a version nobody expected: cut to DISC_TXT_VALUE_MAX, printable ASCII only, and the record still fits */
	char huge[600];
	memset(huge, 'x', sizeof(huge) - 1);
	huge[sizeof(huge) - 1] = '\0';
	disc_txt_build(&txt, true, huge, huge);
	CHECK(txt.count == 4);
	CHECK(strlen(txt.values[2]) == DISC_TXT_VALUE_MAX);
	CHECK(strlen(txt.values[3]) == DISC_TXT_VALUE_MAX);
	size = disc_txt_wire(&txt, wire, sizeof(wire));
	CHECK(size > 0 && size <= DISC_TXT_WIRE_MAX && size <= 400);
	for (size_t i = 0; i < size; i += (size_t)wire[i] + 1)
		CHECK(wire[i] > 0 && wire[i] <= 1 + 6 + DISC_TXT_VALUE_MAX);
	disc_txt_build(&txt, true, "1.0\n\tb\x01\xc3\xa9ta ", "33.0.1 (64 bit)");
	CHECK(strcmp(txt.values[2], "1.0bta") == 0);
	CHECK(strcmp(txt.values[3], "33.0.1 (64 bit)") == 0);

	/* an unknown version is left out, not sent empty; v and auth always go */
	disc_txt_build(&txt, true, NULL, "");
	CHECK(txt.count == 2);
	size = disc_txt_wire(&txt, wire, sizeof(wire));
	CHECK(size == 3 + 1 + 6 + 1);
	CHECK(wire_get(wire, size, "plugin") == NULL && wire_get(wire, size, "obs") == NULL);
	disc_txt_build(&txt, false, "\x01\x02", "33.0.1");
	CHECK(txt.count == 3 && strcmp(txt.keys[2], "obs") == 0);

	/* a buffer too small gets nothing, not half a record */
	disc_txt_build(&txt, true, "0.1.0", "33.0.1");
	CHECK(disc_txt_wire(&txt, wire, 10) == 0);
	CHECK(disc_txt_wire(&txt, wire, sizeof(expected) - 2) == 0);
	CHECK(disc_txt_wire(&txt, wire, sizeof(expected) - 1) == sizeof(expected) - 1);
}

/* ---- names and addresses ---- */

static void test_label(void)
{
	char label[DISC_LABEL_MAX + 1];
	CHECK(disc_instance_label("ROG-ALLY", 0, label, sizeof(label)) && strcmp(label, "ROG-ALLY") == 0);
	CHECK(disc_instance_label("ROG-ALLY", 1, label, sizeof(label)) && strcmp(label, "ROG-ALLY (2)") == 0);
	CHECK(disc_instance_label("ROG-ALLY", 3, label, sizeof(label)) && strcmp(label, "ROG-ALLY (4)") == 0);

	CHECK(!disc_instance_label("", 0, label, sizeof(label)));
	CHECK(!disc_instance_label(NULL, 0, label, sizeof(label)));
	CHECK(!disc_instance_label("PC", -1, label, sizeof(label)));
	CHECK(!disc_instance_label("PC", 0, label, DISC_LABEL_MAX));
	CHECK(!disc_instance_label("PC", 0, NULL, sizeof(label)));

	/* a DNS label holds 63 bytes: the name gives way, the number stays */
	char longname[200];
	memset(longname, 'a', sizeof(longname) - 1);
	longname[sizeof(longname) - 1] = '\0';
	CHECK(disc_instance_label(longname, 0, label, sizeof(label)) && strlen(label) == DISC_LABEL_MAX);
	CHECK(disc_instance_label(longname, 1, label, sizeof(label)) && strlen(label) == DISC_LABEL_MAX);
	CHECK(strcmp(label + DISC_LABEL_MAX - 4, " (2)") == 0);

	/* never half a UTF-8 character: 62 bytes of "a", then "é" (2 bytes) would end at byte 64 */
	memset(longname, 'a', 62);
	memcpy(longname + 62, "\xc3\xa9", 3);
	CHECK(disc_instance_label(longname, 0, label, sizeof(label)) && strlen(label) == 62);
	memset(longname, 'a', 61);
	memcpy(longname + 61, "\xc3\xa9", 3);
	CHECK(disc_instance_label(longname, 0, label, sizeof(label)) && strlen(label) == 63);
	CHECK(strcmp(label + 61, "\xc3\xa9") == 0);
}

static void test_pick_address(void)
{
	const char *lan[] = {"127.0.0.1", "169.254.10.2", "192.168.1.20", "10.0.0.5"};
	CHECK(disc_pick_address(lan, 4) == 2); /* the first that isn't loopback or link-local */
	const char *link_local[] = {"127.0.0.1", "169.254.10.2"};
	CHECK(disc_pick_address(link_local, 2) == 1); /* two machines and a cable: better than nothing */
	const char *none[] = {"127.0.0.1", "0.0.0.0", "", "not an address", "1.2.3", "1.2.3.4.5", "300.1.1.1", NULL};
	CHECK(disc_pick_address(none, 8) == -1);
	CHECK(disc_pick_address(NULL, 0) == -1);
	CHECK(disc_pick_address(lan, 0) == -1);
	const char *public_first[] = {"203.0.113.7", "192.168.1.20"};
	CHECK(disc_pick_address(public_first, 2) == 0);
}

int main(void)
{
	test_decide();
	test_server_mode();
	test_loopback();
	test_same();
	test_txt();
	test_label();
	test_pick_address();
	if (failures) {
		fprintf(stderr, "%d check(s) failed\n", failures);
		return 1;
	}
	printf("discovery: all checks passed\n");
	return 0;
}
