/*
 * A canvas that is off keeps its size (obs_canvas_disable_video), so what is placed in its scenes stays where it was
 * put; and items that were placed while a canvas had no size are placed again once it gets one. In this repository's
 * libobs, without video or a graphics card: the canvas is never on here (server/test/vertical_later.py turns it on).
 */
#include <obs.h>
#include <util/bmem.h>

#include <math.h>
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

static const char *picture_name(void *unused)
{
	UNUSED_PARAMETER(unused);
	return "picture";
}

static void *picture_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return source;
}

static void picture_destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static uint32_t picture_width(void *data)
{
	UNUSED_PARAMETER(data);
	return 1920;
}

static uint32_t picture_height(void *data)
{
	UNUSED_PARAMETER(data);
	return 1080;
}

static obs_sceneitem_t *add(obs_scene_t *scene, obs_source_t *source, enum obs_bounds_type type, uint32_t align,
			    float x, float y, float w, float h)
{
	obs_sceneitem_t *item = obs_scene_add(scene, source);
	struct vec2 pos = {{{x, y}}}, bounds = {{{w, h}}};
	obs_sceneitem_set_alignment(item, align);
	obs_sceneitem_set_pos(item, &pos);
	obs_sceneitem_set_bounds_type(item, type);
	if (type != OBS_BOUNDS_NONE)
		obs_sceneitem_set_bounds(item, &bounds);
	return item;
}

static bool is_at(obs_sceneitem_t *item, float x, float y, float w, float h, float scale)
{
	struct vec2 pos, bounds, s;
	obs_sceneitem_get_pos(item, &pos);
	obs_sceneitem_get_bounds(item, &bounds);
	obs_sceneitem_get_scale(item, &s);
	const bool same = fabsf(pos.x - x) < 1.0f && fabsf(pos.y - y) < 1.0f && fabsf(bounds.x - w) < 1.0f &&
			  fabsf(bounds.y - h) < 1.0f && fabsf(s.x - scale) < 0.01f && fabsf(s.y - scale) < 0.01f;
	if (!same)
		printf("  at %.1f,%.1f bounds %.1fx%.1f scale %.2f,%.2f; not %.1f,%.1f %.1fx%.1f %.2f\n", pos.x, pos.y,
		       bounds.x, bounds.y, s.x, s.y, x, y, w, h, scale);
	return same;
}

#define LEFT_TOP (OBS_ALIGN_LEFT | OBS_ALIGN_TOP)

/* the scene as OBS writes it into the scene collection, and as it comes back at the next start */
static obs_source_t *save_and_load(obs_source_t *scene, obs_canvas_t *canvas)
{
	obs_data_t *data = obs_save_source(scene);
	char *json = bstrdup(obs_data_get_json(data));
	obs_data_release(data);
	obs_source_remove(scene);
	obs_source_release(scene);
	data = obs_data_create_from_json(json);
	obs_data_set_string(data, "canvas_uuid", obs_canvas_get_uuid(canvas));
	obs_data_set_string(data, "uuid", "7c0e1cb4-0d3c-4b5f-9a55-0c8f1fbd6f01");
	bfree(json);
	obs_source_t *loaded = obs_load_source(data);
	obs_source_load2(loaded);
	obs_data_release(data);
	return loaded;
}

int main(void)
{
	if (!obs_startup("en-US", NULL, NULL))
		return 2;
	struct obs_source_info picture = {
		.id = "test_picture",
		.type = OBS_SOURCE_TYPE_INPUT,
		.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_CUSTOM_DRAW,
		.get_name = picture_name,
		.create = picture_create,
		.destroy = picture_destroy,
		.get_width = picture_width,
		.get_height = picture_height,
	};
	obs_register_source(&picture);
	obs_source_t *camera = obs_source_create("test_picture", "Camera", NULL, NULL);

	/* 1. off, with a size: everything stays where it is put, also through the scene collection */
	obs_canvas_t *canvas = obs_canvas_create("Off", NULL, PROGRAM);
	CHECK(!obs_canvas_disable_video(canvas, 0, 1280));
	CHECK(obs_canvas_disable_video(canvas, 720, 1280));
	CHECK(!obs_canvas_has_video(canvas));
	obs_scene_t *scene = obs_canvas_scene_create(canvas, "One");
	CHECK(obs_source_get_width(obs_scene_get_source(scene)) == 720);
	CHECK(obs_source_get_height(obs_scene_get_source(scene)) == 1280);
	obs_sceneitem_t *item = add(scene, camera, OBS_BOUNDS_SCALE_OUTER, LEFT_TOP, 0, 0, 720, 1280);
	CHECK(is_at(item, 0, 0, 720, 1280, 1));
	item = add(scene, camera, OBS_BOUNDS_NONE, LEFT_TOP, 100, 200, 0, 0);
	struct vec2 half = {{{0.5f, 0.5f}}};
	obs_sceneitem_set_scale(item, &half);
	const int64_t second = obs_sceneitem_get_id(item);
	CHECK(is_at(item, 100, 200, 0, 0, 0.5f));
	obs_source_t *loaded = save_and_load(obs_scene_get_source(scene), canvas);
	scene = obs_scene_from_source(loaded);
	CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, 1), 0, 0, 720, 1280, 1));
	CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, second), 100, 200, 0, 0, 0.5f));

	/* the size changes while it is off: things keep their place in the picture */
	CHECK(obs_canvas_disable_video(canvas, 1080, 1920));
	CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, 1), 0, 0, 1080, 1920, 1.5f));
	CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, second), 150, 300, 0, 0, 0.75f));
	obs_source_release(loaded);
	obs_canvas_release(canvas);

	/* 2. placed while the canvas had no size (as before this fix), saved like that and loaded again: all of it is
	 * placed again when the canvas gets its size */
	for (int reload = 0; reload < 2; reload++) {
		canvas = obs_canvas_create(reload ? "Saved broken" : "Broken", NULL, PROGRAM);
		scene = obs_canvas_scene_create(canvas, "One");
		const int64_t cover =
			obs_sceneitem_get_id(add(scene, camera, OBS_BOUNDS_SCALE_OUTER, LEFT_TOP, 0, 0, 720, 1280));
		const int64_t text =
			obs_sceneitem_get_id(add(scene, camera, OBS_BOUNDS_NONE, OBS_ALIGN_CENTER, 360, 640, 0, 0));
		item = add(scene, camera, OBS_BOUNDS_NONE, LEFT_TOP, 100, 200, 0, 0);
		obs_sceneitem_set_scale(item, &half);
		const int64_t scaled = obs_sceneitem_get_id(item);
		const int64_t upper =
			obs_sceneitem_get_id(add(scene, camera, OBS_BOUNDS_SCALE_INNER, LEFT_TOP, 0, 0, 720, 640));
		const int64_t lower =
			obs_sceneitem_get_id(add(scene, camera, OBS_BOUNDS_SCALE_INNER, LEFT_TOP, 0, 640, 720, 640));
		loaded = reload ? save_and_load(obs_scene_get_source(scene), canvas) : obs_scene_get_source(scene);
		scene = obs_scene_from_source(loaded);
		CHECK(obs_canvas_disable_video(canvas, 720, 1280));
		CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, cover), 0, 0, 720, 1280, 1));
		CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, text), 360, 640, 0, 0, 1));
		CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, scaled), 0, 0, 0, 0, 1));
		CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, upper), 0, 0, 720, 640, 1));
		CHECK(is_at(obs_scene_find_sceneitem_by_id(scene, lower), 0, 640, 720, 640, 1));
		/* once: what is moved afterwards isn't touched by the next change */
		item = obs_scene_find_sceneitem_by_id(scene, lower);
		struct vec2 pos = {{{72, 128}}};
		obs_sceneitem_set_pos(item, &pos);
		CHECK(obs_canvas_disable_video(canvas, 1080, 1920));
		CHECK(is_at(item, 108, 192, 1080, 960, 1.5f));
		obs_source_release(loaded);
		obs_canvas_release(canvas);
	}

	obs_source_release(camera);
	obs_shutdown();
	printf(failures ? "size while off: %d failed\n" : "size while off: all passed\n", failures);
	return failures ? 1 : 0;
}
