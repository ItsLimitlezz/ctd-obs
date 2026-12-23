/*
 * The "Overlay" source's rules. See overlay-source-core.h. No libobs; JSON through src/show/json.c.
 */

#include "overlay-source-core.h"

#include "../show/json.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ----------------------------------------------------- ids and addresses -- */

bool ov_safe_id(const char *id)
{
	if (!id || !*id)
		return false;
	size_t n = 0;
	for (const char *c = id; *c; c++, n++) {
		if (n >= OV_ID_MAX)
			return false;
		if (!isalnum((unsigned char)*c) && *c != '-' && *c != '_')
			return false;
	}
	return true;
}

/* "127.a.b.c", each part a plain decimal number up to 255 (no signs, no hex, no short forms) */
static bool loopback_v4(const char *host, size_t len)
{
	unsigned parts = 0, value = 0, digits = 0;
	unsigned first = 0;
	for (size_t i = 0; i <= len; i++) {
		const char c = i < len ? host[i] : '.';
		if (c >= '0' && c <= '9') {
			value = value * 10 + (unsigned)(c - '0');
			if (++digits > 3 || value > 255)
				return false;
		} else if (c == '.') {
			if (!digits)
				return false;
			if (parts == 0)
				first = value;
			parts++;
			value = digits = 0;
		} else {
			return false;
		}
	}
	return parts == 4 && first == 127;
}

static bool loopback_host(const char *host, size_t len)
{
	if (len == 9 && strncmp(host, "localhost", 9) == 0)
		return true;
	if (len == 5 && strncmp(host, "[::1]", 5) == 0)
		return true;
	return loopback_v4(host, len);
}

/* one path segment is "." or ".." once %2e is read as a dot: a browser would walk out of /o/ with it */
static bool dot_segment(const char *seg, size_t len)
{
	unsigned dots = 0;
	for (size_t i = 0; i < len;) {
		if (seg[i] == '.') {
			i++;
		} else if (i + 2 < len && seg[i] == '%' && seg[i + 1] == '2' &&
			   (seg[i + 2] == 'e' || seg[i + 2] == 'E')) {
			i += 3;
		} else {
			return false;
		}
		dots++;
	}
	return dots == 1 || dots == 2;
}

bool ov_url_ok(const char *url)
{
	if (!url)
		return false;
	const size_t len = strlen(url);
	if (len < 12 || len >= OV_URL_MAX)
		return false;
	for (size_t i = 0; i < len; i++) {
		const unsigned char c = (unsigned char)url[i];
		if (c <= 0x20 || c == 0x7f || c == '\\')
			return false;
	}
	if (strncmp(url, "http://", 7) != 0)
		return false;
	const char *authority = url + 7;
	const size_t authority_len = strcspn(authority, "/?#");
	if (!authority_len || authority[authority_len] != '/')
		return false; /* no host, or no path */
	if (memchr(authority, '@', authority_len))
		return false; /* user info */

	/* host[:port] */
	size_t host_len = authority_len;
	if (authority[0] == '[') {
		const char *close = memchr(authority, ']', authority_len);
		if (!close)
			return false;
		host_len = (size_t)(close - authority) + 1;
	} else {
		const char *colon = memchr(authority, ':', authority_len);
		if (colon)
			host_len = (size_t)(colon - authority);
	}
	if (host_len < authority_len) {
		if (authority[host_len] != ':')
			return false;
		const char *port = authority + host_len + 1;
		const size_t port_len = authority_len - host_len - 1;
		if (!port_len || port_len > 5)
			return false;
		unsigned value = 0;
		for (size_t i = 0; i < port_len; i++) {
			if (port[i] < '0' || port[i] > '9')
				return false;
			value = value * 10 + (unsigned)(port[i] - '0');
		}
		if (value < 1 || value > 65535)
			return false;
	}
	if (!loopback_host(authority, host_len))
		return false;

	/* the path: under /o/, with something there, and no way out of it */
	const char *path = authority + authority_len;
	const size_t path_len = strcspn(path, "?#");
	if (path_len < 4 || strncmp(path, "/o/", 3) != 0 || path[3] == '/')
		return false;
	for (size_t at = 1; at <= path_len;) {
		const char *slash = memchr(path + at, '/', path_len - at);
		const size_t seg_len = slash ? (size_t)(slash - (path + at)) : path_len - at;
		if (dot_segment(path + at, seg_len))
			return false;
		at += seg_len + 1;
	}
	return true;
}

/* ------------------------------------------------------------- the list -- */

static size_t utf8_len(const unsigned char *s, size_t left)
{
	size_t need;
	if (s[0] < 0x80)
		return 1;
	if (s[0] >= 0xc2 && s[0] <= 0xdf)
		need = 2;
	else if (s[0] >= 0xe0 && s[0] <= 0xef)
		need = 3;
	else if (s[0] >= 0xf0 && s[0] <= 0xf4)
		need = 4;
	else
		return 0;
	if (need > left)
		return 0;
	for (size_t i = 1; i < need; i++) {
		if ((s[i] & 0xc0) != 0x80)
			return 0;
	}
	return need;
}

/* Text from Relay for a label: control characters become spaces, bytes that aren't UTF-8 become '?', the ends are
 * trimmed, and it is cut at a character boundary. */
static void clean_text(const char *in, char *out, size_t size)
{
	size_t n = 0;
	const unsigned char *s = (const unsigned char *)(in ? in : "");
	size_t left = strlen((const char *)s);
	while (left && (*s <= 0x20 || *s == 0x7f)) {
		s++;
		left--;
	}
	while (left) {
		size_t step = utf8_len(s, left);
		if (*s < 0x20 || *s == 0x7f) {
			if (n + 1 >= size)
				break;
			out[n++] = ' ';
			step = 1;
		} else if (!step) {
			if (n + 1 >= size)
				break;
			out[n++] = '?';
			step = 1;
		} else {
			if (n + step >= size)
				break;
			memcpy(out + n, s, step);
			n += step;
		}
		s += step;
		left -= step;
	}
	while (n && out[n - 1] == ' ')
		n--;
	out[n] = '\0';
}

static int canvas_side(const cj *v)
{
	const int64_t n = cj_int(v, 0);
	return n >= 1 && n <= OV_SIZE_MAX ? (int)n : 0;
}

static char *copy_string(const char *s)
{
	const size_t n = strlen(s) + 1;
	char *out = malloc(n);
	if (out)
		memcpy(out, s, n);
	return out;
}

static void read_canvas(const cj *in, struct ov_canvas *out)
{
	memset(out, 0, sizeof(*out));
	const char *id = cj_get_str(in, "id");
	if (id && strlen(id) <= OV_ID_MAX)
		clean_text(id, out->id, sizeof(out->id));
	const int width = canvas_side(cj_get(in, "width"));
	const int height = canvas_side(cj_get(in, "height"));
	/* a size is both or neither: a template that names none fills the picture */
	out->sized = width && height;
	out->width = out->sized ? width : OV_DEFAULT_W;
	out->height = out->sized ? height : OV_DEFAULT_H;
	const char *url = cj_get_str(in, "url");
	if (url && *url) {
		if (ov_url_ok(url))
			out->url = copy_string(url);
		out->refused = !out->url;
	}
}

static void free_overlay(struct ov_overlay *o)
{
	for (size_t i = 0; i < o->canvas_count; i++) {
		if (o->canvases[i].url) {
			memset(o->canvases[i].url, 0, strlen(o->canvases[i].url)); /* it holds the key */
			free(o->canvases[i].url);
		}
	}
	free(o->canvases);
	memset(o, 0, sizeof(*o));
}

void ov_list_free(struct ov_list *list)
{
	if (!list)
		return;
	for (size_t i = 0; i < list->count; i++)
		free_overlay(&list->items[i]);
	free(list->items);
	list->items = NULL;
	list->count = 0;
}

const struct ov_overlay *ov_list_find(const struct ov_list *list, const char *id)
{
	if (!list || !id || !*id)
		return NULL;
	for (size_t i = 0; i < list->count; i++) {
		if (strcmp(list->items[i].id, id) == 0)
			return &list->items[i];
	}
	return NULL;
}

bool ov_list_parse(const char *json, size_t len, struct ov_list *out)
{
	out->count = 0;
	out->items = NULL;
	out->full = false;
	cj *root = json ? cj_parse(json, len, NULL, 0) : NULL;
	const cj *overlays = root ? cj_get(root, "overlays") : NULL;
	if (!cj_is_object(root) || !cj_is_array(overlays)) {
		cj_free(root);
		return false;
	}
	size_t count = cj_size(overlays);
	const bool full = count >= OV_MAX_OVERLAYS;
	if (count > OV_MAX_OVERLAYS)
		count = OV_MAX_OVERLAYS;
	out->items = count ? calloc(count, sizeof(*out->items)) : NULL;
	if (count && !out->items) {
		cj_free(root);
		return false;
	}
	for (size_t i = 0; i < count; i++) {
		const cj *in = cj_at(overlays, i);
		const char *id = cj_is_object(in) ? cj_get_str(in, "id") : NULL;
		if (!ov_safe_id(id) || ov_list_find(out, id))
			continue;
		struct ov_overlay *o = &out->items[out->count];
		memcpy(o->id, id, strlen(id) + 1);
		clean_text(cj_get_str(in, "name"), o->name, sizeof(o->name));
		if (!*o->name)
			memcpy(o->name, o->id, strlen(o->id) + 1);
		clean_text(cj_get_str(in, "problem"), o->problem, sizeof(o->problem));
		const cj *canvases = cj_get(in, "canvases");
		size_t canvas_count = cj_is_array(canvases) ? cj_size(canvases) : 0;
		if (canvas_count > OV_MAX_CANVASES)
			canvas_count = OV_MAX_CANVASES;
		o->canvases = canvas_count ? calloc(canvas_count, sizeof(*o->canvases)) : NULL;
		for (size_t c = 0; o->canvases && c < canvas_count; c++) {
			const cj *canvas = cj_at(canvases, c);
			if (cj_is_object(canvas))
				read_canvas(canvas, &o->canvases[o->canvas_count++]);
		}
		out->count++;
	}
	out->full = full;
	cj_free(root); /* cj wipes nothing: the caller wipes the text it was parsed from */
	return true;
}

static bool same_text(const char *a, const char *b)
{
	return strcmp(a ? a : "", b ? b : "") == 0;
}

bool ov_list_equal(const struct ov_list *a, const struct ov_list *b)
{
	const size_t count_a = a ? a->count : 0, count_b = b ? b->count : 0;
	if (count_a != count_b || (a && a->full) != (b && b->full))
		return false;
	for (size_t i = 0; i < count_a; i++) {
		const struct ov_overlay *x = &a->items[i], *y = &b->items[i];
		if (strcmp(x->id, y->id) != 0 || strcmp(x->name, y->name) != 0 || strcmp(x->problem, y->problem) != 0 ||
		    x->canvas_count != y->canvas_count)
			return false;
		for (size_t c = 0; c < x->canvas_count; c++) {
			const struct ov_canvas *p = &x->canvases[c], *q = &y->canvases[c];
			if (strcmp(p->id, q->id) != 0 || p->width != q->width || p->height != q->height ||
			    p->sized != q->sized || p->refused != q->refused || !same_text(p->url, q->url))
				return false;
		}
	}
	return true;
}

const struct ov_canvas *ov_pick_canvas(const struct ov_overlay *overlay, const char *wanted)
{
	if (!overlay || !overlay->canvas_count)
		return NULL;
	if (wanted && *wanted) {
		for (size_t i = 0; i < overlay->canvas_count; i++) {
			if (strcmp(overlay->canvases[i].id, wanted) == 0)
				return &overlay->canvases[i];
		}
	}
	for (size_t i = 0; i < overlay->canvas_count; i++) {
		if (overlay->canvases[i].sized && overlay->canvases[i].width >= overlay->canvases[i].height)
			return &overlay->canvases[i];
	}
	return &overlay->canvases[0];
}

/* ---------------------------------------------------------- asking Relay -- */

enum ov_answer ov_classify(long http_code, bool is_list)
{
	if (http_code >= 200 && http_code < 300)
		return is_list ? OV_ANSWER_LIST : OV_ANSWER_UNAVAILABLE;
	if (http_code == 401)
		return OV_ANSWER_REFUSED;
	if (http_code == 403)
		return OV_ANSWER_FORBIDDEN;
	if (http_code == 404)
		return OV_ANSWER_UNSUPPORTED;
	return OV_ANSWER_UNAVAILABLE;
}

bool ov_event_rereads(const char *type)
{
	return type && (strcmp(type, "video.overlays.changed") == 0 || strcmp(type, "system.reset") == 0);
}

void ov_poll_reset(struct ov_poll *poll, uint64_t now_ms)
{
	poll->next_ms = now_ms;
	poll->failures = 0;
}

void ov_poll_event(struct ov_poll *poll, uint64_t now_ms)
{
	uint64_t at = now_ms;
	if (poll->asked && poll->last_ms + OV_POLL_GAP_MS > at)
		at = poll->last_ms + OV_POLL_GAP_MS;
	if (at < poll->next_ms)
		poll->next_ms = at;
}

bool ov_poll_due(const struct ov_poll *poll, uint64_t now_ms)
{
	return now_ms >= poll->next_ms;
}

static uint64_t backoff_ms(unsigned failures)
{
	static const unsigned steps_s[] = {1, 2, 4, 8, 15, 30};
	const size_t count = sizeof(steps_s) / sizeof(steps_s[0]);
	const size_t at = failures ? failures - 1 : 0;
	return (uint64_t)steps_s[at < count ? at : count - 1] * 1000;
}

enum ov_link ov_poll_answer(struct ov_poll *poll, enum ov_answer answer, uint64_t now_ms)
{
	poll->asked = true;
	poll->last_ms = now_ms;
	if (answer == OV_ANSWER_LIST) {
		poll->failures = 0;
		poll->next_ms = now_ms + OV_POLL_EVERY_MS;
		return OV_LINK_OK;
	}
	if (poll->failures < 1000)
		poll->failures++;
	switch (answer) {
	case OV_ANSWER_UNSUPPORTED:
		poll->next_ms = now_ms + OV_POLL_EVERY_MS; /* only a newer Relay changes it */
		return OV_LINK_UNSUPPORTED;
	case OV_ANSWER_FORBIDDEN:
		poll->next_ms = now_ms + OV_POLL_EVERY_MS; /* only a new token changes it */
		return OV_LINK_FORBIDDEN;
	case OV_ANSWER_REFUSED:
		poll->next_ms = now_ms + backoff_ms(poll->failures);
		return OV_LINK_NOT_CONNECTED;
	default:
		poll->next_ms = now_ms + backoff_ms(poll->failures);
		return OV_LINK_UNAVAILABLE;
	}
}

/* ------------------------------------------------------ what a source does -- */

void ov_decide(enum ov_link link, const struct ov_list *list, const char *overlay_id, const char *canvas,
	       bool has_browser, const struct ov_applied *applied, struct ov_decision *out)
{
	memset(out, 0, sizeof(*out));
	out->action = OV_ACT_NONE;
	const bool has = applied && applied->has;

	if (!ov_safe_id(overlay_id)) {
		out->state = OV_STATE_NOT_CHOSEN;
		out->why = OV_WHY_NOT_CHOSEN;
		out->action = has ? OV_ACT_RELEASE : OV_ACT_NONE;
		return;
	}
	/* what the last list said about it: its name and size are worth keeping while Relay can't be asked */
	const struct ov_overlay *overlay = ov_list_find(list, overlay_id);
	const struct ov_canvas *pick = ov_pick_canvas(overlay, canvas);
	if (overlay) {
		out->name = overlay->name;
		out->canvases = overlay->canvas_count;
	}
	/* is the open page the one the settings name? By its address too: a canvas chosen by name that was drawn already
	 * as the automatic one is the same page */
	const bool same_page = has &&
			       ((same_text(applied->overlay_id, overlay_id) && same_text(applied->canvas, canvas)) ||
				(pick && pick->url && same_text(applied->url, pick->url)));
	out->same_page = same_page;
	/* a canvas without a size: an open page of this overlay and canvas stays as large as it is */
	const bool keep_size = pick && !pick->sized && same_page && applied->width > 0 && applied->height > 0;
	const int width = keep_size ? applied->width : pick ? pick->width : 0;
	const int height = keep_size ? applied->height : pick ? pick->height : 0;
	if (pick) {
		out->width = width;
		out->height = height;
		out->sized = pick->sized;
	}
	if (!has_browser) {
		out->state = OV_STATE_PROBLEM;
		out->why = OV_WHY_NO_BROWSER;
		out->action = has ? OV_ACT_RELEASE : OV_ACT_NONE;
		return;
	}

	if (link != OV_LINK_OK) {
		/* the page was opened for another overlay or canvas than the settings now name: not that one's picture */
		const bool kept = same_page;
		if (has && !same_page)
			out->action = OV_ACT_RELEASE;
		switch (link) {
		case OV_LINK_UNSUPPORTED:
			out->state = OV_STATE_PROBLEM;
			out->why = OV_WHY_UNSUPPORTED;
			break;
		case OV_LINK_FORBIDDEN:
			out->state = OV_STATE_PROBLEM;
			out->why = OV_WHY_FORBIDDEN;
			break;
		case OV_LINK_NOT_CONNECTED:
			out->state = OV_STATE_WAITING;
			out->why = OV_WHY_NOT_CONNECTED;
			break;
		case OV_LINK_UNAVAILABLE:
			out->state = OV_STATE_WAITING;
			out->why = kept ? OV_WHY_RESTARTING_KEPT : OV_WHY_RESTARTING;
			break;
		default:
			out->state = OV_STATE_LOADING;
			out->why = OV_WHY_ASKING;
			break;
		}
		return;
	}

	if (!overlay && list && list->full) {
		/* past the end of the list, or deleted: nobody knows, so what is on screen stays */
		out->state = same_page ? OV_STATE_DRAWING : OV_STATE_PROBLEM;
		out->why = same_page ? OV_WHY_DRAWING : OV_WHY_NOT_LISTED;
		out->action = has && !same_page ? OV_ACT_RELEASE : OV_ACT_NONE;
		return;
	}
	if (!overlay) {
		out->state = OV_STATE_REMOVED;
		out->why = OV_WHY_REMOVED;
		out->action = has ? OV_ACT_RELEASE : OV_ACT_NONE;
		return;
	}
	if (!pick || !pick->url) {
		out->state = OV_STATE_PROBLEM;
		out->why = *overlay->problem       ? OV_WHY_OVERLAY_PROBLEM
			   : pick && pick->refused ? OV_WHY_ADDRESS_REFUSED
						   : OV_WHY_NO_PAGE;
		out->problem = *overlay->problem ? overlay->problem : NULL;
		/* Relay says what is wrong with it and gives no page: the one that is running stays on screen */
		const bool kept = same_page && *overlay->problem && !(pick && pick->refused);
		out->action = has && !kept ? OV_ACT_RELEASE : OV_ACT_NONE;
		return;
	}

	out->url = pick->url;
	if (!has)
		out->action = OV_ACT_CREATE;
	else if (!same_text(applied->url, pick->url) || applied->width != width || applied->height != height)
		out->action = OV_ACT_REPOINT;
	if (*overlay->problem) {
		out->state = OV_STATE_PROBLEM;
		out->why = OV_WHY_OVERLAY_PROBLEM;
		out->problem = overlay->problem;
	} else if (out->action == OV_ACT_NONE) {
		out->state = OV_STATE_DRAWING;
		out->why = OV_WHY_DRAWING;
	} else {
		out->state = OV_STATE_LOADING;
		out->why = OV_WHY_OPENING;
	}
}

const char *ov_state_name(enum ov_state state)
{
	switch (state) {
	case OV_STATE_NOT_CHOSEN:
		return "not-chosen";
	case OV_STATE_LOADING:
		return "loading";
	case OV_STATE_WAITING:
		return "waiting";
	case OV_STATE_DRAWING:
		return "drawing";
	case OV_STATE_REMOVED:
		return "removed";
	case OV_STATE_PROBLEM:
	default:
		return "problem";
	}
}

const char *ov_why_text_key(enum ov_why why)
{
	switch (why) {
	case OV_WHY_NOT_CHOSEN:
		return "OverlaySource.Why.NotChosen";
	case OV_WHY_ASKING:
		return "OverlaySource.Why.Asking";
	case OV_WHY_OPENING:
		return "OverlaySource.Why.Opening";
	case OV_WHY_DRAWING:
		return "OverlaySource.Why.Drawing";
	case OV_WHY_NOT_CONNECTED:
		return "OverlaySource.Why.NotConnected";
	case OV_WHY_RESTARTING:
		return "OverlaySource.Why.Restarting";
	case OV_WHY_RESTARTING_KEPT:
		return "OverlaySource.Why.RestartingKept";
	case OV_WHY_REMOVED:
		return "OverlaySource.Why.Removed";
	case OV_WHY_NOT_LISTED:
		return "OverlaySource.Why.NotListed";
	case OV_WHY_OVERLAY_PROBLEM:
		return "OverlaySource.Why.OverlayProblem";
	case OV_WHY_NO_PAGE:
		return "OverlaySource.Why.NoPage";
	case OV_WHY_ADDRESS_REFUSED:
		return "OverlaySource.Why.AddressRefused";
	case OV_WHY_UNSUPPORTED:
		return "OverlaySource.Why.Unsupported";
	case OV_WHY_FORBIDDEN:
		return "OverlaySource.Why.Forbidden";
	case OV_WHY_NO_BROWSER:
	default:
		return "OverlaySource.Why.NoBrowser";
	}
}

bool ov_state_is_warning(enum ov_state state)
{
	return state == OV_STATE_REMOVED || state == OV_STATE_PROBLEM || state == OV_STATE_WAITING;
}

/* ---------------------------------------------------------------- the log -- */

bool ov_url_key(const char *url, char *out, size_t size)
{
	if (size)
		out[0] = '\0';
	const char *query = url ? strchr(url, '?') : NULL;
	while (query) {
		const char *param = query + 1;
		const size_t len = strcspn(param, "&#");
		if (len >= 4 && strncmp(param, "key=", 4) == 0) {
			const size_t value_len = len - 4;
			if (!value_len || value_len >= size)
				return false;
			memcpy(out, param + 4, value_len);
			out[value_len] = '\0';
			return true;
		}
		query = param[len] == '&' ? param + len : NULL;
	}
	return false;
}

/* where a key's value ends in a log line: the next parameter, the end of the address, or what stands around one */
static size_t key_value_len(const char *value)
{
	return strcspn(value, "&#\"'<>()[]{},;`\\ \t\r\n");
}

bool ov_mask_line(const char *line, const char *const *keys, size_t key_count, char *out, size_t size)
{
	if (!size)
		return false;
	const size_t mask_len = sizeof(OV_MASK) - 1;
	size_t n = 0;
	bool masked = false;
	const char *s = line ? line : "";
	while (*s && n + 1 < size) {
		size_t skip = 0; /* bytes of the line the mask stands for */
		size_t keep = 0; /* bytes copied as they are before the mask ("?key=") */
		if ((*s == '?' || *s == '&') && strncmp(s + 1, "key=", 4) == 0) {
			/* a value masked before starts with '[', which ends a value: it is left as it is */
			const size_t value_len = key_value_len(s + 5);
			if (value_len) {
				keep = 5;
				skip = 5 + value_len;
			}
		}
		for (size_t k = 0; !skip && k < key_count; k++) {
			const size_t len = keys[k] ? strlen(keys[k]) : 0;
			if (len >= 8 && strncmp(s, keys[k], len) == 0)
				skip = len;
		}
		if (!skip) {
			out[n++] = *s++;
			continue;
		}
		for (size_t i = 0; i < keep && n + 1 < size; i++)
			out[n++] = s[i];
		for (size_t i = 0; i < mask_len && n + 1 < size; i++)
			out[n++] = OV_MASK[i];
		s += skip;
		masked = true;
	}
	out[n] = '\0';
	return masked;
}
