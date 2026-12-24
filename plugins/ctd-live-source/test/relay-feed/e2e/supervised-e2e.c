/*
 * supervised-e2e.sh's driver: the real CTD Relay client (src/multistream.c) in supervised mode, against
 * relay_stub.py, with the environment Relay Pro sets (CTD_OBS_SUPERVISED, CTD_OBS_RELAY_URL,
 * CTD_OBS_RELAY_TOKEN_FILE, CTD_OBS_RELAY_PROFILE: set by the script). Prints one "key=value" line per check, never
 * the token or an SRT address's secrets:
 *   managed, link (connected after a 401 and a re-read of the token file), profile (from the environment), locked,
 *   refused (pairing, a new address and disconnect change nothing), token_matches (the file's new token is in use),
 *   rtsp_read (the extra feed's rtspReadUrl: checked, shown without its password), own_rtsp_absent (the profile's
 *   own landscape and vertical are listed in /status without rtspReadUrl), reask (guest.feeds.changed on the SSE
 *   stream asks for the addresses again, and the list keeps its rtspReadUrl although the event carries none), plan
 *   (the first-run scenes), stream (Send stream's targets from the profile's ingest: loopback SRT, never RTMP, never
 *   the empty serverUrl/streamKey; a null srtUrl leaves that output unset with Relay's srtUrlReason), server (the
 *   API base in use: this start's port), overlays (what the link told the Overlay sources, in order: each list as
 *   "list:<overlays>:<the first one's port>:<addresses refused>", and "unavailable", "unsupported", "forbidden" or
 *   "not-connected" when Relay couldn't give it; never an address or its key).
 * Usage: supervised-e2e EXPECTED_PROFILE EXPECTED_TOKEN SECONDS [WAIT_FOR_IN_OVERLAYS]
 */

#include "multistream.h"
#include "http-client.h"
#include "supervised-core.h"
#include "obs/relay-feed-core.h"
#include "obs/overlay-source-core.h"

#include <util/bmem.h>
#include <util/dstr.h>
#include <util/platform.h>

#include <curl/curl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *link_name(enum ms_link link)
{
	return link == MS_CONNECTED ? "connected"
	       : link == MS_ERROR   ? "error"
	       : link == MS_PAIRING ? "pairing"
				    : "disconnected";
}

/* What src/obs/overlay-source.c gets from the link's thread (overlay-source.h): recorded here, one entry per change. */
void overlay_source_set_list(struct ov_list *list);
void overlay_source_set_link(enum ov_link link);

static pthread_mutex_t overlays_mutex = PTHREAD_MUTEX_INITIALIZER;
static struct dstr overlays_seen;
static char overlays_last[96];

static void overlays_note(const char *what)
{
	pthread_mutex_lock(&overlays_mutex);
	if (strcmp(overlays_last, what) != 0) {
		snprintf(overlays_last, sizeof(overlays_last), "%s", what);
		dstr_catf(&overlays_seen, "%s%s", overlays_seen.len ? "," : "", what);
	}
	pthread_mutex_unlock(&overlays_mutex);
}

void overlay_source_set_list(struct ov_list *list)
{
	size_t refused = 0;
	int port = 0;
	for (size_t i = 0; i < list->count; i++) {
		for (size_t c = 0; c < list->items[i].canvas_count; c++)
			refused += list->items[i].canvases[c].refused ? 1 : 0;
	}
	if (list->count && list->items[0].canvas_count && list->items[0].canvases[0].url)
		sscanf(list->items[0].canvases[0].url, "http://127.0.0.1:%d/", &port);
	char what[96];
	snprintf(what, sizeof(what), "list:%zu:%d:%zu", list->count, port, refused);
	ov_list_free(list);
	overlays_note(what);
}

void overlay_source_set_link(enum ov_link link)
{
	overlays_note(link == OV_LINK_UNAVAILABLE     ? "unavailable"
		      : link == OV_LINK_UNSUPPORTED   ? "unsupported"
		      : link == OV_LINK_FORBIDDEN     ? "forbidden"
		      : link == OV_LINK_NOT_CONNECTED ? "not-connected"
						      : "other");
}

static bool overlays_saw(const char *what)
{
	pthread_mutex_lock(&overlays_mutex);
	const bool saw = overlays_seen.array && strstr(overlays_seen.array, what);
	pthread_mutex_unlock(&overlays_mutex);
	return saw;
}

static bool ready(const struct ms_snapshot *s, const char *profile)
{
	return s->link == MS_CONNECTED && strcmp(s->profile_id, profile) == 0 && s->guest_feeds &&
	       obs_data_has_user_value(s->guest_feeds, profile);
}

int main(int argc, char **argv)
{
	if (argc < 4) {
		fprintf(stderr, "usage: supervised-e2e EXPECTED_PROFILE EXPECTED_TOKEN SECONDS\n");
		return 2;
	}
	const char *want_profile = argv[1], *want_token = argv[2];
	const int seconds = atoi(argv[3]);
	curl_global_init(CURL_GLOBAL_DEFAULT);
	ms_init();
	printf("managed=%s\n", ms_managed() ? "yes" : "no");

	struct ms_snapshot s = {0};
	enum ms_link last = (enum ms_link) - 1;
	bool saw_error = false;
	for (int i = 0; i < seconds * 10; i++) {
		ms_snapshot_free(&s);
		ms_snapshot_get(&s);
		if (s.link != last) {
			fprintf(stderr, "link: %s (%s)\n", link_name(s.link), s.message);
			last = s.link;
		}
		saw_error |= s.link == MS_ERROR;
		if (ready(&s, want_profile))
			break;
		os_sleep_ms(100);
	}
	printf("link=%s after_refusal=%s\n", link_name(s.link), saw_error ? "yes" : "no");
	printf("profile=%s locked=%s snapshot_managed=%s\n", s.profile_id, s.profile_locked ? "yes" : "no",
	       s.managed ? "yes" : "no");
	printf("server=%s\n", s.server ? s.server : "");

	/* the SSE stream's guest.feeds.changed (no address in it): the addresses are asked for again, and the list is
	 * fetched again rather than taken from the event, so the extra feed keeps its rtspReadUrl */
	for (int i = 0; i < 50 && !s.events_live; i++) {
		os_sleep_ms(100);
		ms_snapshot_free(&s);
		ms_snapshot_get(&s);
	}
	const uint64_t seq_at_open = s.addresses_seq; /* the stream's opening already asked once */
	bool reasked = false;
	for (int i = 0; i < 60 && !reasked; i++) {
		os_sleep_ms(100);
		ms_snapshot_free(&s);
		ms_snapshot_get(&s);
		reasked = s.events_live && seq_at_open > 0 && s.addresses_seq > seq_at_open;
	}
	os_sleep_ms(1500); /* the list's GET, after the event */
	char *after_event = ms_feed_rtsp_read_url(want_profile, "guest/q7m2x9k4tb");
	printf("reask=%s rtsp_after_event=%s\n", reasked ? "yes" : "no", after_event ? "yes" : "no");
	bfree(after_event);

	/* then guest.feed.status: the second extra feed came online, and only that one (the first one already was) */
	long came = 0;
	for (int i = 0; i < 30 && !came; i++) {
		came = ms_feed_online_at(want_profile, "guest/c4n8w1p6zd");
		if (!came)
			os_sleep_ms(100);
	}
	printf("camera_started=%s only_that_one=%s\n", came > 0 && came == ms_feeds_online() ? "yes" : "no",
	       ms_feed_online_at(want_profile, "guest/q7m2x9k4tb") == 0 &&
			       ms_feed_online_at("show-a", "guest/c4n8w1p6zd") == 0
		       ? "yes"
		       : "no");

	/* nothing a person or a page asks changes the managed connection */
	char *server_before = bstrdup(s.server);
	ms_set_server("192.0.2.1:30080");
	ms_start_pairing();
	ms_disconnect();
	ms_set_profile("show-a");
	os_sleep_ms(300);
	ms_snapshot_free(&s);
	ms_snapshot_get(&s);
	const bool unchanged = strcmp(s.server, server_before) == 0 && s.link == MS_CONNECTED &&
			       strcmp(s.profile_id, want_profile) == 0 && !*s.pairing_code;
	printf("refused=%s\n", unchanged ? "yes" : "no");
	bfree(server_before);

	char *base = NULL, *token = NULL, *profile = NULL;
	const bool access = ms_api_access(&base, &token, &profile);
	printf("token_matches=%s\n", access && token && strcmp(token, want_token) == 0 ? "yes" : "no");

	/* the extra feed Relay offers over RTSP, as the CTD Relay Feed source would play it */
	char *rtsp = ms_feed_rtsp_read_url(want_profile, "guest/q7m2x9k4tb");
	char shown[512] = "";
	const bool usable = rtsp && rf_rtsp_check(rtsp, shown, sizeof(shown));
	printf("rtsp_read=%s shown=%s\n", usable ? "yes" : "no", shown);
	char *no_rtsp = ms_feed_rtsp_read_url(want_profile, "guest/c4n8w1p6zd");
	printf("rtsp_read_absent=%s\n", no_rtsp ? "no" : "yes");
	/* the profile's own inputs are in /status, online, without rtspReadUrl: never read, never in a scene */
	char *own_l = ms_feed_rtsp_read_url(want_profile, "landscape");
	char *own_v = ms_feed_rtsp_read_url(want_profile, "vertical");
	obs_data_array_t *status_feeds = s.status ? obs_data_get_array(s.status, "feeds") : NULL;
	printf("own_rtsp_absent=%s own_listed=%zu\n", !own_l && !own_v ? "yes" : "no",
	       status_feeds ? obs_data_array_count(status_feeds) : (size_t)0);
	obs_data_array_release(status_feeds);
	bfree(own_l);
	bfree(own_v);
	bfree(rtsp);
	bfree(no_rtsp);

	/* the first-run plan from the profile's extra feeds */
	obs_data_t *list = s.guest_feeds ? obs_data_get_obj(s.guest_feeds, want_profile) : NULL;
	obs_data_array_t *items = list ? obs_data_get_array(list, "guestFeeds") : NULL;
	struct sv_feed_in feeds[8];
	obs_data_t *held[8];
	size_t n = 0;
	for (size_t i = 0; items && i < obs_data_array_count(items) && n < 8; i++, n++) {
		held[n] = obs_data_array_item(items, i);
		feeds[n].slot = obs_data_get_string(held[n], "slot");
		feeds[n].name = obs_data_get_string(held[n], "name");
	}
	struct sv_plan plan;
	sv_plan_collection(feeds, n, &plan);
	struct dstr line = {0};
	for (size_t i = 0; i < plan.count; i++)
		dstr_catf(&line, "%s%s=%s", i ? "," : "", plan.cameras[i].scene, plan.cameras[i].feed);
	printf("plan=%s wide=%s\n", line.array ? line.array : "", plan.wide ? "yes" : "no");
	dstr_free(&line);
	for (size_t i = 0; i < n; i++)
		obs_data_release(held[i]);
	obs_data_array_release(items);
	obs_data_release(list);

	/* Send stream's targets from the profile's ingest (supervised.c makes the same call) */
	if (access && profile) {
		struct dstr ingest_url = {0};
		dstr_printf(&ingest_url, "%s/profiles/%s/ingest", base, profile);
		struct http_call c = {.method = "GET", .url = ingest_url.array, .bearer = token};
		obs_data_t *ingest = NULL;
		const enum http_status status = http_call_json(&c, &ingest);
		dstr_free(&ingest_url);
		obs_data_array_t *fa = ingest ? obs_data_get_array(ingest, "feeds") : NULL;
		struct sv_ingest_feed in[4];
		obs_data_t *fh[4];
		size_t m = 0;
		for (size_t i = 0; fa && i < obs_data_array_count(fa) && m < 4; i++, m++) {
			fh[m] = obs_data_array_item(fa, i);
			in[m].feed = obs_data_get_string(fh[m], "feed");
			in[m].srt_url = obs_data_get_string(fh[m], "srtUrl");
			in[m].srt_url_reason = obs_data_get_string(fh[m], "srtUrlReason");
		}
		struct sv_stream_targets t;
		sv_stream_targets(in, m, &t);
		char main_shown[128], vertical_shown[128];
		sv_srt_shown(t.landscape.url, main_shown, sizeof(main_shown));
		sv_srt_shown(t.vertical.url, vertical_shown, sizeof(vertical_shown));
		printf("stream=%s landscape=%s vertical=%s\n", status == HTTP_OK ? "ok" : http_status_text(status),
		       t.landscape.url ? main_shown : "unset", t.vertical.url ? vertical_shown : "unset");
		printf("reasons=landscape:%s|vertical:%s\n", t.landscape.reason ? t.landscape.reason : "-",
		       t.vertical.reason ? t.vertical.reason : "-");
		for (size_t i = 0; i < m; i++)
			obs_data_release(fh[i]);
		obs_data_array_release(fa);
		obs_data_release(ingest);
	}
	if (token)
		memset(token, 0, strlen(token));
	bfree(token);
	bfree(base);
	bfree(profile);
	ms_snapshot_free(&s);
	/* the Overlay sources' list: wait for what the script expects to have been said (at most 20 s) */
	for (int i = 0; argc > 4 && i < 200 && !overlays_saw(argv[4]); i++)
		os_sleep_ms(100);
	ms_shutdown();
	printf("overlays=%s\n", overlays_seen.array ? overlays_seen.array : "");
	dstr_free(&overlays_seen);
	curl_global_cleanup();
	return 0;
}
