/* Auto-failover on dead feeds: the rules (see failover-core.h). Pure C, no libobs. */
#include "failover-core.h"

#include <stdio.h>
#include <string.h>

static void copy_name(char *dst, const char *src)
{
	snprintf(dst, FO_NAME_MAX, "%s", src ? src : "");
}

static bool same(const char *a, const char *b)
{
	return strcmp(a ? a : "", b ? b : "") == 0;
}

static int clamp(int value, int low, int high)
{
	return value < low ? low : value > high ? high : value;
}

/* ------------------------------------------------------ picture matching -- */

int fo_grid_distance(const uint8_t a[FO_GRID_BYTES], const uint8_t b[FO_GRID_BYTES])
{
	long sum = 0;
	for (int i = 0; i < FO_GRID_BYTES; i++)
		sum += a[i] > b[i] ? a[i] - b[i] : b[i] - a[i];
	return (int)((sum + FO_GRID_BYTES / 2) / FO_GRID_BYTES);
}

bool fo_grid_matches(const uint8_t a[FO_GRID_BYTES], const uint8_t b[FO_GRID_BYTES], int tolerance)
{
	return fo_grid_distance(a, b) <= (tolerance < 0 ? 0 : tolerance);
}

/* The rows that are bars in every common pattern (SMPTE's lower third and the HD pattern's lower 5/12 are not). */
#define BARS_ROW_FIRST 1
#define BARS_ROW_LAST 7
/* The columns between the HD pattern's grey pillars. */
#define BARS_COL_FIRST 2
#define BARS_COL_LAST 13

bool fo_grid_is_bars(const uint8_t grid[FO_GRID_BYTES])
{
	int column[FO_GRID];
	int ragged = 0;
	for (int x = 0; x < FO_GRID; x++) {
		int sum = 0, low = 255, high = 0;
		for (int y = BARS_ROW_FIRST; y <= BARS_ROW_LAST; y++) {
			const int v = grid[y * FO_GRID + x];
			sum += v;
			low = v < low ? v : low;
			high = v > high ? v : high;
		}
		column[x] = sum / (BARS_ROW_LAST - BARS_ROW_FIRST + 1);
		/* stripes are vertical: a column is one brightness all the way down (but for coding noise) */
		if (high - low > 12)
			ragged++;
	}
	if (ragged > 1)
		return false;
	int steps = 0, flats = 0;
	for (int x = BARS_COL_FIRST; x < BARS_COL_LAST; x++) {
		const int drop = column[x] - column[x + 1];
		if (drop < -3)
			return false; /* brighter to the right: not bars */
		if (drop >= 8)
			steps++;
		else if (drop <= 3)
			flats++;
	}
	/* a staircase, not a ramp: several clear steps, flat in between, and a long way down overall */
	return steps >= 4 && flats >= 3 && column[BARS_COL_FIRST] - column[BARS_COL_LAST] >= 60;
}

void fo_grid_to_hex(const uint8_t grid[FO_GRID_BYTES], char out[FO_GRID_HEX])
{
	static const char digits[] = "0123456789abcdef";
	for (int i = 0; i < FO_GRID_BYTES; i++) {
		out[i * 2] = digits[grid[i] >> 4];
		out[i * 2 + 1] = digits[grid[i] & 15];
	}
	out[FO_GRID_BYTES * 2] = '\0';
}

static int hex_value(char c)
{
	if (c >= '0' && c <= '9')
		return c - '0';
	if (c >= 'a' && c <= 'f')
		return c - 'a' + 10;
	if (c >= 'A' && c <= 'F')
		return c - 'A' + 10;
	return -1;
}

bool fo_grid_from_hex(const char *hex, uint8_t out[FO_GRID_BYTES])
{
	if (!hex || strlen(hex) != (size_t)FO_GRID_BYTES * 2)
		return false;
	for (int i = 0; i < FO_GRID_BYTES; i++) {
		const int high = hex_value(hex[i * 2]);
		const int low = hex_value(hex[i * 2 + 1]);
		if (high < 0 || low < 0)
			return false;
		out[i] = (uint8_t)(high * 16 + low);
	}
	return true;
}

/* --------------------------------------------------------------- config -- */

const char *fo_canvas_name(enum fo_canvas canvas)
{
	return canvas == FO_VERTICAL ? "vertical" : "landscape";
}

void fo_rule_defaults(struct fo_rule *r, const char *source)
{
	memset(r, 0, sizeof(*r));
	copy_name(r->source, source);
	r->watch = true;
	r->on_signal_lost = true;
	r->on_bars = true;
}

void fo_config_defaults(struct fo_config *c)
{
	memset(c, 0, sizeof(*c));
	c->delay_ms = FO_DELAY_DEFAULT_MS;
	c->frozen_ms = FO_FROZEN_DEFAULT_MS;
	c->tolerance = FO_TOLERANCE_DEFAULT;
	c->return_after_ms = FO_RETURN_DEFAULT_MS;
	c->watch_all = true;
}

/* a fallback list: no empty names, each scene once */
static void sanitize_list(struct fo_canvas_config *list)
{
	if (list->scene_count > FO_MAX_SCENES)
		list->scene_count = FO_MAX_SCENES;
	size_t kept = 0;
	for (size_t i = 0; i < list->scene_count; i++) {
		list->scenes[i][FO_NAME_MAX - 1] = '\0';
		bool duplicate = !*list->scenes[i];
		for (size_t k = 0; k < kept && !duplicate; k++)
			duplicate = same(list->scenes[k], list->scenes[i]);
		if (duplicate)
			continue;
		if (kept != i)
			memcpy(list->scenes[kept], list->scenes[i], FO_NAME_MAX);
		kept++;
	}
	list->scene_count = kept;
}

void fo_config_sanitize(struct fo_config *c)
{
	c->delay_ms = clamp(c->delay_ms, FO_DELAY_MIN_MS, FO_DELAY_MAX_MS);
	c->frozen_ms = clamp(c->frozen_ms, 1000, 600000);
	c->tolerance = clamp(c->tolerance, 0, 64);
	c->return_after_ms = clamp(c->return_after_ms, 0, 600000);
	for (int canvas = 0; canvas < FO_CANVASES; canvas++)
		sanitize_list(&c->canvas[canvas]);
	if (c->rule_count > FO_MAX_RULES)
		c->rule_count = FO_MAX_RULES;
	/* rules: one per source, none without a name */
	size_t kept = 0;
	for (size_t i = 0; i < c->rule_count; i++) {
		struct fo_rule *r = &c->rules[i];
		r->source[FO_NAME_MAX - 1] = '\0';
		for (int canvas = 0; canvas < FO_CANVASES; canvas++)
			r->target[canvas][FO_NAME_MAX - 1] = '\0';
		bool duplicate = !*r->source;
		for (size_t k = 0; k < kept && !duplicate; k++)
			duplicate = same(c->rules[k].source, r->source);
		if (duplicate)
			continue;
		if (kept != i)
			c->rules[kept] = *r;
		kept++;
	}
	c->rule_count = kept;
}

bool fo_rule_for(const struct fo_config *c, const char *source, struct fo_rule *out)
{
	for (size_t i = 0; i < c->rule_count; i++) {
		if (same(c->rules[i].source, source)) {
			*out = c->rules[i];
			return out->watch;
		}
	}
	if (!c->watch_all)
		return false;
	fo_rule_defaults(out, source);
	return true;
}

bool fo_config_enabled(const struct fo_config *c)
{
	return c->canvas[FO_MAIN].enabled || c->canvas[FO_VERTICAL].enabled;
}

/* ---------------------------------------------------------------- health -- */

const char *fo_reason_name(enum fo_reason reason)
{
	switch (reason) {
	case FO_SIGNAL_LOST:
		return "signal-lost";
	case FO_BARS:
		return "color-bars";
	case FO_IMAGE_MATCH:
		return "image-match";
	case FO_FROZEN:
		return "frozen-picture";
	case FO_OK:
		break;
	}
	return "";
}

enum fo_reason fo_classify(const struct fo_config *c, const struct fo_sample *s)
{
	struct fo_rule rule;
	if (!s || !s->source || !fo_rule_for(c, s->source, &rule))
		return FO_OK;
	if (!s->has_signal)
		return rule.on_signal_lost ? FO_SIGNAL_LOST : FO_OK; /* its last picture says nothing now */
	if (s->failure_picture)
		return FO_IMAGE_MATCH;
	if (s->grid) {
		if (rule.has_reference && fo_grid_matches(s->grid, rule.reference, c->tolerance))
			return FO_IMAGE_MATCH;
		if (rule.on_bars && fo_grid_is_bars(s->grid))
			return FO_BARS;
	}
	if (rule.on_frozen && s->frozen_ms >= c->frozen_ms)
		return FO_FROZEN;
	return FO_OK;
}

void fo_sample_relay(struct fo_sample *s, bool showing, bool live, long starting_ms, int online)
{
	s->has_signal = true;
	s->assumed = false;
	if (showing && live)
		return;
	/* hidden, or just shown and still connecting: it is what CTD Relay says it is, and fine when Relay doesn't know */
	s->assumed = online != 0 && (!showing || (starting_ms > 0 && starting_ms < FO_RELAY_START_MS));
	s->has_signal = s->assumed;
}

void fo_state_init(struct fo_state *st)
{
	memset(st, 0, sizeof(*st));
}

/* nothing to go back to, nothing to stand down for */
static void stand_easy(struct fo_canvas_state *cs)
{
	cs->active = false;
	cs->overridden[0] = '\0';
}

void fo_state_quiet(struct fo_state *st, uint64_t now_ms, uint64_t grace_ms)
{
	for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
		st->canvas[canvas].quiet_until_ms = now_ms + grace_ms;
		stand_easy(&st->canvas[canvas]);
	}
}

static struct fo_source_state *find_source(struct fo_state *st, const char *source)
{
	for (size_t i = 0; i < st->count; i++) {
		if (same(st->sources[i].source, source))
			return &st->sources[i];
	}
	return NULL;
}

static const struct fo_source_state *find_source_const(const struct fo_state *st, const char *source)
{
	for (size_t i = 0; i < st->count; i++) {
		if (same(st->sources[i].source, source))
			return &st->sources[i];
	}
	return NULL;
}

void fo_observe(struct fo_state *st, const struct fo_config *c, const struct fo_sample *samples, size_t count,
		uint64_t now_ms)
{
	/* 0 means "not set" in the timers below */
	const uint64_t now = now_ms ? now_ms : 1;
	for (size_t i = 0; i < st->count; i++)
		st->sources[i].seen = false;
	for (size_t i = 0; i < count; i++) {
		const struct fo_sample *s = &samples[i];
		if (!s->source || !*s->source)
			continue;
		struct fo_source_state *src = find_source(st, s->source);
		if (!src) {
			if (st->count >= FO_MAX_SOURCES)
				continue;
			src = &st->sources[st->count++];
			memset(src, 0, sizeof(*src));
			copy_name(src->source, s->source);
		}
		src->seen = true;
		src->can_match = s->can_match;
		src->reason = fo_classify(c, s);
		src->at_once = src->reason == FO_IMAGE_MATCH && s->failure_picture;
		if (src->reason == FO_OK) {
			src->down_since_ms = 0;
			if (s->assumed)
				src->ok_since_ms = 0;
			else if (!src->ok_since_ms)
				src->ok_since_ms = now;
		} else {
			src->ok_since_ms = 0;
			if (!src->down_since_ms)
				src->down_since_ms = now;
		}
	}
	/* a source that is gone (removed, renamed, disconnected on purpose) is nobody's problem */
	size_t kept = 0;
	for (size_t i = 0; i < st->count; i++) {
		if (!st->sources[i].seen)
			continue;
		if (kept != i)
			st->sources[kept] = st->sources[i];
		kept++;
	}
	st->count = kept;
}

enum fo_reason fo_source_reason(const struct fo_state *st, const char *source)
{
	const struct fo_source_state *src = find_source_const(st, source);
	return src ? src->reason : FO_OK;
}

bool fo_source_is_down(const struct fo_state *st, const struct fo_config *c, const char *source, uint64_t now_ms)
{
	const struct fo_source_state *src = find_source_const(st, source);
	if (!src || src->reason == FO_OK || !src->down_since_ms)
		return false;
	if (src->at_once)
		return true;
	return now_ms >= src->down_since_ms && now_ms - src->down_since_ms >= (uint64_t)c->delay_ms;
}

/* -------------------------------------------------------------- deciding -- */

const char *fo_decision_mode(const struct fo_decision *d)
{
	if (d->action == FO_RETURN)
		return "return";
	return d->by_target ? "target" : "list";
}

static const struct fo_scene *find_scene(const struct fo_world *w, const char *name)
{
	if (!name || !*name)
		return NULL;
	for (size_t i = 0; i < w->scene_count; i++) {
		if (same(w->scenes[i].name, name))
			return &w->scenes[i];
	}
	return NULL;
}

/* no watched source visible in it is down right now (no delay: going there has to be safe this instant) */
static bool scene_healthy(const struct fo_state *st, const struct fo_scene *scene)
{
	for (size_t i = 0; i < scene->source_count; i++) {
		if (fo_source_reason(st, scene->sources[i]) != FO_OK)
			return false;
	}
	return true;
}

/* healthy, and seen to be: nothing in it is only assumed to be fine */
static bool scene_proven(const struct fo_state *st, const struct fo_scene *scene)
{
	for (size_t i = 0; i < scene->source_count; i++) {
		const struct fo_source_state *src = find_source_const(st, scene->sources[i]);
		if (src && !src->ok_since_ms)
			return false;
	}
	return true;
}

/* the watched source on this scene that has been down longest (past the delay), or NULL */
static const struct fo_source_state *down_on(const struct fo_state *st, const struct fo_config *c,
					     const struct fo_scene *scene, uint64_t now_ms)
{
	const struct fo_source_state *worst = NULL;
	for (size_t i = 0; i < scene->source_count; i++) {
		if (!fo_source_is_down(st, c, scene->sources[i], now_ms))
			continue;
		const struct fo_source_state *src = find_source_const(st, scene->sources[i]);
		if (!worst || src->down_since_ms < worst->down_since_ms)
			worst = src;
	}
	return worst;
}

/* The canvas's program scene changed without the plugin: the operator did it. */
static void operator_moved(const struct fo_state *st, struct fo_canvas_state *cs, const char *program, uint64_t now_ms)
{
	if (cs->active) {
		/* back to the scene the plugin left, its source still down: they want it; stand down for it. Not when it
		 * is down only since this very check: it was fine when they went there, and has failed again since. */
		const struct fo_source_state *src = find_source_const(st, cs->source);
		if (same(program, cs->from) && src && src->reason != FO_OK && src->down_since_ms < now_ms)
			copy_name(cs->overridden, program);
		/* anywhere else than where the plugin went: the show moved on, there is nothing to go back to */
		if (!same(program, cs->to))
			cs->active = false;
	}
	if (*cs->overridden && !same(program, cs->overridden))
		cs->overridden[0] = '\0';
	copy_name(cs->program, program);
}

/* Where a canvas goes when that source on its program scene is down: the source's own scene there if it is fit to show,
 * else the first fallback scene that is; NULL when there is none. */
static const struct fo_scene *pick_scene(const struct fo_state *st, const struct fo_config *c, enum fo_canvas which,
					 const struct fo_world *w, const char *source, bool *by_target)
{
	const struct fo_canvas_config *cc = &c->canvas[which];
	struct fo_rule rule;
	*by_target = false;
	if (fo_rule_for(c, source, &rule) && *rule.target[which] && !same(rule.target[which], w->program)) {
		const struct fo_scene *target = find_scene(w, rule.target[which]);
		if (target && scene_healthy(st, target)) {
			*by_target = true;
			return target;
		}
	}
	for (size_t i = 0; i < cc->scene_count; i++) {
		if (same(cc->scenes[i], w->program))
			continue;
		const struct fo_scene *candidate = find_scene(w, cc->scenes[i]);
		if (candidate && scene_healthy(st, candidate))
			return candidate;
	}
	return NULL;
}

/* What to do about one canvas. `waiting`: a linked scene is moving this canvas, so no switch of its own now. */
static void decide_canvas(struct fo_state *st, const struct fo_config *c, enum fo_canvas which,
			  const struct fo_world *w, uint64_t now_ms, bool waiting, struct fo_decision *out)
{
	struct fo_canvas_state *cs = &st->canvas[which];
	const struct fo_canvas_config *cc = &c->canvas[which];
	memset(out, 0, sizeof(*out));
	out->canvas = which;
	out->action = FO_NONE;
	if (w->off) {
		/* switched off in the middle of a failover: that failover is over, whatever the canvas shows when it is
		 * back */
		stand_easy(cs);
		cs->program[0] = '\0';
		st->before_ok[which] = false;
		return;
	}
	const char *program = w->program ? w->program : "";
	if (!*program)
		return;
	const bool cooling = cs->switched_at_ms && now_ms - cs->switched_at_ms < FO_COOLDOWN_MS;
	if (cooling && same(program, cs->left))
		return; /* the plugin's own switch hasn't reached program yet */
	/* from here on the canvas is looked at again: a held switch can no longer be undone */
	st->before_ok[which] = false;
	if (!same(program, cs->program)) {
		if (which == FO_VERTICAL && st->link_own && same(program, st->link_to)) {
			/* the plugin's own main switch pulled it here through a link: not the operator's doing, and the
			 * show is where the link says, so nothing is left to go back to either */
			stand_easy(cs);
			copy_name(cs->program, program);
		} else {
			operator_moved(st, cs, program, now_ms);
		}
	}
	if (!cc->enabled) {
		stand_easy(cs);
		return;
	}
	if (now_ms < cs->quiet_until_ms)
		return;
	if (cooling)
		return;
	if (waiting)
		return;
	const struct fo_scene *on_air = find_scene(w, program);
	if (!on_air)
		return;

	const struct fo_source_state *dead = down_on(st, c, on_air, now_ms);
	if (!dead) {
		if (*cs->overridden && scene_healthy(st, on_air))
			cs->overridden[0] = '\0'; /* it recovered: the plugin watches this scene again */
		if (!cs->active || !c->return_when_back || !same(program, cs->to))
			return;
		/* going back: the source that went down has been healthy long enough, and so is the whole scene */
		const struct fo_source_state *trigger = find_source_const(st, cs->source);
		const struct fo_scene *origin = find_scene(w, cs->from);
		if (!origin) {
			cs->active = false; /* the scene is gone */
			return;
		}
		if (!trigger || trigger->reason != FO_OK || !trigger->ok_since_ms ||
		    now_ms - trigger->ok_since_ms < (uint64_t)c->return_after_ms || !scene_healthy(st, origin) ||
		    !scene_proven(st, origin))
			return;
		out->action = FO_RETURN;
		copy_name(out->from, program);
		copy_name(out->to, cs->from);
		copy_name(out->source, cs->source);
		out->reason = FO_OK;
		return;
	}
	if (same(program, cs->overridden))
		return; /* the operator put this scene back on air knowing its feed is down */

	bool by_target = false;
	const struct fo_scene *to = pick_scene(st, c, which, w, dead->source, &by_target);
	if (!to)
		return; /* nowhere better to go: stay, and look again next tick */
	out->action = FO_SWITCH;
	copy_name(out->from, program);
	copy_name(out->to, to->name);
	copy_name(out->source, dead->source);
	out->reason = dead->reason;
	out->by_target = by_target;
	/* any failure picture on air makes it a hard cut, also when another camera there has been down for longer */
	for (size_t i = 0; i < on_air->source_count && !out->cut; i++) {
		const struct fo_source_state *src = find_source_const(st, on_air->sources[i]);
		out->cut = src && src->reason != FO_OK && src->at_once;
	}
}

/* ---------------------------------------------------------- linked scenes -- */

/* The vertical scene a main scene's link switches to, or NULL: it has no link, or the link names no scene the
 * vertical canvas has (then the vertical canvas ignores it too). */
static const char *linked_scene(const struct fo_world *main_canvas, const struct fo_world *vertical, const char *name)
{
	if (vertical->off)
		return NULL;
	const struct fo_scene *scene = find_scene(main_canvas, name);
	if (!scene || !scene->linked || !*scene->linked)
		return NULL;
	return find_scene(vertical, scene->linked) ? scene->linked : NULL;
}

static void link_over(struct fo_state *st)
{
	st->link_to[0] = '\0';
	st->link_until_ms = 0;
	st->link_own = false;
}

/*
 * Main is on its way to a scene with a link while it has just moved there, and for as long as its transition runs:
 * the vertical canvas follows a link when main's transition starts and once more when it ends. Until that is over
 * (and a moment more, for the vertical canvas to act on it) a switch of the vertical canvas's own would be undone by
 * the link, and the plugin would then take the link's move for the operator cutting back.
 */
static void follow_main(struct fo_state *st, const struct fo_world *main_canvas, const struct fo_world *vertical,
			bool by_operator, uint64_t now_ms)
{
	const char *program = main_canvas->program ? main_canvas->program : "";
	if (*program) {
		const bool moved = *st->main_seen && !same(program, st->main_seen);
		copy_name(st->main_seen, program);
		if (by_operator)
			st->link_own = false; /* whatever pulls the vertical canvas now, the operator started it */
		if (moved || main_canvas->transitioning) {
			const char *linked = linked_scene(main_canvas, vertical, program);
			if (linked) {
				copy_name(st->link_to, linked);
				st->link_until_ms = now_ms + FO_LINK_SETTLE_MS;
			} else if (moved) {
				link_over(st); /* a scene without a link: nothing pulls */
			}
		}
	}
	if (st->link_until_ms && now_ms >= st->link_until_ms)
		link_over(st);
}

void fo_decide(struct fo_state *st, const struct fo_config *c, const struct fo_world w[FO_CANVASES], uint64_t now_ms,
	       struct fo_decision out[FO_CANVASES])
{
	const struct fo_world *main_canvas = &w[FO_MAIN];
	const struct fo_world *vertical = &w[FO_VERTICAL];
	struct fo_decision *main_out = &out[FO_MAIN];
	struct fo_decision *vertical_out = &out[FO_VERTICAL];

	char believed[FO_NAME_MAX];
	copy_name(believed, st->canvas[FO_MAIN].program);
	decide_canvas(st, c, FO_MAIN, main_canvas, now_ms, false, main_out);
	/* only the operator's move changes what the plugin believes is on main while it decides */
	const bool by_operator = !same(believed, st->canvas[FO_MAIN].program);
	follow_main(st, main_canvas, vertical, by_operator, now_ms);
	decide_canvas(st, c, FO_VERTICAL, vertical, now_ms, st->link_until_ms != 0, vertical_out);

	/* The plugin's own main switch goes to a scene with a link: the link moves the vertical canvas (if it isn't
	 * there already), so the vertical canvas makes no switch of its own on top of it. Going to that very scene is
	 * no fight; that one stands. */
	if (main_out->action == FO_NONE)
		return;
	const char *linked = linked_scene(main_canvas, vertical, main_out->to);
	if (!linked)
		return;
	copy_name(main_out->linked, linked);
	if (vertical_out->action != FO_NONE && !same(vertical_out->to, linked)) {
		memset(vertical_out, 0, sizeof(*vertical_out));
		vertical_out->canvas = FO_VERTICAL;
		vertical_out->action = FO_NONE;
	}
}

bool fo_leaves(const struct fo_state *st, const struct fo_config *c, enum fo_canvas which, const struct fo_world *w,
	       const char *source, uint64_t now_ms)
{
	const struct fo_canvas_state *cs = &st->canvas[which];
	const struct fo_scene *on_air = w->off ? NULL : find_scene(w, w->program);
	struct fo_rule rule;
	if (!c->canvas[which].enabled || !on_air || now_ms < cs->quiet_until_ms || same(on_air->name, cs->overridden))
		return false;
	bool shown = false, by_target;
	for (size_t i = 0; i < on_air->source_count && !shown; i++)
		shown = same(on_air->sources[i], source);
	return shown && fo_rule_for(c, source, &rule) && rule.on_signal_lost &&
	       pick_scene(st, c, which, w, source, &by_target);
}

static size_t keep(const char *source, const char **out, size_t count, size_t max)
{
	for (size_t i = 0; i < count; i++) {
		if (same(out[i], source))
			return count;
	}
	if (count < max)
		out[count++] = source;
	return count;
}

size_t fo_keep_playing(const struct fo_state *st, const struct fo_config *c, const struct fo_world w[FO_CANVASES],
		       const char **out, size_t max)
{
	size_t count = 0;
	for (int which = 0; which < FO_CANVASES; which++) {
		const struct fo_canvas_state *cs = &st->canvas[which];
		if (!c->canvas[which].enabled || w[which].off || !w[which].program)
			continue;
		const struct fo_scene *on_air = find_scene(&w[which], w[which].program);
		for (size_t i = 0; on_air && i < on_air->source_count; i++) {
			const struct fo_source_state *src = find_source_const(st, on_air->sources[i]);
			if (!src || (src->reason == FO_OK && !src->can_match) || same(cs->overridden, on_air->name))
				continue;
			bool by_target;
			const struct fo_scene *next =
				pick_scene(st, c, (enum fo_canvas)which, &w[which], on_air->sources[i], &by_target);
			for (size_t k = 0; next && k < next->source_count; k++)
				count = keep(next->sources[k], out, count, max);
		}
		const struct fo_scene *left = cs->active ? find_scene(&w[which], cs->from) : NULL;
		for (size_t k = 0; left && k < left->source_count; k++)
			count = keep(left->sources[k], out, count, max);
		if (left && *cs->source)
			count = keep(cs->source, out, count, max); /* after a second switch: the backup that died */
	}
	return count;
}

void fo_committed(struct fo_state *st, const struct fo_decision *d, uint64_t now_ms)
{
	if (d->action == FO_NONE || (unsigned)d->canvas >= FO_CANVASES)
		return;
	struct fo_canvas_state *cs = &st->canvas[d->canvas];
	st->before[d->canvas] = *cs;
	st->before_ok[d->canvas] = true;
	if (d->canvas == FO_MAIN) {
		copy_name(st->before_link_to, st->link_to);
		st->before_link_until_ms = st->link_until_ms;
		st->before_link_own = st->link_own;
	}
	cs->switched_at_ms = now_ms ? now_ms : 1;
	copy_name(cs->left, d->from);
	if (d->action == FO_RETURN) {
		cs->active = false;
	} else {
		/* a second hop (the fallback died too) still goes back to where the show was */
		if (!cs->active)
			copy_name(cs->from, d->from);
		cs->active = true;
		copy_name(cs->to, d->to);
		copy_name(cs->source, d->source);
	}
	cs->overridden[0] = '\0';
	copy_name(cs->program, d->to); /* this change is the plugin's own, not the operator's */
	if (d->canvas != FO_MAIN)
		return;
	if (!*d->linked) {
		link_over(st); /* main is going to a scene without a link: nothing pulls the vertical canvas */
		return;
	}
	/* the link pulls the vertical canvas once this switch lands; that has to happen within the cooldown, or the
	 * switch was dropped (fo_dropped) */
	struct fo_canvas_state *pulled = &st->canvas[FO_VERTICAL];
	copy_name(st->link_to, d->linked);
	st->link_until_ms = (now_ms ? now_ms : 1) + FO_COOLDOWN_MS;
	st->link_own = true;
	/* the scene the vertical canvas itself just left can be where the link takes it back to: seeing it then is the
	 * link, not that earlier switch still on its way */
	if (same(pulled->left, d->linked))
		pulled->left[0] = '\0';
}

void fo_dropped(struct fo_state *st, enum fo_canvas canvas)
{
	if ((unsigned)canvas >= FO_CANVASES)
		return;
	stand_easy(&st->canvas[canvas]);
	st->before_ok[canvas] = false;
	if (canvas == FO_MAIN)
		link_over(st); /* no main switch, so no link pulls: the vertical canvas is on its own again */
}

void fo_held(struct fo_state *st, enum fo_canvas canvas)
{
	if ((unsigned)canvas >= FO_CANVASES)
		return;
	if (!st->before_ok[canvas]) {
		fo_dropped(st, canvas); /* the canvas moved on meanwhile: what was before is no longer true */
		return;
	}
	st->canvas[canvas] = st->before[canvas];
	st->before_ok[canvas] = false;
	if (canvas == FO_MAIN) {
		copy_name(st->link_to, st->before_link_to);
		st->link_until_ms = st->before_link_until_ms;
		st->link_own = st->before_link_own;
	}
}
