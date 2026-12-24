/*
 * The "CTD Relay Feed" source's rules, without libobs or FFmpeg, so they can be tested on their own
 * (test/relay-feed): which feed a source plays, the URL it asks CTD Relay for, what CTD Relay's answer means for the
 * person looking at the source, and how long to wait before asking again.
 *
 * A source plays one feed of one CTD Relay profile, as Low-Latency HLS (docs/API.md §10 and §18 in ctd-relay):
 * the profile's own Landscape or Vertical feed (what an OBS sends to that profile), or one of its extra feeds
 * ("guest feeds": a remote camera or a guest's laptop sending to Relay). Its settings name the feed as
 * "landscape", "vertical" or "guest/<slot>". The token never appears in a setting or a URL: it goes in the
 * Authorization header only.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum rf_feed_kind {
	RF_FEED_NONE,
	RF_FEED_LANDSCAPE,
	RF_FEED_VERTICAL,
	RF_FEED_GUEST, /* an extra feed: slot set */
};

struct rf_feed {
	enum rf_feed_kind kind;
	char slot[16]; /* RF_FEED_GUEST: the slot id, [a-z0-9]{1,15} (Relay's are 10 characters) */
};

/* "landscape", "vertical" or "guest/<slot>"; false (kind RF_FEED_NONE) for anything else */
bool rf_parse_feed(const char *setting, struct rf_feed *out);
/* the setting for a feed, the reverse of rf_parse_feed; empty for RF_FEED_NONE */
void rf_feed_setting(const struct rf_feed *feed, char *out, size_t size);
/* a profile id that may go into a URL path: [A-Za-z0-9_-], 1 to 64 characters */
bool rf_safe_profile_id(const char *id);

/* "<api_base>/profiles/<id>/feeds/<landscape|vertical>/live.m3u8" or ".../guest-feeds/<slot>/live.m3u8".
 * api_base is CTD Relay's ".../api/v1", without a trailing slash. False if anything is missing or unsafe. */
bool rf_live_url(const char *api_base, const char *profile_id, const struct rf_feed *feed, char *out, size_t size);

/*
 * RTSP read path (optional, docs/relay-feed.md "RTSP when Relay offers it"): Relay Pro's media lane gives a feed an
 * `rtspReadUrl` on its internal link ("rtsp://ctdobs:<password>@127.0.0.1:8554/<path>": read only, one password per
 * path, bound to loopback). The source plays it through the engine over RTSP/TCP, about a second sooner than HLS.
 * HLS stays the fallback.
 */

/* Which transport this attempt uses: RTSP for the first RF_RTSP_TRIES attempts in a row; after that HLS and RTSP take
 * turns (an HLS attempt is the one that can say why a feed doesn't play: offline, no permission, ...). A session that
 * played resets failures to 0, so the next one tries RTSP first again. */
#define RF_RTSP_TRIES 3
bool rf_use_rtsp(bool has_rtsp, unsigned failures);

/* An rtspReadUrl the source may play: "rtsp://" (nothing else), optional user info, host exactly 127.0.0.1 or [::1],
 * optional port, a path; no whitespace, control characters or fragment; under 1024 bytes. shown (may be NULL) gets
 * what may be logged: the URL without its user info (the password). */
bool rf_rtsp_check(const char *rtsp_read_url, char *shown, size_t shown_size);

/*
 * Scale to the canvas (servers without a GPU, docs/relay-feed.md "Scale to the canvas"). With software rendering
 * (Mesa llvmpipe) every picture OBS gets is uploaded, converted and scaled by the CPU, which costs far more for a
 * 1920x1080 camera on a 1280x720 canvas than scaling it down once, on the source's own thread, before OBS sees it.
 */
enum rf_scale_mode {
	RF_SCALE_AUTO = 0, /* on when OBS renders in software (no GPU), off with a GPU */
	RF_SCALE_ON = 1,
	RF_SCALE_OFF = 2,
};
/* Whether the source scales its pictures: the setting (any other value is Auto), and whether OBS renders in software */
bool rf_scale_wanted(int mode, bool software_rendering);

/*
 * The size a src_w x src_h picture is scaled down to: the smallest that loses nothing on either canvas, never larger
 * than the picture. On the landscape canvas (canvas_w x canvas_h, OBS's base size) a source is fitted inside the
 * canvas (letterboxed); on the vertical canvas (vertical_w x vertical_h, 0 x 0 when it is off) it covers the canvas and
 * is cropped to it (9:16 from a 16:9 picture), so there it needs the vertical canvas's full height. The scale is the
 * larger of the two, rounded to even sizes (4:2:0 chroma). False (out unchanged) when the picture is already that
 * small, or a size is missing.
 */
bool rf_fit_size(int src_w, int src_h, int canvas_w, int canvas_h, int vertical_w, int vertical_h, int *out_w,
		 int *out_h);

/* What the source shows. The order matters to nobody; the names are logged. */
enum rf_state {
	RF_STATE_IDLE,              /* no profile or feed chosen */
	RF_STATE_NOT_CONNECTED,     /* CTD OBS isn't connected to CTD Relay (or is pairing) */
	RF_STATE_CONNECTING,        /* asking, or the player is starting */
	RF_STATE_LIVE,              /* pictures and sound arriving */
	RF_STATE_RECONNECTING,      /* it was live, the stream ended; asking again */
	RF_STATE_NEED_VIDEO,        /* 403 missing_scope: the connection may not watch feeds (feeds:watch) */
	RF_STATE_OFFLINE,           /* 404 feed_offline: nothing is being sent on this feed right now */
	RF_STATE_CODEC,             /* 409 feed_codec: HEVC or AV1, which Relay can't pass on as HLS */
	RF_STATE_FULL,              /* 429 viewer_cap: the feed has as many players as Relay allows */
	RF_STATE_WATCH_OFF,         /* 503 live_off: watching feeds is turned off on this Relay */
	RF_STATE_UNKNOWN_FEED,      /* 404 unknown_guest_feed / unknown_profile: removed, or a typo */
	RF_STATE_PROFILE_FORBIDDEN, /* 403 profile_forbidden: the connection is limited to another profile */
	RF_STATE_TOKEN_REFUSED,     /* 401: Relay doesn't know this OBS's token any more */
	RF_STATE_UNSUPPORTED,       /* 404 not_found: a Relay older than the route (before 0.2.80 / 0.2.90) */
	RF_STATE_UNREACHABLE,       /* no answer, 5xx, TLS refused, rate limited */
	RF_STATE_PICTURE,           /* it plays, but OBS can't show its pixel format */
	RF_STATE_COUNT,
};

/* What an answer to "GET live.m3u8" means. http_code 0: nothing answered. code: the problem document's code, or
 * NULL/empty. 2xx is RF_STATE_CONNECTING (go ahead and play). */
enum rf_state rf_classify(long http_code, const char *code);

/* It was HLS's turn (rf_use_rtsp) and `probed` is what Relay's answer to the probe means: this same attempt goes over
 * RTSP after all when the feed is there. Always when only HLS can't carry it (HEVC, AV1); otherwise until RTSP has
 * failed RF_RTSP_TRIES times in a row while Relay said the feed was online (rtsp_fails), and then HLS plays it. */
bool rf_rtsp_instead(bool has_rtsp, enum rf_state probed, unsigned rtsp_fails);

/* How long to wait before asking again, in ms: bounded (never under 500 ms, never over 60 s), growing with the
 * failures in a row where retrying sooner can't help, and at least Retry-After when Relay sent one. */
int rf_wait_ms(enum rf_state state, unsigned failures, int retry_after_s);

/*
 * What a source remembers between its attempts, so that a feed with an rtspReadUrl plays over RTSP whenever it starts,
 * and HLS only plays it when RTSP doesn't work. All zero is a new player; one thread only.
 *   n = rf_lane_next(&lane, failures, started);       every attempt starts with this
 *   if (rf_lane_rtsp(&lane, has_rtsp, n)) ...         RTSP's turn
 *   else if (n > 0) rf_lane_answer(&lane, ...)        HLS's turn: what Relay's answer to the probe means
 */
struct rf_lane {
	unsigned base;        /* the player's failures when the camera started: the count begins again there */
	bool asked;           /* Relay has answered a probe since */
	enum rf_state probed; /* and what its last answer meant */
	unsigned tries;       /* attempts that failed since Relay says the feed is online */
	unsigned rtsp_fails;  /* those of them over RTSP */
	bool over_rtsp;       /* this attempt goes over RTSP */
};
/* failures: the player's failed attempts in a row. started: Relay just said the feed came online, or the source reads
 * another feed now. Returns the failures that count (0: a first try). */
unsigned rf_lane_next(struct rf_lane *lane, unsigned failures, bool started);
bool rf_lane_rtsp(struct rf_lane *lane, bool has_rtsp, unsigned n);
/* True: this attempt goes over RTSP after all */
bool rf_lane_answer(struct rf_lane *lane, bool has_rtsp, enum rf_state probed);
/* Relay's last answer was a reason not to play (offline, no permission): an RTSP try keeps that card */
bool rf_lane_away(const struct rf_lane *lane);
/* The wait after this attempt if it fails, in ms */
int rf_lane_wait_ms(const struct rf_lane *lane, unsigned n);

/* The state can only change by someone doing something (approve a permission, change the feed, update Relay):
 * the source asks rarely and says what to do. */
bool rf_needs_person(enum rf_state state);

/* The card's title: capitals, digits and the loss card font's punctuation only ('*' is a middle dot). */
const char *rf_card_title(enum rf_state state);
/* The locale key of the one-line explanation (data/locale/en-US.ini, "RelayFeed.State.*") */
const char *rf_state_text_key(enum rf_state state);
/* Whether a card that is up may be drawn (again) in this state. Not once the feed is live: its first picture takes the
 * card's place, and a card sent just before it could land among the camera's first pictures. A feed that has been
 * live for RF_NO_PICTURE_MS without one only has sound: then the card says LIVE. */
#define RF_NO_PICTURE_MS 10000
bool rf_card_wanted(enum rf_state state, uint64_t live_ms);
/* For the log: "live", "need-video", ... */
const char *rf_state_name(enum rf_state state);

/*
 * The word for this source in the "ctd" vendor's GetFeeds list (docs/api.md), in the CTD Live source's own vocabulary so
 * one list reads the same for both: DISCONNECTED (no scene shows it, so on purpose nothing plays), STOPPED (no feed
 * chosen), CONNECTING, LIVE, RECONNECTING, or NO SIGNAL for every reason Relay gives for not playing (rf_state_name
 * says which).
 */
const char *rf_list_state(enum rf_state state, bool showing);

/*
 * The feedback loop: a profile's own Landscape (or Vertical) feed is what this OBS sends to that profile, so playing
 * it inside the canvas that feeds it puts the program inside itself, a second or two late, over and over.
 * sends_profile_id is the profile this OBS sends to (empty: none chosen). canvas is "landscape" or "vertical": the
 * canvas the scene belongs to. Extra feeds never loop.
 */
bool rf_is_feedback(const char *feed_profile_id, const struct rf_feed *feed, const char *sends_profile_id,
		    const char *canvas);

#ifdef __cplusplus
}
#endif
