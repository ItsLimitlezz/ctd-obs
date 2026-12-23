/*
 * Network discovery: the announcing. See discovery.h; the rules (and their tests) are discovery-core.c.
 *
 * Threads: everything that touches the network runs on one thread of this file ("ctd-discovery"). Every 5 s, or at
 * once when the switch changes, it reads obs-websocket's settings, decides (disc_decide) and announces, re-announces
 * or withdraws. The UI thread only sets a flag and wakes it, and reads `state` and `name` for Settings ▸ CTD.
 * discovery_stop waits for the thread, which withdraws first: a few seconds at the very worst (see the waits below).
 *
 * The thread isn't started at all where nothing can ever be announced: Linux, and CTD OBS Server / supervised mode.
 */

#include "discovery.h"
#include "../obsws-config.h"

#include <obs-module.h>
#include <obs-frontend-api.h>
#include <plugin-support.h>
#include <util/bmem.h>
#include <util/config-file.h>
#include <util/platform.h>
#include <util/threading.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SETTING_SECTION "CTDLive"
#define SETTING_KEY "Discoverable"
#define CHECK_MS 5000  /* how often the WebSocket settings and the address are looked at again */
#define RETRY_MS 30000 /* after the system refused: before the same announcement is tried again */

/* ----------------------------------------------------------------- state -- */

static struct {
	pthread_t thread;
	bool running; /* UI thread only: the thread exists */
	os_event_t *wake;
	volatile bool stopping;
	volatile bool server_mode;
	volatile long enabled;
	volatile long state; /* enum disc_state, for Settings ▸ CTD */
	pthread_mutex_t name_lock;
	bool name_lock_ready;
	char name[128]; /* under name_lock: what the apps list this OBS as */
} disc = {.enabled = 1, .state = DISC_STARTING};

static void set_state(enum disc_state state, const char *name)
{
	if (name && disc.name_lock_ready) {
		pthread_mutex_lock(&disc.name_lock);
		snprintf(disc.name, sizeof(disc.name), "%s", name);
		pthread_mutex_unlock(&disc.name_lock);
	}
	os_atomic_set_long(&disc.state, (long)state);
}

/* --------------------------------------------------------------- Windows -- */
#if defined(_WIN32)

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <windns.h>

#define DISCOVERY_SUPPORTED 1
#define NEEDS_ADDRESS 1
#define REGISTER_WAIT_MS 3000 /* Windows probes the network for the name first: about a second */
#define CANCEL_WAIT_MS 1000
#define WITHDRAW_WAIT_MS 2000

/* dnsapi's DNS-SD functions (Windows 10 1809+), looked up at run time so an older Windows still loads the plugin */
typedef PDNS_SERVICE_INSTANCE(WINAPI *construct_fn)(PCWSTR, PCWSTR, PIP4_ADDRESS, PIP6_ADDRESS, WORD, WORD, WORD, DWORD,
						    PCWSTR *, PCWSTR *);
typedef DWORD(WINAPI *register_fn)(PDNS_SERVICE_REGISTER_REQUEST, PDNS_SERVICE_CANCEL);
typedef DWORD(WINAPI *cancel_fn)(PDNS_SERVICE_CANCEL);
typedef VOID(WINAPI *free_fn)(PDNS_SERVICE_INSTANCE);

static struct {
	HMODULE dll;
	construct_fn construct;
	register_fn reg;
	register_fn dereg;
	cancel_fn cancel; /* may be missing */
	free_fn free_instance;
} api;

/* One announcement. Windows answers a register or deregister call later, on a thread of its own (on_complete), so
 * who frees this is settled through `step`: the waiting thread while it waits, the callback once the wait gave up. */
enum { STEP_PENDING, STEP_DONE, STEP_ABANDONED };

struct registration {
	DNS_SERVICE_REGISTER_REQUEST request;
	DNS_SERVICE_CANCEL cancel;
	PDNS_SERVICE_INSTANCE instance;
	HANDLE done;
	volatile LONG step;
	DWORD status;
	bool withdrawing; /* set before the deregister call: its answer is not an announcement */
	struct registration *next_late;
};

/* Announcements Windows confirmed after announce_as had given up on them: nobody holds them, and freeing one doesn't
 * withdraw it. on_complete puts them here (any thread), discovery's thread withdraws them (withdraw_late). */
static PVOID volatile late;

static void keep_late(struct registration *r)
{
	PVOID head;
	do {
		head = late;
		r->next_late = head;
	} while (InterlockedCompareExchangePointer(&late, r, head) != head);
}

static void registration_free(struct registration *r)
{
	if (r->instance)
		api.free_instance(r->instance);
	if (r->done)
		CloseHandle(r->done);
	bfree(r);
}

static VOID WINAPI on_complete(DWORD status, PVOID context, PDNS_SERVICE_INSTANCE instance)
{
	struct registration *r = context;
	if (instance)
		api.free_instance(instance); /* Windows' copy of what was registered */
	if (!r)
		return;
	r->status = status;
	if (InterlockedCompareExchange(&r->step, STEP_DONE, STEP_PENDING) == STEP_PENDING)
		SetEvent(r->done); /* the waiting thread frees it; this is the last touch here */
	else if (status == ERROR_SUCCESS && !r->withdrawing)
		keep_late(r); /* nobody waits any more, and this OBS is announced: it still has to be withdrawn */
	else
		registration_free(r); /* nobody waits any more */
}

/* True once Windows answered (r->status says what). False if it didn't in time: then r belongs to on_complete, which
 * frees it (or keeps it for withdraw_late) whenever the answer comes, and must not be touched again. */
static bool wait_answer(struct registration *r, DWORD ms)
{
	if (WaitForSingleObject(r->done, ms) == WAIT_OBJECT_0)
		return true;
	if (InterlockedCompareExchange(&r->step, STEP_ABANDONED, STEP_PENDING) == STEP_PENDING)
		return false;
	WaitForSingleObject(r->done, INFINITE); /* the answer came just now: on_complete is about to set the event */
	return true;
}

static bool platform_init(char *why, size_t size)
{
	if (api.reg)
		return true;
	/* never unloaded: an answer Windows still owes (wait_answer gave up) may arrive at any time */
	api.dll = LoadLibraryExW(L"dnsapi.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
	if (api.dll) {
		api.construct = (construct_fn)GetProcAddress(api.dll, "DnsServiceConstructInstance");
		api.reg = (register_fn)GetProcAddress(api.dll, "DnsServiceRegister");
		api.dereg = (register_fn)GetProcAddress(api.dll, "DnsServiceDeRegister");
		api.cancel = (cancel_fn)GetProcAddress(api.dll, "DnsServiceRegisterCancel");
		api.free_instance = (free_fn)GetProcAddress(api.dll, "DnsServiceFreeInstance");
	}
	if (!api.construct || !api.reg || !api.dereg || !api.free_instance) {
		api.reg = NULL;
		snprintf(why, size, "this Windows has no DNS-SD (it needs Windows 10 version 1809 or later)");
		return false;
	}
	return true;
}

/* One try with one instance name. NULL with *taken set: Windows refused it after asking the network, so another name
 * may work. */
static struct registration *announce_as(const struct disc_announcement *a, const struct disc_txt *txt,
					const char *label, const wchar_t *host, IP4_ADDRESS address, bool *taken,
					char *why, size_t why_size)
{
	wchar_t *wide_label = NULL;
	wchar_t instance[160], host_local[300];
	wchar_t wide_values[DISC_TXT_PAIRS][DISC_TXT_VALUE_MAX + 1];
	wchar_t wide_keys[DISC_TXT_PAIRS][8];
	PCWSTR keys[DISC_TXT_PAIRS], values[DISC_TXT_PAIRS];

	*taken = false;
	os_utf8_to_wcs_ptr(label, 0, &wide_label);
	if (!wide_label) {
		snprintf(why, why_size, "couldn't read this computer's name");
		return NULL;
	}
	swprintf(instance, sizeof(instance) / sizeof(*instance), L"%ls._ctd-obs._tcp.local", wide_label);
	bfree(wide_label);
	swprintf(host_local, sizeof(host_local) / sizeof(*host_local), L"%ls.local", host);
	for (size_t i = 0; i < txt->count; i++) {
		swprintf(wide_keys[i], sizeof(wide_keys[i]) / sizeof(*wide_keys[i]), L"%hs", txt->keys[i]);
		swprintf(wide_values[i], sizeof(wide_values[i]) / sizeof(*wide_values[i]), L"%hs", txt->values[i]);
		keys[i] = wide_keys[i];
		values[i] = wide_values[i];
	}

	struct registration *r = bzalloc(sizeof(*r));
	r->done = CreateEventW(NULL, TRUE, FALSE, NULL); /* stays set until withdraw resets it */
	r->instance = api.construct(instance, host_local, &address, NULL, (WORD)a->port, 0, 0, (DWORD)txt->count, keys,
				    values);
	if (!r->done || !r->instance) {
		snprintf(why, why_size, "out of memory");
		registration_free(r);
		return NULL;
	}
	r->request.Version = DNS_QUERY_REQUEST_VERSION1;
	r->request.InterfaceIndex = 0; /* every network */
	r->request.pServiceInstance = r->instance;
	r->request.pRegisterCompletionCallback = on_complete;
	r->request.pQueryContext = r;
	r->step = STEP_PENDING;
	const DWORD status = api.reg(&r->request, &r->cancel);
	if (status != DNS_REQUEST_PENDING) {
		snprintf(why, why_size, "Windows refused the announcement (error %lu)", (unsigned long)status);
		registration_free(r); /* no answer will come */
		return NULL;
	}
	bool cancelled = false;
	if (WaitForSingleObject(r->done, REGISTER_WAIT_MS) != WAIT_OBJECT_0) {
		/* too slow: call it off, so nothing is left announced that nobody would withdraw */
		cancelled = true;
		if (api.cancel)
			api.cancel(&r->cancel);
		if (!wait_answer(r, CANCEL_WAIT_MS)) {
			/* r is on_complete's now */
			snprintf(why, why_size, "Windows didn't answer the announcement in time");
			return NULL;
		}
	}
	if (cancelled && r->status == ERROR_SUCCESS) {
		/* it got through just as it was called off: announced after all */
		return r;
	}
	if (r->status != ERROR_SUCCESS) {
		if (cancelled)
			snprintf(why, why_size, "Windows didn't answer the announcement in time");
		else
			snprintf(why, why_size, "Windows refused the announcement (error %lu)",
				 (unsigned long)r->status);
		*taken = !cancelled;
		registration_free(r);
		return NULL;
	}
	return r;
}

static void *announce(const struct disc_announcement *a, const struct disc_txt *txt, char *name, size_t name_size,
		      char *why, size_t why_size)
{
	wchar_t host[256];
	DWORD length = sizeof(host) / sizeof(*host);
	char *host_utf8 = NULL;
	struct in_addr ip4;
	if (!GetComputerNameExW(ComputerNamePhysicalDnsHostname, host, &length) || !length) {
		snprintf(why, why_size, "couldn't read this computer's name");
		return NULL;
	}
	if (inet_pton(AF_INET, a->address, &ip4) != 1) {
		snprintf(why, why_size, "no LAN address");
		return NULL;
	}
	os_wcs_to_utf8_ptr(host, 0, &host_utf8);
	if (!host_utf8) {
		snprintf(why, why_size, "couldn't read this computer's name");
		return NULL;
	}

	/* the computer's name; if Windows says no after asking the network, "name (2)" and so on, as Bonjour does when
	 * another machine already uses the name */
	struct registration *r = NULL;
	for (int attempt = 0; !r && attempt < DISC_NAME_TRIES && !os_atomic_load_bool(&disc.stopping); attempt++) {
		char label[DISC_LABEL_MAX + 1];
		bool taken = false;
		if (!disc_instance_label(host_utf8, attempt, label, sizeof(label)))
			break;
		r = announce_as(a, txt, label, host, (IP4_ADDRESS)ip4.s_addr, &taken, why, why_size);
		if (r)
			snprintf(name, name_size, "%s", label);
		else if (!taken)
			break;
	}
	bfree(host_utf8);
	return r;
}

static bool still_announced(void *handle, char *name, size_t name_size, char *why, size_t why_size)
{
	UNUSED_PARAMETER(handle);
	UNUSED_PARAMETER(name);
	UNUSED_PARAMETER(name_size);
	UNUSED_PARAMETER(why);
	UNUSED_PARAMETER(why_size);
	return true;
}

static void withdraw(void *handle)
{
	struct registration *r = handle;
	r->withdrawing = true;
	ResetEvent(r->done);
	InterlockedExchange(&r->step, STEP_PENDING);
	if (api.dereg(&r->request, NULL) != DNS_REQUEST_PENDING) {
		registration_free(r); /* no answer will come */
		return;
	}
	if (wait_answer(r, WITHDRAW_WAIT_MS))
		registration_free(r);
}

static void withdraw_late(void)
{
	struct registration *r = InterlockedExchangePointer(&late, NULL);
	while (r) {
		struct registration *next = r->next_late;
		blog(LOG_INFO, "[CTD] discovery: Windows confirmed an announcement late; withdrawing it");
		withdraw(r);
		r = next;
	}
}

/* ---------------------------------------------------------------- macOS -- */
#elif defined(__APPLE__) || defined(CTD_DISCOVERY_DNS_SD)
/* Bonjour's dns_sd API. CTD_DISCOVERY_DNS_SD builds this branch elsewhere (test/discovery runs it on Linux against
 * Avahi's dns_sd library); CTD OBS itself doesn't set it. */

#include <arpa/inet.h>
#include <dns_sd.h>
#include <poll.h>
#include <unistd.h>

#define DISCOVERY_SUPPORTED 1
#define NEEDS_ADDRESS 0     /* Bonjour announces on every network by itself, and follows them */
#define REGISTER_WAIT_MS 2500 /* Bonjour probes the network for the name first: about a second */
#define POLICY_DENIED (-65570) /* kDNSServiceErr_PolicyDenied: macOS's Local Network permission says no */

struct registration {
	DNSServiceRef ref;
	bool answered;
	bool renamed; /* a new answer since still_announced last looked */
	DNSServiceErrorType error;
	char name[128];
};

/* Bonjour's answer, run by DNSServiceProcessResult on discovery's thread: the name it registered (the computer's
 * name, or "name (2)" when another machine has it), again after every rename, or why it couldn't. */
static void DNSSD_API on_registered(DNSServiceRef ref, DNSServiceFlags flags, DNSServiceErrorType error,
				    const char *name, const char *type, const char *domain, void *context)
{
	struct registration *r = context;
	UNUSED_PARAMETER(ref);
	UNUSED_PARAMETER(flags);
	UNUSED_PARAMETER(type);
	UNUSED_PARAMETER(domain);
	r->answered = true;
	r->error = error;
	if (error == kDNSServiceErr_NoError && name && strcmp(r->name, name) != 0) {
		snprintf(r->name, sizeof(r->name), "%s", name);
		r->renamed = true;
	}
}

/* Takes what Bonjour has to say, waiting up to wait_ms for it. False if the connection to Bonjour is gone. */
static bool pump(struct registration *r, int wait_ms)
{
	struct pollfd fd = {.fd = DNSServiceRefSockFD(r->ref), .events = POLLIN};
	if (fd.fd < 0)
		return false;
	const int ready = poll(&fd, 1, wait_ms);
	if (ready > 0)
		return DNSServiceProcessResult(r->ref) == kDNSServiceErr_NoError;
	return true; /* nothing yet (or interrupted) */
}

static void refusal(DNSServiceErrorType error, char *why, size_t why_size)
{
	if (error == POLICY_DENIED)
		snprintf(why, why_size,
			 "macOS doesn't let CTD OBS use the local network (System Settings > Privacy & Security > "
			 "Local Network)");
	else
		snprintf(why, why_size, "Bonjour refused the announcement (error %d)", (int)error);
}

static bool platform_init(char *why, size_t size)
{
	UNUSED_PARAMETER(why);
	UNUSED_PARAMETER(size);
	return true;
}

static void withdraw(void *handle)
{
	struct registration *r = handle;
	DNSServiceRefDeallocate(r->ref); /* Bonjour says goodbye on the network */
	bfree(r);
}

static void withdraw_late(void) {} /* Windows only: Bonjour's answers come on discovery's own thread */

/* One try. label NULL: Bonjour uses the computer's name ("Studio MacBook Pro") and renames it by itself when another
 * machine has it. NULL with *taken set: the name is taken and this dns_sd library doesn't rename (Avahi's). */
static struct registration *announce_as(const struct disc_announcement *a, const uint8_t *wire, size_t wire_size,
					const char *label, bool *taken, char *why, size_t why_size)
{
	struct registration *r = bzalloc(sizeof(*r));
	*taken = false;
	/* interface 0: every network */
	DNSServiceErrorType error = DNSServiceRegister(&r->ref, 0, 0, label, DISC_SERVICE_TYPE, NULL, NULL,
						       htons((uint16_t)a->port), (uint16_t)wire_size, wire,
						       on_registered, r);
	if (error != kDNSServiceErr_NoError) {
		refusal(error, why, why_size);
		*taken = error == kDNSServiceErr_NameConflict;
		bfree(r);
		return NULL;
	}
	/* wait a moment for the name, in short steps; with no answer yet it is announced all the same, and
	 * still_announced picks the answer up later */
	bool connected = true;
	for (int waited = 0; connected && !r->answered && waited < REGISTER_WAIT_MS; waited += 250)
		connected = pump(r, 250);
	error = r->answered ? r->error : kDNSServiceErr_NoError;
	if (!connected || error != kDNSServiceErr_NoError) {
		if (connected)
			refusal(error, why, why_size);
		else
			snprintf(why, why_size, "Bonjour isn't answering");
		*taken = connected && error == kDNSServiceErr_NameConflict;
		withdraw(r);
		return NULL;
	}
	r->renamed = false;
	return r;
}

static void *announce(const struct disc_announcement *a, const struct disc_txt *txt, char *name, size_t name_size,
		      char *why, size_t why_size)
{
	uint8_t wire[DISC_TXT_WIRE_MAX];
	const size_t wire_size = disc_txt_wire(txt, wire, sizeof(wire));
	char host[256] = "";
	bool taken = false;
	struct registration *r = announce_as(a, wire, wire_size, NULL, &taken, why, why_size);

	/* only where the library left a taken name to us: "name (2)" and so on, from the host name */
	if (!r && taken && gethostname(host, sizeof(host) - 1) == 0) {
		char *dot = strchr(host, '.');
		if (dot)
			*dot = '\0';
	}
	for (int attempt = 1; !r && taken && attempt < DISC_NAME_TRIES && !os_atomic_load_bool(&disc.stopping);
	     attempt++) {
		char label[DISC_LABEL_MAX + 1];
		if (!disc_instance_label(host, attempt, label, sizeof(label)))
			break;
		r = announce_as(a, wire, wire_size, label, &taken, why, why_size);
	}
	if (r)
		snprintf(name, name_size, "%s", r->name);
	return r;
}

/* False (with why) if Bonjour dropped the announcement; a new name (another machine took the old one) goes to name. */
static bool still_announced(void *handle, char *name, size_t name_size, char *why, size_t why_size)
{
	struct registration *r = handle;
	if (!pump(r, 0)) {
		snprintf(why, why_size, "Bonjour isn't answering");
		return false;
	}
	if (r->answered && r->error != kDNSServiceErr_NoError) {
		refusal(r->error, why, why_size);
		return false;
	}
	if (r->renamed) {
		r->renamed = false;
		snprintf(name, name_size, "%s", r->name);
	}
	return true;
}

/* ---------------------------------------------------------------- Linux -- */
#else

#define DISCOVERY_SUPPORTED 0
#define NEEDS_ADDRESS 0

static bool platform_init(char *why, size_t size)
{
	snprintf(why, size, "not available on Linux yet");
	return false;
}

static void *announce(const struct disc_announcement *a, const struct disc_txt *txt, char *name, size_t name_size,
		      char *why, size_t why_size)
{
	UNUSED_PARAMETER(a);
	UNUSED_PARAMETER(txt);
	UNUSED_PARAMETER(name);
	UNUSED_PARAMETER(name_size);
	snprintf(why, why_size, "not available on Linux yet");
	return NULL;
}

static bool still_announced(void *handle, char *name, size_t name_size, char *why, size_t why_size)
{
	UNUSED_PARAMETER(handle);
	UNUSED_PARAMETER(name);
	UNUSED_PARAMETER(name_size);
	UNUSED_PARAMETER(why);
	UNUSED_PARAMETER(why_size);
	return true;
}

static void withdraw(void *handle)
{
	UNUSED_PARAMETER(handle);
}

static void withdraw_late(void) {}

#endif

/* --------------------------------------------------------------- deciding -- */

#if NEEDS_ADDRESS
/* This computer's address on the LAN: the one the default route leaves from (nothing is sent); with no default route
 * (cameras and OBS on a switch with no router), the best of the addresses its own name resolves to. */
static bool lan_address(char *out, size_t size)
{
	if (obsws_local_address("192.0.2.1", out, size))
		return true;
	WSADATA wsa;
	if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
		return false;
	char host[256];
	char found[8][INET_ADDRSTRLEN];
	const char *list[8];
	size_t count = 0;
	struct addrinfo hints = {0}, *all = NULL;
	hints.ai_family = AF_INET;
	if (gethostname(host, (int)sizeof(host)) == 0 && getaddrinfo(host, NULL, &hints, &all) == 0) {
		for (struct addrinfo *one = all; one && count < 8; one = one->ai_next) {
			if (one->ai_family != AF_INET || !one->ai_addr)
				continue;
			const struct sockaddr_in *ip = (const struct sockaddr_in *)one->ai_addr;
			if (inet_ntop(AF_INET, (void *)&ip->sin_addr, found[count], sizeof(found[count]))) {
				list[count] = found[count];
				count++;
			}
		}
		freeaddrinfo(all);
	}
	WSACleanup();
	const int pick = disc_pick_address(list, count);
	if (pick < 0)
		return false;
	snprintf(out, size, "%s", list[pick]);
	return true;
}
#endif

/* What should happen now. On DISC_ANNOUNCE, a says what to announce. */
static enum disc_state decide(struct disc_announcement *a)
{
	struct disc_inputs inputs = {0};
	memset(a, 0, sizeof(*a));
	inputs.supported = true;
	inputs.server_mode = os_atomic_load_bool(&disc.server_mode);
	inputs.enabled = os_atomic_load_long(&disc.enabled) != 0;
	inputs.bind = getenv("CTD_OBS_WS_BIND");
	inputs.needs_address = NEEDS_ADDRESS;
	inputs.address = a->address;
	if (inputs.enabled && !inputs.server_mode) { /* nothing is read while switched off */
		struct obsws_config ws;
		obsws_config_read(&ws);
		inputs.ws_found = ws.found;
		inputs.ws_enabled = ws.enabled;
		inputs.ws_port = ws.port;
		a->port = ws.port;
		a->auth = ws.auth_required;
		obsws_config_free(&ws); /* wipes the password, which is never used here */
#if NEEDS_ADDRESS
		if (inputs.ws_found && inputs.ws_enabled && !lan_address(a->address, sizeof(a->address)))
			a->address[0] = '\0';
#endif
	}
	return disc_decide(&inputs);
}

static void *discovery_thread(void *unused)
{
	UNUSED_PARAMETER(unused);
	os_set_thread_name("ctd-discovery");
	char why[200] = "";
	if (!platform_init(why, sizeof(why))) {
		blog(LOG_INFO, "[CTD] discovery: %s", why);
		set_state(DISC_UNSUPPORTED, "");
		return NULL;
	}

	void *handle = NULL;
	struct disc_announcement current = {0};
	char name[128] = "";
	char logged[200] = "";                  /* the last reason logged, so each is logged once */
	struct disc_announcement refused = {0}; /* what the system refused, and when it may be tried again */
	uint64_t retry_ns = 0;
	while (!os_atomic_load_bool(&disc.stopping)) {
		withdraw_late();
		struct disc_announcement next;
		enum disc_state state = decide(&next);
		if (handle && state == DISC_ANNOUNCE && disc_announcement_same(&next, &current)) {
			char renamed[128] = "";
			if (!still_announced(handle, renamed, sizeof(renamed), why, sizeof(why))) {
				blog(LOG_WARNING, "[CTD] discovery: the announcement was lost (%s); announcing again",
				     why);
				withdraw(handle);
				handle = NULL;
			} else if (*renamed && strcmp(renamed, name) != 0) {
				snprintf(name, sizeof(name), "%s", renamed);
				blog(LOG_INFO, "[CTD] discovery: CTD apps on the network now find this OBS as \"%s\"",
				     name);
				set_state(DISC_ANNOUNCE, name);
			}
		} else if (handle) {
			withdraw(handle);
			handle = NULL;
			if (state == DISC_ANNOUNCE)
				blog(LOG_INFO, "[CTD] discovery: the WebSocket settings or the address changed");
		}
		if (state == DISC_ANNOUNCE && !handle && retry_ns && os_gettime_ns() < retry_ns &&
		    disc_announcement_same(&next, &refused)) {
			state = DISC_FAILED; /* refused a moment ago: not hammering the network with tries */
		} else if (state == DISC_ANNOUNCE && !handle) {
			struct disc_txt txt;
			disc_txt_build(&txt, next.auth, PLUGIN_VERSION, obs_get_version_string());
			name[0] = '\0';
			handle = announce(&next, &txt, name, sizeof(name), why, sizeof(why));
			if (handle) {
				current = next;
				blog(LOG_INFO,
				     "[CTD] discovery: CTD apps on the network can find this OBS as \"%s\" "
				     "(WebSocket port %d%s%s%s)",
				     *name ? name : "this computer's name", next.port, *next.address ? ", " : "",
				     next.address, next.auth ? ", password needed" : ", no password");
				logged[0] = '\0';
				retry_ns = 0;
			} else {
				state = DISC_FAILED;
				refused = next;
				retry_ns = os_gettime_ns() + RETRY_MS * 1000000ull;
				if (strcmp(logged, why) != 0) {
					blog(LOG_WARNING, "[CTD] discovery: couldn't announce this OBS: %s", why);
					snprintf(logged, sizeof(logged), "%s", why);
				}
			}
		} else if (state != DISC_ANNOUNCE) {
			const char *reason = disc_state_text(state);
			retry_ns = 0; /* switched off and on again, or the server restarted: a fresh try */
			if (strcmp(logged, reason) != 0) {
				blog(LOG_INFO, "[CTD] discovery: not announcing this OBS: %s", reason);
				snprintf(logged, sizeof(logged), "%s", reason);
			}
		}
		set_state(state, state == DISC_ANNOUNCE ? name : "");
		if (os_atomic_load_bool(&disc.stopping))
			break;
		os_event_timedwait(disc.wake, CHECK_MS);
	}
	if (handle) {
		withdraw(handle);
		blog(LOG_INFO, "[CTD] discovery: announcement withdrawn");
	}
	withdraw_late();
	return NULL;
}

/* -------------------------------------------------------------- lifetime -- */

static bool headless_flag(void)
{
	const struct obs_cmdline_args args = obs_get_cmdline_args();
	for (int i = 1; i < args.argc; i++) {
		if (args.argv[i] && strcmp(args.argv[i], "--ctd-headless") == 0)
			return true;
	}
	return false;
}

static const char *env(const char *name)
{
	return getenv(name);
}

bool discovery_supported(void)
{
	return DISCOVERY_SUPPORTED;
}

void discovery_start(void)
{
	if (disc.running)
		return;
	config_t *config = obs_frontend_get_user_config();
	if (config) {
		config_set_default_bool(config, SETTING_SECTION, SETTING_KEY, true);
		os_atomic_set_long(&disc.enabled, config_get_bool(config, SETTING_SECTION, SETTING_KEY) ? 1 : 0);
	}
	if (!disc.name_lock_ready)
		disc.name_lock_ready = pthread_mutex_init(&disc.name_lock, NULL) == 0;
	os_atomic_set_bool(&disc.server_mode, disc_server_mode(env, headless_flag()));

	/* where nothing can ever be announced, nothing runs */
	struct disc_inputs never = {.supported = discovery_supported(),
				    .server_mode = os_atomic_load_bool(&disc.server_mode),
				    .enabled = true};
	const enum disc_state state = disc_decide(&never);
	if (state == DISC_UNSUPPORTED || state == DISC_SERVER_MODE) {
		set_state(state, "");
		blog(LOG_INFO, "[CTD] discovery: not announcing this OBS: %s", disc_state_text(state));
		return;
	}
	if (os_event_init(&disc.wake, OS_EVENT_TYPE_AUTO) != 0)
		return;
	os_atomic_set_bool(&disc.stopping, false);
	set_state(DISC_STARTING, "");
	disc.running = pthread_create(&disc.thread, NULL, discovery_thread, NULL) == 0;
	if (!disc.running) {
		os_event_destroy(disc.wake);
		disc.wake = NULL;
		set_state(DISC_FAILED, "");
		blog(LOG_WARNING, "[CTD] discovery: couldn't start");
	}
}

void discovery_stop(void)
{
	if (disc.running) {
		os_atomic_set_bool(&disc.stopping, true);
		os_event_signal(disc.wake);
		pthread_join(disc.thread, NULL);
		os_event_destroy(disc.wake);
		disc.wake = NULL;
		disc.running = false;
	}
	if (disc.name_lock_ready) {
		pthread_mutex_destroy(&disc.name_lock);
		disc.name_lock_ready = false;
	}
}

bool discovery_enabled(void)
{
	return os_atomic_load_long(&disc.enabled) != 0;
}

void discovery_set_enabled(bool enabled)
{
	if (os_atomic_set_long(&disc.enabled, enabled ? 1 : 0) != (enabled ? 1 : 0))
		blog(LOG_INFO, "[CTD] discovery: \"Let CTD apps on this network find this OBS\" turned %s",
		     enabled ? "on" : "off");
	config_t *config = obs_frontend_get_user_config();
	if (config) {
		config_set_bool(config, SETTING_SECTION, SETTING_KEY, enabled);
		config_save_safe(config, "tmp", NULL);
	}
	if (disc.running)
		os_event_signal(disc.wake); /* the thread withdraws or announces now, not at its next look */
}

enum disc_state discovery_status(char *name, size_t size)
{
	if (name && size) {
		name[0] = '\0';
		if (disc.name_lock_ready) {
			pthread_mutex_lock(&disc.name_lock);
			snprintf(name, size, "%s", disc.name);
			pthread_mutex_unlock(&disc.name_lock);
		}
	}
	return (enum disc_state)os_atomic_load_long(&disc.state);
}
