/* Failover from CTD OBS Web: see ws-failover.h, and docs/api.md "Failover". */

#include "ws-failover.h"
#include "failover.h"

#include <obs-module.h>
#include <obs-frontend-api.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SECONDS_MAX_MS 600000 /* as the window's fields: "frozen means" and "go back" up to ten minutes */

static void fail(obs_data_t *response, const char *error)
{
	obs_data_set_bool(response, "ok", false);
	obs_data_set_string(response, "error", error);
}

/* -------------------------------------------------------- GetFailover -- */

static void push(obs_data_array_t *list, obs_data_t *item)
{
	obs_data_array_push_back(list, item);
	obs_data_release(item);
}

static obs_data_t *named(const char *name)
{
	obs_data_t *item = obs_data_create();
	obs_data_set_string(item, "name", name);
	return item;
}

static void add_scene(void *param, const char *name, const char *const *cameras, size_t count)
{
	obs_data_t *scene = named(name);
	obs_data_array_t *list = obs_data_array_create();
	for (size_t i = 0; i < count; i++)
		push(list, named(cameras[i]));
	obs_data_set_array(scene, "cameras", list);
	obs_data_array_release(list);
	push(param, scene);
}

static void set_scenes(obs_data_t *response, const char *key, enum fo_canvas canvas)
{
	obs_data_array_t *list = obs_data_array_create();
	failover_scenes(canvas, add_scene, list);
	obs_data_set_array(response, key, list);
	obs_data_array_release(list);
}

struct cameras {
	const struct fo_config *config;
	const struct fp_store *pictures;
	obs_data_array_t *list;
};

#define OLD_PICTURE "old" /* the one saved before there were failure pictures: there is nothing to show of it */

static void name_picture(char id[16], const uint8_t picture[FP_BYTES])
{
	snprintf(id, 16, "%08x", (unsigned)fp_id(picture));
}

static void add_camera(void *param, const struct failover_camera *camera)
{
	static const char *const health[] = {"off", "live", "ready", "down"};
	const struct cameras *all = param;
	struct fo_rule rule;
	fo_rule_defaults(&rule, camera->name);
	const bool watched = fo_rule_for(all->config, camera->name, &rule);
	obs_data_t *item = obs_data_create();
	obs_data_set_string(item, "source", camera->name);
	obs_data_set_string(item, "kind", camera->relay ? "relay" : camera->device ? "device" : "live");
	obs_data_set_string(item, "health", health[camera->health]);
	obs_data_set_string(item, "reason",
			    camera->health != FAILOVER_CAMERA_DOWN ? ""
			    : camera->reason == FO_OK              ? fo_reason_name(FO_SIGNAL_LOST)
								   : fo_reason_name(camera->reason));
	obs_data_set_bool(item, "watch", watched);
	obs_data_set_bool(item, "signalLost", rule.on_signal_lost);
	obs_data_set_bool(item, "bars", rule.on_bars);
	obs_data_set_bool(item, "frozen", rule.on_frozen);
	const struct fp_camera *saved = fp_store_find(all->pictures, camera->name);
	obs_data_array_t *pictures = obs_data_array_create();
	if (rule.has_reference) {
		obs_data_t *old = obs_data_create();
		obs_data_set_string(old, "id", OLD_PICTURE);
		push(pictures, old);
	}
	for (size_t i = 0; saved && i < saved->count; i++) {
		char id[16];
		obs_data_t *picture = obs_data_create();
		name_picture(id, saved->pictures[i]);
		obs_data_set_string(picture, "id", id);
		obs_data_set_bool(picture, "plain", fp_is_plain(saved->pictures[i]));
		push(pictures, picture);
	}
	obs_data_set_bool(item, "picture", obs_data_array_count(pictures) > 0);
	obs_data_set_array(item, "pictures", pictures);
	obs_data_array_release(pictures);
	obs_data_set_string(item, "target", rule.target[FO_MAIN]);
	obs_data_set_string(item, "verticalTarget", rule.target[FO_VERTICAL]);
	push(all->list, item);
}

static void set_canvas(obs_data_t *data, const struct fo_canvas_config *canvas)
{
	obs_data_array_t *list = obs_data_array_create();
	for (size_t i = 0; i < canvas->scene_count; i++)
		push(list, named(canvas->scenes[i]));
	obs_data_set_bool(data, "enabled", canvas->enabled);
	obs_data_set_array(data, "scenes", list);
	obs_data_array_release(list);
}

static void answer(obs_data_t *response)
{
	static const char *const states[] = {"ready", "missing", "off", "no-scenes"};
	struct fo_config *config = bmalloc(sizeof(*config)); /* too big for obs-websocket's stack */
	failover_get_config(config);
	set_canvas(response, &config->canvas[FO_MAIN]);
	obs_data_t *vertical = obs_data_create();
	set_canvas(vertical, &config->canvas[FO_VERTICAL]);
	obs_data_set_string(vertical, "state", states[failover_vertical_state()]);
	obs_data_set_obj(response, "vertical", vertical);
	obs_data_release(vertical);
	obs_data_set_int(response, "delayMs", config->delay_ms);
	obs_data_set_int(response, "frozenMs", config->frozen_ms);
	obs_data_set_bool(response, "returnWhenBack", config->return_when_back);
	obs_data_set_int(response, "returnAfterMs", config->return_after_ms);

	struct fp_store pictures;
	failover_get_pictures(&pictures);
	struct cameras cameras = {config, &pictures, obs_data_array_create()};
	failover_cameras(add_camera, &cameras);
	fp_store_free(&pictures);
	obs_data_set_array(response, "cameras", cameras.list);
	obs_data_array_release(cameras.list);
	set_scenes(response, "allScenes", FO_MAIN);
	set_scenes(response, "allVerticalScenes", FO_VERTICAL);

	struct failover_status status;
	failover_get_status(&status);
	obs_data_set_string(response, "program", status.program);
	obs_data_set_string(response, "verticalProgram", status.vertical_program);
	obs_data_set_string(response, "last", status.last);
	obs_data_set_int(response, "lastAtMs", status.last_at_ms);
	obs_data_set_bool(response, "ok", true);
	bfree(config);
}

static void get_failover(obs_data_t *request, obs_data_t *response, void *param)
{
	UNUSED_PARAMETER(request);
	UNUSED_PARAMETER(param);
	answer(response);
}

/* ------------------------------------------------- GetFailoverPicture -- */

static void get_failover_picture(obs_data_t *request, obs_data_t *response, void *param)
{
	UNUSED_PARAMETER(param);
	struct fp_store pictures;
	failover_get_pictures(&pictures);
	const struct fp_camera *camera = fp_store_find(&pictures, obs_data_get_string(request, "source"));
	bool found = false;
	for (size_t i = 0; camera && i < camera->count && !found; i++) {
		char id[16];
		name_picture(id, camera->pictures[i]);
		if (strcmp(id, obs_data_get_string(request, "id")) != 0)
			continue;
		char text[FP_BASE64_SIZE];
		fp_to_base64(camera->pictures[i], text);
		obs_data_set_int(response, "width", FP_WIDTH);
		obs_data_set_int(response, "height", FP_HEIGHT);
		obs_data_set_string(response, "rgb", text);
		found = true;
	}
	fp_store_free(&pictures);
	if (found)
		obs_data_set_bool(response, "ok", true);
	else
		fail(response, "no such picture");
}

/* -------------------------------------------------------- SetFailover -- */

static bool has(obs_data_t *data, const char *key)
{
	return obs_data_has_user_value(data, key);
}

/* a scene's or source's name into its field; false when it doesn't fit (a cut name would be another scene) */
static bool copy(char *dst, const char *name)
{
	return snprintf(dst, FO_NAME_MAX, "%s", name) < FO_NAME_MAX;
}

static const char *read_canvas(struct fo_canvas_config *canvas, obs_data_t *data)
{
	if (has(data, "enabled"))
		canvas->enabled = obs_data_get_bool(data, "enabled");
	if (!has(data, "scenes"))
		return NULL;
	obs_data_array_t *scenes = obs_data_get_array(data, "scenes");
	const size_t count = scenes ? obs_data_array_count(scenes) : 0;
	const char *error = !scenes                 ? "scenes is a list of { name }"
			    : count > FO_MAX_SCENES ? "too many fallback scenes"
						    : NULL;
	canvas->scene_count = 0;
	for (size_t i = 0; i < count && !error; i++) {
		obs_data_t *item = obs_data_array_item(scenes, i);
		const char *name = obs_data_get_string(item, "name");
		if (!*name || !copy(canvas->scenes[canvas->scene_count++], name))
			error = "each of scenes needs a name (at most 159 bytes)";
		obs_data_release(item);
	}
	obs_data_array_release(scenes);
	return error;
}

static const char *read_ms(int *ms, obs_data_t *data, const char *key, int low, int high, const char *error)
{
	if (!has(data, key))
		return NULL;
	const long long value = obs_data_get_int(data, key);
	if (value < low || value > high)
		return error;
	*ms = (int)value;
	return NULL;
}

static const char *read_camera(struct fo_config *c, struct fp_store *pictures, obs_data_t *data)
{
	const char *source = obs_data_get_string(data, "source");
	struct fo_rule *rule = NULL;
	for (size_t i = 0; i < c->rule_count && !rule; i++)
		rule = strcmp(c->rules[i].source, source) == 0 ? &c->rules[i] : NULL;
	if (!rule) {
		char name[FO_NAME_MAX];
		if (!*source || !copy(name, source))
			return "each of cameras needs a source (at most 159 bytes)";
		if (c->rule_count == FO_MAX_RULES)
			return "too many cameras with settings of their own";
		rule = &c->rules[c->rule_count++];
		fo_rule_defaults(rule, name);
		rule->watch = c->watch_all;
	}
	bool *const flags[] = {&rule->watch, &rule->on_signal_lost, &rule->on_bars, &rule->on_frozen};
	static const char *const keys[] = {"watch", "signalLost", "bars", "frozen"};
	for (size_t i = 0; i < 4; i++) {
		if (has(data, keys[i]))
			*flags[i] = obs_data_get_bool(data, keys[i]);
	}
	static const char *const targets[FO_CANVASES] = {"target", "verticalTarget"};
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		if (has(data, targets[canvas]) &&
		    !copy(rule->target[canvas], obs_data_get_string(data, targets[canvas])))
			return "a scene's name is at most 159 bytes";
	}
	const char *change = obs_data_get_string(data, "picture");
	uint8_t picture[FP_BYTES];
	if (strcmp(change, "save") == 0) {
		if (!failover_capture_picture(source, picture))
			return "this camera has no picture right now";
		if (!fp_store_add(pictures, source, picture))
			return "a camera can have 4 failure pictures: remove one first";
	} else if (strcmp(change, "clear") == 0) {
		rule->has_reference = false;
		fp_store_clear(pictures, source);
	} else if (*change) {
		return "picture is \"save\" or \"clear\"";
	}
	if (has(data, "addPicture")) {
		if (!fp_from_base64(obs_data_get_string(data, "addPicture"), picture))
			return "addPicture is 64 x 36 RGB pixels, base64";
		if (!fp_store_add(pictures, source, picture))
			return "a camera can have 4 failure pictures: remove one first";
	}
	const char *gone = obs_data_get_string(data, "removePicture");
	if (strcmp(gone, OLD_PICTURE) == 0)
		rule->has_reference = false;
	else if (*gone)
		fp_store_remove(pictures, source, (uint32_t)strtoul(gone, NULL, 16)); /* already gone: fine */
	return NULL;
}

struct set_call {
	obs_data_t *request;
	const char *error;
};

/* UI thread, where the window saves too: read, change and write in one go. Nothing is changed when anything is wrong. */
static void set_task(void *param)
{
	struct set_call *call = param;
	obs_data_t *request = call->request;
	struct fo_config *c = bmalloc(sizeof(*c));
	failover_get_config(c);
	struct fp_store pictures;
	failover_get_pictures(&pictures);
	const char *error = read_canvas(&c->canvas[FO_MAIN], request);
	obs_data_t *vertical = obs_data_get_obj(request, "vertical");
	if (!error && vertical)
		error = read_canvas(&c->canvas[FO_VERTICAL], vertical);
	obs_data_release(vertical);
	if (!error)
		error = read_ms(&c->delay_ms, request, "delayMs", FO_DELAY_MIN_MS, FO_DELAY_MAX_MS,
				"delayMs is 0 to 60000");
	if (!error)
		error = read_ms(&c->frozen_ms, request, "frozenMs", 1000, SECONDS_MAX_MS, "frozenMs is 1000 to 600000");
	if (!error)
		error = read_ms(&c->return_after_ms, request, "returnAfterMs", 0, SECONDS_MAX_MS,
				"returnAfterMs is 0 to 600000");
	if (has(request, "returnWhenBack"))
		c->return_when_back = obs_data_get_bool(request, "returnWhenBack");
	obs_data_array_t *cameras = obs_data_get_array(request, "cameras");
	for (size_t i = 0; cameras && !error && i < obs_data_array_count(cameras); i++) {
		obs_data_t *camera = obs_data_array_item(cameras, i);
		error = read_camera(c, &pictures, camera);
		obs_data_release(camera);
	}
	obs_data_array_release(cameras);
	if (!error) {
		failover_set_config(c);
		failover_set_pictures(&pictures);
		obs_frontend_save(); /* into the scene collection's file */
	}
	fp_store_free(&pictures);
	bfree(c);
	call->error = error;
}

static void set_failover(obs_data_t *request, obs_data_t *response, void *param)
{
	UNUSED_PARAMETER(param);
	struct set_call call = {request, NULL};
	obs_queue_task(OBS_TASK_UI, set_task, &call, true);
	if (call.error)
		fail(response, call.error);
	else
		answer(response);
}

bool ws_failover_register(bool (*reg)(const char *type, ws_failover_request_fn fn))
{
	return reg("GetFailover", get_failover) && reg("GetFailoverPicture", get_failover_picture) &&
	       reg("SetFailover", set_failover);
}
