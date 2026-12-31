/*
 * Auto-failover on dead feeds: the OBS side. See failover.h; the rules (and their tests) are failover-core.c.
 *
 * Threads:
 *   - "ctd-failover" checks twice a second, and at once when a failure picture appears: it reads the state of every
 *     camera (CTD Live Source, CTD Relay Feed, capture cards and other devices), and its picture for the ones that
 *     match pictures, once for both canvases; which watched sources each scene of each canvas shows; and each canvas's
 *     program scene. Then it asks the rules what to do. Only this thread touches `state`. Inside
 *     obs_enum_sources (OBS's global sources lock) it only takes a reference to each camera; their state is
 *     read after the lock is released. While failover is off for both canvases it reads no feeds at all, only what
 *     is on program (for the issues).
 *   - a switch is made on the UI thread (obs_queue_task, never waited for). Main: through the frontend, so it uses the
 *     current transition and, in Studio Mode, moves program and leaves preview alone. The vertical canvas: through
 *     its own switch (proc ctd_vertical_failover_switch, which is the canvas dock's SwitchScene), so it uses the
 *     vertical canvas's transition. The task looks at that canvas's program again first: if the operator cut
 *     somewhere else after the check, or the request is stale, nothing is switched or announced.
 *   - OBS's graphics thread looks for failure pictures, on every frame of a camera that is shown (failure-probe.c). It
 *     only wakes the thread above. A switch away from a failure picture is a hard cut (ctd_program_cut in CTD OBS's
 *     frontend, `cut` of the vertical canvas's switch): a fade would keep the picture on air for as long as it runs.
 *   - `config`, `pictures`, the status, the on-program lists and the linked scenes are shared, under `lock`. The lock is never
 *     held while calling into libobs.
 *
 * A CTD Relay Feed plays only while something shows it, and a capture card can be set to. Hidden, CTD Relay's own list says whether its camera sends. The
 * ones the rules are about to need (fo_keep_playing) are kept playing with a show reference of this file's own, taken
 * and given back by the thread (`kept`; weak references, so a source that is removed is not held).
 *
 * The vertical canvas is the canvas named "Vertical" (plugins/ctd-vertical-canvas makes one, whatever its docks).
 * Its scenes are always looked up in that canvas and main's in the main canvas, never by name across: the same name
 * can be a scene of each. It is read straight from libobs (its program is channel 0, like main's), and whether it is
 * switched on comes from ctd_vertical_get_enabled (an atomic read, any thread).
 *
 * Linked scenes are only ever read on the UI thread. A link lives in the main scene's settings, in an array the
 * vertical canvas plugin edits in place on the UI thread (obs_data has no lock for that), under the vertical
 * canvas's size, and the canvas's video comes and goes on the UI thread too. So each check asks the UI thread
 * (links_task, never waited for) to read every main scene's link, and uses what the last such task published under
 * `lock`: a list at most about one check old. A link set or taken away since then is caught where it matters: the
 * UI thread reads the link of the scene main is about to go to once more, right before switching, and holds the
 * switch back for one check when it isn't what the decision was made on (link_as_decided).
 */

#include "failover.h"
#include "failover-settings.h"
#include "failure-probe.h"
#include "ws-vendor.h"
#include "../multistream.h"

#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/bmem.h>
#include <util/darray.h>
#include <util/dstr.h>
#include <util/platform.h>
#include <util/threading.h>

#include <stdio.h>
#include <string.h>
#include <time.h>

#define CHECK_EVERY_MS 500
#define STARTUP_GRACE_MS 15000 /* after OBS starts or the scene collection changes: sources need to connect */
#define MAX_NESTING 8          /* scenes inside scenes */
#define SAVE_KEY "ctd-failover"
#define LIVE_SOURCE_ID "ctd_live_source"
#define RELAY_SOURCE_ID "ctd_relay_feed_source"
#define KEEP_PLAYING_MAX 16  /* cameras kept playing for the failover at once */
#define KEEP_PLAYING_MS 5000 /* and how long after they were last needed */

/* Capture cards, webcams and network cameras of OBS's own and DistroAV's sources: they have no CTD engine that says
 * how they are, so their picture is all there is to go by. */
static const char *const DEVICE_SOURCE_IDS[] = {
	"dshow_input",      /* Windows */
	"av_capture_input", /* macOS, and the two below */
	"macos-avcapture",
	"macos-avcapture-fast",
	"v4l2_input", /* Linux, and the one below */
	"pipewire-camera-source",
	"decklink-input",
	"aja_source",
	"ndi_source",
};

#define VERTICAL_CANVAS "Vertical"
#define VERTICAL_CANVAS_LEGACY "Aitum Vertical" /* until the vertical canvas renames it, as it loads */

struct sampled {
	char name[FO_NAME_MAX];
	bool has_signal;
	bool assumed;
	long frozen_ms;
	bool has_grid;
	uint8_t grid[FO_GRID_BYTES];
	bool failure_picture;
	bool can_match;
};

struct scene_view {
	char name[FO_NAME_MAX];
	char linked[FO_NAME_MAX]; /* a main scene: the vertical scene its link names, "" for none */
	DARRAY(char *) sources;
};

/* a main scene that has a link, and the vertical scene the link names */
struct scene_link {
	char scene[FO_NAME_MAX];
	char linked[FO_NAME_MAX];
};

static struct {
	pthread_mutex_t lock;
	pthread_t thread;
	os_event_t *wake; /* check now, or stop when `stopping` */
	volatile long stopping;
	bool running;
	bool lock_ready;       /* the lock outlives a failed start: readers may still come */
	volatile long reset;   /* forget what was seen and wait out the start-up grace */
	volatile long closing; /* OBS is exiting: no more switches */
	/* per canvas: the UI thread did not make the last switch asked for: forget it */
	volatile long skipped[FO_CANVASES];
	/* per canvas: it held that switch back for one check and nothing else happened: decide again */
	volatile long held[FO_CANVASES];
	volatile long links_asked; /* the UI thread has yet to read the linked scenes it was asked for */

	/* under lock */
	struct fo_config config;
	struct fp_store pictures; /* every camera's failure pictures */
	struct failover_status status;
	size_t on_program_count[FO_CANVASES];
	char on_program[FO_CANVASES][FO_MAX_SOURCES][FO_NAME_MAX];
	size_t leaves_count[FO_CANVASES]; /* of those, the ones it would leave (fo_leaves) */
	char leaves[FO_CANVASES][FO_MAX_SOURCES][FO_NAME_MAX];
	/* The main scenes' links to the vertical canvas, as the UI thread last read them (links_task). `links_wanted`:
	 * the checks are using them; when not, none are kept, and a task still on its way publishes nothing. */
	struct scene_link *links;
	size_t link_count;
	bool links_known;
	bool links_wanted;

	/* the thread's own */
	struct fo_state state;
	struct fo_config tick_config; /* too big for a stack */
	struct fp_store tick_pictures;
	struct {
		obs_weak_source_t *source;
		uint64_t until_ms;
	} kept[KEEP_PLAYING_MAX];
	size_t kept_count;
} fo;

static uint64_t now_ms(void)
{
	return os_gettime_ns() / 1000000;
}

static int64_t epoch_ms(void)
{
	struct timespec now;
	timespec_get(&now, TIME_UTC);
	return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

/* ------------------------------------------------------------- settings -- */

/* The scene collection is being saved (write ours into it) or was just loaded (read ours, or the defaults). */
static void save_cb(obs_data_t *save_data, bool saving, void *unused)
{
	UNUSED_PARAMETER(unused);
	static struct fo_config scratch; /* UI thread only; too big for a stack */
	if (saving) {
		failover_get_config(&scratch);
		struct fp_store pictures;
		failover_get_pictures(&pictures);
		if (failover_config_is_default(&scratch) && !pictures.count)
			return; /* untouched: no block in the collection, and the defaults on load */
		obs_data_t *data = failover_config_to_data(&scratch);
		failover_pictures_to_data(&pictures, data);
		fp_store_free(&pictures);
		obs_data_set_obj(save_data, SAVE_KEY, data);
		obs_data_release(data);
		return;
	}
	obs_data_t *data = obs_data_get_obj(save_data, SAVE_KEY);
	failover_config_from_data(&scratch, data);
	struct fp_store pictures = {0};
	failover_pictures_from_data(&pictures, data);
	obs_data_release(data);
	pthread_mutex_lock(&fo.lock);
	fo.config = scratch;
	pthread_mutex_unlock(&fo.lock);
	failover_set_pictures(&pictures);
	os_atomic_set_long(&fo.reset, 1);
}

void failover_get_config(struct fo_config *out)
{
	if (!fo.lock_ready) {
		fo_config_defaults(out);
		return;
	}
	pthread_mutex_lock(&fo.lock);
	*out = fo.config;
	pthread_mutex_unlock(&fo.lock);
}

void failover_set_config(const struct fo_config *in)
{
	if (!fo.lock_ready)
		return;
	pthread_mutex_lock(&fo.lock);
	fo.config = *in;
	fo_config_sanitize(&fo.config);
	pthread_mutex_unlock(&fo.lock);
}

void failover_get_pictures(struct fp_store *out)
{
	memset(out, 0, sizeof(*out));
	if (!fo.lock_ready)
		return;
	pthread_mutex_lock(&fo.lock);
	fp_store_copy(out, &fo.pictures);
	pthread_mutex_unlock(&fo.lock);
}

void failover_set_pictures(struct fp_store *in)
{
	struct fp_store old = *in;
	if (fo.lock_ready) {
		pthread_mutex_lock(&fo.lock);
		old = fo.pictures;
		fo.pictures = *in;
		pthread_mutex_unlock(&fo.lock);
	}
	fp_store_free(&old);
	memset(in, 0, sizeof(*in));
}

void failover_get_status(struct failover_status *out)
{
	memset(out, 0, sizeof(*out));
	if (!fo.lock_ready)
		return;
	pthread_mutex_lock(&fo.lock);
	*out = fo.status;
	pthread_mutex_unlock(&fo.lock);
}

#define LEAVE_WAIT_MAX_MS 10000 /* a longer wait is there to sit a loss out: viewers should see what is going on */
#define LEAVE_MARGIN_MS   3000  /* two checks, a transition, and a busy computer */

int failover_leaves_in_ms(const char *source)
{
	if (!fo.lock_ready)
		return 0;
	pthread_mutex_lock(&fo.lock);
	bool leaves = false;
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		for (size_t i = 0; i < fo.leaves_count[canvas] && !leaves; i++)
			leaves = strcmp(fo.leaves[canvas][i], source) == 0;
	}
	const int wait = fo.config.delay_ms;
	pthread_mutex_unlock(&fo.lock);
	return leaves && wait <= LEAVE_WAIT_MAX_MS ? wait + LEAVE_MARGIN_MS : 0;
}

bool failover_source_seen(const char *source, struct failover_seen *out)
{
	memset(out, 0, sizeof(*out));
	if (!fo.lock_ready)
		return false;
	pthread_mutex_lock(&fo.lock);
	for (size_t i = 0; i < fo.on_program_count[FO_MAIN] && !out->on_main; i++)
		out->on_main = strcmp(fo.on_program[FO_MAIN][i], source ? source : "") == 0;
	for (size_t i = 0; i < fo.on_program_count[FO_VERTICAL] && !out->on_vertical; i++)
		out->on_vertical = strcmp(fo.on_program[FO_VERTICAL][i], source ? source : "") == 0;
	if (out->on_main)
		snprintf(out->scene, sizeof(out->scene), "%s", fo.status.program);
	if (out->on_vertical)
		snprintf(out->vertical_scene, sizeof(out->vertical_scene), "%s", fo.status.vertical_program);
	pthread_mutex_unlock(&fo.lock);
	return out->on_main || out->on_vertical;
}

/* ---------------------------------------------------- the vertical canvas -- */

/* The vertical canvas, or NULL: a reference the caller releases. Any thread. */
static obs_canvas_t *vertical_canvas(void)
{
	obs_canvas_t *canvas = obs_get_canvas_by_name(VERTICAL_CANVAS);
	if (!canvas)
		canvas = obs_get_canvas_by_name(VERTICAL_CANVAS_LEGACY);
	if (canvas && obs_canvas_removed(canvas)) {
		obs_canvas_release(canvas);
		canvas = NULL;
	}
	return canvas;
}

/* The vertical canvas's own on/off switch (proc ctd_vertical_get_enabled: an atomic read, any thread). found: there
 * is a vertical canvas plugin that has the switch. */
static bool vertical_switched_on(bool *found)
{
	calldata_t cd = {0};
	const bool called = proc_handler_call(obs_get_proc_handler(), "ctd_vertical_get_enabled", &cd);
	const bool on = called && calldata_bool(&cd, "enabled");
	calldata_free(&cd);
	if (found)
		*found = called;
	return on;
}

static bool count_scene(void *param, obs_source_t *source)
{
	if (!obs_source_is_group(source))
		++*(size_t *)param;
	return true;
}

/* canvas: the vertical canvas when there is one (a reference for the caller), whatever the answer */
static enum failover_vertical vertical_state(obs_canvas_t **canvas)
{
	bool found = false;
	const bool on = vertical_switched_on(&found);
	*canvas = found ? vertical_canvas() : NULL;
	if (!*canvas)
		return FAILOVER_VERTICAL_MISSING;
	if (!on)
		return FAILOVER_VERTICAL_OFF;
	size_t scenes = 0;
	obs_canvas_enum_scenes(*canvas, count_scene, &scenes);
	return scenes ? FAILOVER_VERTICAL_READY : FAILOVER_VERTICAL_NO_SCENES;
}

enum failover_vertical failover_vertical_state(void)
{
	obs_canvas_t *canvas = NULL;
	const enum failover_vertical state = vertical_state(&canvas);
	obs_canvas_release(canvas);
	return state;
}

struct scene_names {
	void (*found)(void *param, const char *name);
	void *param;
};

static bool name_scene(void *param, obs_source_t *source)
{
	const struct scene_names *names = param;
	const char *name = obs_source_get_name(source);
	if (!obs_source_is_group(source) && name && *name)
		names->found(names->param, name);
	return true;
}

void failover_vertical_scenes(void (*found)(void *param, const char *name), void *param)
{
	obs_canvas_t *canvas = vertical_canvas();
	if (!canvas)
		return;
	struct scene_names names = {found, param};
	obs_canvas_enum_scenes(canvas, name_scene, &names);
	obs_canvas_release(canvas);
}

/* --------------------------------------------------------- linked scenes -- */

/* UI thread only (the canvas's video is made and removed there, and obs_canvas_get_video_info takes no lock): the
 * size of the vertical canvas, which is what a main scene's link to it is stored under. false while the vertical
 * canvas is off or has no video: nothing follows a link then. */
static bool vertical_link_size(uint32_t *width, uint32_t *height)
{
	*width = *height = 0;
	if (os_atomic_load_long(&fo.closing) || !vertical_switched_on(NULL))
		return false;
	obs_canvas_t *canvas = vertical_canvas();
	struct obs_video_info ovi;
	if (canvas && obs_canvas_has_video(canvas) && obs_canvas_get_video_info(canvas, &ovi)) {
		*width = ovi.base_width;
		*height = ovi.base_height;
	}
	obs_canvas_release(canvas);
	return *width && *height;
}

/* UI thread only: the vertical canvas plugin edits this array in place there. The vertical scene a main scene pulls
 * along, as that plugin stores it in the main scene's settings: "canvas": [{ "width", "height", "scene" }], one
 * entry per canvas size. */
static void read_link(obs_source_t *scene, uint32_t width, uint32_t height, char *out, size_t size)
{
	out[0] = '\0';
	obs_data_t *settings = obs_source_get_settings(scene);
	obs_data_array_t *links = obs_data_get_array(settings, "canvas");
	const size_t count = links ? obs_data_array_count(links) : 0;
	for (size_t i = 0; i < count && !*out; i++) {
		obs_data_t *link = obs_data_array_item(links, i);
		if (obs_data_get_int(link, "width") == (long long)width &&
		    obs_data_get_int(link, "height") == (long long)height)
			snprintf(out, size, "%s", obs_data_get_string(link, "scene"));
		obs_data_release(link);
	}
	obs_data_array_release(links);
	obs_data_release(settings);
}

struct link_walk {
	DARRAY(struct scene_link) found;
	uint32_t width;
	uint32_t height;
};

static bool collect_link(void *param, obs_source_t *source)
{
	struct link_walk *walk = param;
	const char *name = obs_source_get_name(source);
	char linked[FO_NAME_MAX];
	if (!obs_scene_from_source(source) || !name || !*name)
		return true;
	read_link(source, walk->width, walk->height, linked, sizeof(linked));
	if (*linked) {
		struct scene_link *link = da_push_back_new(walk->found);
		snprintf(link->scene, sizeof(link->scene), "%s", name);
		snprintf(link->linked, sizeof(link->linked), "%s", linked);
	}
	return true;
}

/* The list for the checks to come (count 0: no scene has a link). Not kept if the checks stopped using links while
 * it was being read. */
static void publish_links(struct scene_link *links, size_t count)
{
	struct scene_link *old = links;
	pthread_mutex_lock(&fo.lock);
	if (fo.links_wanted) {
		old = fo.links;
		fo.links = links;
		fo.link_count = count;
		fo.links_known = true;
	}
	pthread_mutex_unlock(&fo.lock);
	bfree(old);
}

/* UI thread: every main scene's link to the vertical canvas, for the checks to come. */
static void links_task(void *unused)
{
	UNUSED_PARAMETER(unused);
	struct link_walk walk = {0};
	da_init(walk.found);
	pthread_mutex_lock(&fo.lock);
	const bool wanted = fo.links_wanted;
	pthread_mutex_unlock(&fo.lock);
	/* scenes going away (another collection, OBS closing): their links are of no use to anyone */
	if (wanted && !os_atomic_load_long(&fo.closing)) {
		if (vertical_link_size(&walk.width, &walk.height))
			obs_enum_scenes(collect_link, &walk); /* the main canvas's own */
		publish_links(walk.found.array, walk.found.num);
	}
	os_atomic_set_long(&fo.links_asked, 0);
}

/* The checks use links from now on, or no longer do. When they don't, none are kept: nothing stale is there when
 * they start again, or after another scene collection has loaded. */
static void want_links(bool wanted)
{
	struct scene_link *old = NULL;
	pthread_mutex_lock(&fo.lock);
	fo.links_wanted = wanted;
	if (!wanted) {
		old = fo.links;
		fo.links = NULL;
		fo.link_count = 0;
		fo.links_known = false;
	}
	pthread_mutex_unlock(&fo.lock);
	bfree(old);
}

/* --------------------------------------------------------------- reading -- */

static bool is_live_source(obs_source_t *source)
{
	const char *id = obs_source_get_unversioned_id(source);
	return id && strcmp(id, LIVE_SOURCE_ID) == 0;
}

/* Is it one, whatever its id's version: a camera from CTD Relay */
static bool is_relay_source(obs_source_t *source)
{
	const char *id = obs_source_get_unversioned_id(source);
	return id && strcmp(id, RELAY_SOURCE_ID) == 0;
}

bool failover_is_device(obs_source_t *source)
{
	const char *id = obs_source_get_unversioned_id(source);
	for (size_t i = 0; id && i < sizeof(DEVICE_SOURCE_IDS) / sizeof(*DEVICE_SOURCE_IDS); i++) {
		if (strcmp(id, DEVICE_SOURCE_IDS[i]) == 0)
			return true;
	}
	return false;
}

bool failover_is_camera(obs_source_t *source)
{
	return is_live_source(source) || is_relay_source(source) || failover_is_device(source);
}

static bool read_grid(obs_source_t *source, uint8_t grid[FO_GRID_BYTES])
{
	calldata_t cd = {0};
	calldata_set_ptr(&cd, "grid", grid);
	const bool ok = proc_handler_call(obs_source_get_proc_handler(source), "get_picture_grid", &cd) &&
			calldata_bool(&cd, "ok");
	calldata_free(&cd);
	return ok;
}

struct collected {
	DARRAY(obs_source_t *) sources; /* references taken under OBS's sources lock, read after it */
	DARRAY(struct sampled) samples;
	const struct fo_config *config;
	const struct fp_store *pictures;
	/* What the frame-by-frame look says is used. `look`: where it says nothing (failover is off), look now. */
	bool look;
};

/* one canvas's scenes; the main canvas's with their links to the vertical canvas, from the UI thread's list */
struct collected_scenes {
	DARRAY(struct scene_view) scenes;
	const struct scene_link *links; /* NULL: no links are used */
	size_t link_count;
};

/* inside obs_enum_sources (OBS's global sources lock): a reference and nothing else */
static bool collect_source(void *param, obs_source_t *source)
{
	struct collected *all = param;
	if (!failover_is_camera(source))
		return true;
	obs_source_t *ref = obs_source_get_ref(source);
	if (ref)
		da_push_back(all->sources, &ref);
	return true;
}

/* The camera's failure pictures, bars and frozen picture, as far as the rules ask for them. */
static void sample_picture(struct collected *all, obs_source_t *source, struct sampled *s, bool device)
{
	const struct fp_camera *camera = fp_store_find(all->pictures, s->name);
	struct fo_rule rule;
	if (!fo_rule_for(all->config, s->name, &rule))
		return;
	s->can_match = camera != NULL;
	if (!s->has_signal || s->assumed || (!camera && !(device && (rule.on_bars || rule.on_frozen))))
		return;
	struct fp_seen seen = {0};
	bool known = failure_probe_seen(source, &seen);
	if (!known && all->look) {
		uint8_t picture[FP_BYTES];
		known = failure_probe_look(source, picture, seen.luma);
		for (size_t i = 0; known && camera && i < camera->count; i++)
			seen.matches = seen.matches || fp_matches(camera->pictures[i], picture);
	}
	if (!known)
		return;
	s->failure_picture = seen.matches;
	if (!device)
		return; /* the engine knows the rest better */
	s->frozen_ms = seen.frozen_ms;
	s->has_grid = true;
	memcpy(s->grid, seen.luma, sizeof(s->grid));
}

/* A capture card or another device: all there is to see is whether it has a picture, and what is on it. */
static void sample_device(struct collected *all, obs_source_t *source)
{
	struct sampled *s = da_push_back_new(all->samples);
	snprintf(s->name, sizeof(s->name), "%s", obs_source_get_name(source));
	const bool picture = obs_source_get_width(source) && obs_source_get_height(source);
	/* one that is set to switch off while nothing shows it has no picture then, and is taken to be fine */
	s->assumed = !picture && !obs_source_showing(source);
	s->has_signal = picture || s->assumed;
	sample_picture(all, source, s, true);
}

/* after the lock: the feed's state, and its picture when a rule looks at pictures */
static void sample_source(struct collected *all, obs_source_t *source)
{
	const char *name = obs_source_get_name(source);
	if (!name || !*name)
		return;
	if (failover_is_device(source)) {
		sample_device(all, source);
		return;
	}
	calldata_t cd = {0};
	if (proc_handler_call(obs_source_get_proc_handler(source), "get_feed", &cd)) {
		obs_data_t *json = obs_data_create_from_json(calldata_string(&cd, "json"));
		if (json) {
			const char *state = obs_data_get_string(json, "state");
			const bool relay = is_relay_source(source);
			const bool showing = strcmp(state, "DISCONNECTED") != 0;
			/* H17: disconnected on purpose (or not started): not a dead feed, and not watched. A CTD Relay
			 * Feed says DISCONNECTED while nothing shows it, which is no one's purpose. */
			const bool off = strcmp(state, "STOPPED") == 0 || (!relay && !showing);
			if (!off) {
				struct sampled *s = da_push_back_new(all->samples);
				snprintf(s->name, sizeof(s->name), "%s", name);
				/* STALLED is a gap that may still close; the engine calls it NO_SIGNAL soon after */
				const bool live = strcmp(state, "LIVE") == 0 || strcmp(state, "STALLED") == 0;
				s->has_signal = live;
				if (relay) {
					struct fo_sample is = {0};
					fo_sample_relay(&is, showing, live, (long)obs_data_get_int(json, "startingMs"),
							ms_feed_online(obs_data_get_string(json, "profile"),
								       obs_data_get_string(json, "feed")));
					s->has_signal = is.has_signal;
					s->assumed = is.assumed;
				}
				s->frozen_ms = (long)obs_data_get_int(json, "frozenMs");
				/* its picture only when a rule looks at pictures (most never do) */
				struct fo_rule rule;
				if (live && fo_rule_for(all->config, s->name, &rule) &&
				    (rule.on_bars || rule.has_reference))
					s->has_grid = read_grid(source, s->grid);
				sample_picture(all, source, s, false);
			}
			obs_data_release(json);
		}
	}
	calldata_free(&cd);
}

struct walk {
	struct scene_view *view;
	int depth;
};

/* the watched sources visible in a scene, through groups and nested scenes */
static bool walk_item(obs_scene_t *scene, obs_sceneitem_t *item, void *param)
{
	UNUSED_PARAMETER(scene);
	struct walk *walk = param;
	if (!obs_sceneitem_visible(item))
		return true;
	obs_source_t *source = obs_sceneitem_get_source(item);
	if (!source)
		return true;
	if (obs_sceneitem_is_group(item)) {
		obs_sceneitem_group_enum_items(item, walk_item, walk);
		return true;
	}
	obs_scene_t *nested = obs_scene_from_source(source);
	if (nested) {
		if (walk->depth < MAX_NESTING) {
			walk->depth++;
			obs_scene_enum_items(nested, walk_item, walk);
			walk->depth--;
		}
		return true;
	}
	if (!failover_is_camera(source))
		return true;
	const char *name = obs_source_get_name(source);
	if (!name || !*name)
		return true;
	for (size_t i = 0; i < walk->view->sources.num; i++) {
		if (strcmp(walk->view->sources.array[i], name) == 0)
			return true;
	}
	char *copy = bstrdup(name);
	da_push_back(walk->view->sources, &copy);
	return true;
}

static bool count_live_source(void *param, obs_source_t *source)
{
	if (is_live_source(source))
		++*(size_t *)param;
	return true;
}

static bool collect_scene(void *param, obs_source_t *source)
{
	struct collected_scenes *all = param;
	obs_scene_t *scene = obs_scene_from_source(source);
	const char *name = obs_source_get_name(source);
	if (!scene || !name || !*name)
		return true;
	struct scene_view *view = da_push_back_new(all->scenes);
	snprintf(view->name, sizeof(view->name), "%s", name);
	for (size_t i = 0; i < all->link_count; i++) {
		if (strcmp(all->links[i].scene, name) == 0) {
			snprintf(view->linked, sizeof(view->linked), "%s", all->links[i].linked);
			break;
		}
	}
	da_init(view->sources);
	struct walk walk = {view, 0};
	obs_scene_enum_items(scene, walk_item, &walk);
	return true;
}

static void free_scenes(struct collected_scenes *all)
{
	for (size_t i = 0; i < all->scenes.num; i++) {
		struct scene_view *v = &all->scenes.array[i];
		for (size_t k = 0; k < v->sources.num; k++)
			bfree(v->sources.array[k]);
		da_free(v->sources);
	}
	da_free(all->scenes);
}

/* A canvas's program scene: what channel 0 shows, through its transition (a transition counts from its start).
 * channel: a reference this takes over. transitioning: that transition is still running. */
static void program_of(obs_source_t *channel, char *out, size_t size, bool *transitioning)
{
	out[0] = '\0';
	if (transitioning)
		*transitioning = false;
	obs_source_t *source = channel;
	if (source && obs_source_get_type(source) == OBS_SOURCE_TYPE_TRANSITION) {
		if (transitioning) {
			/* A transition has a scene it is going to for as long as it runs, and libobs hands that out
			 * under the transition's own lock (obs_transition_get_time reads without it). */
			obs_source_t *to = obs_transition_get_source(source, OBS_TRANSITION_SOURCE_B);
			*transitioning = to != NULL;
			obs_source_release(to);
		}
		obs_source_t *active = obs_transition_get_active_source(source);
		obs_source_release(source);
		source = active;
	}
	if (source && obs_scene_from_source(source))
		snprintf(out, size, "%s", obs_source_get_name(source));
	obs_source_release(source);
}

/* the main canvas's program scene */
static void program_scene(char *out, size_t size, bool *transitioning)
{
	program_of(obs_get_output_source(0), out, size, transitioning);
}

/* the vertical canvas's program scene */
static void vertical_program_scene(obs_canvas_t *canvas, char *out, size_t size)
{
	program_of(canvas ? obs_canvas_get_channel(canvas, 0) : NULL, out, size, NULL);
}

bool failover_capture_picture(const char *source_name, uint8_t out[FP_BYTES])
{
	uint8_t luma[FO_GRID_BYTES];
	obs_source_t *source = obs_get_source_by_name(source_name ? source_name : "");
	const bool ok = source && failover_is_camera(source) && failure_probe_look(source, out, luma);
	obs_source_release(source);
	return ok;
}

void failover_scenes(enum fo_canvas canvas,
		     void (*found)(void *param, const char *name, const char *const *cameras, size_t count),
		     void *param)
{
	struct collected_scenes all = {0};
	if (canvas == FO_VERTICAL) {
		obs_canvas_t *vertical = vertical_canvas();
		if (vertical)
			obs_canvas_enum_scenes(vertical, collect_scene, &all);
		obs_canvas_release(vertical);
	} else {
		obs_enum_scenes(collect_scene, &all);
	}
	for (size_t i = 0; i < all.scenes.num; i++) {
		const struct scene_view *v = &all.scenes.array[i];
		found(param, v->name, (const char *const *)v->sources.array, v->sources.num);
	}
	free_scenes(&all);
}

static struct fo_sample to_rules(const struct sampled *s)
{
	const struct fo_sample sample = {
		.source = s->name,
		.has_signal = s->has_signal,
		.frozen_ms = s->frozen_ms,
		.grid = s->has_grid ? s->grid : NULL,
		.assumed = s->assumed,
		.failure_picture = s->failure_picture,
		.can_match = s->can_match,
	};
	return sample;
}

void failover_cameras(void (*found)(void *param, const struct failover_camera *camera), void *param)
{
	struct fo_config *config = bmalloc(sizeof(*config)); /* too big for a stack */
	failover_get_config(config);
	struct fp_store pictures;
	failover_get_pictures(&pictures);
	struct collected all;
	da_init(all.sources);
	da_init(all.samples);
	all.config = config;
	all.pictures = &pictures;
	all.look = true;
	obs_enum_sources(collect_source, &all);
	for (size_t i = 0; i < all.sources.num; i++) {
		obs_source_t *source = all.sources.array[i];
		struct failover_camera camera = {0};
		snprintf(camera.name, sizeof(camera.name), "%s", obs_source_get_name(source));
		camera.relay = is_relay_source(source);
		camera.device = failover_is_device(source);
		const size_t before = all.samples.num;
		sample_source(&all, source);
		if (all.samples.num > before) {
			const struct sampled *s = &all.samples.array[before];
			const struct fo_sample sample = to_rules(s);
			camera.reason = fo_classify(config, &sample);
			camera.health = !s->has_signal || camera.reason != FO_OK ? FAILOVER_CAMERA_DOWN
					: s->assumed                             ? FAILOVER_CAMERA_READY
										 : FAILOVER_CAMERA_LIVE;
		}
		if (*camera.name)
			found(param, &camera);
		obs_source_release(source);
	}
	da_free(all.sources);
	da_free(all.samples);
	fp_store_free(&pictures);
	bfree(config);
}

/* --------------------------------------------------------- keep playing -- */

/* the failover thread, or after it has ended: stops keeping entry i playing */
static void stop_keeping(size_t i)
{
	/* a source that is already destroyed took its show references with it */
	obs_source_t *source = obs_weak_source_get_source(fo.kept[i].source);
	if (source) {
		obs_source_dec_showing(source);
		obs_source_release(source);
	}
	obs_weak_source_release(fo.kept[i].source);
	fo.kept[i] = fo.kept[--fo.kept_count];
}

static void stop_keeping_all(void)
{
	while (fo.kept_count)
		stop_keeping(fo.kept_count - 1);
}

/* These play from now on until a few seconds after they were last asked for. A CTD Live Source plays all the time. */
static void keep_playing(const char *const *names, size_t count, uint64_t now)
{
	for (size_t i = 0; i < count; i++) {
		obs_source_t *source = obs_get_source_by_name(names[i]);
		size_t at = 0;
		while (source && at < fo.kept_count && !obs_weak_source_references_source(fo.kept[at].source, source))
			at++;
		if (source && at == fo.kept_count && at < KEEP_PLAYING_MAX && failover_is_camera(source) &&
		    !is_live_source(source)) {
			obs_source_inc_showing(source);
			fo.kept[at].source = obs_source_get_weak_source(source);
			fo.kept_count++;
		}
		if (source && at < fo.kept_count)
			fo.kept[at].until_ms = now + KEEP_PLAYING_MS;
		obs_source_release(source);
	}
	for (size_t i = fo.kept_count; i-- > 0;) {
		if (now >= fo.kept[i].until_ms)
			stop_keeping(i);
	}
}

/* ------------------------------------------------------------- switching -- */

static const char *title_key(const struct fo_decision *d)
{
	if (d->action == FO_RETURN)
		return "Failover.Event.Return";
	switch (d->reason) {
	case FO_BARS:
		return "Failover.Event.Bars";
	case FO_IMAGE_MATCH:
		return "Failover.Event.Picture";
	case FO_FROZEN:
		return "Failover.Event.Frozen";
	case FO_SIGNAL_LOST:
	case FO_OK:
		break;
	}
	return "Failover.Event.SignalLost";
}

/* the log, obs-websocket, the webhook and CTD Relay hear about every switch (Relay API 1.12: obs.failover); "canvas"
 * says which canvas moved */
static void announce(const struct fo_decision *d)
{
	struct dstr title = {0};
	dstr_printf(&title, obs_module_text(title_key(d)), d->to, d->source);
	if (d->canvas == FO_VERTICAL) {
		/* the same words as for main, with which canvas in front */
		struct dstr named = {0};
		dstr_printf(&named, obs_module_text("Failover.Event.Vertical"), title.array);
		dstr_free(&title);
		title = named;
	}
	const int level = d->action == FO_RETURN ? LOG_INFO : LOG_WARNING;
	if (*d->linked)
		blog(level, "[CTD] failover: %s (from \"%s\"; that scene's link takes the vertical canvas to \"%s\")",
		     title.array, d->from, d->linked);
	else
		blog(level, "[CTD] failover: %s (from \"%s\")", title.array, d->from);
	obs_data_t *data = obs_data_create();
	obs_data_set_string(data, "canvas", fo_canvas_name(d->canvas));
	obs_data_set_string(data, "from", d->from);
	obs_data_set_string(data, "to", d->to);
	obs_data_set_string(data, "source", d->source);
	obs_data_set_string(data, "reason", fo_reason_name(d->reason));
	obs_data_set_string(data, "mode", fo_decision_mode(d));
	obs_data_set_string(data, "title", title.array);
	ws_vendor_emit("FailoverTriggered", data);
	ms_post_event("obs.failover", data);
	obs_data_release(data);
	pthread_mutex_lock(&fo.lock);
	snprintf(fo.status.last, sizeof(fo.status.last), "%s", title.array);
	fo.status.last_at_ms = epoch_ms();
	pthread_mutex_unlock(&fo.lock);
	dstr_free(&title);
}

#define SWITCH_STALE_MS FO_COOLDOWN_MS /* a switch the UI thread gets to later than this is no longer the right one */

struct switch_request {
	struct fo_decision decision;
	uint64_t queued_ms;
};

#define MAX_HOLDS 2 /* checks in a row a main switch may be held back for a link that just changed */

enum switched { SWITCH_MADE, SWITCH_SKIPPED, SWITCH_HELD };

/* The checks both canvases share. The operator wins: if the canvas's program is no longer the scene the check saw
 * (they cut somewhere else in the meantime), the scene is gone, or the request waited too long, nothing is switched. */
static bool still_wanted(const struct switch_request *request, const char *program, bool scene_exists)
{
	const struct fo_decision *d = &request->decision;
	const char *where = d->canvas == FO_VERTICAL ? "the vertical canvas" : "program";
	const uint64_t waited = now_ms() - request->queued_ms;
	if (strcmp(program, d->from) != 0)
		blog(LOG_INFO, "[CTD] failover: not switching %s to \"%s\": it moved to \"%s\" first", where, d->to,
		     program);
	else if (waited > SWITCH_STALE_MS)
		blog(LOG_INFO, "[CTD] failover: not switching %s to \"%s\": the request waited %llu ms", where, d->to,
		     (unsigned long long)waited);
	else if (!scene_exists)
		blog(LOG_INFO, "[CTD] failover: not switching %s to \"%s\": the scene is gone", where, d->to);
	else
		return true;
	return false;
}

/* UI thread. The check decided with a list of links that is up to about one check old. If the link of the scene main
 * is about to go to was set, changed or taken away since, the vertical canvas would be pulled somewhere the rules
 * didn't reckon with (or not pulled, when they left the move to the link). So the link is read once more here, where
 * it can't change before the switch, and a switch decided on another link is held back: the next check has the new
 * list (links_task runs before this) and decides again. `d->linked` is what the rules took the link to be: a link
 * only counts when the vertical canvas is on and has the scene it names. Only while the vertical canvas's failover
 * is on, and never more than MAX_HOLDS checks in a row: main's failover is not to wait on the vertical canvas. */
static bool link_as_decided(const struct fo_decision *d, obs_source_t *scene)
{
	static int holds; /* UI thread only */
	pthread_mutex_lock(&fo.lock);
	const bool matters = fo.config.canvas[FO_VERTICAL].enabled;
	pthread_mutex_unlock(&fo.lock);
	char now[FO_NAME_MAX] = "";
	uint32_t width, height;
	if (matters && vertical_link_size(&width, &height)) {
		read_link(scene, width, height, now, sizeof(now));
		obs_canvas_t *canvas = vertical_canvas();
		obs_scene_t *named = canvas && *now ? obs_canvas_get_scene_by_name(canvas, now) : NULL;
		if (!named)
			now[0] = '\0'; /* a link to no scene the vertical canvas has pulls nothing */
		obs_scene_release(named);
		obs_canvas_release(canvas);
	}
	if (!matters || strcmp(now, d->linked) == 0) {
		holds = 0;
		return true;
	}
	if (holds >= MAX_HOLDS) {
		blog(LOG_WARNING,
		     "[CTD] failover: switching program to \"%s\" although its link to the vertical canvas keeps "
		     "changing (\"%s\", decided on \"%s\")",
		     d->to, now, d->linked);
		holds = 0;
		return true;
	}
	holds++;
	blog(LOG_INFO,
	     "[CTD] failover: not switching program to \"%s\" yet: its link to the vertical canvas just changed "
	     "(\"%s\", decided on \"%s\"); deciding again",
	     d->to, now, d->linked);
	return false;
}

/* A hard cut: CTD OBS's frontend sets the scene without its transition. false: it can't right now (Studio Mode, while a
 * transition runs). */
static bool cut_main(obs_source_t *scene)
{
	calldata_t cd = {0};
	calldata_set_string(&cd, "scene", obs_source_get_name(scene));
	const bool called = proc_handler_call(obs_get_proc_handler(), "ctd_program_cut", &cd);
	const bool cut = called && calldata_bool(&cd, "success");
	if (called && !cut)
		blog(LOG_INFO, "[CTD] failover: not cutting program to \"%s\": %s", obs_source_get_name(scene),
		     calldata_string(&cd, "error"));
	calldata_free(&cd);
	if (!called) {
		obs_frontend_set_current_scene(scene); /* not CTD OBS's own frontend: with its transition, then */
		return true;
	}
	return cut;
}

/* UI thread. false: the vertical canvas plugin has no such call */
static bool vertical_switch(const char *scene, bool cut, bool *switched)
{
	calldata_t cd = {0};
	calldata_set_string(&cd, "scene", scene);
	calldata_set_bool(&cd, "cut", cut);
	const bool called = proc_handler_call(obs_get_proc_handler(), "ctd_vertical_failover_switch", &cd);
	*switched = called && calldata_bool(&cd, "switched");
	calldata_free(&cd);
	return called;
}

/* Main: through the frontend, so it is the operator's own kind of cut (current transition; in Studio Mode program
 * moves and preview stays), except when a failure picture is on air: then a hard cut. */
static enum switched switch_main(const struct switch_request *request)
{
	const struct fo_decision *d = &request->decision;
	char program[FO_NAME_MAX];
	program_scene(program, sizeof(program), NULL);
	obs_source_t *scene = obs_get_source_by_name(d->to); /* an input, or a scene of the main canvas */
	enum switched result = SWITCH_SKIPPED;
	if (still_wanted(request, program, scene && obs_source_is_scene(scene)))
		result = link_as_decided(d, scene) ? SWITCH_MADE : SWITCH_HELD;
	if (result == SWITCH_MADE && !d->cut)
		obs_frontend_set_current_scene(scene);
	else if (result == SWITCH_MADE && !cut_main(scene))
		result = SWITCH_HELD; /* decided again at the next check */
	if (result == SWITCH_MADE && d->cut && *d->linked) {
		/* The link would move the vertical canvas with its own transition, a moment from now. It goes there now
		 * and with a hard cut too, or the failure picture stays on air there; the link then finds it done. */
		bool switched;
		vertical_switch(d->linked, true, &switched);
	}
	obs_source_release(scene);
	return result;
}

/* The vertical canvas: through its own switch, the one its Scenes list uses, so with its own transition. The scene
 * is looked up in the vertical canvas only. Nothing here waits: this is the UI thread, where that proc runs. */
static bool switch_vertical(const struct switch_request *request)
{
	const struct fo_decision *d = &request->decision;
	obs_canvas_t *canvas = NULL;
	if (vertical_state(&canvas) != FAILOVER_VERTICAL_READY) {
		blog(LOG_INFO, "[CTD] failover: not switching the vertical canvas to \"%s\": it is off or gone", d->to);
		obs_canvas_release(canvas);
		return false;
	}
	char program[FO_NAME_MAX];
	vertical_program_scene(canvas, program, sizeof(program));
	obs_scene_t *scene = obs_canvas_get_scene_by_name(canvas, d->to);
	bool switched = still_wanted(request, program, scene != NULL);
	obs_scene_release(scene);
	obs_canvas_release(canvas);
	if (!switched)
		return false;
	const bool called = vertical_switch(d->to, d->cut, &switched);
	if (!called)
		blog(LOG_WARNING,
		     "[CTD] failover: not switching the vertical canvas to \"%s\": it has no "
		     "ctd_vertical_failover_switch (an older vertical canvas)",
		     d->to);
	else if (!switched)
		blog(LOG_INFO, "[CTD] failover: the vertical canvas did not switch to \"%s\"", d->to);
	return switched;
}

/* UI thread. A switch that isn't made is not announced, and the failover thread forgets it and looks again. */
static void switch_task(void *param)
{
	struct switch_request *request = param;
	const struct fo_decision *d = &request->decision;
	if (!os_atomic_load_long(&fo.closing)) {
		enum switched result;
		if (d->canvas == FO_VERTICAL)
			result = switch_vertical(request) ? SWITCH_MADE : SWITCH_SKIPPED;
		else
			result = switch_main(request);
		if (result == SWITCH_MADE)
			announce(d);
		else
			os_atomic_set_long(result == SWITCH_HELD ? &fo.held[d->canvas] : &fo.skipped[d->canvas], 1);
	}
	bfree(request);
}

/* ---------------------------------------------------------------- thread -- */

/* what the rules get to see of one canvas's scenes; `on_air` is the one on program */
static void scenes_for_rules(const struct collected_scenes *all, const char *program, struct fo_scene **out,
			     const struct scene_view **on_air)
{
	*on_air = NULL;
	*out = all->scenes.num ? bzalloc(sizeof(**out) * all->scenes.num) : NULL;
	for (size_t i = 0; i < all->scenes.num; i++) {
		const struct scene_view *v = &all->scenes.array[i];
		(*out)[i].name = v->name;
		(*out)[i].sources = (const char *const *)v->sources.array;
		(*out)[i].source_count = v->sources.num;
		(*out)[i].linked = v->linked;
		if (strcmp(v->name, program) == 0)
			*on_air = v;
	}
}

/* The graphics thread is told which cameras to look at, and what for. */
static void watch_pictures(const struct collected *all)
{
	DARRAY(struct fp_watch) list;
	da_init(list);
	for (size_t i = 0; i < all->sources.num; i++) {
		obs_source_t *source = all->sources.array[i];
		const char *name = obs_source_get_name(source);
		struct fo_rule rule;
		if (!name || !fo_rule_for(all->config, name, &rule))
			continue;
		const struct fp_watch watch = {source, fp_store_find(all->pictures, name)};
		if (watch.camera || (failover_is_device(source) && (rule.on_bars || rule.on_frozen)))
			da_push_back(list, &watch);
	}
	failure_probe_watch(list.array, list.num);
	da_free(list);
}

static void check(void)
{
	const uint64_t now = now_ms();
	pthread_mutex_lock(&fo.lock);
	fo.tick_config = fo.config;
	fp_store_free(&fo.tick_pictures);
	if (fo_config_enabled(&fo.tick_config))
		fp_store_copy(&fo.tick_pictures, &fo.pictures);
	pthread_mutex_unlock(&fo.lock);
	if (os_atomic_set_long(&fo.reset, 0)) {
		fo_state_init(&fo.state);
		fo_state_quiet(&fo.state, now, STARTUP_GRACE_MS);
	}
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		if (os_atomic_set_long(&fo.skipped[canvas], 0))
			fo_dropped(&fo.state, (enum fo_canvas)canvas); /* the last switch there wasn't made */
		if (os_atomic_set_long(&fo.held[canvas], 0))
			fo_held(&fo.state, (enum fo_canvas)canvas); /* held back for a check: decide again */
	}

	struct collected all;
	da_init(all.sources);
	da_init(all.samples);
	all.config = &fo.tick_config;
	all.pictures = &fo.tick_pictures;
	all.look = false;
	/* off for both canvases: no feed is read (and the timers start over, so turning it on never acts before a full
	 * wait). On for either: every feed is read once, for both. */
	const bool enabled = fo_config_enabled(&fo.tick_config);
	size_t live_sources = 0;
	if (enabled) {
		obs_enum_sources(collect_source, &all);
		live_sources = all.sources.num;
		watch_pictures(&all);
		for (size_t i = 0; i < all.sources.num; i++) {
			sample_source(&all, all.sources.array[i]);
			obs_source_release(all.sources.array[i]);
		}
		da_free(all.sources);
	} else {
		failure_probe_watch(NULL, 0);
		obs_enum_sources(count_live_source, &live_sources); /* a count only: no refs, no scene walk */
	}

	/* the vertical canvas counts only while it is there, switched on and has scenes */
	obs_canvas_t *vertical = NULL;
	const bool vertical_ready = vertical_state(&vertical) == FAILOVER_VERTICAL_READY;

	/*
	 * The scene walk only finds cameras (for the rules, and for which are on program), so with none it is
	 * skipped. A failover still in flight (or an operator override) keeps it: the decision then looks scenes up by name.
	 */
	bool idle = true;
	for (int canvas = 0; canvas < FO_CANVASES; canvas++)
		idle = idle && !fo.state.canvas[canvas].active && !*fo.state.canvas[canvas].overridden;
	const bool walk = live_sources || (enabled && !idle);
	struct collected_scenes scenes[FO_CANVASES];
	memset(scenes, 0, sizeof(scenes));
	/* Linked scenes only matter to the vertical canvas's failover: while that is off, or the canvas isn't there,
	 * none are read or kept. They are read on the UI thread (see the top of this file): this check uses the list
	 * the last links_task left, and asks for the next one (never waited for). */
	const bool use_links = walk && vertical_ready && fo.tick_config.canvas[FO_VERTICAL].enabled;
	struct scene_link *links = NULL;
	if (use_links) {
		pthread_mutex_lock(&fo.lock);
		fo.links_wanted = true;
		if (fo.links_known && fo.link_count) {
			scenes[FO_MAIN].link_count = fo.link_count;
			links = bmemdup(fo.links, sizeof(*links) * fo.link_count);
		}
		pthread_mutex_unlock(&fo.lock);
		scenes[FO_MAIN].links = links;
		if (!os_atomic_set_long(&fo.links_asked, 1))
			obs_queue_task(OBS_TASK_UI, links_task, NULL, false);
	} else {
		want_links(false);
	}
	if (walk) {
		if (vertical_ready)
			obs_canvas_enum_scenes(vertical, collect_scene, &scenes[FO_VERTICAL]);
		obs_enum_scenes(collect_scene, &scenes[FO_MAIN]); /* the main canvas's own */
	}
	bfree(links); /* each scene has its own copy now */
	char program[FO_CANVASES][FO_NAME_MAX];
	bool transitioning = false;
	program_scene(program[FO_MAIN], FO_NAME_MAX, &transitioning);
	vertical_program_scene(vertical_ready ? vertical : NULL, program[FO_VERTICAL], FO_NAME_MAX);
	obs_canvas_release(vertical);

	DARRAY(struct fo_sample) samples;
	da_init(samples);
	for (size_t i = 0; i < all.samples.num; i++) {
		const struct fo_sample sample = to_rules(&all.samples.array[i]);
		da_push_back(samples, &sample);
	}
	struct fo_scene *rule_scenes[FO_CANVASES];
	const struct scene_view *on_air[FO_CANVASES];
	struct fo_world world[FO_CANVASES];
	memset(world, 0, sizeof(world));
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		scenes_for_rules(&scenes[canvas], program[canvas], &rule_scenes[canvas], &on_air[canvas]);
		world[canvas].program = program[canvas];
		world[canvas].scenes = rule_scenes[canvas];
		world[canvas].scene_count = scenes[canvas].scenes.num;
	}
	world[FO_MAIN].transitioning = transitioning;
	world[FO_VERTICAL].off = !vertical_ready;

	/* what is on each canvas's program, for the issues the plugin reports and for the settings window */
	pthread_mutex_lock(&fo.lock);
	snprintf(fo.status.program, sizeof(fo.status.program), "%s", program[FO_MAIN]);
	snprintf(fo.status.vertical_program, sizeof(fo.status.vertical_program), "%s", program[FO_VERTICAL]);
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		const struct scene_view *v = on_air[canvas];
		size_t count = 0;
		for (size_t i = 0; v && i < v->sources.num && count < FO_MAX_SOURCES; i++)
			snprintf(fo.on_program[canvas][count++], FO_NAME_MAX, "%s", v->sources.array[i]);
		fo.on_program_count[canvas] = count;
	}
	pthread_mutex_unlock(&fo.lock);

	fo_observe(&fo.state, &fo.tick_config, samples.array, samples.num, now);
	struct fo_decision decision[FO_CANVASES];
	fo_decide(&fo.state, &fo.tick_config, world, now, decision);
	pthread_mutex_lock(&fo.lock); /* on_program is only written by this thread */
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		size_t count = 0;
		for (size_t i = 0; enabled && i < fo.on_program_count[canvas]; i++) {
			const char *source = fo.on_program[canvas][i];
			if (fo_leaves(&fo.state, &fo.tick_config, (enum fo_canvas)canvas, &world[canvas], source, now))
				snprintf(fo.leaves[canvas][count++], FO_NAME_MAX, "%s", source);
		}
		fo.leaves_count[canvas] = count;
	}
	pthread_mutex_unlock(&fo.lock);
	/* main's first: the UI thread makes them in this order, and a linked scene follows main's */
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		if (decision[canvas].action == FO_NONE || os_atomic_load_long(&fo.closing))
			continue;
		struct switch_request *request = bzalloc(sizeof(*request));
		request->decision = decision[canvas];
		request->queued_ms = now;
		fo_committed(&fo.state, &decision[canvas], now);
		obs_queue_task(OBS_TASK_UI, switch_task, request, false); /* announced there, once it is made */
	}

	if (enabled) {
		const char *names[KEEP_PLAYING_MAX];
		keep_playing(names, fo_keep_playing(&fo.state, &fo.tick_config, world, names, KEEP_PLAYING_MAX), now);
	} else {
		stop_keeping_all();
	}

	da_free(samples);
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		bfree(rule_scenes[canvas]);
		free_scenes(&scenes[canvas]);
	}
	da_free(all.samples);
}

/* graphics thread: a failure picture has appeared on a camera */
static void picture_found(void)
{
	os_event_signal(fo.wake);
}

static void *failover_thread(void *unused)
{
	UNUSED_PARAMETER(unused);
	os_set_thread_name("ctd-failover");
	for (;;) {
		os_event_timedwait(fo.wake, CHECK_EVERY_MS);
		if (os_atomic_load_long(&fo.stopping))
			break;
		if (!os_atomic_load_long(&fo.closing))
			check();
		else
			stop_keeping_all();
	}
	return NULL;
}

static void frontend_event(enum obs_frontend_event event, void *unused)
{
	UNUSED_PARAMETER(unused);
	switch (event) {
	case OBS_FRONTEND_EVENT_FINISHED_LOADING:
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGED:
		os_atomic_set_long(&fo.closing, 0);
		os_atomic_set_long(&fo.reset, 1);
		break;
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGING:
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CLEANUP:
		os_atomic_set_long(&fo.closing, 1); /* scenes are going away: hands off until the new ones are in */
		want_links(false);                  /* and their links with them */
		break;
	case OBS_FRONTEND_EVENT_SCRIPTING_SHUTDOWN:
	case OBS_FRONTEND_EVENT_EXIT:
		os_atomic_set_long(&fo.closing, 1);
		break;
	default:
		break;
	}
}

void failover_start(void)
{
	if (fo.running)
		return;
	if (!fo.lock_ready) {
		pthread_mutex_init(&fo.lock, NULL);
		fo.lock_ready = true;
	}
	fo_config_defaults(&fo.config);
	fo_state_init(&fo.state);
	os_atomic_set_long(&fo.reset, 1);
	os_atomic_set_long(&fo.closing, 0);
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		os_atomic_set_long(&fo.skipped[canvas], 0);
		os_atomic_set_long(&fo.held[canvas], 0);
	}
	os_atomic_set_long(&fo.links_asked, 0);
	os_atomic_set_long(&fo.stopping, 0);
	if (os_event_init(&fo.wake, OS_EVENT_TYPE_AUTO) != 0)
		return;
	obs_frontend_add_event_callback(frontend_event, NULL);
	obs_frontend_add_save_callback(save_cb, NULL);
	fo.running = pthread_create(&fo.thread, NULL, failover_thread, NULL) == 0;
	if (fo.running) {
		failure_probe_start(picture_found);
	} else {
		obs_frontend_remove_save_callback(save_cb, NULL);
		obs_frontend_remove_event_callback(frontend_event, NULL);
		os_event_destroy(fo.wake);
	}
}

void failover_stop(void)
{
	if (!fo.running)
		return;
	os_atomic_set_long(&fo.closing, 1);
	os_atomic_set_long(&fo.stopping, 1);
	os_event_signal(fo.wake);
	pthread_join(fo.thread, NULL);
	failure_probe_stop(); /* after the thread, which uses it, and before `wake`, which it signals */
	fp_store_free(&fo.tick_pictures);
	fo.running = false;
	stop_keeping_all();
	want_links(false); /* a links_task still on its way finds OBS closing and publishes nothing */
	obs_frontend_remove_save_callback(save_cb, NULL);
	obs_frontend_remove_event_callback(frontend_event, NULL);
	os_event_destroy(fo.wake);
	struct fp_store none = {0};
	failover_set_pictures(&none);
	/* the lock stays: a late reader (an issue being reported while the module unloads) must not find it gone */
}
