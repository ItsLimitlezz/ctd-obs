/* Auto-failover on dead feeds: its settings in the scene collection. See failover-settings.h. */
#include "failover-settings.h"

#include <stdio.h>
#include <string.h>

/* a fallback list: [{ "name": ... }] */
static void list_from_data(struct fo_canvas_config *list, obs_data_t *data)
{
	obs_data_array_t *scenes = obs_data_get_array(data, "scenes");
	const size_t count = scenes ? obs_data_array_count(scenes) : 0;
	for (size_t i = 0; i < count && list->scene_count < FO_MAX_SCENES; i++) {
		obs_data_t *item = obs_data_array_item(scenes, i);
		snprintf(list->scenes[list->scene_count++], FO_NAME_MAX, "%s", obs_data_get_string(item, "name"));
		obs_data_release(item);
	}
	obs_data_array_release(scenes);
}

static void list_to_data(const struct fo_canvas_config *list, obs_data_t *data)
{
	obs_data_array_t *scenes = obs_data_array_create();
	for (size_t i = 0; i < list->scene_count; i++) {
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "name", list->scenes[i]);
		obs_data_array_push_back(scenes, item);
		obs_data_release(item);
	}
	obs_data_set_array(data, "scenes", scenes);
	obs_data_array_release(scenes);
}

void failover_config_from_data(struct fo_config *c, obs_data_t *data)
{
	fo_config_defaults(c);
	if (!data)
		return;
	obs_data_set_default_int(data, "delayMs", FO_DELAY_DEFAULT_MS);
	obs_data_set_default_int(data, "frozenMs", FO_FROZEN_DEFAULT_MS);
	obs_data_set_default_int(data, "tolerance", FO_TOLERANCE_DEFAULT);
	obs_data_set_default_int(data, "returnAfterMs", FO_RETURN_DEFAULT_MS);
	obs_data_set_default_bool(data, "watchAll", true);
	c->canvas[FO_MAIN].enabled = obs_data_get_bool(data, "enabled");
	c->delay_ms = (int)obs_data_get_int(data, "delayMs");
	c->frozen_ms = (int)obs_data_get_int(data, "frozenMs");
	c->tolerance = (int)obs_data_get_int(data, "tolerance");
	c->return_when_back = obs_data_get_bool(data, "returnWhenBack");
	c->return_after_ms = (int)obs_data_get_int(data, "returnAfterMs");
	c->watch_all = obs_data_get_bool(data, "watchAll");
	list_from_data(&c->canvas[FO_MAIN], data);

	/* the vertical canvas: off, with no list, when the block isn't there (every collection saved before it had a
	 * failover) */
	obs_data_t *vertical = obs_data_get_obj(data, "vertical");
	if (vertical) {
		c->canvas[FO_VERTICAL].enabled = obs_data_get_bool(vertical, "enabled");
		list_from_data(&c->canvas[FO_VERTICAL], vertical);
		obs_data_release(vertical);
	}

	obs_data_array_t *sources = obs_data_get_array(data, "sources");
	const size_t source_count = sources ? obs_data_array_count(sources) : 0;
	for (size_t i = 0; i < source_count && c->rule_count < FO_MAX_RULES; i++) {
		obs_data_t *item = obs_data_array_item(sources, i);
		struct fo_rule *r = &c->rules[c->rule_count++];
		fo_rule_defaults(r, obs_data_get_string(item, "source"));
		obs_data_set_default_bool(item, "watch", true);
		obs_data_set_default_bool(item, "signalLost", true);
		obs_data_set_default_bool(item, "bars", true);
		r->watch = obs_data_get_bool(item, "watch");
		r->on_signal_lost = obs_data_get_bool(item, "signalLost");
		r->on_bars = obs_data_get_bool(item, "bars");
		r->on_frozen = obs_data_get_bool(item, "frozen");
		r->has_reference = fo_grid_from_hex(obs_data_get_string(item, "picture"), r->reference);
		snprintf(r->target[FO_MAIN], FO_NAME_MAX, "%s", obs_data_get_string(item, "target"));
		snprintf(r->target[FO_VERTICAL], FO_NAME_MAX, "%s", obs_data_get_string(item, "verticalTarget"));
		obs_data_release(item);
	}
	obs_data_array_release(sources);
	fo_config_sanitize(c);
}

obs_data_t *failover_config_to_data(const struct fo_config *c)
{
	obs_data_t *data = obs_data_create();
	obs_data_set_bool(data, "enabled", c->canvas[FO_MAIN].enabled);
	obs_data_set_int(data, "delayMs", c->delay_ms);
	obs_data_set_int(data, "frozenMs", c->frozen_ms);
	obs_data_set_int(data, "tolerance", c->tolerance);
	obs_data_set_bool(data, "returnWhenBack", c->return_when_back);
	obs_data_set_int(data, "returnAfterMs", c->return_after_ms);
	obs_data_set_bool(data, "watchAll", c->watch_all);
	list_to_data(&c->canvas[FO_MAIN], data);
	const struct fo_canvas_config *vertical_list = &c->canvas[FO_VERTICAL];
	if (vertical_list->enabled || vertical_list->scene_count) {
		obs_data_t *vertical = obs_data_create();
		obs_data_set_bool(vertical, "enabled", vertical_list->enabled);
		list_to_data(vertical_list, vertical);
		obs_data_set_obj(data, "vertical", vertical);
		obs_data_release(vertical);
	}
	obs_data_array_t *sources = obs_data_array_create();
	for (size_t i = 0; i < c->rule_count; i++) {
		const struct fo_rule *r = &c->rules[i];
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "source", r->source);
		obs_data_set_bool(item, "watch", r->watch);
		obs_data_set_bool(item, "signalLost", r->on_signal_lost);
		obs_data_set_bool(item, "bars", r->on_bars);
		obs_data_set_bool(item, "frozen", r->on_frozen);
		if (r->has_reference) {
			char hex[FO_GRID_HEX];
			fo_grid_to_hex(r->reference, hex);
			obs_data_set_string(item, "picture", hex);
		}
		obs_data_set_string(item, "target", r->target[FO_MAIN]);
		if (*r->target[FO_VERTICAL])
			obs_data_set_string(item, "verticalTarget", r->target[FO_VERTICAL]);
		obs_data_array_push_back(sources, item);
		obs_data_release(item);
	}
	obs_data_set_array(data, "sources", sources);
	obs_data_array_release(sources);
	return data;
}

bool failover_config_is_default(const struct fo_config *c)
{
	struct fo_config d;
	fo_config_defaults(&d);
	return c->canvas[FO_MAIN].enabled == d.canvas[FO_MAIN].enabled &&
	       c->canvas[FO_VERTICAL].enabled == d.canvas[FO_VERTICAL].enabled && c->delay_ms == d.delay_ms &&
	       c->frozen_ms == d.frozen_ms && c->tolerance == d.tolerance &&
	       c->return_when_back == d.return_when_back && c->return_after_ms == d.return_after_ms &&
	       c->watch_all == d.watch_all && c->canvas[FO_MAIN].scene_count == 0 &&
	       c->canvas[FO_VERTICAL].scene_count == 0 && c->rule_count == 0;
}

void failover_pictures_from_data(struct fp_store *pictures, obs_data_t *data)
{
	memset(pictures, 0, sizeof(*pictures));
	obs_data_array_t *list = data ? obs_data_get_array(data, "pictures") : NULL;
	const size_t count = list ? obs_data_array_count(list) : 0;
	for (size_t i = 0; i < count; i++) {
		obs_data_t *item = obs_data_array_item(list, i);
		uint8_t picture[FP_BYTES];
		if (fp_from_base64(obs_data_get_string(item, "picture"), picture))
			fp_store_add(pictures, obs_data_get_string(item, "source"), picture);
		obs_data_release(item);
	}
	obs_data_array_release(list);
}

void failover_pictures_to_data(const struct fp_store *pictures, obs_data_t *data)
{
	if (!pictures->count)
		return;
	obs_data_array_t *list = obs_data_array_create();
	for (size_t i = 0; i < pictures->count; i++) {
		const struct fp_camera *camera = pictures->cameras[i];
		for (size_t k = 0; k < camera->count; k++) {
			char text[FP_BASE64_SIZE];
			fp_to_base64(camera->pictures[k], text);
			obs_data_t *item = obs_data_create();
			obs_data_set_string(item, "source", camera->source);
			obs_data_set_string(item, "picture", text);
			obs_data_array_push_back(list, item);
			obs_data_release(item);
		}
	}
	obs_data_set_array(data, "pictures", list);
	obs_data_array_release(list);
}
