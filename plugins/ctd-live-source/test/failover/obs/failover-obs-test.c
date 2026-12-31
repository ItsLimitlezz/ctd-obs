/*
 * ctd-failover-obs-test: the OBS side of failover (src/obs/failover.c, with the rules and the settings) in a real
 * libobs with a real second canvas named "Vertical". Run by obs/failover-obs-test.sh; takes about a minute, because
 * the waits are the real ones (15 s of quiet after loading, 3 s between switches).
 *
 * Real here: libobs (video and audio running), the main canvas and the "Vertical" canvas with their own scenes,
 * some with the same name on both; scene items; the transitions on each canvas's channel 0; failover.c's thread, its
 * reading of feeds, scenes, programs and linked scenes, its switches queued to the UI thread, its events and its
 * settings in the scene collection.
 *
 * Stand-ins, written here:
 *   - the feeds: sources of type ctd_live_source that answer get_feed with what the test says;
 *   - CTD Relay's cameras: sources of type ctd_relay_feed_source, which play only while something shows them, and
 *     Relay's own word on whether each is online (ms_feed_online);
 *   - OBS's frontend: the UI thread is this program's main loop, and switching the main scene starts the main
 *     canvas's transition, as OBS does;
 *   - the vertical canvas plugin: its on/off switch (ctd_vertical_get_enabled), its switch for failover
 *     (ctd_vertical_failover_switch) and its linked scenes, which it follows when main's transition starts and again
 *     when it ends. The real plugin (plugins/ctd-vertical-canvas) is not loaded: it needs OBS's whole frontend.
 *   - obs-websocket and CTD Relay: the events are kept in a list.
 */
#include "failover.h"

#include <obs.h>
#include <obs-frontend-api.h>
#include <util/bmem.h>
#include <util/darray.h>
#include <util/platform.h>
#include <util/text-lookup.h>
#include <util/threading.h>

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#define VERTICAL_WIDTH 36
#define VERTICAL_HEIGHT 64
#define FADE_MS 100 /* both canvases' transition, unless a test wants a long one */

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

/* ------------------------------------------------------------- the feeds -- */

struct feed {
	volatile long live;
	volatile long reads; /* how often failover asked for its state */
};

static struct feed club_cam = {1, 0}, dj_cam = {1, 0};

static const char *feed_name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return "CTD Live Source (stand-in)";
}

static void feed_get(void *data, calldata_t *cd)
{
	struct feed *feed = data;
	os_atomic_inc_long(&feed->reads);
	calldata_set_string(cd, "json",
			    os_atomic_load_long(&feed->live) ? "{\"state\":\"LIVE\",\"frozenMs\":0}"
							     : "{\"state\":\"NO_SIGNAL\",\"frozenMs\":0}");
}

static void *feed_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	struct feed *feed = strcmp(obs_source_get_name(source), "Club cam") == 0 ? &club_cam : &dj_cam;
	proc_handler_add(obs_source_get_proc_handler(source), "void get_feed(out string json)", feed_get, feed);
	return feed;
}

static void feed_destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static uint32_t feed_size(void *data)
{
	UNUSED_PARAMETER(data);
	return 16;
}

static void feed_render(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(data);
	UNUSED_PARAMETER(effect);
}

static void ui_pump(void);

/* ------------------------------------------------------- CTD Relay's cameras -- */

/* plays only while something shows it, like the real one */
struct phone {
	const char *slot;
	volatile long sends;  /* the camera sends, so its pictures come once it plays */
	volatile long online; /* what CTD Relay says: 1, 0, or -1 (not known) */
	volatile long shown;
	volatile long starts; /* how often it started to play */
};

static struct phone phone_a = {"a", 1, 1, 0, 0}, phone_b = {"b", 1, 1, 0, 0};

int ms_feed_online(const char *profile_id, const char *feed)
{
	CHECK_STR(profile_id, "p1");
	return (int)os_atomic_load_long(strcmp(feed, "guest/a") == 0 ? &phone_a.online : &phone_b.online);
}

static void phone_get(void *data, calldata_t *cd)
{
	struct phone *phone = data;
	const bool shown = os_atomic_load_long(&phone->shown) != 0;
	const bool sends = os_atomic_load_long(&phone->sends) != 0;
	char json[160];
	snprintf(json, sizeof(json),
		 "{\"state\":\"%s\",\"profile\":\"p1\",\"feed\":\"guest/%s\",\"startingMs\":0,\"frozenMs\":0}",
		 !shown  ? "DISCONNECTED"
		 : sends ? "LIVE"
			 : "NO_SIGNAL",
		 phone->slot);
	calldata_set_string(cd, "json", json);
}

static void *phone_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	struct phone *phone = strcmp(obs_source_get_name(source), "Phone A") == 0 ? &phone_a : &phone_b;
	proc_handler_add(obs_source_get_proc_handler(source), "void get_feed(out string json)", phone_get, phone);
	return phone;
}

static void phone_show(void *data)
{
	struct phone *phone = data;
	os_atomic_inc_long(&phone->starts);
	os_atomic_set_long(&phone->shown, 1);
}

static void phone_hide(void *data)
{
	struct phone *phone = data;
	os_atomic_set_long(&phone->shown, 0);
}

static bool wait_shown(struct phone *phone, bool shown, uint64_t timeout_ms)
{
	const uint64_t until = os_gettime_ns() + timeout_ms * 1000000ULL;
	while (os_gettime_ns() < until) {
		if ((os_atomic_load_long(&phone->shown) != 0) == shown)
			return true;
		ui_pump();
		os_sleep_ms(10);
	}
	return false;
}

/* ---------------------------------------------- a transition, as OBS's fade -- */

static const char *fade_name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return "Fade (stand-in)";
}

static void *fade_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return source;
}

static void fade_draw(void *data, gs_texture_t *a, gs_texture_t *b, float t, uint32_t cx, uint32_t cy)
{
	UNUSED_PARAMETER(data);
	UNUSED_PARAMETER(a);
	UNUSED_PARAMETER(b);
	UNUSED_PARAMETER(t);
	UNUSED_PARAMETER(cx);
	UNUSED_PARAMETER(cy);
}

static void fade_video(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(effect);
	obs_transition_video_render(data, fade_draw);
}

static float fade_mix_a(void *data, float t)
{
	UNUSED_PARAMETER(data);
	return 1.0f - t;
}

static float fade_mix_b(void *data, float t)
{
	UNUSED_PARAMETER(data);
	return t;
}

static bool fade_audio(void *data, uint64_t *ts_out, struct obs_source_audio_mix *audio, uint32_t mixers,
		       size_t channels, size_t sample_rate)
{
	return obs_transition_audio_render(data, ts_out, audio, mixers, channels, sample_rate, fade_mix_a, fade_mix_b);
}

/* -------------------------------------------------------- the UI thread -- */

struct ui_task {
	obs_task_t task;
	void *param;
};

static pthread_mutex_t ui_lock = PTHREAD_MUTEX_INITIALIZER;
static DARRAY(struct ui_task) ui_tasks;

/* obs_queue_task(OBS_TASK_UI, ...) from any thread: run by the main loop, as Qt's event loop does */
static void ui_handler(obs_task_t task, void *param, bool wait)
{
	UNUSED_PARAMETER(wait); /* failover never waits for the UI thread */
	const struct ui_task queued = {task, param};
	pthread_mutex_lock(&ui_lock);
	da_push_back(ui_tasks, &queued);
	pthread_mutex_unlock(&ui_lock);
}

static void ui_pump(void)
{
	for (;;) {
		struct ui_task next = {0};
		pthread_mutex_lock(&ui_lock);
		const bool any = ui_tasks.num > 0;
		if (any) {
			next = ui_tasks.array[0];
			da_erase(ui_tasks, 0);
		}
		pthread_mutex_unlock(&ui_lock);
		if (!any)
			return;
		next.task(next.param);
	}
}

static void wait_ms(uint64_t ms)
{
	const uint64_t until = os_gettime_ns() + ms * 1000000ULL;
	while (os_gettime_ns() < until) {
		ui_pump();
		os_sleep_ms(10);
	}
	ui_pump();
}

/* ------------------------------------------------- what the plugin calls -- */

static lookup_t *locale;

const char *obs_module_text(const char *key)
{
	const char *text = key;
	text_lookup_getstr(locale, key, &text);
	return text;
}

struct heard {
	char canvas[32], from[64], to[64], source[64], reason[32], mode[32], title[256];
};

static DARRAY(struct heard) events; /* obs-websocket's FailoverTriggered: UI thread only */
static size_t relay_events;         /* CTD Relay's obs.failover */

void ws_vendor_emit(const char *type, obs_data_t *data)
{
	CHECK_STR(type, "FailoverTriggered");
	struct heard *e = da_push_back_new(events);
	snprintf(e->canvas, sizeof(e->canvas), "%s", obs_data_get_string(data, "canvas"));
	snprintf(e->from, sizeof(e->from), "%s", obs_data_get_string(data, "from"));
	snprintf(e->to, sizeof(e->to), "%s", obs_data_get_string(data, "to"));
	snprintf(e->source, sizeof(e->source), "%s", obs_data_get_string(data, "source"));
	snprintf(e->reason, sizeof(e->reason), "%s", obs_data_get_string(data, "reason"));
	snprintf(e->mode, sizeof(e->mode), "%s", obs_data_get_string(data, "mode"));
	snprintf(e->title, sizeof(e->title), "%s", obs_data_get_string(data, "title"));
	printf("    event: %s  %s -> %s  (%s, %s, %s)  \"%s\"\n", e->canvas, e->from, e->to, e->source, e->reason,
	       e->mode, e->title);
}

void ms_post_event(const char *type, obs_data_t *data)
{
	CHECK_STR(type, "obs.failover");
	CHECK(obs_data_has_user_value(data, "canvas"));
	relay_events++;
}

static obs_frontend_event_cb frontend_events;
static obs_frontend_save_cb frontend_save;

void obs_frontend_add_event_callback(obs_frontend_event_cb callback, void *private_data)
{
	UNUSED_PARAMETER(private_data);
	frontend_events = callback;
}

void obs_frontend_remove_event_callback(obs_frontend_event_cb callback, void *private_data)
{
	UNUSED_PARAMETER(callback);
	UNUSED_PARAMETER(private_data);
	frontend_events = NULL;
}

void obs_frontend_add_save_callback(obs_frontend_save_cb callback, void *private_data)
{
	UNUSED_PARAMETER(private_data);
	frontend_save = callback;
}

void obs_frontend_remove_save_callback(obs_frontend_save_cb callback, void *private_data)
{
	UNUSED_PARAMETER(callback);
	UNUSED_PARAMETER(private_data);
	frontend_save = NULL;
}

/* ------------------------------- the vertical canvas plugin, as a stand-in -- */

static obs_source_t *main_fade, *vertical_fade;
static obs_canvas_t *vertical;
static volatile long vertical_on = 1;
static uint32_t main_fade_ms = FADE_MS;
static int vertical_moves; /* every time the vertical canvas's scene changed, whoever asked */
static char vertical_scene[64];
static int main_cuts;

/* CanvasDock::SwitchScene: a scene of the vertical canvas, with its transition */
static void vertical_switch(const char *name)
{
	obs_scene_t *scene = obs_canvas_get_scene_by_name(vertical, name);
	if (!scene)
		return;
	if (strcmp(vertical_scene, name) != 0) {
		obs_transition_start(vertical_fade, OBS_TRANSITION_MODE_AUTO, FADE_MS, obs_scene_get_source(scene));
		snprintf(vertical_scene, sizeof(vertical_scene), "%s", name);
		vertical_moves++;
		printf("    vertical canvas -> %s\n", name);
	}
	obs_scene_release(scene);
}

static void proc_vertical_enabled(void *data, calldata_t *cd)
{
	UNUSED_PARAMETER(data);
	calldata_set_bool(cd, "enabled", os_atomic_load_long(&vertical_on) != 0);
}

static void proc_vertical_failover_switch(void *data, calldata_t *cd)
{
	UNUSED_PARAMETER(data);
	const char *scene = calldata_string(cd, "scene");
	bool switched = false;
	if (os_atomic_load_long(&vertical_on) && scene && *scene) {
		vertical_switch(scene);
		switched = strcmp(vertical_scene, scene) == 0;
	}
	calldata_set_bool(cd, "switched", switched);
}

/* the main canvas's program scene, as the frontend knows it (a transition counts from its start) */
static obs_source_t *main_scene(void)
{
	return obs_transition_get_active_source(main_fade);
}

/* CanvasDock::MainSceneChanged: the vertical scene linked to main's scene, if there is one */
static void follow_link(void *unused)
{
	UNUSED_PARAMETER(unused);
	if (!os_atomic_load_long(&vertical_on))
		return;
	obs_source_t *scene = main_scene();
	obs_data_t *settings = obs_source_get_settings(scene);
	obs_data_array_t *links = obs_data_get_array(settings, "canvas");
	const size_t count = links ? obs_data_array_count(links) : 0;
	for (size_t i = 0; i < count; i++) {
		obs_data_t *link = obs_data_array_item(links, i);
		const bool ours = obs_data_get_int(link, "width") == VERTICAL_WIDTH &&
				  obs_data_get_int(link, "height") == VERTICAL_HEIGHT;
		if (ours)
			vertical_switch(obs_data_get_string(link, "scene"));
		obs_data_release(link);
		if (ours)
			break;
	}
	obs_data_array_release(links);
	obs_data_release(settings);
	obs_source_release(scene);
}

/* main's transition ended (the video thread): OBS then says the scene changed, and the vertical canvas follows the
 * link once more */
static void main_fade_stopped(void *unused, calldata_t *cd)
{
	UNUSED_PARAMETER(unused);
	UNUSED_PARAMETER(cd);
	obs_queue_task(OBS_TASK_UI, follow_link, NULL, false);
}

/* OBS's own switch of the program scene, for the operator and for failover alike: the current transition starts, and
 * the vertical canvas follows the link as it starts. UI thread. */
void obs_frontend_set_current_scene(obs_source_t *scene)
{
	main_cuts++;
	printf("    main canvas -> %s\n", obs_source_get_name(scene));
	obs_transition_start(main_fade, OBS_TRANSITION_MODE_AUTO, main_fade_ms, scene);
	follow_link(NULL);
}

static void vertical_set_on(bool on)
{
	os_atomic_set_long(&vertical_on, on);
	struct obs_video_info ovi = {0};
	if (on) {
		obs_get_video_info(&ovi);
		ovi.base_width = ovi.output_width = VERTICAL_WIDTH;
		ovi.base_height = ovi.output_height = VERTICAL_HEIGHT;
	}
	obs_canvas_reset_video(vertical, &ovi); /* off: an empty video info takes the canvas's video away */
}

/* ---------------------------------------------------------------- the show -- */

static void add_feed(obs_scene_t *scene, const char *feed)
{
	obs_source_t *source = obs_get_source_by_name(feed);
	obs_scene_add(scene, source);
	obs_source_release(source);
}

/* the main scene pulls a vertical scene along */
static void link_scene(const char *main_name, const char *vertical_name)
{
	obs_source_t *scene = obs_get_source_by_name(main_name);
	obs_data_t *settings = obs_source_get_settings(scene);
	obs_data_array_t *links = obs_data_array_create();
	if (vertical_name) {
		obs_data_t *link = obs_data_create();
		obs_data_set_int(link, "width", VERTICAL_WIDTH);
		obs_data_set_int(link, "height", VERTICAL_HEIGHT);
		obs_data_set_string(link, "scene", vertical_name);
		obs_data_array_push_back(links, link);
		obs_data_release(link);
	}
	obs_data_set_array(settings, "canvas", links);
	obs_data_array_release(links);
	obs_data_release(settings);
	obs_source_release(scene);
}

/* CanvasDock::SetLinkedScene, step for step: the array in the main scene's settings is edited in place (an entry
 * erased, or pushed and then named), which is what the plugin must never read from its own thread. NULL: no link. */
static void set_link(obs_source_t *scene, long long width, long long height, const char *vertical_name)
{
	obs_data_t *settings = obs_source_get_settings(scene);
	obs_data_array_t *links = obs_data_get_array(settings, "canvas");
	const size_t count = obs_data_array_count(links);
	obs_data_t *found = NULL;
	for (size_t i = 0; i < count; i++) {
		obs_data_t *link = obs_data_array_item(links, i);
		if (obs_data_get_int(link, "width") == width && obs_data_get_int(link, "height") == height) {
			found = link;
			if (!vertical_name)
				obs_data_array_erase(links, i);
			break;
		}
		obs_data_release(link);
	}
	if (vertical_name) {
		if (!found) {
			if (!links) {
				links = obs_data_array_create();
				obs_data_set_array(settings, "canvas", links);
			}
			found = obs_data_create();
			obs_data_set_int(found, "width", width);
			obs_data_set_int(found, "height", height);
			obs_data_array_push_back(links, found);
		}
		obs_data_set_string(found, "scene", vertical_name);
	}
	obs_data_release(found);
	obs_data_array_release(links);
	obs_data_release(settings);
}

static void set_linked(const char *main_name, const char *vertical_name)
{
	obs_source_t *scene = obs_get_source_by_name(main_name);
	set_link(scene, VERTICAL_WIDTH, VERTICAL_HEIGHT, vertical_name);
	obs_source_release(scene);
}

/* An operator who can't make up their mind, for that long: links of every main scene set, renamed, erased and set
 * again on the UI thread, as fast as it goes, with links for other canvas sizes coming and going around them (the
 * array grows, shrinks and moves). The checks go on all the while. The scenes are held, as the dock holds the one it
 * edits: looking each up by name would take the lock the check holds while it walks the scenes, and so keep the two
 * neatly apart. Returns how many edits were made. */
static long churn_links(uint64_t ms)
{
	static const char *const mains[] = {"Club", "DJ", "Wide", "BRB"};
	static const char *const verticals[] = {"Tall club", "Tall DJ", "Club", "BRB", NULL};
	obs_source_t *scenes[4];
	for (size_t i = 0; i < 4; i++)
		scenes[i] = obs_get_source_by_name(mains[i]);
	const uint64_t until = os_gettime_ns() + ms * 1000000ULL;
	long edits = 0;
	for (unsigned round = 0; os_gettime_ns() < until; round++) {
		obs_source_t *scene = scenes[round % 4];
		set_link(scene, VERTICAL_WIDTH, VERTICAL_HEIGHT, verticals[round % 5]);
		for (long long other = 1; other <= 1 + (round % 7); other++)
			set_link(scene, other, other, "Tall club");
		for (long long other = 1; other <= 1 + (round % 7); other++)
			set_link(scene, other, other, round % 3 ? NULL : "Tall DJ");
		edits += 1 + 2 * (1 + (round % 7));
		if (round % 11 == 0) {
			link_scene(mains[round % 4], round % 2 ? "BRB" : NULL); /* the whole array replaced */
			edits++;
		}
		if (round % 64 == 0)
			ui_pump();
	}
	for (size_t i = 0; i < 4; i++) {
		link_scene(mains[i], NULL);
		obs_source_release(scenes[i]);
	}
	ui_pump();
	return edits;
}

/* the UI thread is busy with something else until the plugin has queued that many tasks for it (or that long) */
static bool ui_busy_until_queued(size_t tasks, uint64_t timeout_ms)
{
	const uint64_t until = os_gettime_ns() + timeout_ms * 1000000ULL;
	for (;;) {
		pthread_mutex_lock(&ui_lock);
		const size_t queued = ui_tasks.num;
		pthread_mutex_unlock(&ui_lock);
		if (queued >= tasks)
			return true;
		if (os_gettime_ns() >= until)
			return false;
		os_sleep_ms(5);
	}
}

/* the operator cuts main */
static void cut(const char *name)
{
	obs_source_t *scene = obs_get_source_by_name(name);
	obs_frontend_set_current_scene(scene);
	obs_source_release(scene);
}

/* Is that canvas's program exactly this scene of that canvas? Compared as objects, not by name: "BRB" and "Club"
 * are a scene of each canvas. */
static bool main_shows(const char *name)
{
	obs_source_t *wanted = obs_get_source_by_name(name); /* the main canvas's */
	obs_source_t *channel = obs_get_output_source(0);
	obs_source_t *shown = obs_transition_get_active_source(channel);
	const bool same = wanted && shown == wanted;
	obs_source_release(shown);
	obs_source_release(channel);
	obs_source_release(wanted);
	return same;
}

static bool vertical_shows(const char *name)
{
	obs_scene_t *wanted = obs_canvas_get_scene_by_name(vertical, name); /* the vertical canvas's */
	obs_source_t *channel = obs_canvas_get_channel(vertical, 0);
	obs_source_t *shown = obs_transition_get_active_source(channel);
	const bool same = wanted && shown == obs_scene_get_source(wanted);
	obs_source_release(shown);
	obs_source_release(channel);
	obs_scene_release(wanted);
	return same;
}

static bool wait_for(bool (*shows)(const char *name), const char *name, uint64_t timeout_ms)
{
	const uint64_t until = os_gettime_ns() + timeout_ms * 1000000ULL;
	while (os_gettime_ns() < until) {
		wait_ms(50);
		if (shows(name))
			return true;
	}
	return false;
}

static void step(const char *what)
{
	printf("- %s\n", what);
	fflush(stdout);
}

/* the scene collection's block, as OBS hands it to the plugin */
static void load_settings(const char *json)
{
	obs_data_t *collection = obs_data_create();
	obs_data_t *block = obs_data_create_from_json(json);
	obs_data_set_obj(collection, "ctd-failover", block);
	frontend_save(collection, false, NULL);
	obs_data_release(block);
	obs_data_release(collection);
}

static struct fo_config config; /* too big for a stack */

/* the [CTD] lines of the log: shown, the last one about a link kept, and main switches held back counted */
static char link_line[1024];
static int held_back;

static void log_line(int level, const char *format, va_list args, void *unused)
{
	UNUSED_PARAMETER(unused);
	char line[1024];
	vsnprintf(line, sizeof(line), format, args);
	if (level <= LOG_WARNING && !strstr(line, "[CTD]") && !strstr(line, "Invalid video parameters"))
		fprintf(stderr, "libobs: %s\n", line);
	if (!strstr(line, "[CTD] failover"))
		return;
	printf("    log: %s\n", line);
	if (strstr(line, "link takes the vertical canvas"))
		snprintf(link_line, sizeof(link_line), "%s", line);
	if (strstr(line, "its link to the vertical canvas just changed"))
		held_back++;
}

/* ------------------------------------------------------------------ main -- */

int main(int argc, char **argv)
{
	/* libobs looks for its effects in share/obs/libobs under the folder this runs in */
	if (argc < 2) {
		fprintf(stderr, "usage: %s <the plugin's en-US.ini>\n", argv[0]);
		return 2;
	}
	setvbuf(stdout, NULL, _IOLBF, 0);
	base_set_log_handler(log_line, NULL);
	da_init(ui_tasks);
	da_init(events);
	locale = text_lookup_create(argv[1]);
	if (!locale) {
		fprintf(stderr, "no locale file at %s\n", argv[1]);
		return 2;
	}

	if (!obs_startup("en-US", NULL, NULL))
		return 2;
	obs_set_ui_task_handler(ui_handler);
	struct obs_video_info vi = {
		.graphics_module = "libobs-opengl",
		.fps_num = 30,
		.fps_den = 1,
		.base_width = 64,
		.base_height = 36,
		.output_width = 64,
		.output_height = 36,
		.output_format = VIDEO_FORMAT_NV12,
		.colorspace = VIDEO_CS_709,
		.range = VIDEO_RANGE_PARTIAL,
		.scale_type = OBS_SCALE_BICUBIC,
	};
	struct obs_audio_info ai = {.samples_per_sec = 48000, .speakers = SPEAKERS_STEREO};
	if (!obs_reset_audio(&ai) || obs_reset_video(&vi) != OBS_VIDEO_SUCCESS) {
		fprintf(stderr, "libobs has no video here (it needs a display: xvfb-run)\n");
		return 2;
	}

	struct obs_source_info feed_info = {
		.id = "ctd_live_source",
		.type = OBS_SOURCE_TYPE_INPUT,
		.output_flags = OBS_SOURCE_VIDEO,
		.get_name = feed_name,
		.create = feed_create,
		.destroy = feed_destroy,
		.get_width = feed_size,
		.get_height = feed_size,
		.video_render = feed_render,
	};
	obs_register_source(&feed_info);
	struct obs_source_info phone_info = {
		.id = "ctd_relay_feed_source",
		.type = OBS_SOURCE_TYPE_INPUT,
		.output_flags = OBS_SOURCE_VIDEO,
		.get_name = feed_name,
		.create = phone_create,
		.destroy = feed_destroy,
		.get_width = feed_size,
		.get_height = feed_size,
		.video_render = feed_render,
		.show = phone_show,
		.hide = phone_hide,
	};
	obs_register_source(&phone_info);
	struct obs_source_info fade_info = {
		.id = "ctd_test_fade",
		.type = OBS_SOURCE_TYPE_TRANSITION,
		.get_name = fade_name,
		.create = fade_create,
		.destroy = feed_destroy,
		.video_render = fade_video,
		.audio_render = fade_audio,
	};
	obs_register_source(&fade_info);
	proc_handler_t *ph = obs_get_proc_handler();
	proc_handler_add(ph, "void ctd_vertical_get_enabled(out bool enabled)", proc_vertical_enabled, NULL);
	proc_handler_add(ph, "void ctd_vertical_failover_switch(in string scene, out bool switched)",
			 proc_vertical_failover_switch, NULL);

	/* The show. Two feeds. Main: "DJ" and "Club" show one each, "Wide" both, "BRB" none. The vertical canvas has
	 * scenes of its own, two of them namesakes of main's: its "Club" shows the DJ cam, and its "BRB" is another
	 * scene than main's "BRB". */
	obs_source_t *club_source = obs_source_create("ctd_live_source", "Club cam", NULL, NULL);
	obs_source_t *dj_source = obs_source_create("ctd_live_source", "DJ cam", NULL, NULL);
	obs_scene_t *m_club = obs_scene_create("Club");
	obs_scene_t *m_dj = obs_scene_create("DJ");
	obs_scene_t *m_wide = obs_scene_create("Wide");
	obs_scene_t *m_brb = obs_scene_create("BRB");
	add_feed(m_club, "Club cam");
	add_feed(m_dj, "DJ cam");
	add_feed(m_wide, "Club cam");
	add_feed(m_wide, "DJ cam");

	vertical = obs_canvas_create("Vertical", NULL, PROGRAM);
	vertical_set_on(true);
	CHECK(obs_canvas_has_video(vertical));
	obs_scene_t *v_tall_club = obs_canvas_scene_create(vertical, "Tall club");
	obs_scene_t *v_tall_dj = obs_canvas_scene_create(vertical, "Tall DJ");
	obs_scene_t *v_club = obs_canvas_scene_create(vertical, "Club");
	obs_scene_t *v_brb = obs_canvas_scene_create(vertical, "BRB");
	add_feed(v_tall_club, "Club cam");
	add_feed(v_tall_dj, "DJ cam");
	add_feed(v_club, "DJ cam");
	CHECK(obs_scene_get_source(v_brb) != obs_scene_get_source(m_brb));

	main_fade = obs_source_create_private("ctd_test_fade", "main fade", NULL);
	vertical_fade = obs_source_create_private("ctd_test_fade", "vertical fade", NULL);
	obs_transition_set(main_fade, obs_scene_get_source(m_dj));
	obs_transition_set(vertical_fade, obs_scene_get_source(v_tall_club));
	snprintf(vertical_scene, sizeof(vertical_scene), "Tall club");
	obs_set_output_source(0, main_fade);
	obs_canvas_set_channel(vertical, 0, vertical_fade);
	signal_handler_connect(obs_source_get_signal_handler(main_fade), "transition_stop", main_fade_stopped, NULL);

	failover_start();
	CHECK(frontend_events && frontend_save);
	frontend_events(OBS_FRONTEND_EVENT_FINISHED_LOADING, NULL);

	step("off for both canvases: no feed is read, but what is on each program is known (for the issues)");
	wait_ms(2000);
	CHECK(os_atomic_load_long(&club_cam.reads) == 0 && os_atomic_load_long(&dj_cam.reads) == 0);
	CHECK(failover_vertical_state() == FAILOVER_VERTICAL_READY);
	struct failover_seen seen;
	CHECK(failover_source_seen("Club cam", &seen));
	CHECK(!seen.on_main && seen.on_vertical); /* a feed only the vertical canvas shows is not "unseen" */
	CHECK_STR(seen.vertical_scene, "Tall club");
	CHECK_STR(seen.scene, "");
	CHECK(failover_source_seen("DJ cam", &seen));
	CHECK(seen.on_main && !seen.on_vertical);
	CHECK_STR(seen.scene, "DJ");
	CHECK(!failover_leaves_in_ms("DJ cam") && !failover_leaves_in_ms("Club cam"));

	step("the collection loads: both on, each canvas with a fallback list of its own that names a \"BRB\"");
	load_settings("{\"enabled\":true,\"delayMs\":500,\"returnWhenBack\":true,\"returnAfterMs\":1000,"
		      "\"scenes\":[{\"name\":\"BRB\"}],"
		      "\"vertical\":{\"enabled\":true,\"scenes\":[{\"name\":\"Tall club\"},{\"name\":\"BRB\"}]}}");
	failover_get_config(&config);
	CHECK(config.canvas[FO_MAIN].enabled && config.canvas[FO_VERTICAL].enabled);
	CHECK(config.canvas[FO_VERTICAL].scene_count == 2);
	const uint64_t loaded_at = os_gettime_ns();

	step("a feed dies that only the vertical canvas shows: nothing for 15 s after loading, then the vertical canvas alone "
	     "goes to its own BRB");
	os_atomic_set_long(&club_cam.live, 0);
	wait_ms(12000);
	CHECK(events.num == 0 && vertical_moves == 0 && main_cuts == 0);
	/* each feed is read once a check (twice a second), not once per canvas */
	const long reads = os_atomic_load_long(&dj_cam.reads);
	const long checks = (long)((os_gettime_ns() - loaded_at) / 500000000ULL);
	CHECK(reads >= checks - 2 && reads <= checks + 2);
	CHECK(os_atomic_load_long(&club_cam.reads) >= checks - 2 && os_atomic_load_long(&club_cam.reads) <= checks + 2);
	CHECK(wait_for(vertical_shows, "BRB", 8000));
	wait_ms(300);
	CHECK(vertical_moves == 1 && main_cuts == 0);
	CHECK(main_shows("DJ")); /* main never moved, and main's own "BRB" is not on anything */
	CHECK(events.num == 1 && relay_events == 1);
	if (events.num == 1) {
		CHECK_STR(events.array[0].canvas, "vertical");
		CHECK_STR(events.array[0].from, "Tall club");
		CHECK_STR(events.array[0].to, "BRB");
		CHECK_STR(events.array[0].source, "Club cam");
		CHECK_STR(events.array[0].reason, "signal-lost");
		CHECK_STR(events.array[0].mode, "list");
		CHECK(strstr(events.array[0].title, "Vertical canvas: ") == events.array[0].title);
	}
	wait_ms(700); /* the next check has seen it */
	struct failover_status status;
	failover_get_status(&status);
	CHECK_STR(status.program, "DJ");
	CHECK_STR(status.vertical_program, "BRB");

	step("the feed comes back: the vertical canvas goes back, main still has nothing to do");
	os_atomic_set_long(&club_cam.live, 1);
	CHECK(wait_for(vertical_shows, "Tall club", 10000));
	wait_ms(300);
	CHECK(events.num == 2 && main_cuts == 0);
	if (events.num == 2) {
		CHECK_STR(events.array[1].canvas, "vertical");
		CHECK_STR(events.array[1].mode, "return");
		CHECK_STR(events.array[1].to, "Tall club");
	}

	step("a feed on both dies: each canvas goes to its own backup, main first");
	load_settings("{\"enabled\":true,\"delayMs\":500,\"scenes\":[{\"name\":\"BRB\"}],"
		      "\"vertical\":{\"enabled\":true,\"scenes\":[{\"name\":\"Tall club\"},{\"name\":\"BRB\"}]}}");
	vertical_switch("Club"); /* the vertical canvas's "Club" shows the DJ cam, unlike main's */
	wait_ms(16000);          /* the quiet after a collection loads */
	da_resize(events, 0);
	relay_events = 0;
	vertical_moves = main_cuts = 0;
	CHECK(failover_leaves_in_ms("DJ cam") == 3500 && !failover_leaves_in_ms("Club cam"));
	os_atomic_set_long(&dj_cam.live, 0);
	CHECK(wait_for(main_shows, "BRB", 8000));
	CHECK(wait_for(vertical_shows, "Tall club", 8000)); /* first in its list, and its feed is fine */
	wait_ms(300);
	CHECK(events.num == 2 && relay_events == 2 && vertical_moves == 1 && main_cuts == 1);
	if (events.num == 2) {
		CHECK_STR(events.array[0].canvas, "landscape");
		CHECK_STR(events.array[0].from, "DJ");
		CHECK_STR(events.array[0].to, "BRB");
		CHECK(strstr(events.array[0].title, "Vertical canvas") ==
		      NULL); /* main's event reads as it always did */
		CHECK_STR(events.array[1].canvas, "vertical");
		CHECK_STR(events.array[1].from, "Club"); /* the vertical canvas's Club, which shows the DJ cam */
		CHECK_STR(events.array[1].to, "Tall club");
		CHECK_STR(events.array[1].source, "DJ cam");
	}

	step("the operator cuts the vertical canvas back to the scene it left, its feed still dead: that canvas is left "
	     "alone, and main is not moved");
	vertical_switch("Club");
	wait_ms(6000);
	CHECK(vertical_shows("Club") && main_shows("BRB"));
	CHECK(events.num == 2 && vertical_moves == 2 && main_cuts == 1);

	step("links are set, renamed and erased on the UI thread while the checks run: the plugin reads them there and "
	     "nowhere else (the sanitizers watch), and switches nothing");
	os_atomic_set_long(&dj_cam.live, 1);
	cut("DJ");
	wait_ms(1000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	const long edits = churn_links(4000);
	printf("    %ld edits\n", edits);
	CHECK(edits > 1000);
	CHECK(events.num == 0 && vertical_moves == 0 && main_cuts == 0 && held_back == 0);
	CHECK(main_shows("DJ") && vertical_shows("Club"));

	step("linked scenes: main fails over to a scene with a link, the vertical canvas would have chosen another one; the "
	     "link wins, in one move, and nothing fights");
	set_linked("BRB", "BRB");
	vertical_switch("Club"); /* shows the DJ cam: on its own it would go to "Tall club" */
	wait_ms(4000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	link_line[0] = '\0';
	os_atomic_set_long(&dj_cam.live, 0);
	CHECK(wait_for(main_shows, "BRB", 8000));
	wait_ms(6000);
	CHECK(vertical_shows("BRB")); /* where the link put it */
	CHECK(vertical_moves == 1 && main_cuts == 1);
	CHECK(events.num == 1); /* main's; the vertical canvas made no switch of its own */
	if (events.num >= 1)
		CHECK_STR(events.array[0].canvas, "landscape");
	CHECK(strstr(link_line, "link takes the vertical canvas to \"BRB\"") != NULL);

	step("a linked move made by the plugin's own main switch is not the operator's: pulled back onto the scene its own "
	     "failover left, the vertical canvas is not left there");
	os_atomic_set_long(&dj_cam.live, 1);
	link_scene("BRB", "Club"); /* main's BRB pulls the vertical canvas's Club along, which shows the DJ cam */
	cut("Club");
	vertical_switch("Club");
	wait_ms(4000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	os_atomic_set_long(&dj_cam.live, 0); /* only the vertical canvas shows it */
	CHECK(wait_for(vertical_shows, "Tall club", 8000));
	CHECK(main_shows("Club"));
	wait_ms(3500);
	os_atomic_set_long(&club_cam.live, 0); /* now main's feed: main goes to BRB, whose link says "Club" */
	CHECK(wait_for(main_shows, "BRB", 8000));
	/* An operator's cut back to "Club", its feed still dead, would be left alone. This one is the link's, made by
	 * the plugin's own switch: the vertical canvas is judged where it was put, and moves on to its BRB. */
	CHECK(wait_for(vertical_shows, "BRB", 10000));
	wait_ms(5000);
	CHECK(vertical_shows("BRB") && main_shows("BRB"));
	CHECK(vertical_moves == 3 && main_cuts == 1); /* to Tall club, to Club by the link, to BRB: and then quiet */
	CHECK(events.num == 3);
	if (events.num == 3) {
		CHECK_STR(events.array[0].canvas, "vertical");
		CHECK_STR(events.array[1].canvas, "landscape");
		CHECK_STR(events.array[2].canvas, "vertical");
		CHECK_STR(events.array[2].from, "Club");
		CHECK_STR(events.array[2].to, "BRB");
		CHECK_STR(events.array[2].source, "DJ cam");
	}

	step("a link is set while the UI thread is busy and the check doesn't know it yet: main's switch is held back for a "
	     "check and decided again with the link, so the vertical canvas is not left on the dead scene it pulls it to");
	os_atomic_set_long(&club_cam.live, 1);
	os_atomic_set_long(&dj_cam.live, 1);
	link_scene("BRB", NULL);
	cut("DJ");
	vertical_switch("Club"); /* both show the DJ cam */
	wait_ms(4000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	CHECK(held_back == 0);
	os_atomic_set_long(&dj_cam.live, 0);
	/* main's BRB now pulls the vertical canvas's Club along, which shows the dead feed */
	set_linked("BRB", "Club");
	/* the read of the links it asked for, and both switches, decided without the link */
	CHECK(ui_busy_until_queued(3, 5000));
	CHECK(main_cuts == 0 && vertical_moves == 0);
	CHECK(wait_for(main_shows, "BRB", 8000));
	CHECK(held_back == 1);
	wait_ms(6000);
	CHECK(main_shows("BRB") && vertical_shows("Tall club"));
	CHECK(main_cuts == 1 && held_back == 1);

	step("a feed dies while main is in a long transition to a linked scene: the vertical canvas waits for the link, then "
	     "switches once and stays");
	os_atomic_set_long(&club_cam.live, 1);
	os_atomic_set_long(&dj_cam.live, 1);
	link_scene("BRB", NULL);
	link_scene("DJ", "Tall club");
	vertical_switch("Tall club");
	wait_ms(4000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	main_fade_ms = 3000;
	cut("DJ"); /* the operator; the link names the scene the vertical canvas is on already */
	wait_ms(400);
	os_atomic_set_long(&club_cam.live, 0);
	wait_ms(2000); /* dead for longer than the wait, main still in its transition */
	CHECK(vertical_shows("Tall club") && events.num == 0);
	CHECK(wait_for(vertical_shows, "BRB", 8000));
	wait_ms(5000);
	CHECK(vertical_shows("BRB") && main_shows("DJ"));
	CHECK(events.num == 1 && vertical_moves == 1); /* never pulled back by the link's second pull */
	main_fade_ms = FADE_MS;

	step("the vertical canvas is switched off: nothing is switched there, main is still protected");
	os_atomic_set_long(&club_cam.live, 1);
	link_scene("DJ", NULL);
	wait_ms(1000);
	vertical_switch("Tall DJ");
	wait_ms(4000);
	da_resize(events, 0);
	vertical_moves = main_cuts = 0;
	vertical_set_on(false);
	CHECK(!obs_canvas_has_video(vertical));
	CHECK(failover_vertical_state() == FAILOVER_VERTICAL_OFF);
	os_atomic_set_long(&dj_cam.live, 0);
	CHECK(wait_for(main_shows, "BRB", 8000));
	wait_ms(4000);
	CHECK(vertical_moves == 0 && events.num == 1);
	CHECK(vertical_shows("Tall DJ"));
	step("switched on again with the feed long dead: now it goes");
	vertical_set_on(true);
	CHECK(failover_vertical_state() == FAILOVER_VERTICAL_READY);
	CHECK(wait_for(vertical_shows, "Tall club", 8000));
	wait_ms(300);
	CHECK(events.num == 2 && vertical_moves == 1);

	step("saving the collection: the vertical canvas's settings are in the block, next to main's");
	obs_data_t *collection = obs_data_create();
	frontend_save(collection, true, NULL);
	obs_data_t *block = obs_data_get_obj(collection, "ctd-failover");
	CHECK(block != NULL);
	obs_data_t *saved_vertical = obs_data_get_obj(block, "vertical");
	CHECK(saved_vertical && obs_data_get_bool(saved_vertical, "enabled"));
	CHECK(obs_data_get_bool(block, "enabled"));
	obs_data_release(saved_vertical);
	obs_data_release(block);
	obs_data_release(collection);

	step("CTD Relay's cameras: one dies on program, the backup is hidden and so not playing; Relay says it is online, so "
	     "it starts to play while the wait runs and main goes to it");
	obs_source_t *a_source = obs_source_create("ctd_relay_feed_source", "Phone A", NULL, NULL);
	obs_source_t *b_source = obs_source_create("ctd_relay_feed_source", "Phone B", NULL, NULL);
	obs_scene_t *m_a = obs_scene_create("Cam A");
	obs_scene_t *m_b = obs_scene_create("Cam B");
	add_feed(m_a, "Phone A");
	add_feed(m_b, "Phone B");
	load_settings("{\"enabled\":true,\"delayMs\":2000,\"returnWhenBack\":true,\"returnAfterMs\":1000,"
		      "\"scenes\":[{\"name\":\"Cam B\"},{\"name\":\"BRB\"}]}");
	cut("Cam A");
	wait_ms(16000); /* the quiet after a collection loads */
	da_resize(events, 0);
	main_cuts = 0;
	CHECK(os_atomic_load_long(&phone_a.shown) == 1);
	CHECK(os_atomic_load_long(&phone_b.starts) == 0); /* nothing plays a backup while all is well */
	os_atomic_set_long(&phone_a.sends, 0);
	os_atomic_set_long(&phone_a.online, 0);
	CHECK(wait_shown(&phone_b, true, 1500));
	CHECK(main_shows("Cam A")); /* it plays before it is needed */
	CHECK(wait_for(main_shows, "Cam B", 6000));
	wait_ms(300);
	CHECK(events.num == 1 && main_cuts == 1);
	if (events.num == 1) {
		CHECK_STR(events.array[0].to, "Cam B");
		CHECK_STR(events.array[0].source, "Phone A");
		CHECK_STR(events.array[0].reason, "signal-lost");
	}
	CHECK(os_atomic_load_long(&phone_b.starts) == 1); /* never stopped in between */

	step("it sends again: it was kept playing, so its pictures are seen, and main goes back; the backup then stops");
	wait_ms(3000);
	CHECK(os_atomic_load_long(&phone_a.shown) == 1);
	os_atomic_set_long(&phone_a.online, 1);
	wait_ms(2500);
	CHECK(main_shows("Cam B")); /* online is not enough to go back: no pictures yet */
	os_atomic_set_long(&phone_a.sends, 1);
	CHECK(wait_for(main_shows, "Cam A", 6000));
	CHECK(wait_shown(&phone_b, false, 8000));
	CHECK(events.num == 2 && main_cuts == 2);

	step("it dies again with the hidden backup offline: straight to the scene without a camera");
	os_atomic_set_long(&phone_b.sends, 0);
	os_atomic_set_long(&phone_b.online, 0);
	os_atomic_set_long(&phone_a.sends, 0);
	CHECK(wait_for(main_shows, "BRB", 8000));
	wait_ms(300);
	CHECK(events.num == 3 && main_cuts == 3);
	CHECK(os_atomic_load_long(&phone_b.starts) == 1);
	CHECK(os_atomic_load_long(&phone_a.shown) == 1); /* for the way back */

	step("OBS closes");
	frontend_events(OBS_FRONTEND_EVENT_EXIT, NULL);
	failover_stop();
	ui_pump();
	CHECK(wait_shown(&phone_a, false, 2000)); /* nothing is left playing for the failover */
	obs_set_output_source(0, NULL);
	obs_canvas_set_channel(vertical, 0, NULL);
	signal_handler_disconnect(obs_source_get_signal_handler(main_fade), "transition_stop", main_fade_stopped, NULL);
	obs_source_release(main_fade);
	obs_source_release(vertical_fade);
	/* a canvas keeps its scenes until they are removed */
	obs_scene_t *const scenes[] = {v_tall_club, v_tall_dj, v_club, v_brb, m_club, m_dj, m_wide, m_brb, m_a, m_b};
	for (size_t i = 0; i < sizeof(scenes) / sizeof(*scenes); i++) {
		obs_source_remove(obs_scene_get_source(scenes[i]));
		obs_scene_release(scenes[i]);
	}
	obs_canvas_remove(vertical);
	obs_canvas_release(vertical);
	obs_source_release(club_source);
	obs_source_release(dj_source);
	obs_source_release(a_source);
	obs_source_release(b_source);
	obs_shutdown();
	text_lookup_destroy(locale);
	da_free(events);
	da_free(ui_tasks);
	if (bnum_allocs()) {
		printf("FAIL: %ld allocations were not freed\n", bnum_allocs());
		failures++;
	}
	if (failures) {
		printf("ctd-failover-obs-test: %d failed\n", failures);
		return 1;
	}
	printf("ctd-failover-obs-test: all passed\n");
	return 0;
}
