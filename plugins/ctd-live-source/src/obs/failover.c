/*
 * Auto-failover on dead feeds: the OBS side. See failover.h; the rules (and their tests) are failover-core.c.
 *
 * Threads:
 *   - "ctd-failover" checks twice a second: it reads every CTD Live Source's state (and its picture, for the sources
 *     that match pictures), once for both canvases; which watched sources each scene of each canvas shows; and each
 *     canvas's program scene. Then it asks the rules what to do. Only this thread touches `state`. Inside
 *     obs_enum_sources (OBS's global sources lock) it only takes a reference to each CTD Live Source; their state is
 *     read after the lock is released. While failover is off for both canvases it reads no feeds at all, only what
 *     is on program (for the issues).
 *   - a switch is made on the UI thread (obs_queue_task, never waited for). Main: through the frontend, so it uses the
 *     current transition and, in Studio Mode, moves program and leaves preview alone. The vertical canvas: through
 *     its own switch (proc ctd_vertical_failover_switch, which is the canvas dock's SwitchScene), so it uses the
 *     vertical canvas's transition. The task looks at that canvas's program again first: if the operator cut
 *     somewhere else after the check, or the request is stale, nothing is switched or announced.
 *   - `config`, the status, the on-program lists and the vertical canvas's size are shared, under `lock`. The lock is
 *     never held while calling into libobs.
 *
 * The vertical canvas is the canvas named "Vertical" (plugins/ctd-vertical-canvas makes one, whatever its docks).
 * Its scenes are always looked up in that canvas and main's in the main canvas, never by name across: the same name
 * can be a scene of each. It is read straight from libobs (its program is channel 0, like main's), and whether it is
 * switched on comes from ctd_vertical_get_enabled (an atomic read, any thread). Its size, which linked scenes are
 * stored under, is read on the UI thread: the canvas's video comes and goes there, and reading it elsewhere would
 * race with switching the canvas off.
 */

#include "failover.h"
#include "failover-settings.h"
#include "ws-vendor.h"
#include "../multistream.h"

#include <obs-module.h>
#include <obs-frontend-api.h>
#include <util/bmem.h>
#include <util/darray.h>
#include <util/dstr.h>
#include <util/platform.h>
#include <util/threading.h>

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#define CHECK_EVERY_MS 500
#define STARTUP_GRACE_MS 15000 /* after OBS starts or the scene collection changes: sources need to connect */
#define MAX_NESTING 8          /* scenes inside scenes */
#define SAVE_KEY "ctd-failover"
#define LIVE_SOURCE_ID "ctd_live_source"
#define VERTICAL_CANVAS "Vertical"
#define VERTICAL_CANVAS_LEGACY "Aitum Vertical" /* until the vertical canvas renames it, as it loads */

struct sampled {
	char name[FO_NAME_MAX];
	bool has_signal;
	long frozen_ms;
	bool has_grid;
	uint8_t grid[FO_GRID_BYTES];
};

struct scene_view {
	char name[FO_NAME_MAX];
	char linked[FO_NAME_MAX]; /* a main scene: the vertical scene its link names, "" for none */
	DARRAY(char *) sources;
};

static struct {
	pthread_mutex_t lock;
	pthread_t thread;
	os_event_t *stop;
	bool running;
	bool lock_ready;       /* the lock outlives a failed start: readers may still come */
	volatile long reset;   /* forget what was seen and wait out the start-up grace */
	volatile long closing; /* OBS is exiting: no more switches */
	/* per canvas: the UI thread did not make the last switch asked for: forget it */
	volatile long skipped[FO_CANVASES];
	volatile long size_asked; /* the UI thread has yet to answer what size the vertical canvas is */

	/* under lock */
	struct fo_config config;
	struct failover_status status;
	size_t on_program_count[FO_CANVASES];
	char on_program[FO_CANVASES][FO_MAX_SOURCES][FO_NAME_MAX];
	uint32_t vertical_width; /* 0 until the UI thread has read it, and while the canvas has no video */
	uint32_t vertical_height;

	/* the thread's own */
	struct fo_state state;
	struct fo_config tick_config; /* too big for a stack */
} fo;

static uint64_t now_ms(void)
{
	return os_gettime_ns() / 1000000;
}

static int64_t epoch_ms(void)
{
	return (int64_t)time(NULL) * 1000;
}

/* ------------------------------------------------------------- settings -- */

/* The scene collection is being saved (write ours into it) or was just loaded (read ours, or the defaults). */
static void save_cb(obs_data_t *save_data, bool saving, void *unused)
{
	UNUSED_PARAMETER(unused);
	static struct fo_config scratch; /* UI thread only; too big for a stack */
	if (saving) {
		failover_get_config(&scratch);
		if (failover_config_is_default(&scratch))
			return; /* untouched: no block in the collection, and the defaults on load */
		obs_data_t *data = failover_config_to_data(&scratch);
		obs_data_set_obj(save_data, SAVE_KEY, data);
		obs_data_release(data);
		return;
	}
	obs_data_t *data = obs_data_get_obj(save_data, SAVE_KEY);
	failover_config_from_data(&scratch, data);
	obs_data_release(data);
	pthread_mutex_lock(&fo.lock);
	fo.config = scratch;
	pthread_mutex_unlock(&fo.lock);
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

void failover_get_status(struct failover_status *out)
{
	memset(out, 0, sizeof(*out));
	if (!fo.lock_ready)
		return;
	pthread_mutex_lock(&fo.lock);
	*out = fo.status;
	pthread_mutex_unlock(&fo.lock);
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

/* UI thread: the size of the vertical canvas, which is what a main scene's link to it is stored under. Read here
 * because the canvas's video is made and removed on this thread (obs_canvas_get_video_info takes no lock). */
static void vertical_size_task(void *unused)
{
	UNUSED_PARAMETER(unused);
	uint32_t width = 0, height = 0;
	if (!os_atomic_load_long(&fo.closing) && vertical_switched_on(NULL)) {
		obs_canvas_t *canvas = vertical_canvas();
		struct obs_video_info ovi;
		if (canvas && obs_canvas_has_video(canvas) && obs_canvas_get_video_info(canvas, &ovi)) {
			width = ovi.base_width;
			height = ovi.base_height;
		}
		obs_canvas_release(canvas);
	}
	pthread_mutex_lock(&fo.lock);
	fo.vertical_width = width;
	fo.vertical_height = height;
	pthread_mutex_unlock(&fo.lock);
	os_atomic_set_long(&fo.size_asked, 0);
}

/* --------------------------------------------------------------- reading -- */

static bool is_live_source(obs_source_t *source)
{
	const char *id = obs_source_get_unversioned_id(source);
	return id && strcmp(id, LIVE_SOURCE_ID) == 0;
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
};

/* one canvas's scenes; for the main canvas with their links to the vertical canvas, when its size is known */
struct collected_scenes {
	DARRAY(struct scene_view) scenes;
	uint32_t link_width; /* 0: no links are read */
	uint32_t link_height;
};

/* inside obs_enum_sources (OBS's global sources lock): a reference and nothing else */
static bool collect_source(void *param, obs_source_t *source)
{
	struct collected *all = param;
	if (!is_live_source(source))
		return true;
	obs_source_t *ref = obs_source_get_ref(source);
	if (ref)
		da_push_back(all->sources, &ref);
	return true;
}

/* after the lock: the feed's state, and its picture when a rule looks at pictures */
static void sample_source(struct collected *all, obs_source_t *source)
{
	const char *name = obs_source_get_name(source);
	if (!name || !*name)
		return;
	calldata_t cd = {0};
	if (proc_handler_call(obs_source_get_proc_handler(source), "get_feed", &cd)) {
		obs_data_t *json = obs_data_create_from_json(calldata_string(&cd, "json"));
		if (json) {
			const char *state = obs_data_get_string(json, "state");
			/* H17: disconnected on purpose (or not started): not a dead feed, and not watched */
			const bool off = strcmp(state, "DISCONNECTED") == 0 || strcmp(state, "STOPPED") == 0;
			if (!off) {
				struct sampled *s = da_push_back_new(all->samples);
				snprintf(s->name, sizeof(s->name), "%s", name);
				/* STALLED is a gap that may still close; the engine calls it NO_SIGNAL soon after */
				s->has_signal = strcmp(state, "LIVE") == 0 || strcmp(state, "STALLED") == 0;
				s->frozen_ms = (long)obs_data_get_int(json, "frozenMs");
				/* its picture only when a rule looks at pictures (most never do) */
				struct fo_rule rule;
				if (s->has_signal && fo_rule_for(all->config, s->name, &rule) &&
				    (rule.on_bars || rule.has_reference))
					s->has_grid = read_grid(source, s->grid);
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
	if (!is_live_source(source))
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

/* The vertical scene a main scene pulls along, as the vertical canvas stores it in the main scene's settings:
 * "canvas": [{ "width", "height", "scene" }], one entry per canvas size. */
static void linked_scene(obs_source_t *scene, uint32_t width, uint32_t height, char *out, size_t size)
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

static bool collect_scene(void *param, obs_source_t *source)
{
	struct collected_scenes *all = param;
	obs_scene_t *scene = obs_scene_from_source(source);
	const char *name = obs_source_get_name(source);
	if (!scene || !name || !*name)
		return true;
	struct scene_view *view = da_push_back_new(all->scenes);
	snprintf(view->name, sizeof(view->name), "%s", name);
	if (all->link_width && all->link_height)
		linked_scene(source, all->link_width, all->link_height, view->linked, sizeof(view->linked));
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
			const float t = obs_transition_get_time(source);
			*transitioning = t > 0.0f && t < 1.0f;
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

bool failover_capture_picture(const char *source_name, uint8_t out[FO_GRID_BYTES])
{
	obs_source_t *source = obs_get_source_by_name(source_name ? source_name : "");
	const bool ok = source && is_live_source(source) && read_grid(source, out);
	obs_source_release(source);
	return ok;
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

/* Main: through the frontend, so it is the operator's own kind of cut (current transition; in Studio Mode program
 * moves and preview stays). */
static bool switch_main(const struct switch_request *request)
{
	const struct fo_decision *d = &request->decision;
	char program[FO_NAME_MAX];
	program_scene(program, sizeof(program), NULL);
	obs_source_t *scene = obs_get_source_by_name(d->to); /* an input, or a scene of the main canvas */
	const bool switched = still_wanted(request, program, scene && obs_source_is_scene(scene));
	if (switched)
		obs_frontend_set_current_scene(scene);
	obs_source_release(scene);
	return switched;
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
	calldata_t cd = {0};
	calldata_set_string(&cd, "scene", d->to);
	const bool called = proc_handler_call(obs_get_proc_handler(), "ctd_vertical_failover_switch", &cd);
	switched = called && calldata_bool(&cd, "switched");
	calldata_free(&cd);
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
		if (d->canvas == FO_VERTICAL ? switch_vertical(request) : switch_main(request))
			announce(d);
		else
			os_atomic_set_long(&fo.skipped[d->canvas], 1);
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

static void check(void)
{
	const uint64_t now = now_ms();
	pthread_mutex_lock(&fo.lock);
	fo.tick_config = fo.config;
	const uint32_t vertical_width = fo.vertical_width;
	const uint32_t vertical_height = fo.vertical_height;
	pthread_mutex_unlock(&fo.lock);
	if (os_atomic_set_long(&fo.reset, 0)) {
		fo_state_init(&fo.state);
		fo_state_quiet(&fo.state, now, STARTUP_GRACE_MS);
	}
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		if (os_atomic_set_long(&fo.skipped[canvas], 0))
			fo_dropped(&fo.state, (enum fo_canvas)canvas); /* the last switch there wasn't made */
	}

	struct collected all;
	da_init(all.sources);
	da_init(all.samples);
	all.config = &fo.tick_config;
	/* off for both canvases: no feed is read (and the timers start over, so turning it on never acts before a full
	 * wait). On for either: every feed is read once, for both. */
	const bool enabled = fo_config_enabled(&fo.tick_config);
	size_t live_sources = 0;
	if (enabled) {
		obs_enum_sources(collect_source, &all);
		live_sources = all.sources.num;
		for (size_t i = 0; i < all.sources.num; i++) {
			sample_source(&all, all.sources.array[i]);
			obs_source_release(all.sources.array[i]);
		}
		da_free(all.sources);
	} else {
		obs_enum_sources(count_live_source, &live_sources); /* a count only: no refs, no scene walk */
	}

	/* the vertical canvas counts only while it is there, switched on and has scenes */
	obs_canvas_t *vertical = NULL;
	const bool vertical_ready = vertical_state(&vertical) == FAILOVER_VERTICAL_READY;

	/*
	 * The scene walk only finds CTD Live Sources (for the rules, and for which are on program), so with none it is
	 * skipped. A failover still in flight (or an operator override) keeps it: the decision then looks scenes up by name.
	 */
	bool idle = true;
	for (int canvas = 0; canvas < FO_CANVASES; canvas++)
		idle = idle && !fo.state.canvas[canvas].active && !*fo.state.canvas[canvas].overridden;
	const bool walk = live_sources || (enabled && !idle);
	struct collected_scenes scenes[FO_CANVASES];
	memset(scenes, 0, sizeof(scenes));
	if (walk) {
		if (vertical_ready) {
			obs_canvas_enum_scenes(vertical, collect_scene, &scenes[FO_VERTICAL]);
			/* Linked scenes only matter to the vertical canvas's failover. They are stored in main's
			 * scenes under the vertical canvas's size: ask the UI thread what it is now (never waited
			 * for: the answer is there for the next check). */
			if (fo.tick_config.canvas[FO_VERTICAL].enabled) {
				scenes[FO_MAIN].link_width = vertical_width;
				scenes[FO_MAIN].link_height = vertical_height;
				if (!os_atomic_set_long(&fo.size_asked, 1))
					obs_queue_task(OBS_TASK_UI, vertical_size_task, NULL, false);
			}
		}
		obs_enum_scenes(collect_scene, &scenes[FO_MAIN]); /* the main canvas's own */
	}
	char program[FO_CANVASES][FO_NAME_MAX];
	bool transitioning = false;
	program_scene(program[FO_MAIN], FO_NAME_MAX, &transitioning);
	vertical_program_scene(vertical_ready ? vertical : NULL, program[FO_VERTICAL], FO_NAME_MAX);
	obs_canvas_release(vertical);

	DARRAY(struct fo_sample) samples;
	da_init(samples);
	for (size_t i = 0; i < all.samples.num; i++) {
		const struct sampled *s = &all.samples.array[i];
		const struct fo_sample sample = {s->name, s->has_signal, s->frozen_ms, s->has_grid ? s->grid : NULL};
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

	da_free(samples);
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		bfree(rule_scenes[canvas]);
		free_scenes(&scenes[canvas]);
	}
	da_free(all.samples);
}

static void *failover_thread(void *unused)
{
	UNUSED_PARAMETER(unused);
	os_set_thread_name("ctd-failover");
	while (os_event_timedwait(fo.stop, CHECK_EVERY_MS) == ETIMEDOUT) {
		if (!os_atomic_load_long(&fo.closing))
			check();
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
	for (int canvas = 0; canvas < FO_CANVASES; canvas++)
		os_atomic_set_long(&fo.skipped[canvas], 0);
	os_atomic_set_long(&fo.size_asked, 0);
	if (os_event_init(&fo.stop, OS_EVENT_TYPE_MANUAL) != 0)
		return;
	obs_frontend_add_event_callback(frontend_event, NULL);
	obs_frontend_add_save_callback(save_cb, NULL);
	fo.running = pthread_create(&fo.thread, NULL, failover_thread, NULL) == 0;
	if (!fo.running) {
		obs_frontend_remove_save_callback(save_cb, NULL);
		obs_frontend_remove_event_callback(frontend_event, NULL);
		os_event_destroy(fo.stop);
	}
}

void failover_stop(void)
{
	if (!fo.running)
		return;
	os_atomic_set_long(&fo.closing, 1);
	os_event_signal(fo.stop);
	pthread_join(fo.thread, NULL);
	fo.running = false;
	obs_frontend_remove_save_callback(save_cb, NULL);
	obs_frontend_remove_event_callback(frontend_event, NULL);
	os_event_destroy(fo.stop);
	/* the lock stays: a late reader (an issue being reported while the module unloads) must not find it gone */
}
