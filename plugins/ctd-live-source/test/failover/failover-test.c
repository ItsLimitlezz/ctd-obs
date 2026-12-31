/* ctd-failover-tests: the auto-failover rules (src/obs/failover-core.c). No libobs. A tiny fake show (the scenes of
 * the main and the vertical canvas, the sources visible in them, each source's health, the links from main scenes to
 * vertical ones) is stepped through time; every test reads like a night at the club. Run with ctest
 * (test/failover/CMakeLists.txt). */
#include "failover-core.h"

#include <stdio.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                            \
	do {                                                                   \
		if (!(cond)) {                                                 \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                            \
		}                                                              \
	} while (0)

#define CHECK_STR(a, b)                                                                          \
	do {                                                                                     \
		if (strcmp((a), (b)) != 0) {                                                     \
			printf("FAIL %s:%d: \"%s\" != \"%s\"\n", __FILE__, __LINE__, (a), (b)); \
			failures++;                                                              \
		}                                                                                \
	} while (0)

/* ------------------------------------------------------------- pictures -- */

/* a grid from one brightness per column for the bar rows and another set for the rest */
static void stripes(uint8_t grid[FO_GRID_BYTES], const int columns[FO_GRID], int noise)
{
	unsigned seed = 12345;
	for (int y = 0; y < FO_GRID; y++) {
		for (int x = 0; x < FO_GRID; x++) {
			seed = seed * 1103515245u + 12345u;
			const int jitter = noise ? (int)((seed >> 16) % (unsigned)(2 * noise + 1)) - noise : 0;
			int v = columns[x] + jitter;
			if (y >= 11)
				v = 16 + (x * 7 + y * 13) % 60; /* the lower third of SMPTE bars is something else */
			grid[y * FO_GRID + x] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v);
		}
	}
}

/* 75% bars, limited range: white, yellow, cyan, green, magenta, red, blue across seven equal stripes */
static const int SMPTE_75[FO_GRID] = {180, 180, 162, 162, 162, 131, 131, 112, 112, 84, 84, 65, 65, 65, 35, 35};
/* 100% bars */
static const int EBU_100[FO_GRID] = {235, 235, 210, 210, 210, 170, 170, 145, 145, 106, 106, 81, 81, 81, 41, 41};
/* the HD pattern: 40% grey pillars left and right of narrower bars */
static const int HD_RP219[FO_GRID] = {104, 104, 180, 180, 168, 145, 145, 134, 134, 63, 63, 51, 28, 28, 104, 104};

static void picture(uint8_t grid[FO_GRID_BYTES], unsigned seed)
{
	for (int i = 0; i < FO_GRID_BYTES; i++) {
		seed = seed * 1103515245u + 12345u;
		grid[i] = (uint8_t)(40 + (seed >> 16) % 160);
	}
}

static void test_bars(void)
{
	uint8_t grid[FO_GRID_BYTES];
	stripes(grid, SMPTE_75, 0);
	CHECK(fo_grid_is_bars(grid));
	stripes(grid, SMPTE_75, 3); /* through an encoder */
	CHECK(fo_grid_is_bars(grid));
	stripes(grid, EBU_100, 2);
	CHECK(fo_grid_is_bars(grid));
	stripes(grid, HD_RP219, 2);
	CHECK(fo_grid_is_bars(grid));

	/* not bars: a camera picture, black, a flat colour, a smooth ramp, bars mirrored */
	picture(grid, 7);
	CHECK(!fo_grid_is_bars(grid));
	memset(grid, 16, sizeof(grid));
	CHECK(!fo_grid_is_bars(grid));
	memset(grid, 180, sizeof(grid));
	CHECK(!fo_grid_is_bars(grid));
	int ramp[FO_GRID], mirrored[FO_GRID];
	for (int x = 0; x < FO_GRID; x++) {
		ramp[x] = 220 - x * 12;
		mirrored[x] = SMPTE_75[FO_GRID - 1 - x];
	}
	stripes(grid, ramp, 0);
	CHECK(!fo_grid_is_bars(grid));
	stripes(grid, mirrored, 0);
	CHECK(!fo_grid_is_bars(grid));
	/* stripes with a face in the middle of them: the columns aren't one brightness any more */
	stripes(grid, SMPTE_75, 0);
	for (int y = 2; y < 7; y++)
		for (int x = 5; x < 11; x++)
			grid[y * FO_GRID + x] = (uint8_t)(60 + y * 25);
	CHECK(!fo_grid_is_bars(grid));
}

static void test_saved_picture(void)
{
	uint8_t slate[FO_GRID_BYTES], seen[FO_GRID_BYTES], other[FO_GRID_BYTES];
	picture(slate, 99);
	memcpy(seen, slate, sizeof(seen));
	CHECK(fo_grid_distance(slate, seen) == 0);
	CHECK(fo_grid_matches(slate, seen, 0));
	/* the same slate through an encoder: every point a little off */
	for (int i = 0; i < FO_GRID_BYTES; i++)
		seen[i] = (uint8_t)(slate[i] + (i % 2 ? 4 : -4));
	CHECK(fo_grid_distance(slate, seen) == 4);
	CHECK(fo_grid_matches(slate, seen, FO_TOLERANCE_DEFAULT));
	CHECK(!fo_grid_matches(slate, seen, 3));
	CHECK(fo_grid_matches(slate, seen, -5) == false); /* a negative tolerance is none */
	picture(other, 100);
	CHECK(fo_grid_distance(slate, other) > 30);
	CHECK(!fo_grid_matches(slate, other, FO_TOLERANCE_DEFAULT));

	/* through the settings file and back */
	char hex[FO_GRID_HEX];
	uint8_t back[FO_GRID_BYTES];
	fo_grid_to_hex(slate, hex);
	CHECK(strlen(hex) == 512);
	CHECK(fo_grid_from_hex(hex, back));
	CHECK(memcmp(slate, back, sizeof(back)) == 0);
	CHECK(!fo_grid_from_hex("abc", back));
	CHECK(!fo_grid_from_hex(NULL, back));
	hex[10] = 'x';
	CHECK(!fo_grid_from_hex(hex, back));
}

/* ------------------------------------------------------------- the show -- */

#define SOURCES 4
static const char *const NAMES[SOURCES] = {"Club cam", "DJ cam", "Crowd cam", "Roof cam"};

/* Main canvas scenes: "Club" shows Club cam; "DJ" shows DJ cam; "Wide" shows Crowd cam and Roof cam; "BRB" and "Logo"
 * show no feed at all. */
static const char *const CLUB_SOURCES[] = {"Club cam"};
static const char *const DJ_SOURCES[] = {"DJ cam"};
static const char *const WIDE_SOURCES[] = {"Crowd cam", "Roof cam"};
static const struct fo_scene SCENES[] = {
	{"Club", CLUB_SOURCES, 1, NULL}, {"DJ", DJ_SOURCES, 1, NULL}, {"Wide", WIDE_SOURCES, 2, NULL},
	{"BRB", NULL, 0, NULL},          {"Logo", NULL, 0, NULL},
};
#define SCENE_COUNT (sizeof(SCENES) / sizeof(SCENES[0]))

/* Vertical canvas scenes. "V Club" shows Club cam, "V DJ" shows DJ cam, "V Logo" shows no feed. Two carry a name the
 * main canvas has too, and are not the same scene: the vertical "Club" shows Roof cam (main's shows Club cam), and
 * the vertical "BRB" shows Crowd cam (main's shows no feed). */
static const char *const V_NAMESAKE_CLUB_SOURCES[] = {"Roof cam"};
static const char *const V_NAMESAKE_BRB_SOURCES[] = {"Crowd cam"};
static const struct fo_scene V_SCENES[] = {
	{"V Club", CLUB_SOURCES, 1, NULL},
	{"V DJ", DJ_SOURCES, 1, NULL},
	{"Club", V_NAMESAKE_CLUB_SOURCES, 1, NULL},
	{"BRB", V_NAMESAKE_BRB_SOURCES, 1, NULL},
	{"V Logo", NULL, 0, NULL},
};
#define V_SCENE_COUNT (sizeof(V_SCENES) / sizeof(V_SCENES[0]))

struct show {
	struct fo_config config;
	struct fo_state state;
	bool signal[SOURCES];
	long frozen[SOURCES];
	const uint8_t *grid[SOURCES];
	bool pictures[SOURCES]; /* it has failure pictures */
	bool failing[SOURCES];  /* and one is on it */
	/* cameras from CTD Relay (CTD Relay Feeds), which play only while something shows them */
	bool relay[SOURCES];
	int online[SOURCES];           /* what CTD Relay says: 1, 0, or -1 for not known */
	uint64_t starts_ms;            /* how long one takes to show its first picture */
	uint64_t shown_since[SOURCES]; /* 0 while hidden */
	uint64_t kept_until[SOURCES];  /* the plugin keeps it playing */
	bool played[SOURCES];
	bool gone[SOURCES];        /* not sampled at all (removed, or disconnected on purpose) */
	char program[FO_NAME_MAX]; /* the main canvas */
	uint64_t now;
	int switches; /* the plugin's, on the main canvas */
	struct fo_decision last;

	/* the vertical canvas */
	char vertical[FO_NAME_MAX];
	bool vertical_off; /* switched off, missing or without scenes */
	int vswitches;
	struct fo_decision vlast;
	/* linked scenes, as the vertical canvas does them: a main scene pulls its vertical scene along when main's
	 * transition starts, and again when it ends */
	const char *link[SCENE_COUNT];
	uint64_t transition_ms;  /* how long main's transitions take */
	uint64_t transition_end; /* 0 when none runs */
	int pulls;               /* times a link really moved the vertical canvas */
};

static struct show show;
static int vertical_switches_ever; /* over every show: the tests written for main alone must leave it at 0 */

static void fallback(const char *a, const char *b, const char *c)
{
	const char *list[] = {a, b, c};
	struct fo_canvas_config *main_canvas = &show.config.canvas[FO_MAIN];
	main_canvas->scene_count = 0;
	for (int i = 0; i < 3; i++) {
		if (list[i])
			snprintf(main_canvas->scenes[main_canvas->scene_count++], FO_NAME_MAX, "%s", list[i]);
	}
}

static void vfallback(const char *a, const char *b, const char *c)
{
	const char *list[] = {a, b, c};
	struct fo_canvas_config *vertical = &show.config.canvas[FO_VERTICAL];
	vertical->scene_count = 0;
	for (int i = 0; i < 3; i++) {
		if (list[i])
			snprintf(vertical->scenes[vertical->scene_count++], FO_NAME_MAX, "%s", list[i]);
	}
}

static struct fo_rule *rule(const char *source)
{
	for (size_t i = 0; i < show.config.rule_count; i++) {
		if (strcmp(show.config.rules[i].source, source) == 0)
			return &show.config.rules[i];
	}
	struct fo_rule *r = &show.config.rules[show.config.rule_count++];
	fo_rule_defaults(r, source);
	return r;
}

/* a feed's own scene ("Go to") on one canvas */
static void target(const char *source, enum fo_canvas canvas, const char *scene)
{
	snprintf(rule(source)->target[canvas], FO_NAME_MAX, "%s", scene);
}

/* A show with failover on for the main canvas only, as it was before the vertical canvas had any: the vertical canvas
 * is there, on "V Club" (which shows Club cam, like main's "Club"), and nothing may ever switch it. */
static void start(const char *program)
{
	memset(&show, 0, sizeof(show));
	fo_config_defaults(&show.config);
	show.config.canvas[FO_MAIN].enabled = true;
	fo_state_init(&show.state);
	for (int i = 0; i < SOURCES; i++)
		show.signal[i] = true;
	snprintf(show.program, sizeof(show.program), "%s", program);
	snprintf(show.vertical, sizeof(show.vertical), "%s", "V Club");
	show.now = 100000;
	fallback("BRB", NULL, NULL);
}

/* The same show with the vertical canvas's failover on too, its fallback list "V Logo". */
static void start_both(const char *program, const char *vertical)
{
	start(program);
	show.config.canvas[FO_VERTICAL].enabled = true;
	snprintf(show.vertical, sizeof(show.vertical), "%s", vertical);
	vfallback("V Logo", NULL, NULL);
}

/* link a main scene to a vertical scene (NULL: no link) */
static void link_scene(const char *scene, const char *vertical)
{
	for (size_t i = 0; i < SCENE_COUNT; i++) {
		if (strcmp(SCENES[i].name, scene) == 0)
			show.link[i] = vertical;
	}
}

/* the vertical canvas follows main's scene if that scene has a link to one of its scenes */
static void pull(void)
{
	for (size_t i = 0; i < SCENE_COUNT; i++) {
		if (strcmp(SCENES[i].name, show.program) != 0 || !show.link[i])
			continue;
		for (size_t k = 0; k < V_SCENE_COUNT; k++) {
			if (strcmp(V_SCENES[k].name, show.link[i]) == 0 && strcmp(show.vertical, show.link[i]) != 0) {
				snprintf(show.vertical, sizeof(show.vertical), "%s", show.link[i]);
				show.pulls++;
			}
		}
	}
}

/* main's program scene changed (anyone's doing): its transition starts, and the link is followed */
static void main_changed(void)
{
	show.transition_end = show.transition_ms ? show.now + show.transition_ms : 0;
	pull();
}

/* the operator cuts main to a scene */
static void cut(const char *scene)
{
	snprintf(show.program, sizeof(show.program), "%s", scene);
	main_changed();
}

/* the operator cuts the vertical canvas to a scene */
static void vcut(const char *scene)
{
	snprintf(show.vertical, sizeof(show.vertical), "%s", scene);
}

static struct fo_scene main_scenes[SCENE_COUNT];

static bool scene_shows(const struct fo_scene *scenes, size_t count, const char *scene, const char *source)
{
	for (size_t i = 0; i < count; i++) {
		for (size_t k = 0; strcmp(scenes[i].name, scene) == 0 && k < scenes[i].source_count; k++) {
			if (strcmp(scenes[i].sources[k], source) == 0)
				return true;
		}
	}
	return false;
}

/* a CTD Relay Feed this tick: it starts when it is shown, plays while show.signal says so, and stops when hidden */
static void sample_relay(int i, struct fo_sample *s)
{
	const bool showing = scene_shows(SCENES, SCENE_COUNT, show.program, NAMES[i]) ||
			     (!show.vertical_off && scene_shows(V_SCENES, V_SCENE_COUNT, show.vertical, NAMES[i])) ||
			     show.now < show.kept_until[i];
	if (!showing) {
		show.shown_since[i] = 0;
		show.played[i] = false;
	} else if (!show.shown_since[i]) {
		show.shown_since[i] = show.now;
	}
	const uint64_t since = showing ? show.now - show.shown_since[i] : 0;
	const bool live = showing && show.signal[i] && since >= show.starts_ms;
	show.played[i] = show.played[i] || live;
	fo_sample_relay(s, showing, live, showing && !show.played[i] ? 1 + (long)since : 0, show.online[i]);
	if (!live) {
		s->grid = NULL;
		s->failure_picture = false; /* nobody can see it */
	}
}

/* what the plugin reads this tick, and what it decides; nothing is switched yet */
static void look(struct fo_world world[FO_CANVASES], struct fo_decision d[FO_CANVASES])
{
	/* main's transition ended since the last look: the vertical canvas follows the link once more */
	if (show.transition_end && show.now >= show.transition_end) {
		show.transition_end = 0;
		pull();
	}
	struct fo_sample samples[SOURCES];
	size_t count = 0;
	for (int i = 0; i < SOURCES; i++) {
		if (show.gone[i])
			continue;
		samples[count].source = NAMES[i];
		samples[count].has_signal = show.signal[i];
		samples[count].frozen_ms = show.frozen[i];
		samples[count].grid = show.grid[i];
		samples[count].assumed = false;
		samples[count].can_match = show.pictures[i];
		samples[count].failure_picture = show.failing[i];
		if (show.relay[i])
			sample_relay(i, &samples[count]);
		count++;
	}
	fo_observe(&show.state, &show.config, samples, count, show.now);
	for (size_t i = 0; i < SCENE_COUNT; i++) {
		main_scenes[i] = SCENES[i];
		main_scenes[i].linked = show.link[i];
	}
	memset(world, 0, sizeof(world[0]) * FO_CANVASES);
	world[FO_MAIN].program = show.program;
	world[FO_MAIN].scenes = main_scenes;
	world[FO_MAIN].scene_count = SCENE_COUNT;
	world[FO_MAIN].transitioning = show.transition_end != 0;
	world[FO_VERTICAL].program = show.vertical;
	world[FO_VERTICAL].scenes = V_SCENES;
	world[FO_VERTICAL].scene_count = V_SCENE_COUNT;
	world[FO_VERTICAL].off = show.vertical_off;
	fo_decide(&show.state, &show.config, world, show.now, d);
	const char *keep[SOURCES];
	const size_t kept = fo_keep_playing(&show.state, &show.config, world, keep, SOURCES);
	for (size_t k = 0; k < kept; k++) {
		for (int i = 0; i < SOURCES; i++) {
			if (strcmp(keep[k], NAMES[i]) == 0)
				show.kept_until[i] = show.now + 5000;
		}
	}
}

/* one tick of the plugin, ms later; the switches it asks for happen at once, main's first (as OBS's UI thread runs
 * them), and then the link is followed. Returns what it did on the main canvas. */
static enum fo_action tick(uint64_t ms)
{
	show.now += ms;
	struct fo_world world[FO_CANVASES];
	struct fo_decision d[FO_CANVASES];
	look(world, d);
	CHECK(d[FO_MAIN].canvas == FO_MAIN);
	CHECK(d[FO_VERTICAL].canvas == FO_VERTICAL);
	if (d[FO_MAIN].action != FO_NONE) {
		CHECK_STR(d[FO_MAIN].from, show.program);
		fo_committed(&show.state, &d[FO_MAIN], show.now);
		snprintf(show.program, sizeof(show.program), "%s", d[FO_MAIN].to);
		show.switches++;
		show.last = d[FO_MAIN];
	}
	if (d[FO_VERTICAL].action != FO_NONE) {
		CHECK(!show.vertical_off);
		CHECK_STR(d[FO_VERTICAL].from, show.vertical);
		fo_committed(&show.state, &d[FO_VERTICAL], show.now);
		snprintf(show.vertical, sizeof(show.vertical), "%s", d[FO_VERTICAL].to);
		show.vswitches++;
		vertical_switches_ever++;
		show.vlast = d[FO_VERTICAL];
	}
	if (d[FO_MAIN].action != FO_NONE)
		main_changed();
	return d[FO_MAIN].action;
}

/* ticks every 500 ms for a while; returns how many switches happened on the main canvas */
static int run(uint64_t ms)
{
	const int before = show.switches;
	for (uint64_t t = 0; t < ms; t += 500)
		tick(500);
	return show.switches - before;
}

/* the same, counting the vertical canvas's switches */
static int vrun(uint64_t ms)
{
	const int before = show.vswitches;
	run(ms);
	return show.vswitches - before;
}

static void test_dead_feed_on_program(void)
{
	start("Club");
	CHECK(run(10000) == 0);        /* all is well */
	show.signal[0] = false;        /* Club cam drops */
	CHECK(tick(500) == FO_NONE);   /* the plugin sees it */
	CHECK(tick(1500) == FO_NONE);  /* 1.5 s down: a blip so far */
	CHECK(tick(500) == FO_SWITCH); /* 2 s: gone */
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.last.from, "Club");
	CHECK_STR(show.last.source, "Club cam");
	CHECK(show.last.reason == FO_SIGNAL_LOST);
	CHECK_STR(fo_reason_name(show.last.reason), "signal-lost");
	CHECK_STR(fo_decision_mode(&show.last), "list");
	/* and it stays there: no return unless asked for, no second switch */
	show.signal[0] = true;
	CHECK(run(60000) == 0);
	CHECK_STR(show.program, "BRB");
}

static void test_a_blip_is_not_a_failover(void)
{
	start("Club");
	show.signal[0] = false;
	run(1500);
	show.signal[0] = true;
	CHECK(run(10000) == 0);
	CHECK_STR(show.program, "Club");
	/* the delay counts from the start of each outage, not from the first one */
	show.signal[0] = false;
	CHECK(run(1500) == 0);
}

static void test_dead_feed_off_program_changes_nothing(void)
{
	start("DJ");
	show.signal[0] = false; /* Club cam, not on program */
	CHECK(run(30000) == 0);
	CHECK_STR(show.program, "DJ");
	/* until someone cuts to it: then it is on program and already long dead */
	cut("Club");
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
}

static void test_walks_the_fallback_list(void)
{
	start("Club");
	fallback("DJ", "Wide", "Logo");
	show.signal[0] = false;
	show.signal[1] = false; /* DJ cam is down too: skip "DJ" */
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "Wide");
	/* then the fallback itself loses a feed: on to the next one that works */
	show.signal[3] = false; /* Roof cam, in "Wide" */
	CHECK(run(6000) == 1);
	CHECK_STR(show.program, "Logo");
	/* nothing left that is better: it stays */
	CHECK(run(20000) == 0);

	/* every fallback is unfit or missing: stay on the dead scene rather than jump somewhere unknown */
	start("Club");
	fallback("DJ", "No such scene", "Club");
	show.signal[0] = false;
	show.signal[1] = false;
	CHECK(run(20000) == 0);
	CHECK_STR(show.program, "Club");
	/* the moment one becomes fit, it goes */
	show.signal[1] = true;
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "DJ");
}

static void test_a_sources_own_scene(void)
{
	start("Club");
	fallback("BRB", NULL, NULL);
	target("Club cam", FO_MAIN, "DJ");
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "DJ");
	CHECK(show.last.by_target);
	CHECK_STR(fo_decision_mode(&show.last), "target");

	/* its own scene is unfit: the list instead */
	start("Club");
	target("Club cam", FO_MAIN, "DJ");
	show.signal[0] = false;
	show.signal[1] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "BRB");
	CHECK(!show.last.by_target);
}

static void test_colour_bars_and_saved_pictures(void)
{
	uint8_t bars[FO_GRID_BYTES], slate[FO_GRID_BYTES], live[FO_GRID_BYTES];
	stripes(bars, SMPTE_75, 2);
	picture(slate, 5);
	picture(live, 6);

	/* the encoder keeps sending, but it is bars: recognised by default */
	start("Club");
	show.grid[0] = live;
	CHECK(run(5000) == 0);
	show.grid[0] = bars;
	CHECK(run(2500) == 1);
	CHECK(show.last.reason == FO_BARS);
	CHECK_STR(fo_reason_name(show.last.reason), "color-bars");

	/* a saved "no input" slate sends that source to its own scene */
	start("Club");
	struct fo_rule *r = rule("Club cam");
	r->has_reference = true;
	memcpy(r->reference, slate, sizeof(slate));
	snprintf(r->target[FO_MAIN], FO_NAME_MAX, "%s", "Logo");
	show.grid[0] = live;
	CHECK(run(5000) == 0);
	show.grid[0] = slate;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "Logo");
	CHECK(show.last.reason == FO_IMAGE_MATCH);
	CHECK_STR(fo_reason_name(show.last.reason), "image-match");

	/* bars switched off for a source that shows bars on purpose */
	start("Club");
	rule("Club cam")->on_bars = false;
	show.grid[0] = bars;
	CHECK(run(20000) == 0);
}

static void test_frozen_only_when_asked(void)
{
	start("Club");
	show.frozen[0] = 60000;
	CHECK(run(20000) == 0); /* a still slide is not a dead feed unless they say so */
	rule("Club cam")->on_frozen = true;
	CHECK(run(2500) == 1);
	CHECK(show.last.reason == FO_FROZEN);
	CHECK_STR(fo_reason_name(show.last.reason), "frozen-picture");
	start("Club");
	rule("Club cam")->on_frozen = true;
	show.frozen[0] = FO_FROZEN_DEFAULT_MS - 1;
	CHECK(run(20000) == 0);
}

static void test_unwatched_sources(void)
{
	start("Club");
	rule("Club cam")->watch = false;
	show.signal[0] = false;
	CHECK(run(20000) == 0);
	/* "only the sources I list" */
	start("DJ");
	show.config.watch_all = false;
	rule("Club cam");
	show.signal[1] = false; /* DJ cam has no rule */
	CHECK(run(20000) == 0);
	cut("Club");
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	/* a source that isn't sampled at all (removed, or disconnected on purpose) is nobody's problem */
	start("Club");
	show.signal[0] = false;
	run(1000);
	show.gone[0] = true;
	CHECK(run(20000) == 0);
	CHECK(fo_source_reason(&show.state, "Club cam") == FO_OK);
}

static void test_going_back(void)
{
	start("Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "BRB");
	show.signal[0] = true;
	CHECK(run(5000) == 0); /* seen healthy for 4.5 s: not 5 s yet */
	CHECK(tick(500) == FO_RETURN);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.last.from, "BRB");
	CHECK_STR(show.last.source, "Club cam");
	CHECK_STR(fo_decision_mode(&show.last), "return");
	CHECK(run(30000) == 0);

	/* it flaps while away: the 5 s start again each time */
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	show.signal[0] = true;
	run(3000);
	show.signal[0] = false;
	run(1000);
	show.signal[0] = true;
	CHECK(run(4500) == 0);
	CHECK(run(1000) == 1);
	CHECK_STR(show.program, "Club");

	/* two hops away, then all healthy: straight back to where the show was */
	start("Club");
	show.config.return_when_back = true;
	fallback("Wide", "Logo", NULL);
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "Wide");
	show.signal[2] = false;
	run(6000);
	CHECK_STR(show.program, "Logo");
	show.signal[2] = true;
	CHECK(run(10000) == 0); /* Club cam is still down */
	show.signal[0] = true;
	CHECK(run(6000) == 1);
	CHECK_STR(show.program, "Club");
}

static void test_the_operator_wins(void)
{
	/* cutting back to the dead scene: they want it; the plugin leaves it alone */
	start("Club");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	run(4000);
	cut("Club");
	CHECK(run(60000) == 0);
	CHECK_STR(show.program, "Club");
	/* once that feed has recovered, the scene is watched again */
	show.signal[0] = true;
	run(5000);
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "BRB");

	/* the operator moves on by hand after a failover: nothing is "returned" behind their back */
	start("Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	run(4000);
	cut("DJ");
	show.signal[0] = true;
	CHECK(run(60000) == 0);
	CHECK_STR(show.program, "DJ");

	/* leaving an overridden scene and coming back later is a fresh start */
	start("Club");
	show.signal[0] = false;
	run(2500);
	run(4000);
	cut("Club"); /* override */
	run(5000);
	cut("DJ");
	run(5000);
	cut("Club"); /* back on the dead feed, with no override this time */
	CHECK(run(1000) == 1);
	CHECK_STR(show.program, "BRB");
}

static void test_switch_still_on_its_way(void)
{
	/* OBS takes a moment to make the switch: program still reads the old scene for a tick or two. That is not
	 * the operator cutting back. */
	start("Club");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	struct fo_sample s = {.source = "Club cam"};
	fo_observe(&show.state, &show.config, &s, 1, show.now);
	struct fo_world world[FO_CANVASES] = {{"Club", SCENES, SCENE_COUNT, false, false}, {"", NULL, 0, false, true}};
	struct fo_decision d[FO_CANVASES];
	const struct fo_canvas_state *main_state = &show.state.canvas[FO_MAIN];
	fo_decide(&show.state, &show.config, world, show.now, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	for (int i = 0; i < 3; i++) { /* still "Club" on program */
		show.now += 500;
		fo_observe(&show.state, &show.config, &s, 1, show.now);
		fo_decide(&show.state, &show.config, world, show.now, d);
		CHECK(d[FO_MAIN].action == FO_NONE);
	}
	CHECK(main_state->overridden[0] == '\0');
	CHECK(main_state->active);
	world[FO_MAIN].program = "BRB";
	show.now += 500;
	fo_observe(&show.state, &show.config, &s, 1, show.now);
	fo_decide(&show.state, &show.config, world, show.now, d);
	CHECK(d[FO_MAIN].action == FO_NONE);
	CHECK(main_state->active);
}

static void test_off_quiet_and_limits(void)
{
	/* off is off */
	start("Club");
	show.config.canvas[FO_MAIN].enabled = false;
	show.signal[0] = false;
	CHECK(run(20000) == 0);
	/* switched on with the feed already long dead: it goes at once */
	show.config.canvas[FO_MAIN].enabled = true;
	CHECK(tick(500) == FO_SWITCH);

	/* start-up: sources need a moment to connect */
	start("Club");
	show.signal[0] = false;
	fo_state_quiet(&show.state, show.now, 15000);
	CHECK(run(14500) == 0);
	CHECK(run(1000) == 1);

	/* no delay at all */
	start("Club");
	show.config.delay_ms = 0;
	show.signal[0] = false;
	CHECK(tick(500) == FO_SWITCH);

	/* an unknown program scene, or none: nothing to decide */
	start("Somewhere else");
	show.signal[0] = false;
	CHECK(run(10000) == 0);
	start("");
	show.signal[0] = false;
	CHECK(run(10000) == 0);

	/* never back to back: after a switch, three seconds of nothing */
	start("Club");
	fallback("DJ", "BRB", NULL);
	show.signal[0] = false;
	show.config.delay_ms = 0;
	CHECK(tick(500) == FO_SWITCH);
	show.signal[1] = false;
	CHECK(tick(500) == FO_NONE);
	CHECK(tick(2000) == FO_NONE);
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
}

static void test_config(void)
{
	struct fo_config c;
	fo_config_defaults(&c);
	CHECK(!c.canvas[FO_MAIN].enabled);
	CHECK(c.delay_ms == 2000);
	CHECK(c.watch_all);
	CHECK(!c.return_when_back);
	struct fo_rule r;
	CHECK(fo_rule_for(&c, "Any cam", &r));
	CHECK(r.on_signal_lost && r.on_bars && !r.on_frozen && !r.has_reference && !*r.target[FO_MAIN]);

	c.delay_ms = -5;
	c.frozen_ms = 5;
	c.tolerance = 900;
	c.return_after_ms = -1;
	struct fo_canvas_config *list = &c.canvas[FO_MAIN];
	list->scene_count = 4;
	snprintf(list->scenes[0], FO_NAME_MAX, "BRB");
	snprintf(list->scenes[1], FO_NAME_MAX, "%s", "");
	snprintf(list->scenes[2], FO_NAME_MAX, "BRB");
	snprintf(list->scenes[3], FO_NAME_MAX, "Logo");
	c.rule_count = 3;
	fo_rule_defaults(&c.rules[0], "Club cam");
	fo_rule_defaults(&c.rules[1], "");
	fo_rule_defaults(&c.rules[2], "Club cam");
	c.rules[2].watch = false;
	fo_config_sanitize(&c);
	CHECK(c.delay_ms == 0);
	CHECK(c.frozen_ms == 1000);
	CHECK(c.tolerance == 64);
	CHECK(c.return_after_ms == 0);
	CHECK(list->scene_count == 2);
	CHECK_STR(list->scenes[0], "BRB");
	CHECK_STR(list->scenes[1], "Logo");
	CHECK(c.rule_count == 1);
	CHECK(c.rules[0].watch); /* the first rule for a source wins */
	list->scene_count = 1000;
	c.rule_count = 1000;
	fo_config_sanitize(&c);
	CHECK(list->scene_count <= FO_MAX_SCENES);
	CHECK(c.rule_count <= FO_MAX_RULES);

	/* more sources than the table holds: the extra ones are simply not tracked */
	struct fo_state st;
	fo_state_init(&st);
	fo_config_defaults(&c);
	static char names[FO_MAX_SOURCES + 8][FO_NAME_MAX];
	static struct fo_sample many[FO_MAX_SOURCES + 8];
	for (int i = 0; i < FO_MAX_SOURCES + 8; i++) {
		snprintf(names[i], FO_NAME_MAX, "cam %d", i);
		many[i].source = names[i];
		many[i].has_signal = false;
	}
	fo_observe(&st, &c, many, FO_MAX_SOURCES + 8, 1000);
	CHECK(st.count == FO_MAX_SOURCES);
	CHECK(fo_source_reason(&st, "cam 0") == FO_SIGNAL_LOST);
	CHECK(fo_source_reason(&st, "cam 70") == FO_OK);
	CHECK(!fo_source_is_down(&st, &c, "cam 0", 2500));
	CHECK(fo_source_is_down(&st, &c, "cam 0", 3000));
}

/* --------------------------------------------------- the vertical canvas -- */

static void test_vertical_off_by_default(void)
{
	/* a new setup: off for both canvases, and then no feed is read at all (the caller asks fo_config_enabled) */
	struct fo_config c;
	fo_config_defaults(&c);
	CHECK(!c.canvas[FO_MAIN].enabled);
	CHECK(!c.canvas[FO_VERTICAL].enabled);
	CHECK(!fo_config_enabled(&c));
	c.canvas[FO_VERTICAL].enabled = true;
	CHECK(fo_config_enabled(&c));
	c.canvas[FO_VERTICAL].enabled = false;
	c.canvas[FO_MAIN].enabled = true;
	CHECK(fo_config_enabled(&c));
	CHECK_STR(fo_canvas_name(FO_MAIN), "landscape");
	CHECK_STR(fo_canvas_name(FO_VERTICAL), "vertical");

	/* failover on for main only, as every setup from before this was: the vertical canvas shows the same dead
	 * feed and has a fallback list, and still nothing switches it */
	start("Club");
	vfallback("V Logo", NULL, NULL);
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "BRB");
	CHECK(run(60000) == 0);
	CHECK(show.vswitches == 0);
	CHECK_STR(show.vertical, "V Club");
	/* turned on with the feed already long dead: it goes at once (the feeds' timers are shared, not started over) */
	show.config.canvas[FO_VERTICAL].enabled = true;
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 1);
}

static void test_each_canvas_on_its_own(void)
{
	/* a feed that only the vertical canvas shows: only the vertical canvas moves, after the same wait */
	start_both("DJ", "V Club");
	show.signal[0] = false; /* Club cam: in "V Club", not in main's "DJ" */
	tick(500);
	tick(1500);
	CHECK(show.vswitches == 0);
	tick(500);
	CHECK(show.vswitches == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vlast.canvas == FO_VERTICAL);
	CHECK(show.vlast.action == FO_SWITCH);
	CHECK_STR(show.vlast.from, "V Club");
	CHECK_STR(show.vlast.source, "Club cam");
	CHECK(show.vlast.reason == FO_SIGNAL_LOST);
	CHECK_STR(fo_decision_mode(&show.vlast), "list");
	run(60000);
	CHECK(show.switches == 0);
	CHECK_STR(show.program, "DJ");
	CHECK(show.vswitches == 1);

	/* a feed that only main shows: only main moves */
	start_both("Club", "V DJ");
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "BRB");
	CHECK(show.last.canvas == FO_MAIN);
	CHECK(vrun(60000) == 0);
	CHECK_STR(show.vertical, "V DJ");

	/* a dead feed that neither canvas shows moves nothing */
	start_both("DJ", "V DJ");
	show.signal[0] = false;
	run(30000);
	CHECK(show.switches == 0 && show.vswitches == 0);
	/* until the operator puts it on the vertical canvas: it is on program there, and already long dead */
	vcut("V Club");
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 0);
}

static void test_both_canvases_at_once(void)
{
	/* one feed on both: both move in the same tick, each to its own backup */
	start_both("Club", "V Club");
	show.signal[0] = false;
	tick(500);
	tick(1500);
	CHECK(show.switches == 0 && show.vswitches == 0);
	CHECK(tick(500) == FO_SWITCH);
	CHECK(show.vswitches == 1);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.last.canvas == FO_MAIN);
	CHECK(show.vlast.canvas == FO_VERTICAL);
	CHECK_STR(show.last.source, "Club cam");
	CHECK_STR(show.vlast.source, "Club cam");
	CHECK(show.last.linked[0] == '\0'); /* no linked scenes here */
	run(60000);
	CHECK(show.switches == 1 && show.vswitches == 1);

	/* a feed's own scene ("Go to") is per canvas */
	start_both("Club", "V Club");
	target("Club cam", FO_MAIN, "DJ");
	target("Club cam", FO_VERTICAL, "V DJ");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "DJ");
	CHECK_STR(show.vertical, "V DJ");
	CHECK(show.last.by_target && show.vlast.by_target);
	CHECK_STR(fo_decision_mode(&show.vlast), "target");
	/* set for one canvas only: the other uses its list */
	start_both("Club", "V Club");
	target("Club cam", FO_MAIN, "DJ");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "DJ");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.last.by_target && !show.vlast.by_target);
	start_both("Club", "V Club");
	target("Club cam", FO_VERTICAL, "V DJ");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V DJ");
	CHECK(!show.last.by_target && show.vlast.by_target);

	/* one canvas has nowhere fit to go: it stays, the other still moves */
	start_both("Club", "V Club");
	vfallback("V DJ", NULL, NULL);
	show.signal[0] = false;
	show.signal[1] = false; /* DJ cam: "V DJ" is no better */
	run(20000);
	CHECK_STR(show.program, "BRB");
	CHECK(show.vswitches == 0);
	CHECK_STR(show.vertical, "V Club");
	show.signal[1] = true;
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V DJ");
}

static void test_same_scene_name_on_both_canvases(void)
{
	/* "BRB" is a scene of each canvas, and not the same one: main's shows no feed, the vertical one shows Crowd
	 * cam. With Crowd cam down main can go to its "BRB"; the vertical canvas can't go to its own. */
	start_both("Club", "V Club");
	vfallback("BRB", "V Logo", NULL);
	show.signal[0] = false;
	show.signal[2] = false; /* Crowd cam */
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");

	/* Crowd cam healthy: the vertical canvas goes to its "BRB". Both canvases now show a scene of that name; a
	 * feed dying in the vertical one moves only the vertical canvas. */
	start_both("Club", "V Club");
	vfallback("BRB", "V Logo", NULL);
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "BRB");
	show.signal[2] = false;
	run(6000);
	CHECK_STR(show.program, "BRB");
	CHECK(show.switches == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 2);

	/* main on its "Club" (Club cam), the vertical canvas on its own "Club" (Roof cam): each is judged by what its
	 * own scene shows */
	start_both("Club", "Club");
	show.signal[3] = false; /* Roof cam */
	run(2500);
	CHECK(show.switches == 0);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.vertical, "V Logo");
	start_both("Club", "Club");
	show.signal[0] = false; /* Club cam */
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK(show.vswitches == 0);
	CHECK_STR(show.vertical, "Club");

	/* a list or a "Go to" that names a scene only the other canvas has finds nothing */
	start_both("Club", "V Club");
	fallback("V Logo", NULL, NULL); /* a vertical scene */
	vfallback("Logo", NULL, NULL);  /* a main scene */
	target("Club cam", FO_MAIN, "V DJ");
	target("Club cam", FO_VERTICAL, "DJ");
	show.signal[0] = false;
	run(20000);
	CHECK(show.switches == 0 && show.vswitches == 0);
}

static void test_the_operator_wins_per_canvas(void)
{
	/* both failed over; the operator cuts the vertical canvas back to its dead scene. The plugin leaves the
	 * vertical canvas alone, and main stays where the plugin put it. */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	run(4000);
	vcut("V Club");
	run(60000);
	CHECK_STR(show.vertical, "V Club");
	CHECK(show.vswitches == 1);
	CHECK_STR(show.program, "BRB");
	CHECK(show.switches == 1);
	/* the feed recovers: main goes back (nobody overrode it); the vertical canvas is watched again */
	show.signal[0] = true;
	CHECK(run(6000) == 1);
	CHECK_STR(show.program, "Club");
	CHECK_STR(fo_decision_mode(&show.last), "return");
	CHECK(show.vswitches == 1);
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 2);

	/* the other way round: main is cut back and left alone, the vertical canvas still goes back by itself */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	run(4000);
	cut("Club");
	run(30000);
	CHECK_STR(show.program, "Club");
	CHECK(show.switches == 1);
	CHECK_STR(show.vertical, "V Logo");
	show.signal[0] = true;
	run(6000);
	CHECK_STR(show.vertical, "V Club");
	CHECK(show.vswitches == 2);
	CHECK_STR(fo_decision_mode(&show.vlast), "return");
	CHECK(show.switches == 1);

	/* the operator moves one canvas on after a failover: nothing is returned there, the other still goes back */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	run(4000);
	vcut("V DJ");
	show.signal[0] = true;
	run(60000);
	CHECK_STR(show.vertical, "V DJ");
	CHECK(show.vswitches == 1);
	CHECK_STR(show.program, "Club");
	CHECK(show.switches == 2);
}

static void test_going_back_per_canvas(void)
{
	/* only the vertical canvas failed over: only it goes back */
	start_both("DJ", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.vertical, "V Logo");
	show.signal[0] = true;
	CHECK(vrun(5000) == 0); /* seen healthy for 4.5 s: not 5 s yet */
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Club");
	CHECK(show.vlast.action == FO_RETURN);
	CHECK(show.vlast.canvas == FO_VERTICAL);
	CHECK_STR(show.vlast.from, "V Logo");
	CHECK_STR(show.vlast.source, "Club cam");
	run(30000);
	CHECK(show.vswitches == 2);
	CHECK(show.switches == 0);

	/* both failed over for the same feed: both go back in the same tick */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	show.signal[0] = true;
	run(5000);
	CHECK(show.switches == 1 && show.vswitches == 1);
	CHECK(tick(500) == FO_RETURN);
	CHECK(show.vswitches == 2);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.vertical, "V Club");

	/* both away for Crowd cam. It recovers, but the scene main came from ("Wide") shows Roof cam too, now dead:
	 * the vertical canvas goes back to its scene, main waits for its own to be whole. */
	start_both("Wide", "BRB");
	show.config.return_when_back = true;
	show.signal[2] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	show.signal[3] = false;
	show.signal[2] = true;
	run(6000);
	CHECK_STR(show.vertical, "BRB");
	CHECK(show.vswitches == 2);
	CHECK_STR(show.program, "BRB");
	CHECK(show.switches == 1);
	show.signal[3] = true;
	CHECK(tick(500) == FO_RETURN);
	CHECK_STR(show.program, "Wide");
	CHECK(show.vswitches == 2);
}

static void test_waits_per_canvas(void)
{
	/* the 3 s between switches count per canvas: the vertical canvas switching doesn't hold main back */
	start_both("DJ", "V Club");
	show.config.delay_ms = 0;
	vfallback("V DJ", "V Logo", NULL);
	show.signal[0] = false; /* on the vertical canvas only */
	CHECK(tick(500) == FO_NONE);
	CHECK(show.vswitches == 1);
	CHECK_STR(show.vertical, "V DJ");
	show.signal[1] = false;        /* DJ cam: on both now */
	CHECK(tick(500) == FO_SWITCH); /* main, half a second after the vertical canvas's switch */
	CHECK(show.vswitches == 1);    /* the vertical canvas itself waits out its 3 s */
	tick(2000);
	CHECK(show.vswitches == 1);
	tick(500);
	CHECK(show.vswitches == 2);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 1);

	/* the quiet time after start-up holds for both */
	start_both("Club", "V Club");
	show.signal[0] = false;
	fo_state_quiet(&show.state, show.now, 15000);
	run(14500);
	CHECK(show.switches == 0 && show.vswitches == 0);
	run(1000);
	CHECK(show.switches == 1 && show.vswitches == 1);

	/* main's failover off, the vertical canvas's on */
	start_both("Club", "V Club");
	show.config.canvas[FO_MAIN].enabled = false;
	show.signal[0] = false;
	run(20000);
	CHECK(show.switches == 0);
	CHECK_STR(show.program, "Club");
	CHECK(show.vswitches == 1);
	CHECK_STR(show.vertical, "V Logo");
}

static void test_vertical_switched_off(void)
{
	/* switched off, missing or without scenes: nothing is decided for it, whatever it shows */
	start_both("DJ", "V Club");
	show.vertical_off = true;
	show.signal[0] = false;
	run(30000);
	CHECK(show.vswitches == 0);
	/* switched on with the feed long dead: it goes at once */
	show.vertical_off = false;
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");

	/* switched off in the middle of a failover: that failover is over. Back on, nothing is "returned". */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.state.canvas[FO_VERTICAL].active);
	show.vertical_off = true;
	run(2000);
	CHECK(!show.state.canvas[FO_VERTICAL].active);
	show.signal[0] = true;
	run(3000);
	show.vertical_off = false;
	run(30000);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 1);
	/* main was never off: it went back */
	CHECK_STR(show.program, "Club");
	CHECK(show.switches == 2);

	/* the operator's stand-down is forgotten the same way */
	start_both("DJ", "V Club");
	show.signal[0] = false;
	run(2500);
	run(4000);
	vcut("V Club");
	run(5000);
	CHECK(show.vswitches == 1);
	CHECK_STR(show.state.canvas[FO_VERTICAL].overridden, "V Club");
	show.vertical_off = true;
	run(1000);
	show.vertical_off = false;
	CHECK(vrun(1000) == 1);
	CHECK_STR(show.vertical, "V Logo");

	/* while it is off, main's linked scenes are no reason to wait for anything */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.vertical_off = true;
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK(show.last.linked[0] == '\0');
	CHECK(show.state.link_until_ms == 0);
}

/* ---------------------------------------------------------- linked scenes -- */

static void test_linked_scenes_agree(void)
{
	/* The usual setup: every main scene pulls its vertical twin along, and the vertical canvas's backup is the
	 * twin of main's. Both switch in the same tick; the link has nothing left to do, and nothing fights. */
	start_both("Club", "V Club");
	link_scene("Club", "V Club");
	link_scene("BRB", "V Logo");
	show.config.return_when_back = true;
	show.signal[0] = false;
	tick(500);
	tick(1500);
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 1 && show.vswitches == 1 && show.pulls == 0);
	CHECK_STR(show.last.linked, "V Logo");
	run(30000);
	CHECK(show.switches == 1 && show.vswitches == 1);
	/* and both go back together */
	show.signal[0] = true;
	run(6000);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.vertical, "V Club");
	CHECK(show.switches == 2 && show.vswitches == 2 && show.pulls == 0);
	CHECK(show.vlast.action == FO_RETURN);
	run(30000);
	CHECK(show.switches == 2 && show.vswitches == 2);
}

static void test_linked_scenes_win(void)
{
	/* The link names another scene than the vertical canvas's own backup: the link wins. The vertical canvas
	 * makes no switch of its own on top of it (two switches would fight), and where it lands is not the
	 * operator's doing. */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.last.linked, "V DJ");
	CHECK_STR(show.vertical, "V DJ"); /* not its own "V Logo" */
	CHECK(show.vswitches == 0 && show.pulls == 1);
	run(30000);
	CHECK(show.vswitches == 0);
	CHECK_STR(show.vertical, "V DJ");
	CHECK(!show.state.canvas[FO_VERTICAL].active);
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');

	/* It is judged again where the link put it. That scene shows a dead feed too: once main has arrived (a
	 * second for the link to be followed), it moves on by itself. */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.signal[0] = false;
	show.signal[1] = false; /* DJ cam, in "V DJ" */
	run(2500);
	CHECK_STR(show.vertical, "V DJ");
	CHECK(vrun(1000) == 0);
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK_STR(show.vlast.from, "V DJ");
	CHECK_STR(show.vlast.source, "DJ cam");
	run(30000);
	CHECK(show.vswitches == 1 && show.switches == 1);

	/* Main's backup is linked to the very scene the vertical canvas is on, the one with the dead feed. The link
	 * has nothing to move, but a switch of the vertical canvas's own would be undone by it: it waits until main
	 * has arrived, then goes. */
	start_both("Club", "V Club");
	link_scene("BRB", "V Club");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK(show.vswitches == 0);
	CHECK(vrun(1000) == 0);
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.pulls == 0);
	run(30000);
	CHECK(show.vswitches == 1);

	/* a link to a scene the vertical canvas doesn't have does nothing there, so nothing waits for it */
	start_both("Club", "V Club");
	link_scene("BRB", "No such scene");
	show.signal[0] = false;
	tick(500);
	tick(1500);
	CHECK(tick(500) == FO_SWITCH);
	CHECK(show.vswitches == 1);
	CHECK(show.last.linked[0] == '\0');

	/* the vertical canvas's failover off (as in every setup from before): the link moves it as it always did,
	 * and the plugin has no part in it */
	start("Club");
	link_scene("BRB", "V DJ");
	vfallback("V Logo", NULL, NULL);
	show.signal[0] = false;
	run(30000);
	CHECK_STR(show.vertical, "V DJ");
	CHECK(show.pulls == 1 && show.vswitches == 0);
}

static void test_linked_move_is_not_the_operator(void)
{
	/* The vertical canvas failed over alone, away from "V Club". Then main fails over to a scene whose link puts
	 * "V Club" back on, its feed still dead. Had the operator cut back, the plugin would stand down; this is the
	 * plugin's own switch, so the scene is judged again and left again. */
	start_both("DJ", "V Club");
	link_scene("BRB", "V Club");
	show.signal[0] = false; /* Club cam: the vertical canvas only */
	run(2500);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 1);
	run(4000);
	show.signal[1] = false; /* DJ cam: main goes to "BRB" */
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK(show.pulls == 1);
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');
	run(3000);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 2);
	run(30000);
	CHECK(show.vswitches == 2 && show.switches == 1 && show.pulls == 1);

	/* the same with the vertical canvas's switch only just made (inside its 3 s), which mustn't be mistaken for
	 * that switch still being on its way */
	start_both("DJ", "V Club");
	link_scene("BRB", "V Club");
	show.config.delay_ms = 0;
	show.signal[0] = false;
	tick(500);
	CHECK_STR(show.vertical, "V Logo");
	show.signal[1] = false;
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.vertical, "V Club"); /* pulled back */
	run(4000);
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.vswitches == 2);

	/* The same pull, started by the operator: they cut main to "BRB" themselves. That is their doing, on both
	 * canvases: the plugin stands down for "V Club", as for any cut back. */
	start_both("DJ", "V Club");
	link_scene("BRB", "V Club");
	show.signal[0] = false;
	run(2500);
	run(4000);
	cut("BRB");
	run(30000);
	CHECK_STR(show.vertical, "V Club");
	CHECK(show.vswitches == 1);
	CHECK_STR(show.state.canvas[FO_VERTICAL].overridden, "V Club");

	/* the plugin's own main switch, and then the operator cuts main on: what the links do from there is theirs */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	link_scene("DJ", "V Club");
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.vertical, "V DJ");
	CHECK(show.state.link_own);
	cut("DJ"); /* pulls the dead "V Club" back on */
	tick(500);
	CHECK(!show.state.link_own);
	run(30000);
	CHECK_STR(show.program, "DJ");
}

static void test_linked_scenes_and_transitions(void)
{
	/* Main's transition takes two seconds, and the vertical canvas follows the link again when it ends. The
	 * operator cuts main to a scene whose link shows a long-dead feed on the vertical canvas. The vertical canvas
	 * waits for main's transition (and a second more) before it moves on; sooner, the link would put the dead
	 * scene back and that would look like the operator cutting back. */
	start_both("DJ", "V Logo");
	link_scene("BRB", "V Club");
	show.transition_ms = 2000;
	show.signal[0] = false;
	run(10000);
	CHECK(show.vswitches == 0);
	cut("BRB");
	CHECK_STR(show.vertical, "V Club");
	CHECK(vrun(2000) == 0);
	CHECK_STR(show.vertical, "V Club");
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	run(30000);
	CHECK(show.vswitches == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');
	CHECK(show.pulls == 1);

	/* The plugin's own main switch with a transition longer than the 3 s between switches: the same wait, and
	 * the link is still the plugin's doing when main's transition ends. */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.transition_ms = 5000;
	show.signal[0] = false;
	show.signal[1] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V DJ");
	CHECK(vrun(5000) == 0);
	CHECK(show.state.link_own);
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
	run(30000);
	CHECK(show.vswitches == 1 && show.pulls == 1);
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');

	/* The operator cuts main to a scene with a link, and the plugin at once takes main on to one without (the
	 * scene they chose shows a long-dead feed). Nothing pulls the vertical canvas any more: it doesn't wait. */
	start_both("DJ", "V Logo");
	link_scene("Club", "V DJ");
	show.transition_ms = 5000;
	show.signal[0] = false;
	run(10000);
	cut("Club");
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	CHECK(show.last.linked[0] == '\0');
	CHECK(show.state.link_until_ms == 0);

	/* a scene without a link: a slow main transition holds the vertical canvas up for nothing */
	start_both("DJ", "V Logo");
	show.transition_ms = 5000;
	show.signal[0] = false;
	run(10000);
	cut("BRB");
	vcut("V Club");
	CHECK(vrun(500) == 1);
}

static void test_linked_switch_dropped(void)
{
	/* The main switch the plugin asked for is not made after all (the operator moved first). No link pulls then,
	 * and the vertical canvas, which had left the move to the link, is free again at once. */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	struct fo_world world[FO_CANVASES];
	struct fo_decision d[FO_CANVASES];
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH);
	CHECK_STR(d[FO_MAIN].linked, "V DJ");
	CHECK(d[FO_VERTICAL].action == FO_NONE); /* left to the link */
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	CHECK(show.state.link_until_ms != 0);
	fo_dropped(&show.state, FO_MAIN);
	CHECK(show.state.link_until_ms == 0);
	CHECK(!show.state.canvas[FO_MAIN].active);
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");

	/* a dropped vertical switch: nothing to go back to there; main's own failover is untouched */
	start_both("Club", "V Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH && d[FO_VERTICAL].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	fo_committed(&show.state, &d[FO_VERTICAL], show.now);
	snprintf(show.program, sizeof(show.program), "%s", d[FO_MAIN].to);
	vcut("V DJ"); /* the operator got there first */
	fo_dropped(&show.state, FO_VERTICAL);
	CHECK(!show.state.canvas[FO_VERTICAL].active);
	CHECK(show.state.canvas[FO_MAIN].active);
	show.signal[0] = true;
	run(30000);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.vertical, "V DJ");
	CHECK(show.vswitches == 0);
}

static void test_switch_held(void)
{
	struct fo_world world[FO_CANVASES];
	struct fo_decision d[FO_CANVASES];

	/* The main switch the plugin asked for is held back for a moment: the scene it goes to had just been given a
	 * link the decision didn't know. Nothing else happened, so it is decided again at the very next look (not after
	 * the wait between switches), now with the link. The vertical canvas's own switch of the first look was made. */
	start_both("Club", "V Club");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH && d[FO_VERTICAL].action == FO_SWITCH);
	CHECK_STR(d[FO_MAIN].linked, "");
	const struct fo_canvas_state before = show.state.canvas[FO_MAIN];
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	fo_committed(&show.state, &d[FO_VERTICAL], show.now);
	vcut(d[FO_VERTICAL].to);
	show.vswitches++;
	link_scene("BRB", "V Club"); /* back onto the scene the vertical canvas just left, its feed still dead */
	fo_held(&show.state, FO_MAIN);
	CHECK(memcmp(&show.state.canvas[FO_MAIN], &before, sizeof(before)) == 0);
	CHECK(tick(500) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.last.linked, "V Club");
	CHECK(show.state.link_own);
	/* a second switch on top of that one, to a scene without a link, held as well: the first one's link is pulling
	 * again, and is still the plugin's own */
	struct fo_decision hop = {.canvas = FO_MAIN, .action = FO_SWITCH};
	snprintf(hop.from, sizeof(hop.from), "BRB");
	snprintf(hop.to, sizeof(hop.to), "Logo");
	fo_committed(&show.state, &hop, show.now);
	CHECK(!show.state.link_own && show.state.link_until_ms == 0);
	fo_held(&show.state, FO_MAIN);
	CHECK(show.state.link_own && show.state.link_until_ms != 0);
	CHECK_STR(show.state.link_to, "V Club");
	CHECK_STR(show.state.canvas[FO_MAIN].program, "BRB");
	/* the link's move is the plugin's own, so the vertical canvas is not stood down on the dead scene: it leaves */
	CHECK_STR(show.vertical, "V Club");
	CHECK(vrun(10000) == 1);
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 1 && show.vswitches == 2 && show.pulls == 1);

	/* a held return is still a return at the next look */
	start("Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2500);
	CHECK_STR(show.program, "BRB");
	show.signal[0] = true;
	run(5000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_RETURN);
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	CHECK(!show.state.canvas[FO_MAIN].active);
	fo_held(&show.state, FO_MAIN);
	CHECK(show.state.canvas[FO_MAIN].active);
	CHECK(tick(500) == FO_RETURN);
	CHECK_STR(show.program, "Club");

	/* a held switch never leaves a link waiting: the vertical canvas is free at the next look */
	start_both("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH && d[FO_VERTICAL].action == FO_NONE);
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	CHECK(show.state.link_until_ms != 0 && show.state.link_own);
	link_scene("BRB", NULL); /* the link was taken away just before the switch */
	fo_held(&show.state, FO_MAIN);
	CHECK(show.state.link_until_ms == 0 && !show.state.link_own);
	CHECK(tick(500) == FO_SWITCH);
	CHECK(show.vswitches == 1); /* in the same look: nothing pulls it now */
	CHECK_STR(show.vertical, "V Logo");

	/* The operator moved before the hold was known: what was true before the switch no longer is, so the hold is
	 * a plain dropped switch, and their scene is theirs. */
	start("Club");
	show.config.return_when_back = true;
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_MAIN].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_MAIN], show.now);
	cut("DJ");
	tick(500);
	fo_held(&show.state, FO_MAIN);
	CHECK(!show.state.canvas[FO_MAIN].active);
	CHECK_STR(show.state.canvas[FO_MAIN].program, "DJ");
	show.signal[0] = true;
	CHECK(run(30000) == 0);
	CHECK_STR(show.program, "DJ");

	/* A link that was pulling already (the operator's cut to a linked scene, main still in its long transition) pulls
	 * just as before once a switch on top of it was held: to the same scene, until the same moment, and it is still
	 * the operator's doing. */
	start_both("Club", "V Club");
	link_scene("DJ", "V DJ");
	show.transition_ms = 5000;
	cut("DJ");
	tick(500);
	CHECK_STR(show.state.link_to, "V DJ");
	const uint64_t until = show.state.link_until_ms;
	CHECK(until != 0 && !show.state.link_own);
	struct fo_decision over = {.canvas = FO_MAIN, .action = FO_SWITCH};
	snprintf(over.from, sizeof(over.from), "DJ");
	snprintf(over.to, sizeof(over.to), "BRB");
	snprintf(over.linked, sizeof(over.linked), "V Logo");
	fo_committed(&show.state, &over, show.now);
	CHECK_STR(show.state.link_to, "V Logo");
	CHECK(show.state.link_own && show.state.link_until_ms != until);
	fo_held(&show.state, FO_MAIN);
	CHECK_STR(show.state.link_to, "V DJ");
	CHECK(show.state.link_until_ms == until && !show.state.link_own);

	/* The vertical canvas was switched off before the hold was known: its failover is over, and the hold brings
	 * nothing back. The same for a switch already given up: holding it afterwards changes nothing. */
	start_both("DJ", "V Club");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_VERTICAL].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_VERTICAL], show.now);
	show.vertical_off = true;
	show.now += 500;
	look(world, d);
	fo_held(&show.state, FO_VERTICAL);
	CHECK_STR(show.state.canvas[FO_VERTICAL].program, "");
	CHECK(!show.state.canvas[FO_VERTICAL].active);
	start_both("DJ", "V Club");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_VERTICAL].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_VERTICAL], show.now);
	CHECK(show.state.canvas[FO_VERTICAL].active);
	fo_dropped(&show.state, FO_VERTICAL);
	fo_held(&show.state, FO_VERTICAL);
	CHECK(!show.state.canvas[FO_VERTICAL].active);
	CHECK_STR(show.state.canvas[FO_VERTICAL].program, d[FO_VERTICAL].to);

	/* held on the vertical canvas, and a canvas that doesn't exist */
	start_both("DJ", "V Club");
	show.signal[0] = false;
	run(2000);
	show.now += 500;
	look(world, d);
	CHECK(d[FO_VERTICAL].action == FO_SWITCH);
	fo_committed(&show.state, &d[FO_VERTICAL], show.now);
	fo_held(&show.state, FO_VERTICAL);
	fo_held(&show.state, FO_CANVASES);
	CHECK(vrun(500) == 1);
	CHECK_STR(show.vertical, "V Logo");
}

static void test_linked_scenes_never_loop(void)
{
	/* links everywhere, both failovers and "go back" on, a feed that keeps dying and coming back: each outage is
	 * one switch away and one back per canvas, never more */
	start_both("Club", "V Club");
	link_scene("Club", "V Club");
	link_scene("DJ", "V DJ");
	link_scene("BRB", "V Logo");
	show.config.return_when_back = true;
	for (int i = 0; i < 5; i++) {
		show.signal[0] = false;
		run(10000);
		CHECK_STR(show.program, "BRB");
		CHECK_STR(show.vertical, "V Logo");
		show.signal[0] = true;
		run(20000);
		CHECK_STR(show.program, "Club");
		CHECK_STR(show.vertical, "V Club");
	}
	CHECK(show.switches == 10 && show.vswitches == 10 && show.pulls == 0);

	/* the same with links that disagree with the vertical canvas's own backup, and slow transitions: the links
	 * move the vertical canvas there and back, and the plugin never switches it */
	start_both("Club", "V Club");
	link_scene("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.config.return_when_back = true;
	show.transition_ms = 1500;
	for (int i = 0; i < 5; i++) {
		show.signal[0] = false;
		run(10000);
		CHECK_STR(show.program, "BRB");
		CHECK_STR(show.vertical, "V DJ");
		show.signal[0] = true;
		run(20000);
		CHECK_STR(show.program, "Club");
		CHECK_STR(show.vertical, "V Club");
	}
	CHECK(show.switches == 10 && show.vswitches == 0 && show.pulls == 10);
	CHECK(show.state.canvas[FO_VERTICAL].overridden[0] == '\0');

	/* every linked scene shows a dead feed: the vertical canvas settles on its own backup and stays */
	start_both("Club", "V Club");
	link_scene("Club", "V Club");
	link_scene("BRB", "V DJ");
	show.signal[0] = false;
	show.signal[1] = false;
	run(120000);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.switches == 1 && show.vswitches == 1 && show.pulls == 1);
}

static void test_config_per_canvas(void)
{
	struct fo_config c;
	fo_config_defaults(&c);
	struct fo_canvas_config *main_list = &c.canvas[FO_MAIN];
	struct fo_canvas_config *vertical = &c.canvas[FO_VERTICAL];
	CHECK(main_list->scene_count == 0 && vertical->scene_count == 0);
	/* each canvas's list is put right on its own: the same name may be in both */
	main_list->scene_count = 2;
	snprintf(main_list->scenes[0], FO_NAME_MAX, "BRB");
	snprintf(main_list->scenes[1], FO_NAME_MAX, "BRB");
	vertical->scene_count = 4;
	snprintf(vertical->scenes[0], FO_NAME_MAX, "V Logo");
	snprintf(vertical->scenes[1], FO_NAME_MAX, "%s", "");
	snprintf(vertical->scenes[2], FO_NAME_MAX, "BRB");
	snprintf(vertical->scenes[3], FO_NAME_MAX, "V Logo");
	c.rule_count = 1;
	fo_rule_defaults(&c.rules[0], "Club cam");
	memset(c.rules[0].target[FO_MAIN], 'm', FO_NAME_MAX); /* not terminated */
	memset(c.rules[0].target[FO_VERTICAL], 'v', FO_NAME_MAX);
	fo_config_sanitize(&c);
	CHECK(main_list->scene_count == 1);
	CHECK_STR(main_list->scenes[0], "BRB");
	CHECK(vertical->scene_count == 2);
	CHECK_STR(vertical->scenes[0], "V Logo");
	CHECK_STR(vertical->scenes[1], "BRB");
	CHECK(strlen(c.rules[0].target[FO_MAIN]) == FO_NAME_MAX - 1);
	CHECK(strlen(c.rules[0].target[FO_VERTICAL]) == FO_NAME_MAX - 1);
	vertical->scene_count = 1000;
	fo_config_sanitize(&c);
	CHECK(vertical->scene_count <= FO_MAX_SCENES);
	CHECK(main_list->scene_count == 1);

	/* a rule made by fo_rule_defaults goes to the fallback list on both canvases */
	struct fo_rule r;
	fo_rule_defaults(&r, "Any cam");
	CHECK(!*r.target[FO_MAIN] && !*r.target[FO_VERTICAL]);

	/* a decision that isn't for a canvas changes nothing */
	struct fo_state st;
	fo_state_init(&st);
	struct fo_decision d;
	memset(&d, 0, sizeof(d));
	d.canvas = FO_CANVASES;
	d.action = FO_SWITCH;
	fo_committed(&st, &d, 1000);
	fo_dropped(&st, FO_CANVASES);
	CHECK(!st.canvas[FO_MAIN].active && !st.canvas[FO_VERTICAL].active);
}

/* ------------------------------------------------- cameras from CTD Relay -- */

/* every camera comes from CTD Relay, is online there, and takes 1.5 s to show its first picture */
static void start_relay(const char *program)
{
	start(program);
	show.vertical_off = true;
	show.starts_ms = 1500;
	for (int i = 0; i < SOURCES; i++) {
		show.relay[i] = true;
		show.online[i] = 1;
	}
	run(10000);
	CHECK(show.switches == 0);
}

static void camera_stops(int i)
{
	show.signal[i] = false;
	show.online[i] = 0;
}

static void test_relay_camera_on_program(void)
{
	/* it dies: the backup camera takes over after the wait, and is already playing when it does */
	start_relay("Club");
	fallback("DJ", "BRB", NULL);
	CHECK(!show.shown_since[1]);
	camera_stops(0);
	CHECK(run(2000) == 0);
	CHECK(run(500) == 1);
	CHECK(show.played[1]); /* since before the switch */
	CHECK_STR(show.program, "DJ");
	CHECK_STR(show.last.source, "Club cam");
	CHECK(run(60000) == 0);
	/* a phone without signal: Relay still calls it online for a while, but no pictures come */
	start_relay("Club");
	fallback("DJ", NULL, NULL);
	show.signal[0] = false;
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "DJ");
	/* nothing wrong: nothing extra is kept playing */
	start_relay("Club");
	fallback("DJ", "Wide", NULL);
	run(60000);
	CHECK(!show.kept_until[0] && !show.kept_until[1] && !show.kept_until[2] && !show.kept_until[3]);
}

static void test_relay_backup_that_is_off(void)
{
	/* nothing shows the first backup, but CTD Relay says its camera isn't sending: the next one it is */
	start_relay("Club");
	fallback("DJ", "Wide", "BRB");
	camera_stops(1);
	run(1000);
	camera_stops(0);
	run(3000);
	CHECK_STR(show.program, "Wide");
	/* the backup dies as well; every camera off: the scene without one, and there it stays */
	camera_stops(2);
	run(6000);
	CHECK_STR(show.program, "BRB");
	CHECK(run(300000) == 0);
	/* CTD Relay can't say: worth a try */
	start_relay("Club");
	fallback("DJ", NULL, NULL);
	show.online[1] = -1;
	camera_stops(0);
	run(3000);
	CHECK_STR(show.program, "DJ");
}

static void test_relay_camera_that_is_starting(void)
{
	/* cut to a camera nothing played: it gets time for its first picture */
	start_relay("BRB");
	fallback("Logo", NULL, NULL);
	show.starts_ms = 6000;
	cut("Club");
	CHECK(run(60000) == 0);
	/* but not forever */
	cut("BRB");
	run(6000);
	show.signal[0] = false;
	cut("Club");
	CHECK(run(FO_RELAY_START_MS) == 0);
	CHECK(run(3000) == 1);
	CHECK_STR(show.program, "Logo");
	/* and none when CTD Relay says there is no camera */
	start_relay("BRB");
	fallback("Logo", NULL, NULL);
	camera_stops(0);
	cut("Club");
	CHECK(run(3000) == 1);
	CHECK_STR(show.program, "Logo");
}

static void test_relay_going_back(void)
{
	/* colour bars: CTD Relay calls that camera fine. It has to be seen to be, or the two would take turns */
	uint8_t bars[FO_GRID_BYTES], face[FO_GRID_BYTES];
	stripes(bars, SMPTE_75, 2);
	picture(face, 5);
	start_relay("Club");
	fallback("DJ", NULL, NULL);
	show.config.return_when_back = true;
	show.grid[0] = bars;
	CHECK(run(3000) == 1);
	CHECK_STR(show.program, "DJ");
	CHECK(run(300000) == 0);
	show.grid[0] = face;
	CHECK(run(4500) == 0);
	CHECK(run(2000) == 1);
	CHECK_STR(show.program, "Club");
	CHECK(show.played[0]); /* it never stopped */
	/* back once it really plays, not when CTD Relay says so */
	camera_stops(0);
	run(3000);
	CHECK_STR(show.program, "DJ");
	run(60000);
	show.online[0] = 1;
	CHECK(run(60000) == 0);
	show.signal[0] = true;
	CHECK(run(4500) == 0);
	CHECK(run(2000) == 1);
	CHECK_STR(show.program, "Club");
	/* two hops: straight back, with the backup that died healthy again as well */
	fallback("DJ", "Wide", NULL);
	camera_stops(0);
	run(3000);
	camera_stops(1);
	run(6000);
	CHECK_STR(show.program, "Wide");
	show.signal[0] = show.signal[1] = true;
	show.online[0] = show.online[1] = 1;
	run(8000);
	CHECK_STR(show.program, "Club");
}

static void test_relay_going_back_needs_pictures(void)
{
	/* a camera that starts slowly was stopped by the switch: until its first picture it is only believed to be fine */
	uint8_t bars[FO_GRID_BYTES];
	stripes(bars, SMPTE_75, 2);
	start_relay("Club");
	fallback("DJ", NULL, NULL);
	show.config.return_when_back = true;
	show.grid[0] = bars;
	show.starts_ms = 7000;
	run(3000);
	CHECK_STR(show.program, "DJ");
	CHECK(run(300000) == 0);

	/* the camera that died is back, but the other one in that scene shows nothing yet */
	start_relay("Wide");
	fallback("DJ", NULL, NULL);
	show.config.return_when_back = true;
	camera_stops(2);
	CHECK(run(2500) == 1);
	CHECK_STR(show.program, "DJ");
	show.signal[2] = true;
	show.online[2] = 1;
	show.signal[3] = false;
	CHECK(run(9000) == 0);
	show.signal[3] = true;
	CHECK(run(8000) == 1);
	CHECK_STR(show.program, "Wide");
}

static void test_relay_operator_wins(void)
{
	/* they want the bars on air */
	uint8_t bars[FO_GRID_BYTES];
	stripes(bars, SMPTE_75, 2);
	start_relay("Club");
	fallback("DJ", NULL, NULL);
	show.grid[0] = bars;
	run(3000);
	CHECK_STR(show.program, "DJ");
	run(30000);
	cut("Club");
	CHECK(run(300000) == 0);
}

/* ------------------------------------------- what a lost camera shows meanwhile -- */

/* fo_leaves for the show as it is now */
static bool leaves(enum fo_canvas canvas, const char *source)
{
	struct fo_world world[FO_CANVASES];
	struct fo_decision d[FO_CANVASES];
	look(world, d);
	return fo_leaves(&show.state, &show.config, canvas, &world[canvas], source, show.now);
}

static void test_will_leave(void)
{
	start_both("Club", "V DJ");
	run(1000);
	CHECK(leaves(FO_MAIN, "Club cam")); /* known before anything happens */
	CHECK(!leaves(FO_MAIN, "DJ cam"));  /* not on program there */
	CHECK(leaves(FO_VERTICAL, "DJ cam") && !leaves(FO_VERTICAL, "Club cam"));
	show.signal[0] = false;
	CHECK(run(1000) == 0 && leaves(FO_MAIN, "Club cam")); /* while the wait runs */
	/* the operator goes back to it as it is: they want it */
	CHECK(run(2000) == 1);
	run(4000);
	cut("Club");
	run(1000);
	CHECK(!leaves(FO_MAIN, "Club cam"));
	/* nowhere to go */
	start("Club");
	fallback("DJ", NULL, NULL);
	show.signal[1] = false;
	run(1000);
	CHECK(!leaves(FO_MAIN, "Club cam"));
	/* off, or a lost signal doesn't count for this camera */
	start("Club");
	show.config.canvas[FO_MAIN].enabled = false;
	run(1000);
	CHECK(!leaves(FO_MAIN, "Club cam"));
	start("Club");
	rule("Club cam")->on_signal_lost = false;
	run(1000);
	CHECK(!leaves(FO_MAIN, "Club cam"));
}

/* ------------------------------------------------------- failure pictures -- */

static void test_failure_picture_at_once(void)
{
	/* the very check that sees it switches, whatever the wait, and as a hard cut */
	start_both("Club", "V Club");
	show.config.delay_ms = 60000;
	show.pictures[0] = true;
	CHECK(run(5000) == 0);
	show.failing[0] = true;
	CHECK(tick(33) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	CHECK(show.last.reason == FO_IMAGE_MATCH && show.last.cut);
	CHECK(show.vlast.cut);

	/* no signal still takes the wait and the transition, on the same camera */
	start("Club");
	show.pictures[0] = true;
	show.signal[0] = false;
	CHECK(run(2000) == 0);
	CHECK(run(500) == 1);
	CHECK(show.last.reason == FO_SIGNAL_LOST && !show.last.cut);
	/* and so does a picture saved by an earlier version */
	uint8_t slate[FO_GRID_BYTES];
	picture(slate, 5);
	start("Club");
	rule("Club cam")->has_reference = true;
	memcpy(rule("Club cam")->reference, slate, sizeof(slate));
	show.grid[0] = slate;
	CHECK(run(2000) == 0);
	CHECK(run(500) == 1);
	CHECK(show.last.reason == FO_IMAGE_MATCH && !show.last.cut);
	/* a camera that isn't watched may show what it likes */
	start("Club");
	rule("Club cam")->watch = false;
	show.pictures[0] = show.failing[0] = true;
	CHECK(run(20000) == 0);
}

static void test_failure_picture_next_to_a_dead_camera(void)
{
	/* one camera of the scene is without a signal, and when its wait is over the other one shows its failure
	 * picture: a hard cut, whichever of them has been down for longer */
	start("Wide");
	show.pictures[3] = true;
	show.signal[2] = false;
	CHECK(run(2000) == 0);
	show.failing[3] = true;
	CHECK(tick(500) == FO_SWITCH);
	CHECK(show.last.reason == FO_SIGNAL_LOST && show.last.cut);
}

static void test_failure_picture_again_at_once(void)
{
	/* the operator goes back to the camera once it is fine, and it fails again before the next check: they did not
	 * choose a failed camera, so it is left again at once */
	start_both("Club", "V Club");
	show.pictures[0] = show.failing[0] = true;
	CHECK(tick(33) == FO_SWITCH);
	show.failing[0] = false;
	CHECK(run(4000) == 0);
	cut("Club");
	vcut("V Club");
	show.failing[0] = true;
	CHECK(tick(33) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	CHECK_STR(show.vertical, "V Logo");
	/* it still shows the failure picture when they go back: that is their choice */
	CHECK(run(4000) == 0);
	cut("Club");
	vcut("V Club");
	CHECK(run(20000) == 0);
	CHECK_STR(show.program, "Club");
	CHECK_STR(show.vertical, "V Club");
}

static void test_failure_picture_on_the_backup(void)
{
	/* one switcher died and every card behind it shows its slate: not from one slate to the next */
	start("Club");
	fallback("DJ", "BRB", NULL);
	show.pictures[0] = show.pictures[1] = true;
	show.failing[0] = show.failing[1] = true;
	CHECK(tick(33) == FO_SWITCH);
	CHECK_STR(show.program, "BRB");
	/* going back is the operator's choice as ever, and takes a healthy camera */
	show.config.return_when_back = true;
	CHECK(run(60000) == 0);
	show.failing[0] = false;
	CHECK(run(5000) == 0);
	CHECK(run(1000) == 1);
	CHECK_STR(show.program, "Club");
	CHECK(!show.last.cut);
	/* they put it on air themselves, slate and all */
	show.failing[0] = true;
	run(5000);
	CHECK_STR(show.program, "BRB");
	cut("Club");
	CHECK(run(60000) == 0);
}

static void test_failure_picture_keeps_the_backup_ready(void)
{
	/* there is no wait to start a hidden CTD Relay camera in, so the backup plays all along */
	start("Club");
	show.vertical_off = true;
	show.starts_ms = 1500;
	show.pictures[0] = true;
	for (int i = 0; i < SOURCES; i++) {
		show.relay[i] = true;
		show.online[i] = 1;
	}
	fallback("DJ", "Wide", NULL);
	run(10000);
	CHECK(show.played[1]);
	CHECK(!show.kept_until[2] && !show.kept_until[3]); /* only the one it would go to */
	show.failing[0] = true;
	CHECK(tick(33) == FO_SWITCH);
	CHECK_STR(show.program, "DJ");
	CHECK(show.played[1]);
}

int main(void)

{
	test_bars();
	test_saved_picture();
	test_dead_feed_on_program();
	test_a_blip_is_not_a_failover();
	test_dead_feed_off_program_changes_nothing();
	test_walks_the_fallback_list();
	test_a_sources_own_scene();
	test_colour_bars_and_saved_pictures();
	test_frozen_only_when_asked();
	test_unwatched_sources();
	test_going_back();
	test_the_operator_wins();
	test_switch_still_on_its_way();
	test_off_quiet_and_limits();
	test_config();
	/* everything above is the main canvas alone, as before the vertical canvas had a failover: nothing in it may
	 * ever have switched the vertical canvas */
	CHECK(vertical_switches_ever == 0);
	test_vertical_off_by_default();
	test_each_canvas_on_its_own();
	test_both_canvases_at_once();
	test_same_scene_name_on_both_canvases();
	test_the_operator_wins_per_canvas();
	test_going_back_per_canvas();
	test_waits_per_canvas();
	test_vertical_switched_off();
	test_linked_scenes_agree();
	test_linked_scenes_win();
	test_linked_move_is_not_the_operator();
	test_linked_scenes_and_transitions();
	test_linked_switch_dropped();
	test_switch_held();
	test_linked_scenes_never_loop();
	test_config_per_canvas();
	test_relay_camera_on_program();
	test_relay_backup_that_is_off();
	test_relay_camera_that_is_starting();
	test_relay_going_back();
	test_relay_going_back_needs_pictures();
	test_relay_operator_wins();
	test_will_leave();
	test_failure_picture_at_once();
	test_failure_picture_next_to_a_dead_camera();
	test_failure_picture_again_at_once();
	test_failure_picture_on_the_backup();
	test_failure_picture_keeps_the_backup_ready();
	if (failures) {
		printf("%d check(s) failed\n", failures);
		return 1;
	}
	printf("ctd-failover-tests: all passed\n");
	return 0;
}
