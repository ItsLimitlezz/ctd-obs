/*
 * ctd-failure-picture-obs-test: failure pictures in a real libobs (src/obs/failure-probe.c behind failover.c), and how
 * many video frames of one viewers get to see. Run by obs/failover-obs-test.sh; about a minute, because the waits are
 * the real ones (15 s of quiet after loading, 3 s between switches).
 *
 * Real here: libobs with its graphics (60 frames a second), scenes, a canvas named "Vertical", the picture drawn small,
 * read back and compared, failover.c's thread, its settings in the scene collection.
 * Stand-ins: two capture cards (sources with the id of OBS's own, v4l2_input) that draw a live picture, a moving one, or
 * their "no signal" screen; OBS's frontend, with a transition of half a second and the hard cut (ctd_program_cut); the
 * vertical canvas's switch.
 *
 * Frames are counted on the graphics thread, once per frame that is drawn while the program scene is still the one with
 * the failed card in it. The card changes at the start of a frame, as a real one does.
 */
#include "failover-settings.h"
#include "failover.h"

#include <graphics/graphics.h>
#include <graphics/vec4.h>
#include <obs-frontend-api.h>
#include <obs.h>
#include <util/bmem.h>
#include <util/darray.h>
#include <util/platform.h>
#include <util/threading.h>

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define FADE_MS 500

static int failures;

#define CHECK(cond)                                                            \
	do {                                                                   \
		if (!(cond)) {                                                 \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                            \
		}                                                              \
	} while (0)

/* ---------------------------------------------------- the capture cards -- */

enum shows { LIVE, SLATE, STILL, NOTHING };

struct card {
	volatile long wanted;
	volatile long shows; /* what it has drawn since the start of this frame */
	volatile long frames;
};

static struct card card_a, card_b;

static const char *card_name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return "Capture card (stand-in)";
}

static void *card_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return strcmp(obs_source_get_name(source), "Card A") == 0 ? &card_a : &card_b;
}

static void nothing(void *data)
{
	UNUSED_PARAMETER(data);
}

static void card_tick(void *data, float seconds)
{
	UNUSED_PARAMETER(seconds);
	struct card *card = data;
	os_atomic_set_long(&card->shows, os_atomic_load_long(&card->wanted));
	os_atomic_inc_long(&card->frames);
}

static uint32_t card_width(void *data)
{
	return os_atomic_load_long(&((struct card *)data)->shows) == NOTHING ? 0 : 1280;
}

static uint32_t card_height(void *data)
{
	return os_atomic_load_long(&((struct card *)data)->shows) == NOTHING ? 0 : 720;
}

static void box(float x, float y, uint32_t w, uint32_t h, uint32_t argb)
{
	gs_effect_t *solid = obs_get_base_effect(OBS_EFFECT_SOLID);
	gs_effect_set_color(gs_effect_get_param_by_name(solid, "color"), argb);
	gs_matrix_push();
	gs_matrix_translate3f(x, y, 0.0f);
	while (gs_effect_loop(solid, "Solid"))
		gs_draw_sprite(NULL, 0, w, h);
	gs_matrix_pop();
}

static void card_render(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(effect);
	struct card *card = data;
	const long shows = os_atomic_load_long(&card->shows);
	if (shows == SLATE) { /* a box with a line of text in it, on blue */
		box(0, 0, 1280, 720, 0xFF1020A0);
		box(350, 250, 580, 220, 0xFF141414);
		box(400, 330, 480, 60, 0xFFF0F0F0);
		return;
	}
	const float at = shows == STILL ? 100.0f : (float)(os_atomic_load_long(&card->frames) % 200) * 4.0f;
	box(0, 0, 1280, 720, 0xFF405030);
	box(at, 200, 300, 400, 0xFF80A0D0);
}

/* ------------------------------------------- OBS's frontend, as a stand-in -- */

struct ui_task {
	obs_task_t task;
	void *param;
};

static pthread_mutex_t ui_lock = PTHREAD_MUTEX_INITIALIZER;
static DARRAY(struct ui_task) ui_tasks;

static void ui_handler(obs_task_t task, void *param, bool wait)
{
	UNUSED_PARAMETER(wait);
	const struct ui_task queued = {task, param};
	pthread_mutex_lock(&ui_lock);
	da_push_back(ui_tasks, &queued);
	pthread_mutex_unlock(&ui_lock);
}

static void wait_ms(uint64_t ms)
{
	const uint64_t until = os_gettime_ns() + ms * 1000000ULL;
	do {
		struct ui_task next = {0};
		pthread_mutex_lock(&ui_lock);
		if (ui_tasks.num) {
			next = ui_tasks.array[0];
			da_erase(ui_tasks, 0);
		}
		pthread_mutex_unlock(&ui_lock);
		if (next.task)
			next.task(next.param);
		else
			os_sleep_ms(1); /* Qt's event loop wakes at once; this is as good */
	} while (os_gettime_ns() < until);
}

static obs_source_t *main_fade, *vertical_fade;
static obs_canvas_t *vertical;
static obs_frontend_event_cb frontend_events;
static obs_frontend_save_cb frontend_save;
static int fades, cuts, vertical_cuts;
static char last_reason[32];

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
	UNUSED_PARAMETER(b);
	UNUSED_PARAMETER(t);
	if (!a)
		return;
	gs_effect_t *effect = obs_get_base_effect(OBS_EFFECT_DEFAULT);
	gs_effect_set_texture(gs_effect_get_param_by_name(effect, "image"), a);
	while (gs_effect_loop(effect, "Draw"))
		gs_draw_sprite(NULL, 0, cx, cy);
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

void obs_frontend_set_current_scene(obs_source_t *scene)
{
	fades++;
	obs_transition_start(main_fade, OBS_TRANSITION_MODE_AUTO, FADE_MS, scene);
}

static void proc_program_cut(void *unused, calldata_t *cd)
{
	UNUSED_PARAMETER(unused);
	obs_source_t *scene = obs_get_source_by_name(calldata_string(cd, "scene"));
	cuts++;
	obs_transition_set(main_fade, scene);
	obs_source_release(scene);
	calldata_set_bool(cd, "success", true);
}

static void proc_vertical_enabled(void *unused, calldata_t *cd)
{
	UNUSED_PARAMETER(unused);
	calldata_set_bool(cd, "enabled", true);
}

static void proc_vertical_switch(void *unused, calldata_t *cd)
{
	UNUSED_PARAMETER(unused);
	obs_scene_t *scene = obs_canvas_get_scene_by_name(vertical, calldata_string(cd, "scene"));
	if (calldata_bool(cd, "cut")) {
		vertical_cuts++;
		obs_transition_set(vertical_fade, obs_scene_get_source(scene));
	} else {
		obs_transition_start(vertical_fade, OBS_TRANSITION_MODE_AUTO, FADE_MS, obs_scene_get_source(scene));
	}
	obs_scene_release(scene);
	calldata_set_bool(cd, "switched", true);
}

void obs_frontend_add_event_callback(obs_frontend_event_cb callback, void *data)
{
	UNUSED_PARAMETER(data);
	frontend_events = callback;
}

void obs_frontend_remove_event_callback(obs_frontend_event_cb callback, void *data)
{
	UNUSED_PARAMETER(callback);
	UNUSED_PARAMETER(data);
}

void obs_frontend_add_save_callback(obs_frontend_save_cb callback, void *data)
{
	UNUSED_PARAMETER(data);
	frontend_save = callback;
}

void obs_frontend_remove_save_callback(obs_frontend_save_cb callback, void *data)
{
	UNUSED_PARAMETER(callback);
	UNUSED_PARAMETER(data);
}

const char *obs_module_text(const char *key)
{
	return key;
}

int ms_feed_online(const char *profile_id, const char *feed)
{
	UNUSED_PARAMETER(profile_id);
	UNUSED_PARAMETER(feed);
	return -1;
}

void ms_post_event(const char *type, obs_data_t *data)
{
	UNUSED_PARAMETER(type);
	UNUSED_PARAMETER(data);
}

void ws_vendor_emit(const char *type, obs_data_t *data)
{
	UNUSED_PARAMETER(type);
	if (strcmp(obs_data_get_string(data, "canvas"), "landscape") == 0)
		snprintf(last_reason, sizeof(last_reason), "%s", obs_data_get_string(data, "reason"));
}

static void log_line(int level, const char *format, va_list args, void *unused)
{
	UNUSED_PARAMETER(unused);
	char line[1024];
	vsnprintf(line, sizeof(line), format, args);
	if (strstr(line, "[CTD] failover"))
		printf("    log: %s\n", line);
	else if (level <= LOG_WARNING)
		fprintf(stderr, "libobs: %s\n", line);
}

/* ------------------------------------------------------------ the show -- */

/* frames that viewers got with the slate of card A on program */
static volatile long slate_frames, drawn_frames;
static uint64_t counted_ns;
static obs_source_t *scene_a;

static void count_frame(void *unused)
{
	UNUSED_PARAMETER(unused);
	const uint64_t frame = obs_get_video_frame_time();
	if (frame == counted_ns)
		return; /* the other canvas */
	counted_ns = frame;
	os_atomic_inc_long(&drawn_frames);
	/* while a transition runs, the scene it leaves is still in the picture */
	obs_source_t *a = obs_transition_get_source(main_fade, OBS_TRANSITION_SOURCE_A);
	if (a == scene_a && os_atomic_load_long(&card_a.shows) == SLATE)
		os_atomic_inc_long(&slate_frames);
	obs_source_release(a);
}

static bool on_program(const char *name)
{
	obs_source_t *shown = obs_transition_get_active_source(main_fade);
	const bool same = shown && strcmp(obs_source_get_name(shown), name) == 0;
	obs_source_release(shown);
	return same;
}

static bool wait_program(const char *name, uint64_t ms)
{
	for (uint64_t waited = 0; waited < ms; waited += 5) {
		if (on_program(name))
			return true;
		wait_ms(5);
	}
	return on_program(name);
}

static void show(struct card *card, enum shows what)
{
	os_atomic_set_long(&card->wanted, what);
}

static obs_scene_t *scene_with(const char *name, obs_source_t *source)
{
	obs_scene_t *scene = obs_scene_create(name);
	if (source)
		obs_scene_add(scene, source);
	return scene;
}

static void operator_cuts(const char *name)
{
	obs_source_t *scene = obs_get_source_by_name(name);
	obs_transition_set(main_fade, scene);
	obs_source_release(scene);
}

static void load(obs_data_t *block)
{
	obs_data_t *collection = obs_data_create();
	obs_data_set_obj(collection, "ctd-failover", block);
	frontend_save(collection, false, NULL);
	obs_data_release(collection);
}

struct wanted {
	const char *name;
	struct failover_camera camera;
};

static void find_camera(void *param, const struct failover_camera *found)
{
	struct wanted *wanted = param;
	if (strcmp(found->name, wanted->name) == 0)
		wanted->camera = *found;
}

static enum fo_reason how_is(const char *name)
{
	struct wanted wanted = {.name = name};
	failover_cameras(find_camera, &wanted);
	CHECK(wanted.camera.device);
	return wanted.camera.reason;
}

static int compare(const void *a, const void *b)
{
	return *(const int *)a - *(const int *)b;
}

static void step(const char *what)
{
	printf("- %s\n", what);
}

int main(void)
{
	setvbuf(stdout, NULL, _IOLBF, 0);
	base_set_log_handler(log_line, NULL);
	da_init(ui_tasks);
	if (!obs_startup("en-US", NULL, NULL))
		return 2;
	obs_set_ui_task_handler(ui_handler);
	struct obs_video_info vi = {
		.graphics_module = "libobs-opengl",
		.fps_num = 60,
		.fps_den = 1,
		.base_width = 640,
		.base_height = 360,
		.output_width = 640,
		.output_height = 360,
		.output_format = VIDEO_FORMAT_NV12,
		.colorspace = VIDEO_CS_709,
		.range = VIDEO_RANGE_PARTIAL,
		.scale_type = OBS_SCALE_BILINEAR,
	};
	struct obs_audio_info ai = {.samples_per_sec = 48000, .speakers = SPEAKERS_STEREO};
	if (!obs_reset_audio(&ai) || obs_reset_video(&vi) != OBS_VIDEO_SUCCESS) {
		fprintf(stderr, "libobs has no video here (it needs a display: xvfb-run)\n");
		return 2;
	}
	struct obs_source_info card_info = {
		.id = "v4l2_input",
		.type = OBS_SOURCE_TYPE_INPUT,
		.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_CUSTOM_DRAW,
		.get_name = card_name,
		.create = card_create,
		.destroy = nothing,
		.get_width = card_width,
		.get_height = card_height,
		.video_tick = card_tick,
		.video_render = card_render,
	};
	obs_register_source(&card_info);
	struct obs_source_info fade_info = {
		.id = "ctd_test_fade",
		.type = OBS_SOURCE_TYPE_TRANSITION,
		.get_name = fade_name,
		.create = fade_create,
		.destroy = nothing,
		.video_render = fade_video,
		.audio_render = fade_audio,
	};
	obs_register_source(&fade_info);
	proc_handler_t *ph = obs_get_proc_handler();
	proc_handler_add(ph, "void ctd_program_cut(in string scene, out bool success, out string error)",
			 proc_program_cut, NULL);
	proc_handler_add(ph, "void ctd_vertical_get_enabled(out bool enabled)", proc_vertical_enabled, NULL);
	proc_handler_add(ph, "void ctd_vertical_failover_switch(in string scene, in bool cut, out bool switched)",
			 proc_vertical_switch, NULL);

	obs_source_t *a = obs_source_create("v4l2_input", "Card A", NULL, NULL);
	obs_source_t *b = obs_source_create("v4l2_input", "Card B", NULL, NULL);
	obs_scene_t *with_a = scene_with("Cam A", a), *with_b = scene_with("Cam B", b), *brb = scene_with("BRB", NULL);
	scene_a = obs_scene_get_source(with_a);
	vertical = obs_canvas_create("Vertical", NULL, PROGRAM);
	obs_canvas_reset_video(vertical, &vi);
	obs_scene_t *tall_a = obs_canvas_scene_create(vertical, "Tall A");
	obs_scene_t *tall_b = obs_canvas_scene_create(vertical, "Tall B");
	obs_scene_t *tall_brb = obs_canvas_scene_create(vertical, "Tall BRB");
	obs_scene_add(tall_a, a);
	main_fade = obs_source_create_private("ctd_test_fade", "main fade", NULL);
	vertical_fade = obs_source_create_private("ctd_test_fade", "vertical fade", NULL);
	obs_set_output_source(0, main_fade);
	obs_canvas_set_channel(vertical, 0, vertical_fade);
	operator_cuts("Cam A");
	obs_transition_set(vertical_fade, obs_scene_get_source(tall_a));
	failover_start();
	obs_add_main_rendered_callback(count_frame, NULL);
	frontend_events(OBS_FRONTEND_EVENT_FINISHED_LOADING, NULL);

	step("saving what the card shows when it fails, with the failover still off");
	uint8_t slate[FP_BYTES], again[FP_BYTES];
	show(&card_a, SLATE);
	wait_ms(200);
	CHECK(failover_capture_picture("Card A", slate));
	CHECK(failover_capture_picture("Card A", again) && fp_matches(slate, again));
	/* the colours are the card's, not swapped or shifted: 0x1020A0, and white in the middle */
	CHECK(abs(slate[0] - 0x10) < 3 && abs(slate[1] - 0x20) < 3 && abs(slate[2] - 0xA0) < 3);
	const uint8_t *middle = slate + (FP_HEIGHT / 2 * FP_WIDTH + FP_WIDTH / 2) * 3;
	CHECK(middle[0] > 230 && middle[1] > 230 && middle[2] > 230);
	CHECK(!failover_capture_picture("BRB", again) && !failover_capture_picture("No such card", again));
	show(&card_b, NOTHING);
	wait_ms(200);
	CHECK(!failover_capture_picture("Card B", again));
	show(&card_b, LIVE);
	struct fp_store pictures = {0};
	CHECK(fp_store_add(&pictures, "Card A", slate) && fp_store_add(&pictures, "Card B", slate));
	obs_data_t *block = obs_data_create_from_json(
		"{\"enabled\":true,\"delayMs\":2000,\"scenes\":[{\"name\":\"Cam B\"},{\"name\":\"BRB\"}],"
		"\"vertical\":{\"enabled\":true,\"scenes\":[{\"name\":\"Tall BRB\"}]},"
		"\"sources\":[{\"source\":\"Card B\",\"frozen\":true}],\"frozenMs\":1000}");
	failover_pictures_to_data(&pictures, block);
	failover_set_pictures(&pictures);
	CHECK(how_is("Card A") == FO_IMAGE_MATCH); /* the settings say so at once, failover on or off */
	show(&card_a, LIVE);
	wait_ms(100);
	CHECK(how_is("Card A") == FO_OK);
	wait_ms(1000);
	CHECK(!cuts && !fades);

	step("the collection loads with both pictures; 15 s of quiet");
	load(block);
	obs_data_release(block);
	wait_ms(15500);
	CHECK(!cuts && !fades && on_program("Cam A"));

	step("card A's slate comes up on air, ten times");
	int seen[10];
	for (int i = 0; i < 10; i++) {
		os_atomic_set_long(&slate_frames, 0);
		os_sleep_ms((uint32_t)(i * 5 % 17)); /* anywhere in a frame, and between two of the slow checks */
		show(&card_a, SLATE);
		CHECK(wait_program("Cam B", 2000));
		wait_ms(100);
		seen[i] = (int)os_atomic_load_long(&slate_frames);
		show(&card_a, LIVE);
		wait_ms(FO_COOLDOWN_MS - 100);
		operator_cuts("Cam A");
		obs_transition_set(vertical_fade, obs_scene_get_source(tall_a));
		wait_ms(300 + (uint64_t)i * 37);
	}
	CHECK(cuts == 10 && fades == 0 && vertical_cuts == 10);
	CHECK(strcmp(last_reason, "image-match") == 0);
	printf("    frames with the slate on air:");
	for (int i = 0; i < 10; i++)
		printf(" %d", seen[i]);
	qsort(seen, 10, sizeof(*seen), compare);
	printf("  (middle %d, worst %d)\n", seen[5], seen[9]);
	/* Known one frame after it first showed, and off air with the next: 2, or 3 when the cut just misses a frame. The
	 * sanitizers and a busy machine are given some room. */
	CHECK(seen[5] <= 4 && seen[9] <= 12);

	step("the backup has a link: the vertical canvas is cut to the linked scene, not faded");
	obs_data_t *link =
		obs_data_create_from_json("{\"canvas\":[{\"width\":640,\"height\":360,\"scene\":\"Tall B\"}]}");
	obs_source_update(obs_scene_get_source(with_b), link);
	obs_data_release(link);
	wait_ms(1500); /* links are read about twice a second */
	cuts = vertical_cuts = 0;
	show(&card_a, SLATE);
	CHECK(wait_program("Cam B", 2000));
	CHECK(cuts == 1 && vertical_cuts == 1 && fades == 0);
	obs_source_t *tall = obs_transition_get_active_source(vertical_fade);
	CHECK(tall == obs_scene_get_source(tall_b));
	obs_source_release(tall);
	obs_data_t *linked = obs_source_get_settings(obs_scene_get_source(with_b));
	obs_data_erase(linked, "canvas");
	obs_data_release(linked);
	show(&card_a, LIVE);
	wait_ms(FO_COOLDOWN_MS + 500);
	operator_cuts("Cam A");
	obs_transition_set(vertical_fade, obs_scene_get_source(tall_a));
	wait_ms(500);

	step("both cards show their slate: not from one to the other");
	show(&card_b, SLATE);
	wait_ms(3500);
	cuts = 0;
	show(&card_a, SLATE);
	CHECK(wait_program("BRB", 2000));
	CHECK(cuts == 1);

	step("card A loses its picture altogether: that takes the wait, and the transition");
	show(&card_a, LIVE);
	show(&card_b, LIVE);
	wait_ms(3500);
	operator_cuts("Cam A");
	wait_ms(1000);
	cuts = fades = 0;
	show(&card_a, NOTHING);
	wait_ms(1500);
	CHECK(on_program("Cam A"));
	CHECK(wait_program("Cam B", 3000));
	CHECK(fades == 1 && cuts == 0 && strcmp(last_reason, "signal-lost") == 0);

	step("card B freezes, which it is watched for");
	wait_ms(3500);
	show(&card_b, STILL);
	CHECK(wait_program("BRB", 6000));
	CHECK(strcmp(last_reason, "frozen-picture") == 0);

	step("the pictures are in the saved collection; OBS closes");
	obs_data_t *collection = obs_data_create();
	frontend_save(collection, true, NULL);
	block = obs_data_get_obj(collection, "ctd-failover");
	obs_data_array_t *list = obs_data_get_array(block, "pictures");
	CHECK(obs_data_array_count(list) == 2);
	obs_data_array_release(list);
	obs_data_release(block);
	obs_data_release(collection);
	frontend_events(OBS_FRONTEND_EVENT_EXIT, NULL);
	obs_remove_main_rendered_callback(count_frame, NULL);
	failover_stop();
	wait_ms(50);
	printf("    %ld frames drawn\n", os_atomic_load_long(&drawn_frames));
	obs_set_output_source(0, NULL);
	obs_canvas_set_channel(vertical, 0, NULL);
	obs_source_release(main_fade);
	obs_source_release(vertical_fade);
	obs_scene_t *const scenes[] = {with_a, with_b, brb, tall_a, tall_b, tall_brb};
	for (size_t i = 0; i < sizeof(scenes) / sizeof(*scenes); i++) {
		obs_source_remove(obs_scene_get_source(scenes[i]));
		obs_scene_release(scenes[i]);
	}
	obs_canvas_remove(vertical);
	obs_canvas_release(vertical);
	obs_source_release(a);
	obs_source_release(b);
	obs_shutdown();
	da_free(ui_tasks);
	if (bnum_allocs()) {
		printf("FAIL: %ld allocations were not freed\n", bnum_allocs());
		failures++;
	}
	if (failures) {
		printf("ctd-failure-picture-obs-test: %d failed\n", failures);
		return 1;
	}
	printf("ctd-failure-picture-obs-test: all passed\n");
	return 0;
}
