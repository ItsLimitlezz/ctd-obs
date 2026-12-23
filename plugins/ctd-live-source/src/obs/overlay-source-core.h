/*
 * The "Overlay" source's rules (id ctd_overlay_source, docs/supervised.md section 9), without libobs, so they can be
 * tested on their own (test/overlay-source): Relay's list of overlays, which addresses may be drawn, which canvas a
 * source draws, what each of Relay's answers means, when to ask again, what a source does next and what it says, and
 * the log mask for the key.
 *
 * In Relay Max the overlays are made in the same app, and their pages are served on this machine. Relay lists them on
 * its internal link (GET /video/overlays, the built-in token); a source's settings name one by id. An overlay's
 * address holds its key ("http://127.0.0.1:<port>/o/…?key=…"): it lives in memory only, never in a setting, a saved
 * scene, an obs-websocket answer or the log. Nothing here logs.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OV_ID_MAX       64    /* an overlay id: [A-Za-z0-9_-]{1,64} */
#define OV_NAME_MAX     120   /* bytes of an overlay's name that are kept */
#define OV_TEXT_MAX     240   /* bytes of an overlay's problem that are kept */
#define OV_URL_MAX      2048  /* a longer address is refused */
#define OV_MAX_OVERLAYS 500   /* Relay lists at most this many, without paging */
#define OV_MAX_CANVASES 16    /* per overlay; the rest are ignored */
#define OV_SIZE_MAX     16384 /* a canvas side */
#define OV_DEFAULT_W    1920  /* Relay gave no size (a template that names none) */
#define OV_DEFAULT_H    1080

/* ---- ids and addresses ---- */

/* An overlay id that may be kept in a setting: [A-Za-z0-9_-], 1 to 64 characters. */
bool ov_safe_id(const char *id);

/* An address the engine may draw: "http://" (nothing else), a loopback host (127.0.0.0/8, localhost, [::1]), an
 * optional port, no user info, a path under "/o/" with something after it; no whitespace, control characters or
 * backslash; under OV_URL_MAX bytes. Relay writes these itself from a constant host and the overlay server's port. */
bool ov_url_ok(const char *url);

/* ---- the list ---- */

struct ov_canvas {
	char id[OV_ID_MAX + 1]; /* stable across restarts; "" when Relay gave none */
	int width, height;      /* OV_DEFAULT_W x OV_DEFAULT_H when Relay gave null */
	bool sized;             /* Relay gave both: an overlay with a problem may come without a size */
	char *url;              /* the checked address, or NULL (none given, or refused) */
	bool refused;           /* an address was given and ov_url_ok said no */
};

struct ov_overlay {
	char id[OV_ID_MAX + 1];
	char name[OV_NAME_MAX + 1];
	char problem[OV_TEXT_MAX + 1]; /* Relay's words, or "" */
	size_t canvas_count;
	struct ov_canvas *canvases;
};

struct ov_list {
	size_t count;
	struct ov_overlay *items;
	bool full; /* Relay gave as many as it ever lists: one that is missing may be past the end, not deleted */
};

/*
 * Reads Relay's answer: { "overlays": [ { "id", "name", "problem": null | words, "canvases": [ { "id", "width",
 * "height", "url" } ] } ] }. False (out empty) when it isn't that. Every field is untrusted: an overlay without a
 * usable id is skipped, as is a second one with the same id; names and problems lose their control characters and
 * are cut at a UTF-8 boundary; an address that isn't ov_url_ok is dropped (the canvas stays, marked refused).
 */
bool ov_list_parse(const char *json, size_t len, struct ov_list *out);
/* Wipes the addresses (they hold keys) and frees everything. */
void ov_list_free(struct ov_list *list);
const struct ov_overlay *ov_list_find(const struct ov_list *list, const char *id);
/* Same overlays, canvases, sizes and addresses (so nothing a source draws changed)? Names and problems count too. */
bool ov_list_equal(const struct ov_list *a, const struct ov_list *b);

/* The canvas a source draws: the one named `wanted`; with "" or NULL, or when that one is gone, the first landscape
 * canvas (a known size, as wide as tall counts), else the first there is. NULL when the overlay has none. This is
 * Relay's own rule for "the landscape one": both sides must name the same canvas. */
const struct ov_canvas *ov_pick_canvas(const struct ov_overlay *overlay, const char *wanted);

/* ---- asking Relay ---- */

/* What Relay answered to GET /video/overlays */
enum ov_answer {
	OV_ANSWER_LIST,        /* 200 with the list */
	OV_ANSWER_UNAVAILABLE, /* 503 overlays_unavailable, no answer, another 5xx, or a 200 that isn't the list */
	OV_ANSWER_UNSUPPORTED, /* 404: a Relay without the route */
	OV_ANSWER_FORBIDDEN,   /* 403: the token lacks overlays:render */
	OV_ANSWER_REFUSED,     /* 401: the token itself; the link reads Relay's token file again */
};
/* From the HTTP status (0: nothing answered) and whether a 2xx body was the list. */
enum ov_answer ov_classify(long http_code, bool is_list);

/* An event of Relay's stream after which the list is read again: "video.overlays.changed" (it has no content), and
 * "system.reset" (events were lost, so one of those may have been). The list is also read each time the stream
 * opens: Relay watches the overlays only while the stream is open, and says what changed meanwhile then. */
bool ov_event_rereads(const char *type);

/* Where the list stands, for every source */
enum ov_link {
	OV_LINK_ASKING,        /* not answered yet since this start */
	OV_LINK_OK,            /* the list is current */
	OV_LINK_UNAVAILABLE,   /* the overlay server is off or restarting: what is drawn stays */
	OV_LINK_UNSUPPORTED,   /* this Relay has no list for the engine */
	OV_LINK_FORBIDDEN,     /* Relay doesn't let the engine draw overlays */
	OV_LINK_NOT_CONNECTED, /* no connection to Relay (no address or token, or the token was refused) */
};

/* When the list is asked for. Times are in ms on any monotonic clock. */
struct ov_poll {
	uint64_t next_ms;  /* ask when now reaches this */
	uint64_t last_ms;  /* when it was last asked (0: never) */
	unsigned failures; /* answers in a row that weren't the list */
	bool asked;        /* asked at least once */
};
#define OV_POLL_EVERY_MS 60000 /* while all is well */
#define OV_POLL_GAP_MS   500   /* never sooner after the last ask: a burst of events is one ask */

/* A new connection (the start, a new token, a new event stream): ask at once. */
void ov_poll_reset(struct ov_poll *poll, uint64_t now_ms);
/* The event video.overlays.changed: ask now, but bursts are one ask (OV_POLL_GAP_MS after the last). */
void ov_poll_event(struct ov_poll *poll, uint64_t now_ms);
bool ov_poll_due(const struct ov_poll *poll, uint64_t now_ms);
/* The answer to an ask made at now_ms: sets when to ask next (60 s after the list; 1, 2, 4, 8, 15, then every 30 s
 * while unavailable or refused; every 60 s where asking sooner can't help) and returns where the list now stands. */
enum ov_link ov_poll_answer(struct ov_poll *poll, enum ov_answer answer, uint64_t now_ms);

/* ---- what a source does ---- */

/* The words obs-websocket's GetOverlayState gives (ov_state_name) */
enum ov_state {
	OV_STATE_NOT_CHOSEN, /* no overlay chosen */
	OV_STATE_LOADING,    /* the list hasn't arrived yet, or the page is being opened */
	OV_STATE_WAITING,    /* the overlays are off or restarting, or Relay isn't connected */
	OV_STATE_DRAWING,    /* the page is drawn */
	OV_STATE_REMOVED,    /* the overlay was deleted: nothing is drawn */
	OV_STATE_PROBLEM,    /* something a person has to see to (ov_why says what) */
	OV_STATE_COUNT,
};

/* Why, for the sentence shown to people (ov_why_text_key) */
enum ov_why {
	OV_WHY_NOT_CHOSEN,
	OV_WHY_ASKING,  /* the list is on its way */
	OV_WHY_OPENING, /* the page is being opened (or opened at a new address) */
	OV_WHY_DRAWING,
	OV_WHY_NOT_CONNECTED,
	OV_WHY_RESTARTING,      /* overlays off or restarting, nothing drawn yet */
	OV_WHY_RESTARTING_KEPT, /* the same, and what was drawn stays */
	OV_WHY_REMOVED,
	OV_WHY_NOT_LISTED,      /* the list is full and it isn't in it: deleted, or past the end */
	OV_WHY_OVERLAY_PROBLEM, /* Relay's own words (decision.problem); it is still drawn when it has a page */
	OV_WHY_NO_PAGE,         /* the overlay has no canvas, or its canvas has no address */
	OV_WHY_ADDRESS_REFUSED, /* its address isn't one the engine may draw */
	OV_WHY_UNSUPPORTED,
	OV_WHY_FORBIDDEN,
	OV_WHY_NO_BROWSER, /* this engine has no browser source */
	OV_WHY_COUNT,
};

enum ov_action {
	OV_ACT_NONE,    /* leave the page as it is (nothing changed, or Relay couldn't say) */
	OV_ACT_CREATE,  /* open the page: url, width, height */
	OV_ACT_REPOINT, /* the same page object, at a new address or size: url, width, height */
	OV_ACT_RELEASE, /* draw nothing: close the page */
};

/* What a source has open now */
struct ov_applied {
	bool has;               /* a page is open */
	const char *overlay_id; /* the overlay and canvas setting it was opened for */
	const char *canvas;
	const char *url;
	int width, height;
};

struct ov_decision {
	enum ov_state state;
	enum ov_why why;
	enum ov_action action;
	const char *url;     /* OV_ACT_CREATE / OV_ACT_REPOINT: points into the list */
	int width, height;   /* the size the source has from now on; 0 x 0: keep the size it had */
	bool same_page;      /* the open page is the one the settings name */
	bool sized;          /* that size is Relay's own, not the stand-in for a size it didn't give */
	const char *name;    /* the overlay's name in the list, or NULL when it isn't listed */
	const char *problem; /* OV_WHY_OVERLAY_PROBLEM: Relay's words (points into the list) */
	size_t canvases;     /* how many canvases the overlay has (Properties show a choice from two) */
};

/*
 * One rule for every moment: the list changed, Relay couldn't be asked, the settings changed.
 *
 * - No overlay chosen, or no browser source in this engine: nothing is drawn.
 * - The list is current (link OV_LINK_OK): an overlay that isn't in it was deleted, and nothing is drawn; one that is
 *   back is drawn again. Not when the list is full (Relay stops at 500): nobody knows then, and an open page stays.
 *   So does the open page of an overlay that got a problem and came without a page: Relay says what is wrong. An address, port, key or size that changed re-points the open page in place; the same
 *   address and size change nothing, so a running overlay never reloads on a poll or an event. A canvas that comes
 *   without a size (an overlay with a problem) leaves an open page of that overlay and canvas at the size it has:
 *   nothing in a running show jumps to 1920 x 1080 and back.
 * - Relay couldn't give the list (any other link): what is drawn stays exactly as it is and nothing new is opened;
 *   only a page opened for another overlay or canvas than the settings now name is closed. Naming the canvas that is
 *   drawn already ("" and then its id) is the same page.
 */
void ov_decide(enum ov_link link, const struct ov_list *list, const char *overlay_id, const char *canvas,
	       bool has_browser, const struct ov_applied *applied, struct ov_decision *out);

/* "drawing", "loading", "waiting", "removed", "problem", "not-chosen" */
const char *ov_state_name(enum ov_state state);
/* The locale key of the sentence (data/locale/en-US.ini, "OverlaySource.Why.*"); OV_WHY_OVERLAY_PROBLEM's takes the
 * problem as %s. */
const char *ov_why_text_key(enum ov_why why);
/* Something is wrong enough to show as a warning in Properties. */
bool ov_state_is_warning(enum ov_state state);

/* ---- the log ---- */

#define OV_MASK "[redacted]"

/* The value of the "key" query parameter of an address, copied to out; false when it has none or it doesn't fit. */
bool ov_url_key(const char *url, char *out, size_t size);

/*
 * A log line with every overlay key taken out, written to out (always NUL-terminated, cut if it doesn't fit). True
 * when something was replaced with OV_MASK. Two things are replaced: the value of a "key" parameter in any query
 * ("?key=…" or "&key=…", up to the next separator), and every occurrence of one of the `keys` given (the keys of the
 * overlays in use, at least 8 characters each), wherever it stands. The browser source writes a page's address into
 * the log with every JavaScript error.
 */
bool ov_mask_line(const char *line, const char *const *keys, size_t key_count, char *out, size_t size);

#ifdef __cplusplus
}
#endif
