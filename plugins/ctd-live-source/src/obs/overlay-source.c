/*
 * The "Overlay" source: see overlay-source.h, overlay-source-core.h and docs/supervised.md section 9.
 *
 * Threads. A source is used from the graphics thread (video_tick, show/hide/activate/deactivate, video_render), from
 * obs-websocket's threads (update, properties, a screenshot's video_render, the vendor requests) and, for sound, from
 * the browser's audio thread; Relay's list arrives on the link's thread.
 * - The page (the private browser source) is opened, pointed again and closed in video_tick only, which libobs calls
 *   every frame for every source, shown or not.
 * - `registry.mutex` guards the list. Nothing of libobs is called while it is held.
 * - A source's `mutex` guards the pointer to its page and what it says about itself. The few libobs calls made while
 *   it is held (taking a reference) call nothing back.
 * - `mask.mutex` guards the keys the log handler takes out. Nothing is logged while it is held.
 */

#include "overlay-source.h"
#include "ws-vendor.h"
#include "../multistream.h"

#include <obs-module.h>
#include <util/base.h>
#include <util/dstr.h>
#include <util/platform.h>
#include <util/threading.h>

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#define KIND "ctd_overlay_source"
#define BROWSER_KIND "browser_source"
#define S_OVERLAY "overlay_id"
#define S_CANVAS "canvas"
#define S_NAME "overlay_name"

/* ---------------------------------------------------------------- the list -- */

static struct {
	pthread_mutex_t mutex;
	bool ready;
	bool registered;
	struct ov_list list; /* the last list Relay gave */
	bool has_list;
	enum ov_link link;
	volatile long generation; /* goes up when the list or the link changed: every source looks again */
} registry = {.link = OV_LINK_ASKING};

/* ---------------------------------------------------------------- the log -- */

/* The key of every page an Overlay source opened since the start, so a key that a page prints on its own is taken out
 * of the log too. Only an open page can print its key, and none is ever forgotten: a page may run on with a key that
 * Relay has replaced. They are few (one per overlay shown, and one more when Relay makes a new key). The "?key=" form
 * is masked whether the key is known or not. */
#define MASK_KEY_MAX OV_URL_MAX
#define LOG_LINE_MAX 8192 /* what the frontend's own log handler keeps of a line */

static struct {
	pthread_mutex_t mutex;
	char **keys;
	size_t count;
	log_handler_t previous;
	void *previous_param;
	bool installed;
} mask;

/* The key of a page about to be opened. */
static void mask_learn(const char *url)
{
	char key[MASK_KEY_MAX];
	if (!ov_url_key(url, key, sizeof(key)) || strlen(key) < 8)
		return;
	pthread_mutex_lock(&mask.mutex);
	bool known = false;
	for (size_t k = 0; k < mask.count && !known; k++)
		known = strcmp(mask.keys[k], key) == 0;
	if (!known) {
		mask.keys = brealloc(mask.keys, (mask.count + 1) * sizeof(*mask.keys));
		mask.keys[mask.count++] = bstrdup(key);
	}
	pthread_mutex_unlock(&mask.mutex);
	memset(key, 0, sizeof(key));
}

static void mask_pass(int level, const char *format, ...)
{
	va_list args;
	va_start(args, format);
	mask.previous(level, format, args, mask.previous_param);
	va_end(args);
}

/* Every line of the log goes through here first (supervised mode only). The browser source writes a page's address,
 * key and all, with each JavaScript error ("[obs-browser: '…'] Error: … (http://127.0.0.1:…/o/…?key=…:12)"), and
 * the log is read by people (support bundles, the Logs panel, GetCurrentLog). A line without a key goes on untouched,
 * with its own format and arguments. */
static void mask_log(int level, const char *format, va_list args, void *param)
{
	UNUSED_PARAMETER(param);
	if (!format)
		return;
	char *line = bmalloc(LOG_LINE_MAX * 2);
	char *out = line + LOG_LINE_MAX;
	va_list copy;
	va_copy(copy, args);
	const int length = vsnprintf(line, LOG_LINE_MAX, format, copy);
	va_end(copy);

	pthread_mutex_lock(&mask.mutex);
	const bool masked = ov_mask_line(line, (const char *const *)mask.keys, mask.count, out, LOG_LINE_MAX);
	pthread_mutex_unlock(&mask.mutex);

	/* a line too long to be read whole goes on cut where the reading stopped */
	if (masked || length < 0 || length >= LOG_LINE_MAX)
		mask_pass(level, "%s", out);
	else
		mask.previous(level, format, args, mask.previous_param);
	memset(line, 0, LOG_LINE_MAX);
	bfree(line);
}

static void mask_install(void)
{
	log_handler_t handler = NULL;
	void *param = NULL;
	base_get_log_handler(&handler, &param);
	if (!handler || handler == mask_log)
		return;
	mask.previous = handler;
	mask.previous_param = param;
	mask.installed = true;
	base_set_log_handler(mask_log, NULL);
}

static void mask_remove(void)
{
	if (!mask.installed)
		return;
	log_handler_t handler = NULL;
	void *param = NULL;
	base_get_log_handler(&handler, &param);
	/* someone else took the log since (the frontend, as it closes): theirs stays */
	if (handler == mask_log)
		base_set_log_handler(mask.previous, mask.previous_param);
	mask.installed = false;
}

/* ---------------------------------------------------------------- the list, from the link's thread -- */

static void wipe_free(char **text)
{
	if (*text) {
		memset(*text, 0, strlen(*text));
		bfree(*text);
		*text = NULL;
	}
}

void overlay_source_set_list(struct ov_list *list)
{
	if (!list)
		return;
	if (!registry.ready) {
		ov_list_free(list);
		return;
	}
	struct ov_list old = {0};
	pthread_mutex_lock(&registry.mutex);
	const bool was_ok = registry.link == OV_LINK_OK && registry.has_list;
	const bool changed = !was_ok || !ov_list_equal(&registry.list, list);
	old = registry.list;
	registry.list = *list;
	registry.has_list = true;
	registry.link = OV_LINK_OK;
	const size_t count = registry.list.count;
	pthread_mutex_unlock(&registry.mutex);
	memset(list, 0, sizeof(*list));
	ov_list_free(&old);
	if (changed)
		os_atomic_inc_long(&registry.generation);
	if (!was_ok)
		blog(LOG_INFO, "[CTD] overlays: Relay lists %zu overlay(s)", count);
}

void overlay_source_set_link(enum ov_link link)
{
	if (!registry.ready || link == OV_LINK_OK)
		return;
	pthread_mutex_lock(&registry.mutex);
	const bool changed = registry.link != link;
	registry.link = link;
	pthread_mutex_unlock(&registry.mutex);
	if (!changed)
		return;
	os_atomic_inc_long(&registry.generation);
	switch (link) {
	case OV_LINK_UNAVAILABLE:
		blog(LOG_INFO,
		     "[CTD] overlays: Relay can't list them right now (off or restarting); what is drawn stays");
		break;
	case OV_LINK_UNSUPPORTED:
		blog(LOG_WARNING, "[CTD] overlays: this Relay has no list of overlays for the engine (404)");
		break;
	case OV_LINK_FORBIDDEN:
		blog(LOG_WARNING, "[CTD] overlays: Relay doesn't let the engine draw overlays (403)");
		break;
	case OV_LINK_NOT_CONNECTED:
		blog(LOG_INFO, "[CTD] overlays: not connected to Relay; what is drawn stays");
		break;
	default:
		break;
	}
}

/* ---------------------------------------------------------------- a source -- */

struct overlay_source {
	obs_source_t *source;

	pthread_mutex_t mutex;
	obs_source_t *inner; /* the page: written on the graphics thread (and in destroy), read anywhere */
	char overlay_id[OV_ID_MAX + 1];
	char canvas[OV_ID_MAX + 1];
	char saved_name[OV_NAME_MAX + 1]; /* the overlay_name setting */
	bool configured;                  /* the settings were read once */
	bool stale_name;                  /* another overlay was chosen: overlay_name is the last one's */
	enum ov_state state;
	enum ov_why why;
	char name[OV_NAME_MAX + 1]; /* the overlay's name in the list, when it was last there */
	char problem[OV_TEXT_MAX + 1];

	volatile long width, height;
	volatile bool dirty; /* the settings changed: look again */

	/* the graphics thread's own */
	long seen_generation;
	char applied_id[OV_ID_MAX + 1]; /* what the page was opened for */
	char applied_canvas[OV_ID_MAX + 1];
	char *applied_url;
	int applied_width, applied_height;
	bool showing, active;             /* this source, as libobs last said */
	bool inner_showing, inner_active; /* what the page was told */
	enum ov_state said_state;         /* what the log and OverlayStateChanged last said */
	enum ov_why said_why;
};

static bool browser_available(void)
{
	return obs_get_latest_input_type_id(BROWSER_KIND) != NULL;
}

/* The page's sound comes out of this source, as a browser source's does: its own strip in the mixer, with filters,
 * monitoring, tracks and sync offset. The browser gives it to OBS ("Control audio via OBS" is always on here: in Relay
 * Max there is no sound device for a page to play to); libobs has already made it float at OBS's rate and layout. */
static void inner_audio(void *param, obs_source_t *inner, const struct audio_data *audio, bool muted)
{
	UNUSED_PARAMETER(inner);
	UNUSED_PARAMETER(muted);
	struct overlay_source *ctx = param;
	struct obs_audio_info info;
	if (!audio || !audio->frames || !obs_get_audio_info(&info))
		return;
	struct obs_source_audio out = {0};
	for (size_t i = 0; i < MAX_AV_PLANES; i++)
		out.data[i] = audio->data[i];
	out.frames = audio->frames;
	out.speakers = info.speakers;
	out.format = AUDIO_FORMAT_FLOAT_PLANAR;
	out.samples_per_sec = info.samples_per_sec;
	out.timestamp = audio->timestamp;
	obs_source_output_audio(ctx->source, &out);
}

/* The page is shown and active exactly while this source is. It is told directly, not as a child in libobs' tree of
 * active sources: that way it is in no enumeration anyone can walk, and it can't miss a change. Graphics thread. */
static void mirror(struct overlay_source *ctx)
{
	obs_source_t *inner = ctx->inner;
	if (!inner)
		return;
	if (ctx->showing != ctx->inner_showing) {
		if (ctx->showing)
			obs_source_inc_showing(inner);
		else
			obs_source_dec_showing(inner);
		ctx->inner_showing = ctx->showing;
	}
	if (ctx->active != ctx->inner_active) {
		if (ctx->active)
			obs_source_inc_active(inner);
		else
			obs_source_dec_active(inner);
		ctx->inner_active = ctx->active;
	}
}

/* Graphics thread, or destroy. */
static void close_page(struct overlay_source *ctx)
{
	obs_source_t *inner = ctx->inner;
	if (inner) {
		obs_source_remove_audio_capture_callback(inner, inner_audio, ctx); /* waits for a running one */
		if (ctx->inner_active)
			obs_source_dec_active(inner);
		if (ctx->inner_showing)
			obs_source_dec_showing(inner);
		ctx->inner_active = ctx->inner_showing = false;
		pthread_mutex_lock(&ctx->mutex);
		ctx->inner = NULL;
		pthread_mutex_unlock(&ctx->mutex);
		obs_source_release(inner);
	}
	wipe_free(&ctx->applied_url);
	ctx->applied_id[0] = ctx->applied_canvas[0] = '\0';
	ctx->applied_width = ctx->applied_height = 0;
}

static void remember_page(struct overlay_source *ctx, const char *id, const char *canvas, char **url, int width,
			  int height)
{
	snprintf(ctx->applied_id, sizeof(ctx->applied_id), "%s", id);
	snprintf(ctx->applied_canvas, sizeof(ctx->applied_canvas), "%s", canvas);
	wipe_free(&ctx->applied_url);
	ctx->applied_url = *url;
	*url = NULL;
	ctx->applied_width = width;
	ctx->applied_height = height;
}

/* Everything but the address and the size is the browser source's own default, as with the browser sources Relay
 * makes: 30 fps, the default CSS (a transparent page), not shut down when hidden, not refreshed when shown. */
static obs_data_t *page_settings(const char *url, int width, int height)
{
	obs_data_t *settings = obs_data_create();
	obs_data_set_string(settings, "url", url);
	obs_data_set_int(settings, "width", width);
	obs_data_set_int(settings, "height", height);
	return settings;
}

static bool open_page(struct overlay_source *ctx, const char *url, int width, int height)
{
	mask_learn(url); /* before the page can write anything */
	obs_data_t *settings = page_settings(url, width, height);
	obs_data_set_bool(settings, "reroute_audio", true);
	/* the name is what the browser source writes in the log beside a page's errors; private: in no list */
	obs_source_t *inner = obs_source_create_private(BROWSER_KIND, obs_source_get_name(ctx->source), settings);
	obs_data_release(settings);
	if (!inner)
		return false;
	obs_source_add_audio_capture_callback(inner, inner_audio, ctx);
	pthread_mutex_lock(&ctx->mutex);
	ctx->inner = inner;
	pthread_mutex_unlock(&ctx->mutex);
	ctx->inner_showing = ctx->inner_active = false;
	mirror(ctx);
	return true;
}

/* What the list says now, for this source's settings: the decision, with copies of what points into the list. */
struct verdict {
	struct ov_decision decision;
	char *url;
	char name[OV_NAME_MAX + 1];
	char problem[OV_TEXT_MAX + 1];
	bool has_name;
};

static void decide(const char *id, const char *canvas, bool has_browser, const struct ov_applied *applied,
		   struct verdict *out)
{
	memset(out, 0, sizeof(*out));
	pthread_mutex_lock(&registry.mutex);
	ov_decide(registry.link, registry.has_list ? &registry.list : NULL, id, canvas, has_browser, applied,
		  &out->decision);
	if (out->decision.url)
		out->url = bstrdup(out->decision.url);
	if (out->decision.name) {
		snprintf(out->name, sizeof(out->name), "%s", out->decision.name);
		out->has_name = true;
	}
	if (out->decision.problem)
		snprintf(out->problem, sizeof(out->problem), "%s", out->decision.problem);
	pthread_mutex_unlock(&registry.mutex);
	out->decision.url = out->decision.name = out->decision.problem = NULL;
}

/* Graphics thread: the list, the link or the settings changed. */
static void look_again(struct overlay_source *ctx)
{
	char id[OV_ID_MAX + 1], canvas[OV_ID_MAX + 1], saved_name[OV_NAME_MAX + 1];
	pthread_mutex_lock(&ctx->mutex);
	memcpy(id, ctx->overlay_id, sizeof(id));
	memcpy(canvas, ctx->canvas, sizeof(canvas));
	memcpy(saved_name, ctx->saved_name, sizeof(saved_name));
	const bool stale_name = ctx->stale_name;
	ctx->stale_name = false;
	pthread_mutex_unlock(&ctx->mutex);

	bool has_browser = browser_available();
	struct verdict v;
	for (int pass = 0;; pass++) {
		const struct ov_applied applied = {
			.has = ctx->inner != NULL,
			.overlay_id = ctx->applied_id,
			.canvas = ctx->applied_canvas,
			.url = ctx->applied_url,
			.width = ctx->applied_width,
			.height = ctx->applied_height,
		};
		decide(id, canvas, has_browser, &applied, &v);
		const enum ov_action action = pass == 0 ? v.decision.action : OV_ACT_NONE;
		if (action == OV_ACT_RELEASE) {
			close_page(ctx);
		} else if (action == OV_ACT_CREATE && v.url) {
			close_page(ctx);
			if (open_page(ctx, v.url, v.decision.width, v.decision.height))
				remember_page(ctx, id, canvas, &v.url, v.decision.width, v.decision.height);
			else
				has_browser = false; /* said as "can't show web pages" */
		} else if (action == OV_ACT_REPOINT && v.url && ctx->inner) {
			/* the same page object: the browser source opens the new address in place, or only resizes */
			mask_learn(v.url);
			obs_data_t *settings = page_settings(v.url, v.decision.width, v.decision.height);
			obs_source_update(ctx->inner, settings);
			obs_data_release(settings);
			remember_page(ctx, id, canvas, &v.url, v.decision.width, v.decision.height);
		}
		wipe_free(&v.url);
		if (action == OV_ACT_NONE)
			break; /* v says what it is doing now */
	}
	if (ctx->inner && v.decision.same_page) {
		/* the settings may name the open page in another way now (its canvas by name instead of the automatic
		 * one): remembered, so it is still known as theirs when the list can't tell */
		snprintf(ctx->applied_id, sizeof(ctx->applied_id), "%s", id);
		snprintf(ctx->applied_canvas, sizeof(ctx->applied_canvas), "%s", canvas);
	}

	if (v.decision.width > 0 && v.decision.height > 0) {
		os_atomic_set_long(&ctx->width, v.decision.width);
		os_atomic_set_long(&ctx->height, v.decision.height);
	}
	pthread_mutex_lock(&ctx->mutex);
	ctx->state = v.decision.state;
	ctx->why = v.decision.why;
	if (v.has_name)
		snprintf(ctx->name, sizeof(ctx->name), "%s", v.name);
	snprintf(ctx->problem, sizeof(ctx->problem), "%s", v.problem);
	pthread_mutex_unlock(&ctx->mutex);

	if (v.decision.state != ctx->said_state || v.decision.why != ctx->said_why) {
		ctx->said_state = v.decision.state;
		ctx->said_why = v.decision.why;
		blog(LOG_INFO, "[CTD] overlay source '%s': %s (%s)", obs_source_get_name(ctx->source),
		     ov_state_name(v.decision.state), ov_why_text_key(v.decision.why) + strlen("OverlaySource.Why."));
		/* obs-websocket vendor event OverlayStateChanged {sourceName, overlayId, state}: a list of sources shows
		 * a deleted overlay, or one with a problem, without asking over and over */
		obs_data_t *event = obs_data_create();
		obs_data_set_string(event, "sourceName", obs_source_get_name(ctx->source));
		obs_data_set_string(event, "overlayId", id);
		obs_data_set_string(event, "state", ov_state_name(v.decision.state));
		ws_vendor_emit("OverlayStateChanged", event);
		obs_data_release(event);
	}

	/* the label a list of sources shows without asking Relay: kept current, saved with the scene */
	if (v.has_name ? strcmp(v.name, saved_name) != 0 : stale_name) {
		obs_data_t *settings = obs_data_create();
		obs_data_set_string(settings, S_NAME, v.has_name ? v.name : "");
		obs_source_update(ctx->source, settings);
		obs_data_release(settings);
	}
}

static const char *overlay_get_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return obs_module_text("OverlaySource.Name");
}

/* Any thread: a source just made, or pointed at another overlay or canvas, says at once what the list has for it
 * (its state, its name, its size), without waiting for its next frame. A caller that makes a source and asks about it
 * in the same breath (Relay does) is told "loading", not "not-chosen", and fits it to the right size. Nothing is
 * opened here: the next frame does that, and says the rest. */
static void say_at_once(struct overlay_source *ctx, const char *id, const char *canvas)
{
	const struct ov_applied nothing = {0};
	struct verdict v;
	decide(id, canvas, browser_available(), &nothing, &v);
	wipe_free(&v.url);
	if (v.decision.sized) { /* a size Relay didn't give is left to the next frame, which knows what is open */
		os_atomic_set_long(&ctx->width, v.decision.width);
		os_atomic_set_long(&ctx->height, v.decision.height);
	}
	pthread_mutex_lock(&ctx->mutex);
	ctx->state = v.decision.state;
	ctx->why = v.decision.why;
	if (v.has_name)
		snprintf(ctx->name, sizeof(ctx->name), "%s", v.name);
	else
		ctx->name[0] = '\0';
	snprintf(ctx->problem, sizeof(ctx->problem), "%s", v.problem);
	pthread_mutex_unlock(&ctx->mutex);
}

static void overlay_update(void *data, obs_data_t *settings)
{
	struct overlay_source *ctx = data;
	const char *id = obs_data_get_string(settings, S_OVERLAY);
	const char *canvas = obs_data_get_string(settings, S_CANVAS);
	const char *name = obs_data_get_string(settings, S_NAME);
	id = ov_safe_id(id) ? id : "";
	canvas = ov_safe_id(canvas) ? canvas : "";
	pthread_mutex_lock(&ctx->mutex);
	const bool another_overlay = ctx->configured && strcmp(ctx->overlay_id, id) != 0;
	const bool another = !ctx->configured || another_overlay || strcmp(ctx->canvas, canvas) != 0;
	/* another overlay, and the label still the last one's: it is dropped unless the list has a name for the new one */
	if (another_overlay && strcmp(ctx->saved_name, name ? name : "") == 0) {
		ctx->stale_name = true;
		name = "";
	}
	ctx->configured = true;
	snprintf(ctx->overlay_id, sizeof(ctx->overlay_id), "%s", id);
	snprintf(ctx->canvas, sizeof(ctx->canvas), "%s", canvas);
	snprintf(ctx->saved_name, sizeof(ctx->saved_name), "%s", name ? name : "");
	pthread_mutex_unlock(&ctx->mutex);
	if (another)
		say_at_once(ctx, id, canvas);
	os_atomic_set_bool(&ctx->dirty, true); /* after it: the next frame has the last word */
}

static void *overlay_create(obs_data_t *settings, obs_source_t *source)
{
	struct overlay_source *ctx = bzalloc(sizeof(*ctx));
	ctx->source = source;
	pthread_mutex_init(&ctx->mutex, NULL);
	ctx->state = ctx->said_state = OV_STATE_NOT_CHOSEN;
	ctx->why = ctx->said_why = OV_WHY_NOT_CHOSEN;
	ctx->width = OV_DEFAULT_W; /* until the list says: a saved scene holds only the id */
	ctx->height = OV_DEFAULT_H;
	ctx->seen_generation = -1;
	overlay_update(ctx, settings);
	return ctx;
}

static void overlay_destroy(void *data)
{
	struct overlay_source *ctx = data;
	close_page(ctx);
	pthread_mutex_destroy(&ctx->mutex);
	bfree(ctx);
}

static void overlay_defaults(obs_data_t *settings)
{
	obs_data_set_default_string(settings, S_OVERLAY, "");
	obs_data_set_default_string(settings, S_CANVAS, "");
	obs_data_set_default_string(settings, S_NAME, "");
}

static uint32_t overlay_width(void *data)
{
	struct overlay_source *ctx = data;
	return (uint32_t)os_atomic_load_long(&ctx->width);
}

static uint32_t overlay_height(void *data)
{
	struct overlay_source *ctx = data;
	return (uint32_t)os_atomic_load_long(&ctx->height);
}

static void overlay_tick(void *data, float seconds)
{
	UNUSED_PARAMETER(seconds);
	struct overlay_source *ctx = data;
	const long generation = os_atomic_load_long(&registry.generation);
	const bool dirty = os_atomic_set_bool(&ctx->dirty, false);
	if (!dirty && generation == ctx->seen_generation)
		return; /* nothing changed: an open page is never touched */
	ctx->seen_generation = generation;
	look_again(ctx);
}

/* A reference to the page for a caller on any thread, or NULL. */
static obs_source_t *page_ref(struct overlay_source *ctx)
{
	pthread_mutex_lock(&ctx->mutex);
	obs_source_t *inner = ctx->inner ? obs_source_get_ref(ctx->inner) : NULL;
	pthread_mutex_unlock(&ctx->mutex);
	return inner;
}

/* The page draws itself, exactly as a browser source in the scene would (its own effect, alpha and sRGB handling). */
static void overlay_render(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(effect);
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_video_render(inner);
		obs_source_release(inner);
	}
}

static void overlay_show(void *data)
{
	struct overlay_source *ctx = data;
	ctx->showing = true;
	mirror(ctx);
}

static void overlay_hide(void *data)
{
	struct overlay_source *ctx = data;
	ctx->showing = false;
	mirror(ctx);
}

static void overlay_activate(void *data)
{
	struct overlay_source *ctx = data;
	ctx->active = true;
	mirror(ctx);
}

static void overlay_deactivate(void *data)
{
	struct overlay_source *ctx = data;
	ctx->active = false;
	mirror(ctx);
}

static void overlay_mouse_click(void *data, const struct obs_mouse_event *event, int32_t type, bool mouse_up,
				uint32_t click_count)
{
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_send_mouse_click(inner, event, type, mouse_up, click_count);
		obs_source_release(inner);
	}
}

static void overlay_mouse_move(void *data, const struct obs_mouse_event *event, bool mouse_leave)
{
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_send_mouse_move(inner, event, mouse_leave);
		obs_source_release(inner);
	}
}

static void overlay_mouse_wheel(void *data, const struct obs_mouse_event *event, int x_delta, int y_delta)
{
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_send_mouse_wheel(inner, event, x_delta, y_delta);
		obs_source_release(inner);
	}
}

static void overlay_focus(void *data, bool focus)
{
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_send_focus(inner, focus);
		obs_source_release(inner);
	}
}

static void overlay_key_click(void *data, const struct obs_key_event *event, bool key_up)
{
	obs_source_t *inner = page_ref(data);
	if (inner) {
		obs_source_send_key_click(inner, event, key_up);
		obs_source_release(inner);
	}
}

/* ---------------------------------------------------------------- what a source says -- */

struct said {
	enum ov_state state;
	char id[OV_ID_MAX + 1];
	char canvas[OV_ID_MAX + 1];
	char name[OV_NAME_MAX + 1];
	struct dstr text;
};

static void say(struct overlay_source *ctx, struct said *out)
{
	memset(out, 0, sizeof(*out));
	char problem[OV_TEXT_MAX + 1];
	pthread_mutex_lock(&ctx->mutex);
	out->state = ctx->state;
	const enum ov_why why = ctx->why;
	memcpy(out->id, ctx->overlay_id, sizeof(out->id));
	memcpy(out->canvas, ctx->canvas, sizeof(out->canvas));
	snprintf(out->name, sizeof(out->name), "%s", *ctx->name ? ctx->name : ctx->saved_name);
	memcpy(problem, ctx->problem, sizeof(problem));
	pthread_mutex_unlock(&ctx->mutex);
	const char *sentence = obs_module_text(ov_why_text_key(why));
	if (why == OV_WHY_OVERLAY_PROBLEM)
		dstr_printf(&out->text, sentence, problem);
	else
		dstr_copy(&out->text, sentence);
}

/* ---------------------------------------------------------------- Properties -- */

struct choice {
	char id[OV_ID_MAX + 1];
	char name[OV_NAME_MAX + 1];
	char problem[OV_TEXT_MAX + 1];
	int width, height; /* of the canvas a source draws when it names none */
};

/* A copy of the list's rows (bfree it), so nothing of libobs is called with the list locked. */
static struct choice *copy_choices(size_t *count, bool *known)
{
	struct choice *choices = NULL;
	pthread_mutex_lock(&registry.mutex);
	*known = registry.has_list;
	*count = registry.has_list ? registry.list.count : 0;
	if (*count)
		choices = bzalloc(*count * sizeof(*choices));
	for (size_t i = 0; i < *count; i++) {
		const struct ov_overlay *o = &registry.list.items[i];
		const struct ov_canvas *c = ov_pick_canvas(o, "");
		snprintf(choices[i].id, sizeof(choices[i].id), "%s", o->id);
		snprintf(choices[i].name, sizeof(choices[i].name), "%s", o->name);
		snprintf(choices[i].problem, sizeof(choices[i].problem), "%s", o->problem);
		choices[i].width = c ? c->width : OV_DEFAULT_W;
		choices[i].height = c ? c->height : OV_DEFAULT_H;
	}
	pthread_mutex_unlock(&registry.mutex);
	return choices;
}

struct canvas_row {
	char id[OV_ID_MAX + 1];
	int width, height;
};

static size_t copy_canvases(const char *overlay_id, struct canvas_row rows[OV_MAX_CANVASES])
{
	size_t count = 0;
	pthread_mutex_lock(&registry.mutex);
	const struct ov_overlay *o = registry.has_list ? ov_list_find(&registry.list, overlay_id) : NULL;
	for (size_t i = 0; o && i < o->canvas_count && count < OV_MAX_CANVASES; i++) {
		if (!*o->canvases[i].id)
			continue; /* one without an id can't be named in a setting */
		snprintf(rows[count].id, sizeof(rows[count].id), "%s", o->canvases[i].id);
		rows[count].width = o->canvases[i].width;
		rows[count].height = o->canvases[i].height;
		count++;
	}
	pthread_mutex_unlock(&registry.mutex);
	return count;
}

/* The canvas list: only for an overlay with more than one. */
static void fill_canvases(obs_property_t *list, const char *overlay_id)
{
	struct canvas_row rows[OV_MAX_CANVASES];
	const size_t count = ov_safe_id(overlay_id) ? copy_canvases(overlay_id, rows) : 0;
	obs_property_list_clear(list);
	obs_property_list_add_string(list, obs_module_text("OverlaySource.Canvas.Auto"), "");
	for (size_t i = 0; i < count; i++) {
		struct dstr label = {0};
		dstr_printf(&label, obs_module_text("OverlaySource.Canvas.Row"), rows[i].id, rows[i].width,
			    rows[i].height);
		obs_property_list_add_string(list, label.array, rows[i].id);
		dstr_free(&label);
	}
	obs_property_set_visible(list, count > 1);
}

static bool overlay_chosen(void *priv, obs_properties_t *props, obs_property_t *property, obs_data_t *settings)
{
	UNUSED_PARAMETER(priv);
	UNUSED_PARAMETER(property);
	obs_property_t *canvases = obs_properties_get(props, S_CANVAS);
	if (canvases)
		fill_canvases(canvases, obs_data_get_string(settings, S_OVERLAY));
	return true;
}

/* data is NULL when the properties are asked for by kind (GetPropertiesSchema {inputKind}). */
static obs_properties_t *overlay_properties(void *data)
{
	struct overlay_source *ctx = data;
	obs_properties_t *props = obs_properties_create();
	struct said said = {0};
	if (ctx)
		say(ctx, &said);

	obs_property_t *list = obs_properties_add_list(props, S_OVERLAY, obs_module_text("OverlaySource.Overlay"),
						       OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_STRING);
	size_t count = 0;
	bool known = false;
	struct choice *choices = copy_choices(&count, &known);
	bool listed = false;
	if (!*said.id)
		obs_property_list_add_string(list, obs_module_text("OverlaySource.Overlay.Choose"), "");
	for (size_t i = 0; i < count; i++) {
		obs_property_list_add_string(list, choices[i].name, choices[i].id);
		listed = listed || strcmp(choices[i].id, said.id) == 0;
	}
	bfree(choices);
	if (*said.id && !listed) {
		/* the chosen one isn't in the list: it stays chosen, and says why it shows nothing */
		const char *shown = *said.name ? said.name : said.id;
		struct dstr label = {0};
		if (known)
			dstr_printf(&label, obs_module_text("OverlaySource.Overlay.NotFound"), shown);
		else
			dstr_copy(&label, shown); /* the list hasn't arrived yet: nobody knows */
		obs_property_list_add_string(list, label.array, said.id);
		dstr_free(&label);
	}
	obs_property_set_modified_callback2(list, overlay_chosen, NULL);

	obs_property_t *canvases = obs_properties_add_list(props, S_CANVAS, obs_module_text("OverlaySource.Canvas"),
							   OBS_COMBO_TYPE_LIST, OBS_COMBO_FORMAT_STRING);
	fill_canvases(canvases, said.id);

	if (ctx) {
		obs_property_t *status = obs_properties_add_text(props, "status", said.text.array, OBS_TEXT_INFO);
		obs_property_text_set_info_type(status, ov_state_is_warning(said.state) ? OBS_TEXT_INFO_WARNING
											: OBS_TEXT_INFO_NORMAL);
	}
	dstr_free(&said.text);
	return props;
}

static struct obs_source_info overlay_source_info = {
	.id = KIND,
	.type = OBS_SOURCE_TYPE_INPUT,
	/* a browser source's own flags: it draws itself, has sound, takes clicks and keys, and is never duplicated */
	.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_AUDIO | OBS_SOURCE_CUSTOM_DRAW | OBS_SOURCE_INTERACTION |
			OBS_SOURCE_DO_NOT_DUPLICATE | OBS_SOURCE_SRGB,
	.get_name = overlay_get_name,
	.create = overlay_create,
	.destroy = overlay_destroy,
	.update = overlay_update,
	.get_defaults = overlay_defaults,
	.get_properties = overlay_properties,
	.get_width = overlay_width,
	.get_height = overlay_height,
	.video_tick = overlay_tick,
	.video_render = overlay_render,
	.show = overlay_show,
	.hide = overlay_hide,
	.activate = overlay_activate,
	.deactivate = overlay_deactivate,
	.mouse_click = overlay_mouse_click,
	.mouse_move = overlay_mouse_move,
	.mouse_wheel = overlay_mouse_wheel,
	.focus = overlay_focus,
	.key_click = overlay_key_click,
	.icon_type = OBS_ICON_TYPE_BROWSER,
};

/* ---------------------------------------------------------------- obs-websocket -- */

/* GetOverlayChoices {}: the overlays a source can show. Names and sizes only: no address ever leaves the engine. */
static void get_overlay_choices(obs_data_t *request, obs_data_t *response, void *param)
{
	UNUSED_PARAMETER(request);
	UNUSED_PARAMETER(param);
	size_t count = 0;
	bool known = false;
	struct choice *choices = copy_choices(&count, &known);
	obs_data_array_t *overlays = obs_data_array_create();
	for (size_t i = 0; i < count; i++) {
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "id", choices[i].id);
		obs_data_set_string(item, "name", choices[i].name);
		obs_data_set_int(item, "width", choices[i].width);
		obs_data_set_int(item, "height", choices[i].height);
		obs_data_set_string(item, "problem", choices[i].problem); /* "": none (obs-websocket can't send null) */
		obs_data_array_push_back(overlays, item);
		obs_data_release(item);
	}
	bfree(choices);
	obs_data_set_bool(response, "ok", true);
	obs_data_set_bool(response, "known", known); /* false until Relay's list has arrived */
	obs_data_set_array(response, "overlays", overlays);
	obs_data_array_release(overlays);
}

/* GetOverlayState {sourceName}: what an Overlay source is doing, in one word and in a sentence. */
static void get_overlay_state(obs_data_t *request, obs_data_t *response, void *param)
{
	UNUSED_PARAMETER(param);
	obs_source_t *source = obs_get_source_by_name(obs_data_get_string(request, "sourceName"));
	const char *id = source ? obs_source_get_unversioned_id(source) : NULL;
	struct overlay_source *ctx = id && strcmp(id, KIND) == 0 ? obs_obj_get_data(source) : NULL;
	if (!ctx) {
		obs_source_release(source);
		obs_data_set_bool(response, "ok", false);
		obs_data_set_string(response, "error", "no such Overlay source");
		return;
	}
	struct said said;
	say(ctx, &said);
	obs_data_set_bool(response, "ok", true);
	obs_data_set_string(response, "overlayId", said.id);
	obs_data_set_string(response, "name", said.name);
	obs_data_set_string(response, "state", ov_state_name(said.state));
	obs_data_set_string(response, "text", said.text.array ? said.text.array : "");
	dstr_free(&said.text);
	obs_source_release(source);
}

bool overlay_source_ws_register(bool (*reg)(const char *type, ws_relay_request_fn fn))
{
	if (!registry.registered)
		return true; /* not supervised: the kind doesn't exist, and neither do its requests */
	return reg("GetOverlayChoices", get_overlay_choices) && reg("GetOverlayState", get_overlay_state);
}

/* ---------------------------------------------------------------- start and end -- */

void overlay_source_init(void)
{
	pthread_mutex_init(&registry.mutex, NULL);
	pthread_mutex_init(&mask.mutex, NULL);
	registry.ready = true;
}

void overlay_source_register(void)
{
	if (!ms_managed() || !registry.ready)
		return;
	mask_install(); /* before any page exists */
	obs_register_source(&overlay_source_info);
	registry.registered = true;
}

void overlay_source_shutdown(void)
{
	if (!registry.ready)
		return;
	mask_remove();
	pthread_mutex_lock(&registry.mutex);
	struct ov_list old = registry.list;
	memset(&registry.list, 0, sizeof(registry.list));
	registry.has_list = false;
	registry.link = OV_LINK_ASKING;
	pthread_mutex_unlock(&registry.mutex);
	ov_list_free(&old);
	pthread_mutex_lock(&mask.mutex);
	for (size_t i = 0; i < mask.count; i++)
		wipe_free(&mask.keys[i]);
	bfree(mask.keys);
	mask.keys = NULL;
	mask.count = 0;
	pthread_mutex_unlock(&mask.mutex);
	/* the mutexes stay: a source freed after the module's unload still finds them */
}
