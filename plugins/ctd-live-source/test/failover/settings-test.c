/* ctd-failover-settings-tests: the failover settings as the scene collection holds them (src/obs/failover-settings.c),
 * in libobs's own obs_data. The point is what happens across versions: settings saved before the vertical canvas had a
 * failover must load and save exactly as they did, and a CTD OBS from before must still find the main canvas's part
 * in settings saved now. So this file keeps a copy of how that older CTD OBS wrote and read the block (old_write,
 * old_read): never update those two to match the plugin. Needs libobs (headers and library), no OBS running. */
#include "failover-settings.h"

#include <util/bmem.h>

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

/* ------------------------------------------- the CTD OBS from before -- */

/* what the settings were before: one canvas */
struct old_rule {
	char source[FO_NAME_MAX];
	bool watch, on_signal_lost, on_bars, on_frozen, has_reference;
	uint8_t reference[FO_GRID_BYTES];
	char target[FO_NAME_MAX];
};

struct old_config {
	bool enabled;
	int delay_ms, frozen_ms, tolerance;
	bool return_when_back;
	int return_after_ms;
	bool watch_all;
	size_t scene_count;
	char scenes[FO_MAX_SCENES][FO_NAME_MAX];
	size_t rule_count;
	struct old_rule rules[FO_MAX_RULES];
};

/* as failover.c wrote the block before the vertical canvas had a failover */
static obs_data_t *old_write(const struct old_config *c)
{
	obs_data_t *data = obs_data_create();
	obs_data_set_bool(data, "enabled", c->enabled);
	obs_data_set_int(data, "delayMs", c->delay_ms);
	obs_data_set_int(data, "frozenMs", c->frozen_ms);
	obs_data_set_int(data, "tolerance", c->tolerance);
	obs_data_set_bool(data, "returnWhenBack", c->return_when_back);
	obs_data_set_int(data, "returnAfterMs", c->return_after_ms);
	obs_data_set_bool(data, "watchAll", c->watch_all);
	obs_data_array_t *scenes = obs_data_array_create();
	for (size_t i = 0; i < c->scene_count; i++) {
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "name", c->scenes[i]);
		obs_data_array_push_back(scenes, item);
		obs_data_release(item);
	}
	obs_data_set_array(data, "scenes", scenes);
	obs_data_array_release(scenes);
	obs_data_array_t *sources = obs_data_array_create();
	for (size_t i = 0; i < c->rule_count; i++) {
		const struct old_rule *r = &c->rules[i];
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
		obs_data_set_string(item, "target", r->target);
		obs_data_array_push_back(sources, item);
		obs_data_release(item);
	}
	obs_data_set_array(data, "sources", sources);
	obs_data_array_release(sources);
	return data;
}

/* as it read the block */
static void old_read(struct old_config *c, obs_data_t *data)
{
	memset(c, 0, sizeof(*c));
	obs_data_set_default_int(data, "delayMs", FO_DELAY_DEFAULT_MS);
	obs_data_set_default_int(data, "frozenMs", FO_FROZEN_DEFAULT_MS);
	obs_data_set_default_int(data, "tolerance", FO_TOLERANCE_DEFAULT);
	obs_data_set_default_int(data, "returnAfterMs", FO_RETURN_DEFAULT_MS);
	obs_data_set_default_bool(data, "watchAll", true);
	c->enabled = obs_data_get_bool(data, "enabled");
	c->delay_ms = (int)obs_data_get_int(data, "delayMs");
	c->frozen_ms = (int)obs_data_get_int(data, "frozenMs");
	c->tolerance = (int)obs_data_get_int(data, "tolerance");
	c->return_when_back = obs_data_get_bool(data, "returnWhenBack");
	c->return_after_ms = (int)obs_data_get_int(data, "returnAfterMs");
	c->watch_all = obs_data_get_bool(data, "watchAll");

	obs_data_array_t *scenes = obs_data_get_array(data, "scenes");
	const size_t scene_count = scenes ? obs_data_array_count(scenes) : 0;
	for (size_t i = 0; i < scene_count && c->scene_count < FO_MAX_SCENES; i++) {
		obs_data_t *item = obs_data_array_item(scenes, i);
		snprintf(c->scenes[c->scene_count++], FO_NAME_MAX, "%s", obs_data_get_string(item, "name"));
		obs_data_release(item);
	}
	obs_data_array_release(scenes);

	obs_data_array_t *sources = obs_data_get_array(data, "sources");
	const size_t source_count = sources ? obs_data_array_count(sources) : 0;
	for (size_t i = 0; i < source_count && c->rule_count < FO_MAX_RULES; i++) {
		obs_data_t *item = obs_data_array_item(sources, i);
		struct old_rule *r = &c->rules[c->rule_count++];
		snprintf(r->source, FO_NAME_MAX, "%s", obs_data_get_string(item, "source"));
		obs_data_set_default_bool(item, "watch", true);
		obs_data_set_default_bool(item, "signalLost", true);
		obs_data_set_default_bool(item, "bars", true);
		r->watch = obs_data_get_bool(item, "watch");
		r->on_signal_lost = obs_data_get_bool(item, "signalLost");
		r->on_bars = obs_data_get_bool(item, "bars");
		r->on_frozen = obs_data_get_bool(item, "frozen");
		r->has_reference = fo_grid_from_hex(obs_data_get_string(item, "picture"), r->reference);
		snprintf(r->target, FO_NAME_MAX, "%s", obs_data_get_string(item, "target"));
		obs_data_release(item);
	}
	obs_data_array_release(sources);
}

/* ---------------------------------------------------------------- a show -- */

static void picture(uint8_t grid[FO_GRID_BYTES])
{
	for (int i = 0; i < FO_GRID_BYTES; i++)
		grid[i] = (uint8_t)(i * 7 + 3);
}

/* a night's settings as an operator left them before the update */
static void old_show(struct old_config *c)
{
	memset(c, 0, sizeof(*c));
	c->enabled = true;
	c->delay_ms = 3000;
	c->frozen_ms = 20000;
	c->tolerance = 9;
	c->return_when_back = true;
	c->return_after_ms = 8000;
	c->watch_all = false;
	c->scene_count = 2;
	snprintf(c->scenes[0], FO_NAME_MAX, "BRB");
	snprintf(c->scenes[1], FO_NAME_MAX, "Holding");
	c->rule_count = 2;
	struct old_rule *club = &c->rules[0];
	snprintf(club->source, FO_NAME_MAX, "Club cam");
	club->watch = true;
	club->on_signal_lost = true;
	club->on_bars = false;
	club->on_frozen = true;
	club->has_reference = true;
	picture(club->reference);
	snprintf(club->target, FO_NAME_MAX, "DJ");
	struct old_rule *dj = &c->rules[1];
	snprintf(dj->source, FO_NAME_MAX, "DJ cam");
	dj->watch = false;
	dj->on_signal_lost = true;
	dj->on_bars = true;
}

/* the main canvas's part of the settings is what the older CTD OBS had */
static void check_main_part(const struct fo_config *c, const struct old_config *old)
{
	CHECK(c->canvas[FO_MAIN].enabled == old->enabled);
	CHECK(c->delay_ms == old->delay_ms);
	CHECK(c->frozen_ms == old->frozen_ms);
	CHECK(c->tolerance == old->tolerance);
	CHECK(c->return_when_back == old->return_when_back);
	CHECK(c->return_after_ms == old->return_after_ms);
	CHECK(c->watch_all == old->watch_all);
	CHECK(c->canvas[FO_MAIN].scene_count == old->scene_count);
	for (size_t i = 0; i < old->scene_count && i < c->canvas[FO_MAIN].scene_count; i++)
		CHECK_STR(c->canvas[FO_MAIN].scenes[i], old->scenes[i]);
	CHECK(c->rule_count == old->rule_count);
	for (size_t i = 0; i < old->rule_count && i < c->rule_count; i++) {
		const struct fo_rule *r = &c->rules[i];
		const struct old_rule *o = &old->rules[i];
		CHECK_STR(r->source, o->source);
		CHECK(r->watch == o->watch);
		CHECK(r->on_signal_lost == o->on_signal_lost);
		CHECK(r->on_bars == o->on_bars);
		CHECK(r->on_frozen == o->on_frozen);
		CHECK(r->has_reference == o->has_reference);
		if (o->has_reference)
			CHECK(memcmp(r->reference, o->reference, FO_GRID_BYTES) == 0);
		CHECK_STR(r->target[FO_MAIN], o->target);
	}
}

static bool same_json(obs_data_t *a, obs_data_t *b)
{
	const char *ja = obs_data_get_json(a);
	const char *jb = obs_data_get_json(b);
	const bool same = ja && jb && strcmp(ja, jb) == 0;
	if (!same)
		printf("  %s\n  %s\n", ja ? ja : "(null)", jb ? jb : "(null)");
	return same;
}

/* too big for a stack */
static struct fo_config config, again;
static struct old_config old, seen_by_old;

/* ------------------------------------------------------------------ tests -- */

/* a collection that never had the block, or has an empty one */
static void test_nothing_saved(void)
{
	failover_config_from_data(&config, NULL);
	CHECK(!config.canvas[FO_MAIN].enabled);
	CHECK(!config.canvas[FO_VERTICAL].enabled); /* off until someone turns it on */
	CHECK(config.canvas[FO_VERTICAL].scene_count == 0);
	CHECK(failover_config_is_default(&config));
	CHECK(!fo_config_enabled(&config));

	obs_data_t *empty = obs_data_create();
	failover_config_from_data(&again, empty);
	obs_data_release(empty);
	CHECK(failover_config_is_default(&again));
	CHECK(again.delay_ms == FO_DELAY_DEFAULT_MS);
	CHECK(again.watch_all);
}

/* Settings saved before the update: they load as they were, the vertical canvas stays off and empty, and saving them
 * again writes the very same block: nothing about the vertical canvas appears until someone sets it. */
static void test_old_settings_load_and_save_unchanged(void)
{
	old_show(&old);
	obs_data_t *saved_before = old_write(&old);
	failover_config_from_data(&config, saved_before);
	check_main_part(&config, &old);
	CHECK(!config.canvas[FO_VERTICAL].enabled);
	CHECK(config.canvas[FO_VERTICAL].scene_count == 0);
	for (size_t i = 0; i < config.rule_count; i++)
		CHECK_STR(config.rules[i].target[FO_VERTICAL], "");
	CHECK(!failover_config_is_default(&config));

	obs_data_t *saved_now = failover_config_to_data(&config);
	CHECK(!obs_data_has_user_value(saved_now, "vertical"));
	obs_data_t *fresh = old_write(&old); /* saved_before got defaults set on it while it was read */
	CHECK(same_json(saved_now, fresh));
	obs_data_release(fresh);
	obs_data_release(saved_now);
	obs_data_release(saved_before);
}

/* The vertical canvas's own settings: saved, and read back as they were. */
static void test_vertical_settings_round_trip(void)
{
	old_show(&old);
	obs_data_t *saved_before = old_write(&old);
	failover_config_from_data(&config, saved_before);
	obs_data_release(saved_before);

	config.canvas[FO_VERTICAL].enabled = true;
	config.canvas[FO_VERTICAL].scene_count = 2;
	snprintf(config.canvas[FO_VERTICAL].scenes[0], FO_NAME_MAX, "BRB"); /* a namesake of main's: its own scene */
	snprintf(config.canvas[FO_VERTICAL].scenes[1], FO_NAME_MAX, "Tall holding");
	snprintf(config.rules[0].target[FO_VERTICAL], FO_NAME_MAX, "DJ tall");

	obs_data_t *saved = failover_config_to_data(&config);
	failover_config_from_data(&again, saved);
	check_main_part(&again, &old); /* the main canvas's part didn't move */
	CHECK(again.canvas[FO_VERTICAL].enabled);
	CHECK(again.canvas[FO_VERTICAL].scene_count == 2);
	CHECK_STR(again.canvas[FO_VERTICAL].scenes[0], "BRB");
	CHECK_STR(again.canvas[FO_VERTICAL].scenes[1], "Tall holding");
	CHECK_STR(again.rules[0].target[FO_VERTICAL], "DJ tall");
	CHECK_STR(again.rules[0].target[FO_MAIN], "DJ");
	CHECK_STR(again.rules[1].target[FO_VERTICAL], "");
	CHECK(memcmp(&again, &config, sizeof(config)) == 0);

	/* the lists stay apart: main's didn't gain the vertical canvas's scene, or the reverse */
	CHECK(again.canvas[FO_MAIN].scene_count == 2);
	CHECK_STR(again.canvas[FO_MAIN].scenes[1], "Holding");

	/* An older CTD OBS opens this collection: the main canvas's failover works as it was set. (It never sees the
	 * vertical canvas's part, and saving from it drops that part.) */
	old_read(&seen_by_old, saved);
	CHECK(memcmp(&seen_by_old, &old, sizeof(old)) == 0);
	obs_data_t *saved_by_old = old_write(&seen_by_old);
	failover_config_from_data(&again, saved_by_old);
	check_main_part(&again, &old);
	CHECK(!again.canvas[FO_VERTICAL].enabled);
	obs_data_release(saved_by_old);
	obs_data_release(saved);
}

/* Only the vertical canvas was ever set: that is not "nothing set", so it is saved; and its list is kept while its
 * switch is off. */
static void test_vertical_only(void)
{
	fo_config_defaults(&config);
	config.canvas[FO_VERTICAL].enabled = true;
	CHECK(!failover_config_is_default(&config));
	CHECK(fo_config_enabled(&config));
	obs_data_t *saved = failover_config_to_data(&config);
	failover_config_from_data(&again, saved);
	obs_data_release(saved);
	CHECK(again.canvas[FO_VERTICAL].enabled);
	CHECK(!again.canvas[FO_MAIN].enabled);

	fo_config_defaults(&config);
	config.canvas[FO_VERTICAL].scene_count = 1;
	snprintf(config.canvas[FO_VERTICAL].scenes[0], FO_NAME_MAX, "Tall holding");
	CHECK(!failover_config_is_default(&config));
	saved = failover_config_to_data(&config);
	failover_config_from_data(&again, saved);
	obs_data_release(saved);
	CHECK(!again.canvas[FO_VERTICAL].enabled);
	CHECK(again.canvas[FO_VERTICAL].scene_count == 1);
	CHECK_STR(again.canvas[FO_VERTICAL].scenes[0], "Tall holding");
	CHECK(!fo_config_enabled(&again));

	/* a feed's own scene on the vertical canvas and nothing else */
	fo_config_defaults(&config);
	config.rule_count = 1;
	fo_rule_defaults(&config.rules[0], "Club cam");
	snprintf(config.rules[0].target[FO_VERTICAL], FO_NAME_MAX, "DJ tall");
	saved = failover_config_to_data(&config);
	failover_config_from_data(&again, saved);
	obs_data_release(saved);
	CHECK(again.rule_count == 1);
	CHECK_STR(again.rules[0].target[FO_VERTICAL], "DJ tall");
	CHECK_STR(again.rules[0].target[FO_MAIN], "");
}

/* a block written by hand, or by something newer: what it has too much of is cut, not trusted */
static void test_a_block_from_elsewhere(void)
{
	obs_data_t *data = obs_data_create_from_json(
		"{\"enabled\":true,\"scenes\":[{\"name\":\"BRB\"}],"
		"\"vertical\":{\"enabled\":true,\"scenes\":[{\"name\":\"Tall BRB\"},{\"name\":\"Tall holding\"}],"
		"\"later\":42},"
		"\"sources\":[{\"source\":\"Club cam\",\"verticalTarget\":\"DJ tall\",\"later\":true}]}");
	CHECK(data != NULL);
	failover_config_from_data(&config, data);
	obs_data_release(data);
	CHECK(config.canvas[FO_MAIN].enabled);
	CHECK(config.canvas[FO_VERTICAL].enabled);
	CHECK(config.canvas[FO_VERTICAL].scene_count == 2);
	CHECK_STR(config.canvas[FO_VERTICAL].scenes[0], "Tall BRB");
	CHECK(config.rule_count == 1);
	CHECK(config.rules[0].watch); /* the defaults for what a rule doesn't say */
	CHECK_STR(config.rules[0].target[FO_VERTICAL], "DJ tall");
	CHECK_STR(config.rules[0].target[FO_MAIN], "");

	/* a vertical list longer than the rules take */
	obs_data_t *big = obs_data_create();
	obs_data_t *vertical = obs_data_create();
	obs_data_array_t *scenes = obs_data_array_create();
	for (int i = 0; i < FO_MAX_SCENES + 5; i++) {
		char name[32];
		snprintf(name, sizeof(name), "Scene %d", i);
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "name", name);
		obs_data_array_push_back(scenes, item);
		obs_data_release(item);
	}
	obs_data_set_array(vertical, "scenes", scenes);
	obs_data_array_release(scenes);
	obs_data_set_obj(big, "vertical", vertical);
	obs_data_release(vertical);
	failover_config_from_data(&config, big);
	obs_data_release(big);
	CHECK(config.canvas[FO_VERTICAL].scene_count == FO_MAX_SCENES);
	CHECK(config.canvas[FO_MAIN].scene_count == 0);
}

static void test_failure_pictures(void)
{
	struct fp_store pictures = {0}, again;
	uint8_t picture[2][FP_BYTES];
	for (int i = 0; i < FP_BYTES; i++) {
		picture[0][i] = (uint8_t)(i * 7);
		picture[1][i] = (uint8_t)(255 - i % 251);
	}
	/* none: the block stays as it was */
	fo_config_defaults(&config);
	obs_data_t *saved = failover_config_to_data(&config);
	failover_pictures_to_data(&pictures, saved);
	CHECK(!obs_data_has_user_value(saved, "pictures"));
	obs_data_release(saved);

	CHECK(fp_store_add(&pictures, "Capture card", picture[0]) &&
	      fp_store_add(&pictures, "Capture card", picture[1]));
	CHECK(fp_store_add(&pictures, "Club cam", picture[1]));
	saved = failover_config_to_data(&config);
	failover_pictures_to_data(&pictures, saved);
	/* as the file holds it, text and all */
	obs_data_t *read = obs_data_create_from_json(obs_data_get_json(saved));
	obs_data_release(saved);
	failover_pictures_from_data(&again, read);
	obs_data_release(read);
	CHECK(again.count == 2);
	const struct fp_camera *card = fp_store_find(&again, "Capture card");
	CHECK(card && card->count == 2 && memcmp(card->pictures, picture, sizeof(picture)) == 0);
	CHECK(fp_store_find(&again, "Club cam") && fp_store_find(&again, "Club cam")->count == 1);
	fp_store_free(&again);
	fp_store_free(&pictures);

	failover_pictures_from_data(&again, NULL);
	CHECK(!again.count);
	read = obs_data_create_from_json("{\"pictures\":[{\"source\":\"Club cam\",\"picture\":\"AAAA\"},{},5]}");
	failover_pictures_from_data(&again, read);
	obs_data_release(read);
	CHECK(!again.count);
}

int main(void)
{
	test_nothing_saved();
	test_old_settings_load_and_save_unchanged();
	test_vertical_settings_round_trip();
	test_vertical_only();
	test_a_block_from_elsewhere();
	test_failure_pictures();
	const long leaks = bnum_allocs();
	if (leaks) {
		printf("FAIL: %ld allocations of libobs were not freed\n", leaks);
		failures++;
	}
	if (failures) {
		printf("ctd-failover-settings-tests: %d failed\n", failures);
		return 1;
	}
	printf("ctd-failover-settings-tests: all passed\n");
	return 0;
}
