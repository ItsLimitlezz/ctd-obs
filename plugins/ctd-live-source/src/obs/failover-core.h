/*
 * Auto-failover on dead feeds (CTD OBS F2): the rules behind src/obs/failover.c. Pure C, no libobs, so it is
 * unit-tested on its own (test/failover).
 *
 * A watched source (a CTD Live Source with video, a CTD Relay Feed: a camera from CTD Relay, or a capture card or other
 * camera device) is "down" when it has no signal, shows colour bars, shows one of its failure pictures (failure-picture.h),
 * or has been frozen too long. When a source that is visible on the program scene has been down for the delay, the
 * plugin switches program to another scene: the source's own target scene, or the first scene of the fallback list that
 * shows no down source. A failure picture needs no delay: the operator said what it means, and viewers see it.
 * Optionally it goes back once the source is healthy.
 *
 * Two canvases, one set of rules: the main canvas and the vertical canvas are each judged on their own program scene,
 * with their own switch, fallback list and per-source target scene (scene names belong to a canvas: the same name can
 * be a different scene on each). The sources, their timers and their pictures are shared: a source is looked at once.
 *
 * Three parts:
 *   fo_grid_*    picture matching on a 16 x 16 luma grid (the engine's frozen-picture sample points).
 *   fo_observe   per-source timers: since when each source is down, or healthy.
 *   fo_decide    what to do about each canvas's program scene right now. The caller makes the switches and reports
 *                each with fo_committed (then fo_dropped or fo_held if it wasn't made); a program scene that changes
 *                any other way is the operator's doing.
 *
 * The operator always wins: cutting back to the scene the plugin just left (its source still down) stands the
 * plugin down for that scene until the source recovers, and moving anywhere else cancels a pending return.
 *
 * Linked scenes (a main scene that pulls a vertical scene along, the vertical canvas's own feature): the link wins.
 * While main is on its way to a scene with a link, the vertical canvas makes no switch of its own, since the link is
 * about to move it (or just did) and two switches would fight; it is judged again where the link put it. When that
 * move comes from the plugin's own main switch, it is not the operator's: no stand-down, nothing to "go back" to.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FO_NAME_MAX 160 /* a scene or source name, with its terminating NUL (longer names are cut) */
#define FO_MAX_SCENES 32 /* fallback list entries */
#define FO_MAX_RULES 48  /* sources with their own settings */
#define FO_MAX_SOURCES 64 /* watched sources tracked at once */
#define FO_GRID 16
#define FO_GRID_BYTES (FO_GRID * FO_GRID)
#define FO_GRID_HEX (FO_GRID_BYTES * 2 + 1)

#define FO_DELAY_DEFAULT_MS 2000
#define FO_DELAY_MIN_MS 0
#define FO_DELAY_MAX_MS 60000
#define FO_FROZEN_DEFAULT_MS 10000
#define FO_TOLERANCE_DEFAULT 6 /* mean absolute luma difference (0 to 255) that still counts as the same picture */
#define FO_RETURN_DEFAULT_MS 5000
#define FO_COOLDOWN_MS 3000 /* after a switch, how long before the next one (a transition is still running) */
/* after main arrives on a scene with a link: how long the vertical canvas still waits for the link to move it (the
 * vertical canvas applies a link when main's transition starts and again when it ends, a moment later each time) */
#define FO_LINK_SETTLE_MS 1000

enum fo_canvas {
	FO_MAIN,
	FO_VERTICAL,
	FO_CANVASES,
};

/* "landscape" or "vertical": the canvas as the plugin's events name it */
const char *fo_canvas_name(enum fo_canvas canvas);

/* ------------------------------------------------------ picture matching -- */

/* Mean absolute difference of two grids: 0 (the same picture) to 255. */
int fo_grid_distance(const uint8_t a[FO_GRID_BYTES], const uint8_t b[FO_GRID_BYTES]);
bool fo_grid_matches(const uint8_t a[FO_GRID_BYTES], const uint8_t b[FO_GRID_BYTES], int tolerance);
/* Colour bars (SMPTE, EBU, HD bars with grey pillars), from luma alone: vertical stripes that step down in
 * brightness from left to right over most of the width, identical row after row in the upper part of the picture. */
bool fo_grid_is_bars(const uint8_t grid[FO_GRID_BYTES]);
/* For the settings file: 512 lowercase hex digits and a NUL. */
void fo_grid_to_hex(const uint8_t grid[FO_GRID_BYTES], char out[FO_GRID_HEX]);
bool fo_grid_from_hex(const char *hex, uint8_t out[FO_GRID_BYTES]);

/* --------------------------------------------------------------- config -- */

struct fo_rule {
	char source[FO_NAME_MAX];
	bool watch;          /* false: never switch because of this source */
	bool on_signal_lost; /* no signal (NO_SIGNAL, reconnecting, never connected) */
	bool on_bars;        /* colour bars */
	bool on_frozen;      /* the picture hasn't changed for fo_config.frozen_ms */
	bool has_reference;  /* a picture saved before there were failure pictures (brightness only) */
	uint8_t reference[FO_GRID_BYTES];
	char target[FO_CANVASES][FO_NAME_MAX]; /* per canvas, the scene to go to; "" = the fallback list */
};

/* What each canvas has of its own. Everything else (what counts as dead, the waits) is the same for both. */
struct fo_canvas_config {
	bool enabled;
	size_t scene_count;
	char scenes[FO_MAX_SCENES][FO_NAME_MAX]; /* the fallback list, in order: scenes of this canvas */
};

struct fo_config {
	int delay_ms;  /* how long a source must be down before program moves */
	int frozen_ms; /* for rules with on_frozen */
	int tolerance; /* for saved pictures */
	bool return_when_back;
	int return_after_ms; /* healthy this long before going back */
	bool watch_all;      /* sources without a rule are watched with the defaults (signal lost, colour bars) */
	struct fo_canvas_config canvas[FO_CANVASES];
	size_t rule_count;
	struct fo_rule rules[FO_MAX_RULES];
};

/* Off on both canvases, 2 s delay, every source watched for signal loss and colour bars, no fallback scenes yet. */
void fo_config_defaults(struct fo_config *c);
/* Limits put right (delays in range, names terminated, counts capped, duplicate and empty list entries dropped). */
void fo_config_sanitize(struct fo_config *c);
/* A rule with the defaults for a source that has none of its own. */
void fo_rule_defaults(struct fo_rule *r, const char *source);
/* The rule that applies to a source: its own, or the defaults when watch_all; false when it isn't watched. */
bool fo_rule_for(const struct fo_config *c, const char *source, struct fo_rule *out);
/* On for at least one canvas: only then is any feed read. */
bool fo_config_enabled(const struct fo_config *c);

/* ---------------------------------------------------------------- health -- */

enum fo_reason {
	FO_OK,
	FO_SIGNAL_LOST,
	FO_BARS,
	FO_IMAGE_MATCH,
	FO_FROZEN,
};

/* "signal-lost", "color-bars", "image-match", "frozen-picture" ("" for FO_OK): the reason sent in obs.failover */
const char *fo_reason_name(enum fo_reason reason);

/* What the plugin saw of one watched source this tick. */
struct fo_sample {
	const char *source;
	bool has_signal;     /* frames are arriving (LIVE, or only just stalled) */
	long frozen_ms;      /* how long the picture has been identical, 0 while it changes */
	const uint8_t *grid; /* its latest picture, or NULL when there is none */
	/* has_signal is a good guess, not something seen: a CTD Relay Feed that isn't playing, because nothing shows it
	 * or it was only just shown. Good enough to go to, not to go back to: that waits for real pictures. */
	bool assumed;
	bool failure_picture; /* one of its failure pictures is on it */
	bool can_match;       /* it has failure pictures: it can be down from one moment to the next */
};

/* How long a CTD Relay Feed may take to show its first picture before it counts as down */
#define FO_RELAY_START_MS 10000
/* has_signal and assumed of a CTD Relay Feed, which plays only while something shows it. starting_ms: how long it has
 * been getting its first picture since it was shown, 0 when it isn't. online: what CTD Relay says about the camera
 * (1 it sends, 0 it doesn't, -1 not known). A camera that plays is judged by its pictures alone. */
void fo_sample_relay(struct fo_sample *s, bool showing, bool live, long starting_ms, int online);

/* Why the sample counts as down under the rule that applies to it (FO_OK: it doesn't, or it isn't watched). */
enum fo_reason fo_classify(const struct fo_config *c, const struct fo_sample *s);

struct fo_source_state {
	char source[FO_NAME_MAX];
	enum fo_reason reason;
	uint64_t down_since_ms; /* 0 while healthy */
	uint64_t ok_since_ms;   /* 0 while down, and while only assumed to be fine */
	bool can_match;         /* as fo_sample's */
	bool at_once;           /* down because of a failure picture: no delay */
	bool seen;
};

/* What the plugin remembers about one canvas. */
struct fo_canvas_state {
	char program[FO_NAME_MAX]; /* the program scene as last seen */
	/* the switch the plugin made and hasn't undone: for going back, and to recognise the operator's override */
	bool active;
	char from[FO_NAME_MAX];
	char to[FO_NAME_MAX];
	char source[FO_NAME_MAX];
	uint64_t switched_at_ms;
	char left[FO_NAME_MAX]; /* the scene the last switch left: seeing it again during the cooldown is that switch
				   still on its way, not the operator */
	/* the scene the operator cut back to while its source was still down: left alone until it is healthy again */
	char overridden[FO_NAME_MAX];
	uint64_t quiet_until_ms; /* nothing is decided before this (start-up, a new scene collection) */
};

struct fo_state {
	size_t count;
	struct fo_source_state sources[FO_MAX_SOURCES]; /* shared by the canvases */
	struct fo_canvas_state canvas[FO_CANVASES];
	/* linked scenes: main is on its way to (or has just reached) a scene that pulls the vertical canvas along */
	char main_seen[FO_NAME_MAX]; /* main's program scene at the last decision, to notice it moving */
	char link_to[FO_NAME_MAX];   /* the vertical scene the link names; "" when nothing is pulling */
	uint64_t link_until_ms;      /* until then the vertical canvas makes no switch of its own */
	bool link_own;               /* the plugin's own main switch is what pulls: the move isn't the operator's */
	/* For fo_held: each canvas, and the link, as they were just before the last fo_committed. `before_ok` while
	 * nothing has changed that canvas since. */
	struct fo_canvas_state before[FO_CANVASES];
	bool before_ok[FO_CANVASES];
	char before_link_to[FO_NAME_MAX];
	uint64_t before_link_until_ms;
	bool before_link_own;
};

void fo_state_init(struct fo_state *st);
/* Decide nothing until now_ms + grace_ms, on either canvas: sources need a moment to connect after OBS starts. */
void fo_state_quiet(struct fo_state *st, uint64_t now_ms, uint64_t grace_ms);
/* This tick's samples: starts and stops each source's timers. Sources no longer sampled are forgotten. */
void fo_observe(struct fo_state *st, const struct fo_config *c, const struct fo_sample *samples, size_t count,
		uint64_t now_ms);
/* Down right now (no delay), and why. */
enum fo_reason fo_source_reason(const struct fo_state *st, const char *source);
/* Down for at least the delay, or showing its failure picture. */
bool fo_source_is_down(const struct fo_state *st, const struct fo_config *c, const char *source, uint64_t now_ms);

/* -------------------------------------------------------------- deciding -- */

/* A scene and the watched sources visible in it (through nested scenes and groups). */
struct fo_scene {
	const char *name;
	const char *const *sources;
	size_t source_count;
	/* a main-canvas scene only: the vertical-canvas scene its link switches to along with it; NULL or "" for none */
	const char *linked;
};

/* One canvas, as it is right now. */
struct fo_world {
	const char *program; /* the program scene's name, "" when unknown */
	const struct fo_scene *scenes;
	size_t scene_count;
	bool transitioning; /* the main canvas only: a transition to `program` is still running */
	/* the canvas can't be used (the vertical canvas is switched off, missing or has no scenes): nothing is decided
	 * for it, and what the plugin remembered about it is forgotten */
	bool off;
};

enum fo_action {
	FO_NONE,
	FO_SWITCH, /* away from a dead feed */
	FO_RETURN, /* back to where it was, now that the feed is healthy */
};

struct fo_decision {
	enum fo_canvas canvas;
	enum fo_action action;
	char from[FO_NAME_MAX];
	char to[FO_NAME_MAX];
	char source[FO_NAME_MAX]; /* the source that went down (or came back) */
	enum fo_reason reason;
	bool by_target; /* the source's own target scene, not the fallback list */
	/* make it a hard cut, not the current transition: a failure picture is on air, and a fade would keep it there */
	bool cut;
	/* a main switch only: the vertical scene that `to`'s link will move the vertical canvas to; "" when it has no
	 * link, the vertical canvas is already there, or its failover is off */
	char linked[FO_NAME_MAX];
};

/* "target", "list" or "return": the mode sent in obs.failover */
const char *fo_decision_mode(const struct fo_decision *d);

/* What to do now, after fo_observe: one decision per canvas, out[FO_MAIN] and out[FO_VERTICAL]. FO_NONE most of the
 * time. w[FO_VERTICAL].off while the vertical canvas can't be used. */
void fo_decide(struct fo_state *st, const struct fo_config *c, const struct fo_world w[FO_CANVASES], uint64_t now_ms,
	       struct fo_decision out[FO_CANVASES]);
/* That source is on the canvas's program and lost its signal: will the canvas leave it for a backup by itself when the wait
 * is over? No while the failover is off there, the operator wants the scene as it is, or nowhere is fit to go. */
bool fo_leaves(const struct fo_state *st, const struct fo_config *c, enum fo_canvas which, const struct fo_world *w,
	       const char *source, uint64_t now_ms);
/* The sources that should keep playing although nothing may show them (a CTD Relay Feed stops when it is hidden), after
 * fo_decide: the scene to go to as soon as something on program is in trouble, so it is there when the wait is over
 * and is known to work, and all the time while something on program has failure pictures, because then there is no
 * wait; and, after a switch, the scene it left, so its return is seen. Names from w and st; each once. Returns how
 * many. */
size_t fo_keep_playing(const struct fo_state *st, const struct fo_config *c, const struct fo_world w[FO_CANVASES],
		       const char **out, size_t max);
/* The caller is making the switch fo_decide asked for. */
void fo_committed(struct fo_state *st, const struct fo_decision *d, uint64_t now_ms);
/* A switch reported with fo_committed was not made after all (the operator moved first): there is nothing to go back
 * to or stand down for on that canvas, and it is looked at again. */
void fo_dropped(struct fo_state *st, enum fo_canvas canvas);
/* A switch reported with fo_committed was held back for a moment and nothing else happened (what it was decided on
 * had just changed: a scene's link): as if it had not been decided. The next fo_decide decides again, at once, with
 * the canvas's failover, return and waits as they were. If the canvas did change meanwhile, this is fo_dropped. */
void fo_held(struct fo_state *st, enum fo_canvas canvas);

#ifdef __cplusplus
}
#endif
