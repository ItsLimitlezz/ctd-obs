/*
 * Looks at cameras for the failover: see failure-probe.h.
 *
 * `probes` belongs to `lock`. The graphics thread holds it while it looks (a small draw per camera, no waiting); the
 * other threads only to swap in a list or to copy a result, and never while they call libobs. What is on the graphics
 * card is made and freed on the graphics thread, or with its context entered once the callback is gone.
 */
#include "failure-probe.h"

#include <graphics/vec4.h>
#include <util/bmem.h>
#include <util/platform.h>
#include <util/threading.h>

#include <string.h>

#define SLOW_NS 400000000ULL /* between looks at a camera that nothing shows, or that has no failure picture */

struct look {
	gs_texrender_t *render;
	gs_stagesurf_t *stage;
	bool staged; /* a look is on its way back from the graphics card */
};

struct probe {
	obs_weak_source_t *source;
	size_t count;
	uint8_t (*pictures)[FP_BYTES];
	struct look look;
	uint64_t looked_ns;
	bool known;
	uint8_t last[FP_BYTES];
	uint64_t changed_ns;
	struct fp_seen seen;
};

struct probe_list {
	struct probe *items;
	size_t count;
};

static struct {
	pthread_mutex_t lock;
	bool lock_ready;
	bool running;
	void (*found)(void);
	uint64_t frame_ns; /* the video frame last looked at: the callback comes once per canvas */

	/* under lock */
	struct probe_list probes;
	struct probe_list next; /* swapped in by the graphics thread */
	bool has_next;
} fp;

/* --------------------------------------------------- drawing and reading -- */

static void free_look(struct look *look)
{
	gs_texrender_destroy(look->render);
	gs_stagesurface_destroy(look->stage);
	memset(look, 0, sizeof(*look));
}

/* graphics context: draws the source small and asks for it back. false: it has no picture */
static bool draw(struct look *look, obs_source_t *source)
{
	const uint32_t width = obs_source_get_width(source);
	const uint32_t height = obs_source_get_height(source);
	if (!width || !height)
		return false;
	if (!look->render)
		look->render = gs_texrender_create(GS_BGRA, GS_ZS_NONE);
	if (!look->stage)
		look->stage = gs_stagesurface_create(FP_LOOK_WIDTH, FP_LOOK_HEIGHT, GS_BGRA);
	if (!look->render || !look->stage)
		return false;
	gs_texrender_reset(look->render);
	if (!gs_texrender_begin_with_color_space(look->render, FP_LOOK_WIDTH, FP_LOOK_HEIGHT, GS_CS_SRGB))
		return false;
	struct vec4 black;
	vec4_zero(&black);
	gs_clear(GS_CLEAR_COLOR, &black, 0.0f, 0);
	gs_ortho(0.0f, (float)width, 0.0f, (float)height, -100.0f, 100.0f);
	gs_blend_state_push();
	gs_blend_function(GS_BLEND_ONE, GS_BLEND_ZERO);
	obs_source_video_render(source);
	gs_blend_state_pop();
	gs_texrender_end(look->render);
	gs_stage_texture(look->stage, gs_texrender_get_texture(look->render));
	look->staged = true;
	return true;
}

/* graphics context: what draw() asked for */
static bool read_back(struct look *look, uint8_t picture[FP_BYTES], uint8_t luma[16 * 16])
{
	uint8_t *data = NULL;
	uint32_t linesize = 0;
	look->staged = false;
	if (!gs_stagesurface_map(look->stage, &data, &linesize))
		return false;
	fp_shrink(data, linesize, picture);
	fp_luma_grid(data, linesize, luma);
	gs_stagesurface_unmap(look->stage);
	return true;
}

bool failure_probe_look(obs_source_t *source, uint8_t picture[FP_BYTES], uint8_t luma[16 * 16])
{
	struct look look = {0};
	obs_enter_graphics();
	const bool ok = draw(&look, source) && read_back(&look, picture, luma);
	free_look(&look);
	obs_leave_graphics();
	return ok;
}

/* --------------------------------------------------------------- the list -- */

static void free_probe(struct probe *p) /* graphics context when it was ever looked at */
{
	if (p->look.render || p->look.stage)
		free_look(&p->look);
	obs_weak_source_release(p->source);
	bfree(p->pictures);
}

static void free_list(struct probe_list *list)
{
	for (size_t i = 0; i < list->count; i++)
		free_probe(&list->items[i]);
	bfree(list->items);
	memset(list, 0, sizeof(*list));
}

void failure_probe_watch(const struct fp_watch *list, size_t count)
{
	if (!fp.running)
		return;
	struct probe_list next = {count ? bzalloc(sizeof(struct probe) * count) : NULL, count};
	for (size_t i = 0; i < count; i++) {
		struct probe *p = &next.items[i];
		p->source = obs_source_get_weak_source(list[i].source);
		p->count = list[i].camera ? list[i].camera->count : 0;
		if (p->count)
			p->pictures = bmemdup(list[i].camera->pictures, p->count * FP_BYTES);
	}
	pthread_mutex_lock(&fp.lock);
	struct probe_list unused = fp.next; /* one the graphics thread never got to: nothing of it is on the card */
	fp.next = next;
	fp.has_next = true;
	pthread_mutex_unlock(&fp.lock);
	free_list(&unused);
}

/* graphics thread, under lock: the new list, going on where the old one was with the cameras that are in both */
static void take_next(void)
{
	struct probe_list old = fp.probes;
	fp.probes = fp.next;
	memset(&fp.next, 0, sizeof(fp.next));
	fp.has_next = false;
	for (size_t i = 0; i < fp.probes.count; i++) {
		struct probe *p = &fp.probes.items[i];
		for (size_t k = 0; k < old.count; k++) {
			struct probe *was = &old.items[k];
			if (was->source != p->source)
				continue;
			p->look = was->look;
			memset(&was->look, 0, sizeof(was->look));
			p->looked_ns = was->looked_ns;
			p->known = was->known;
			memcpy(p->last, was->last, sizeof(p->last));
			p->changed_ns = was->changed_ns;
			p->seen = was->seen;
			break;
		}
	}
	free_list(&old);
}

/* what came back from the graphics card. true: a failure picture has just appeared */
static bool judge(struct probe *p, const uint8_t picture[FP_BYTES], uint64_t now)
{
	if (!p->known || memcmp(p->last, picture, FP_BYTES) != 0) {
		memcpy(p->last, picture, FP_BYTES);
		p->changed_ns = now;
	}
	const bool matched = p->known && p->seen.matches;
	p->known = true;
	p->seen.frozen_ms = (long)((now - p->changed_ns) / 1000000);
	p->seen.matches = false;
	for (size_t i = 0; i < p->count && !p->seen.matches; i++)
		p->seen.matches = fp_matches(p->pictures[i], picture);
	return p->seen.matches && !matched;
}

static void rendered(void *unused)
{
	UNUSED_PARAMETER(unused);
	const uint64_t frame = obs_get_video_frame_time();
	if (frame == fp.frame_ns)
		return;
	fp.frame_ns = frame;
	const uint64_t now = os_gettime_ns();
	bool appeared = false;
	pthread_mutex_lock(&fp.lock);
	if (fp.has_next)
		take_next();
	for (size_t i = 0; i < fp.probes.count; i++) {
		struct probe *p = &fp.probes.items[i];
		if (p->look.staged) {
			uint8_t picture[FP_BYTES];
			if (read_back(&p->look, picture, p->seen.luma))
				appeared = judge(p, picture, now) || appeared;
		}
		obs_source_t *source = obs_weak_source_get_source(p->source);
		const bool every_frame = source && p->count && obs_source_showing(source);
		if (every_frame || now - p->looked_ns >= SLOW_NS) {
			p->looked_ns = now;
			if (!source || !draw(&p->look, source)) {
				p->known = false; /* no picture at all is not a failure picture */
				memset(&p->seen, 0, sizeof(p->seen));
			}
		}
		obs_source_release(source);
	}
	pthread_mutex_unlock(&fp.lock);
	if (appeared)
		fp.found();
}

bool failure_probe_seen(obs_source_t *source, struct fp_seen *out)
{
	bool known = false;
	if (!fp.running)
		return false;
	pthread_mutex_lock(&fp.lock);
	for (size_t i = 0; i < fp.probes.count && !known; i++) {
		const struct probe *p = &fp.probes.items[i];
		if (p->known && obs_weak_source_references_source(p->source, source)) {
			*out = p->seen;
			known = true;
		}
	}
	pthread_mutex_unlock(&fp.lock);
	return known;
}

void failure_probe_start(void (*found)(void))
{
	if (fp.running)
		return;
	if (!fp.lock_ready) {
		pthread_mutex_init(&fp.lock, NULL);
		fp.lock_ready = true;
	}
	fp.found = found;
	fp.frame_ns = 0;
	fp.running = true;
	obs_add_main_rendered_callback(rendered, NULL);
}

void failure_probe_stop(void)
{
	if (!fp.running)
		return;
	obs_remove_main_rendered_callback(rendered, NULL); /* waits for one that is running */
	fp.running = false;
	obs_enter_graphics();
	free_list(&fp.probes);
	free_list(&fp.next);
	obs_leave_graphics();
	fp.has_next = false;
}
