/*
 * Tests for the CTD Relay Feed source's rules (src/obs/relay-feed-core.c). C only: see CMakeLists.txt.
 */

#include "relay-feed-core.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                          \
	do {                                                                 \
		if (!(cond)) {                                               \
			fprintf(stderr, "%s:%d: FAILED: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                          \
		}                                                            \
	} while (0)

static void test_parse(void)
{
	struct rf_feed f;
	CHECK(rf_parse_feed("landscape", &f) && f.kind == RF_FEED_LANDSCAPE);
	CHECK(rf_parse_feed("vertical", &f) && f.kind == RF_FEED_VERTICAL);
	CHECK(rf_parse_feed("guest/q7m2x9k4tb", &f) && f.kind == RF_FEED_GUEST && strcmp(f.slot, "q7m2x9k4tb") == 0);
	CHECK(!rf_parse_feed("guest/", &f) && f.kind == RF_FEED_NONE);
	CHECK(!rf_parse_feed("guest/Q7M2", &f));         /* Relay's slots are lowercase */
	CHECK(!rf_parse_feed("guest/../../status", &f)); /* nothing that walks a path */
	CHECK(!rf_parse_feed("guest/abc?key=1", &f));
	CHECK(!rf_parse_feed("guest/0123456789abcdef", &f)); /* too long */
	CHECK(!rf_parse_feed("Landscape", &f));
	CHECK(!rf_parse_feed("", &f));
	CHECK(!rf_parse_feed(NULL, &f));

	char setting[32];
	rf_parse_feed("guest/c4n8w1p6zd", &f);
	rf_feed_setting(&f, setting, sizeof(setting));
	CHECK(strcmp(setting, "guest/c4n8w1p6zd") == 0);
	rf_parse_feed("vertical", &f);
	rf_feed_setting(&f, setting, sizeof(setting));
	CHECK(strcmp(setting, "vertical") == 0);
	f.kind = RF_FEED_NONE;
	rf_feed_setting(&f, setting, sizeof(setting));
	CHECK(setting[0] == '\0');
}

static void test_url(void)
{
	struct rf_feed f;
	char url[256];
	rf_parse_feed("landscape", &f);
	CHECK(rf_live_url("https://relay.example.com/api/v1", "default", &f, url, sizeof(url)));
	CHECK(strcmp(url, "https://relay.example.com/api/v1/profiles/default/feeds/landscape/live.m3u8") == 0);
	rf_parse_feed("guest/q7m2x9k4tb", &f);
	CHECK(rf_live_url("http://nas.local:30080/api/v1", "6f1d-a_b", &f, url, sizeof(url)));
	CHECK(strcmp(url, "http://nas.local:30080/api/v1/profiles/6f1d-a_b/guest-feeds/q7m2x9k4tb/live.m3u8") == 0);
	/* never a token or anything else in the URL; refuse what can't be put in a path */
	CHECK(!rf_live_url("https://relay.example.com/api/v1", "a/b", &f, url, sizeof(url)) && !url[0]);
	CHECK(!rf_live_url("https://relay.example.com/api/v1", "a?access_token=x", &f, url, sizeof(url)));
	CHECK(!rf_live_url("https://relay.example.com/api/v1", "", &f, url, sizeof(url)));
	CHECK(!rf_live_url("https://relay.example.com/api/v1/", "default", &f, url, sizeof(url)));
	CHECK(!rf_live_url("ftp://relay.example.com/api/v1", "default", &f, url, sizeof(url)));
	CHECK(!rf_live_url(NULL, "default", &f, url, sizeof(url)));
	struct rf_feed bad = {RF_FEED_GUEST, "../x"};
	CHECK(!rf_live_url("https://relay.example.com/api/v1", "default", &bad, url, sizeof(url)));
	char small[20];
	CHECK(!rf_live_url("https://relay.example.com/api/v1", "default", &f, small, sizeof(small)) && !small[0]);
}

static void test_classify(void)
{
	CHECK(rf_classify(200, NULL) == RF_STATE_CONNECTING);
	CHECK(rf_classify(0, NULL) == RF_STATE_UNREACHABLE);
	CHECK(rf_classify(401, "unauthenticated") == RF_STATE_TOKEN_REFUSED);
	CHECK(rf_classify(403, "missing_scope") == RF_STATE_NEED_VIDEO);
	CHECK(rf_classify(403, "") == RF_STATE_NEED_VIDEO);
	CHECK(rf_classify(403, "profile_forbidden") == RF_STATE_PROFILE_FORBIDDEN);
	CHECK(rf_classify(404, "feed_offline") == RF_STATE_OFFLINE);
	CHECK(rf_classify(404, "unknown_guest_feed") == RF_STATE_UNKNOWN_FEED);
	CHECK(rf_classify(404, "unknown_profile") == RF_STATE_UNKNOWN_FEED);
	CHECK(rf_classify(404, "not_found") == RF_STATE_UNSUPPORTED);
	CHECK(rf_classify(409, "feed_codec") == RF_STATE_CODEC);
	CHECK(rf_classify(410, "live_ended") == RF_STATE_RECONNECTING);
	CHECK(rf_classify(429, "viewer_cap") == RF_STATE_FULL);
	CHECK(rf_classify(429, "rate_limited") == RF_STATE_UNREACHABLE);
	CHECK(rf_classify(503, "live_off") == RF_STATE_WATCH_OFF);
	CHECK(rf_classify(503, "unavailable") == RF_STATE_UNREACHABLE);
	CHECK(rf_classify(502, NULL) == RF_STATE_UNREACHABLE);
}

static void test_wait(void)
{
	/* bounded everywhere, whatever the failures or Retry-After */
	for (int s = 0; s < RF_STATE_COUNT; s++)
		for (unsigned f = 0; f < 200; f++)
			for (int ra = 0; ra < 400; ra += 37) {
				const int ms = rf_wait_ms((enum rf_state)s, f, ra);
				CHECK(ms >= 500 && ms <= 60000);
			}
	/* grows with failures where it can't help to hurry, and stops growing */
	CHECK(rf_wait_ms(RF_STATE_UNREACHABLE, 1, 0) < rf_wait_ms(RF_STATE_UNREACHABLE, 4, 0));
	CHECK(rf_wait_ms(RF_STATE_UNREACHABLE, 50, 0) == 30000);
	CHECK(rf_wait_ms(RF_STATE_OFFLINE, 100, 0) == 10000);
	CHECK(rf_wait_ms(RF_STATE_RECONNECTING, 1, 0) == 500);
	/* Retry-After wins when it is longer, capped at a minute */
	CHECK(rf_wait_ms(RF_STATE_FULL, 1, 12) == 12000);
	CHECK(rf_wait_ms(RF_STATE_FULL, 1, 3600) == 60000);
	CHECK(rf_wait_ms(RF_STATE_NEED_VIDEO, 1, 0) == 30000);
	CHECK(rf_needs_person(RF_STATE_NEED_VIDEO) && !rf_needs_person(RF_STATE_OFFLINE));
}

static void test_titles(void)
{
	/* every state has a title the card's font can draw, a locale key and a log name */
	const char *font = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,*-_:/!?()#+&\\=";
	for (int s = 0; s < RF_STATE_COUNT; s++) {
		const char *title = rf_card_title((enum rf_state)s);
		CHECK(title && *title);
		for (const char *c = title; *c; c++)
			CHECK(strchr(font, *c) != NULL);
		CHECK(strncmp(rf_state_text_key((enum rf_state)s), "RelayFeed.State.", 16) == 0);
		CHECK(*rf_state_name((enum rf_state)s) && strcmp(rf_state_name((enum rf_state)s), "?") != 0);
	}
}

static void test_card_wanted(void)
{
	/* live, its first picture still on the way (the sound came first): no "LIVE" card among the camera's pictures */
	CHECK(!rf_card_wanted(RF_STATE_LIVE, 0) && !rf_card_wanted(RF_STATE_LIVE, 2000));
	/* sound only: the card says so in the end */
	CHECK(rf_card_wanted(RF_STATE_LIVE, RF_NO_PICTURE_MS));
	/* every other state has its card at once */
	for (int s = 0; s < RF_STATE_COUNT; s++)
		CHECK(rf_card_wanted((enum rf_state)s, 0) == (s != RF_STATE_LIVE));
}

static void test_list_state(void)
{
	/* GetFeeds: the CTD Live source's words, so one list reads the same for both kinds */
	CHECK(strcmp(rf_list_state(RF_STATE_LIVE, true), "LIVE") == 0);
	CHECK(strcmp(rf_list_state(RF_STATE_CONNECTING, true), "CONNECTING") == 0);
	CHECK(strcmp(rf_list_state(RF_STATE_RECONNECTING, true), "RECONNECTING") == 0);
	CHECK(strcmp(rf_list_state(RF_STATE_IDLE, true), "STOPPED") == 0);
	/* hidden wins: nothing plays while no scene shows it, whatever it showed last */
	for (int s = 0; s < RF_STATE_COUNT; s++)
		CHECK(strcmp(rf_list_state((enum rf_state)s, false), "DISCONNECTED") == 0);
	/* every reason for not playing is NO SIGNAL, never LIVE */
	const enum rf_state down[] = {
		RF_STATE_NOT_CONNECTED, RF_STATE_NEED_VIDEO,  RF_STATE_OFFLINE,      RF_STATE_CODEC,
		RF_STATE_FULL,          RF_STATE_WATCH_OFF,   RF_STATE_UNKNOWN_FEED, RF_STATE_PROFILE_FORBIDDEN,
		RF_STATE_TOKEN_REFUSED, RF_STATE_UNSUPPORTED, RF_STATE_UNREACHABLE};
	for (size_t i = 0; i < sizeof(down) / sizeof(down[0]); i++)
		CHECK(strcmp(rf_list_state(down[i], true), "NO SIGNAL") == 0);
	/* a value outside the table is not a crash and not LIVE */
	CHECK(strcmp(rf_list_state((enum rf_state)99, true), "NO SIGNAL") == 0);
}

static void test_feedback(void)
{
	struct rf_feed land, vert, guest;
	rf_parse_feed("landscape", &land);
	rf_parse_feed("vertical", &vert);
	rf_parse_feed("guest/q7m2x9k4tb", &guest);
	CHECK(rf_is_feedback("default", &land, "default", "landscape"));
	CHECK(rf_is_feedback("default", &vert, "default", "vertical"));
	CHECK(!rf_is_feedback("default", &land, "default", "vertical"));   /* another canvas */
	CHECK(!rf_is_feedback("default", &land, "club", "landscape"));     /* another profile's feed */
	CHECK(!rf_is_feedback("default", &guest, "default", "landscape")); /* extra feeds never loop */
	CHECK(!rf_is_feedback("default", &land, "", "landscape"));         /* this OBS sends nowhere */
}

struct played {
	bool rtsp;
	int at_ms;           /* since the camera started */
	int flips;           /* RTSP tries that would have replaced the "offline" card before that */
	int longest_wait_ms; /* while it was online */
};

/* The source's attempts against a virtual clock (engine_open_url and the player's wait): the camera starts at start_ms.
 * Until then RTSP fails at once and Relay says offline; from then on RTSP plays unless rtsp_broken, and HLS plays.
 * event: Relay says that it came online, which ends the wait. */
static struct played play(int start_ms, bool has_rtsp, bool rtsp_broken, bool event)
{
	struct rf_lane lane = {0};
	struct played r = {false, -1, 0, 0};
	unsigned failures = 0, offline = 0;
	bool started = false, told = false;
	for (int t = 0, tries = 0; tries < 1000; tries++) {
		const bool there = t >= start_ms;
		const unsigned n = rf_lane_next(&lane, failures, started);
		if (started)
			offline = 0;
		started = false;
		bool rtsp = rf_lane_rtsp(&lane, has_rtsp, n), go = true;
		int wait = 0;
		if (rtsp && !there && offline && !rf_lane_away(&lane))
			r.flips++;
		if (!rtsp && n > 0) {
			const enum rf_state probed = there ? RF_STATE_CONNECTING : RF_STATE_OFFLINE;
			rtsp = rf_lane_answer(&lane, has_rtsp, probed);
			go = there;
			if (!go)
				wait = rf_wait_ms(probed, ++offline, 0);
		}
		if (go) {
			if (there && (!rtsp || !rtsp_broken)) {
				r.rtsp = rtsp;
				r.at_ms = t - start_ms;
				return r;
			}
			wait = rf_lane_wait_ms(&lane, n);
		}
		if (there && wait > r.longest_wait_ms)
			r.longest_wait_ms = wait;
		failures++;
		t += wait;
		if (event && !told && t >= start_ms) {
			t = there ? t : start_ms;
			started = told = true;
		}
	}
	return r;
}

/* A camera that starts long after OBS, whenever that is within the source's waits */
static void test_late_camera(void)
{
	for (int start = 0; start < 180000; start += 50) {
		/* told by Relay: over RTSP at once */
		struct played r = play(start, true, false, true);
		CHECK(r.rtsp && r.at_ms == 0 && r.flips == 0);
		/* not told: still over RTSP, at the next look (10 s at most) */
		r = play(start, true, false, false);
		CHECK(r.rtsp && r.at_ms >= 0 && r.at_ms <= 10000 && r.flips == 0);
		/* RTSP doesn't work: HLS plays it, without long waits in between */
		r = play(start, true, true, true);
		CHECK(!r.rtsp && r.at_ms > 0 && r.at_ms <= 20000 && r.longest_wait_ms <= 4000);
		r = play(start, true, true, false);
		CHECK(!r.rtsp && r.at_ms >= 0 && r.at_ms <= 30000);
		/* no rtspReadUrl: HLS */
		r = play(start, false, false, true);
		CHECK(!r.rtsp && r.at_ms == 0);
	}

	/* a session that played starts again with RTSP and an empty count */
	struct rf_lane lane = {0};
	rf_lane_next(&lane, 0, false);
	rf_lane_answer(&lane, true, RF_STATE_OFFLINE);
	CHECK(rf_lane_away(&lane));
	CHECK(rf_lane_next(&lane, 7, false) == 7);
	CHECK(rf_lane_next(&lane, 0, false) == 0 && !rf_lane_away(&lane) && rf_lane_rtsp(&lane, true, 0));
	/* online, then away: what failed before doesn't count when it comes back */
	for (unsigned f = 1; f < 10; f++) {
		rf_lane_next(&lane, f, false);
		rf_lane_answer(&lane, true, RF_STATE_CONNECTING);
	}
	CHECK(!rf_lane_answer(&lane, true, RF_STATE_CONNECTING));
	CHECK(!rf_lane_answer(&lane, true, RF_STATE_OFFLINE));
	CHECK(rf_lane_answer(&lane, true, RF_STATE_CONNECTING));
}

static void test_rtsp(void)
{
	/* no rtspReadUrl: always HLS */
	CHECK(!rf_use_rtsp(false, 0) && !rf_use_rtsp(false, 7));
	/* RTSP first, three times; then HLS and RTSP take turns (HLS can say why a feed won't play) */
	CHECK(rf_use_rtsp(true, 0) && rf_use_rtsp(true, 1) && rf_use_rtsp(true, 2));
	CHECK(!rf_use_rtsp(true, 3) && rf_use_rtsp(true, 4) && !rf_use_rtsp(true, 5) && rf_use_rtsp(true, 6));

	/* on HLS's turn: a camera that is there plays over RTSP at once; every other answer keeps its card and its wait,
	 * and without an rtspReadUrl it's always HLS (or the codec card) */
	CHECK(rf_rtsp_instead(true, rf_classify(409, "feed_codec"), 0));
	CHECK(rf_rtsp_instead(true, rf_classify(200, NULL), 0));
	for (int s = 0; s < RF_STATE_COUNT; s++) {
		const bool there = s == RF_STATE_CODEC || s == RF_STATE_CONNECTING || s == RF_STATE_RECONNECTING;
		CHECK(rf_rtsp_instead(true, (enum rf_state)s, 0) == there);
		CHECK(!rf_rtsp_instead(false, (enum rf_state)s, 0));
		/* RTSP failed three times while Relay said it's online: HLS, which can't carry HEVC */
		CHECK(rf_rtsp_instead(true, (enum rf_state)s, RF_RTSP_TRIES) == (s == RF_STATE_CODEC));
	}

	char shown[256];
	CHECK(rf_rtsp_check("rtsp://ctdobs:s3cretPass@127.0.0.1:8554/live/show/guest/q7m2x9k4tb", shown,
			    sizeof(shown)));
	/* what may be logged: no user info */
	CHECK(strcmp(shown, "rtsp://127.0.0.1:8554/live/show/guest/q7m2x9k4tb") == 0);
	CHECK(rf_rtsp_check("rtsp://ctdobs:pw@[::1]:8554/x", shown, sizeof(shown)) &&
	      strcmp(shown, "rtsp://[::1]:8554/x") == 0);
	CHECK(rf_rtsp_check("rtsp://127.0.0.1/x", NULL, 0));
	/* only rtsp://, only 127.0.0.1 or ::1 */
	CHECK(!rf_rtsp_check("rtsps://ctdobs:pw@127.0.0.1:8554/x", shown, sizeof(shown)) && !shown[0]);
	CHECK(!rf_rtsp_check("rtmp://127.0.0.1/x", NULL, 0));
	CHECK(!rf_rtsp_check("srt://127.0.0.1:8890?streamid=read:x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://ctdobs:pw@127.0.0.2:8554/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://ctdobs:pw@localhost:8554/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://ctdobs:pw@127.0.0.1.example.com:8554/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://ctdobs:pw@192.0.2.10:8554/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://a@b@127.0.0.1:8554/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://127.0.0.1:85x4/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://127.0.0.1:/x", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://127.0.0.1:8554", NULL, 0)); /* no path */
	CHECK(!rf_rtsp_check("rtsp://127.0.0.1:8554/x y", NULL, 0));
	CHECK(!rf_rtsp_check("rtsp://127.0.0.1:8554/x#f", NULL, 0));
	CHECK(!rf_rtsp_check("", NULL, 0) && !rf_rtsp_check(NULL, NULL, 0));
}

static void test_fit(void)
{
	CHECK(rf_scale_wanted(RF_SCALE_AUTO, true) && !rf_scale_wanted(RF_SCALE_AUTO, false));
	CHECK(rf_scale_wanted(RF_SCALE_ON, false) && rf_scale_wanted(RF_SCALE_ON, true));
	CHECK(!rf_scale_wanted(RF_SCALE_OFF, true) && !rf_scale_wanted(RF_SCALE_OFF, false));
	CHECK(rf_scale_wanted(7, true) && !rf_scale_wanted(-1, false)); /* anything else is Auto */

	int w = 0, h = 0;
	/* the server's case: a 1080p camera on a 1280x720 canvas, the vertical canvas off */
	CHECK(rf_fit_size(1920, 1080, 1280, 720, 0, 0, &w, &h) && w == 1280 && h == 720);
	/* 4K, and 1440p, the same */
	CHECK(rf_fit_size(3840, 2160, 1280, 720, 0, 0, &w, &h) && w == 1280 && h == 720);
	CHECK(rf_fit_size(2560, 1440, 1280, 720, 0, 0, &w, &h) && w == 1280 && h == 720);
	/* never up, nor to the same size */
	w = h = 0;
	CHECK(!rf_fit_size(1280, 720, 1280, 720, 0, 0, &w, &h) && w == 0 && h == 0);
	CHECK(!rf_fit_size(960, 540, 1280, 720, 0, 0, &w, &h));
	CHECK(!rf_fit_size(1920, 1080, 1920, 1080, 0, 0, &w, &h));
	CHECK(!rf_fit_size(1920, 1080, 3840, 2160, 0, 0, &w, &h));
	/* fitted inside: a 4:3 camera keeps the canvas's height, a portrait phone too */
	CHECK(rf_fit_size(1440, 1080, 1280, 720, 0, 0, &w, &h) && w == 960 && h == 720);
	CHECK(rf_fit_size(1080, 1920, 1280, 720, 0, 0, &w, &h) && w == 406 && h == 720);
	/* an ultrawide camera keeps the canvas's width */
	CHECK(rf_fit_size(2560, 1080, 1280, 720, 0, 0, &w, &h) && w == 1280 && h == 540);
	/* a 1080p canvas: 4K comes down to it, 1080p stays */
	CHECK(rf_fit_size(3840, 2160, 1920, 1080, 0, 0, &w, &h) && w == 1920 && h == 1080);
	/* even sizes for 4:2:0 */
	CHECK(rf_fit_size(1920, 1080, 853, 480, 0, 0, &w, &h) && w == 854 && h == 480);
	CHECK(rf_fit_size(1920, 1080, 1000, 1000, 0, 0, &w, &h) && w == 1000 && h == 562);

	/* the vertical canvas on (720x1280): a 9:16 crop of the picture needs 1280 lines, so 1080p stays as it is */
	CHECK(!rf_fit_size(1920, 1080, 1280, 720, 720, 1280, &w, &h));
	/* 4K comes down only as far as the vertical crop needs */
	CHECK(rf_fit_size(3840, 2160, 1280, 720, 720, 1280, &w, &h) && w == 2276 && h == 1280);
	/* a smaller vertical canvas (405x720) needs no more than the landscape one */
	CHECK(rf_fit_size(1920, 1080, 1280, 720, 406, 720, &w, &h) && w == 1280 && h == 720);
	/* 1080p landscape with a 1080x1920 vertical canvas: 4K down to 1920 lines */
	CHECK(rf_fit_size(3840, 2160, 1920, 1080, 1080, 1920, &w, &h) && w == 3414 && h == 1920);
	/* a portrait camera on the vertical canvas: covers 720 wide */
	CHECK(rf_fit_size(1080, 1920, 1280, 720, 720, 1280, &w, &h) && w == 720 && h == 1280);

	/* nothing to go by */
	CHECK(!rf_fit_size(0, 1080, 1280, 720, 0, 0, &w, &h));
	CHECK(!rf_fit_size(1920, 1080, 0, 0, 0, 0, &w, &h));
	CHECK(!rf_fit_size(1920, 1080, 1280, 720, 0, 0, NULL, &h));
	/* tiny canvases still give a picture */
	CHECK(rf_fit_size(1920, 1080, 1, 1, 0, 0, &w, &h) && w == 2 && h == 2);
}

int main(void)
{
	test_parse();
	test_url();
	test_classify();
	test_wait();
	test_titles();
	test_card_wanted();
	test_list_state();
	test_feedback();
	test_rtsp();
	test_late_camera();
	test_fit();
	if (failures) {
		fprintf(stderr, "%d check(s) failed\n", failures);
		return 1;
	}
	printf("relay-feed: all checks passed\n");
	return 0;
}
