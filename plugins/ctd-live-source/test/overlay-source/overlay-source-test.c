/*
 * Tests for the Overlay source's rules (src/obs/overlay-source-core.c). C only: see CMakeLists.txt.
 *
 * Every address and key here is made up for the test.
 */

#include "overlay-source-core.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;

#define CHECK(cond)                                                                        \
	do {                                                                               \
		if (!(cond)) {                                                             \
			fprintf(stderr, "%s:%d: FAILED: %s\n", __FILE__, __LINE__, #cond); \
			failures++;                                                        \
		}                                                                          \
	} while (0)

#define KEY_A "k3yAAAAtestONLY0001"
#define KEY_B "k3yBBBBtestONLY0002"
#define URL_A "http://127.0.0.1:41001/o/scoreboard?key=" KEY_A
#define URL_A2 "http://127.0.0.1:41001/o/scoreboard?key=" KEY_B   /* a new key */
#define URL_A3 "http://127.0.0.1:41777/o/scoreboard?key=" KEY_A   /* a new port */
#define URL_V "http://127.0.0.1:41001/o/scoreboard?canvas=vertical&key=" KEY_A

static void test_ids(void)
{
	CHECK(ov_safe_id("ovl_01HZX3-abc"));
	CHECK(ov_safe_id("a"));
	CHECK(ov_safe_id("0123456789012345678901234567890123456789012345678901234567890123"));   /* 64 */
	CHECK(!ov_safe_id("01234567890123456789012345678901234567890123456789012345678901234")); /* 65 */
	CHECK(!ov_safe_id(""));
	CHECK(!ov_safe_id(NULL));
	CHECK(!ov_safe_id("a/b"));
	CHECK(!ov_safe_id("a b"));
	CHECK(!ov_safe_id("../x"));
	CHECK(!ov_safe_id("a?key=1"));
	CHECK(!ov_safe_id("caf\xc3\xa9"));
}

static void test_urls(void)
{
	CHECK(ov_url_ok(URL_A));
	CHECK(ov_url_ok("http://127.0.0.1/o/x"));
	CHECK(ov_url_ok("http://127.8.9.10:8080/o/a/b?scene=1&key=abc#frag"));
	CHECK(ov_url_ok("http://localhost:3000/o/x?key=1"));
	CHECK(ov_url_ok("http://[::1]:3000/o/x?key=1"));
	CHECK(ov_url_ok("http://[::1]/o/x"));
	/* anything but http */
	CHECK(!ov_url_ok("https://127.0.0.1:41001/o/x?key=1"));
	CHECK(!ov_url_ok("HTTP://127.0.0.1:41001/o/x?key=1"));
	CHECK(!ov_url_ok("file:///o/x"));
	CHECK(!ov_url_ok("javascript:alert(1)//127.0.0.1/o/x"));
	CHECK(!ov_url_ok("//127.0.0.1/o/x"));
	/* anything but a loopback host */
	CHECK(!ov_url_ok("http://192.0.2.7:41001/o/x?key=1"));
	CHECK(!ov_url_ok("http://example.com/o/x?key=1"));
	CHECK(!ov_url_ok("http://127.0.0.1.example.com/o/x"));
	CHECK(!ov_url_ok("http://localhost.example.com/o/x"));
	CHECK(!ov_url_ok("http://128.0.0.1/o/x"));
	CHECK(!ov_url_ok("http://127.1/o/x")); /* short forms: a browser reads them its own way */
	CHECK(!ov_url_ok("http://0x7f.0.0.1/o/x"));
	CHECK(!ov_url_ok("http://2130706433/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.256/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1.:80/o/x"));
	CHECK(!ov_url_ok("http://[::2]/o/x"));
	CHECK(!ov_url_ok("http://[::1/o/x"));
	CHECK(!ov_url_ok("http:///o/x"));
	/* user info */
	CHECK(!ov_url_ok("http://user@127.0.0.1/o/x"));
	CHECK(!ov_url_ok("http://user:pass@127.0.0.1:41001/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1@example.com/o/x"));
	CHECK(ov_url_ok("http://127.0.0.1/o/x?to=a@b")); /* an @ after the path is no user info */
	/* the port */
	CHECK(!ov_url_ok("http://127.0.0.1:/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:0/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:65536/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:80a/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:123456/o/x"));
	/* a path under /o/, and no way out of it */
	CHECK(!ov_url_ok("http://127.0.0.1:41001"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/?key=1"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o//x"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/admin?key=1"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/api/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/O/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/../admin"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/x/../../admin"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/%2e%2e/admin"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/.%2E/admin"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/./x"));
	CHECK(ov_url_ok("http://127.0.0.1:41001/o/a..b/x.y"));
	CHECK(ov_url_ok("http://127.0.0.1:41001/o/x?next=../y")); /* the query is the page's own */
	CHECK(!ov_url_ok("http://127.0.0.1:41001?x=/o/y"));
	/* nothing a log or a browser could read differently */
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/x y"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o/x\n"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001\\@example.com/o/x"));
	CHECK(!ov_url_ok("http://127.0.0.1:41001/o\\x"));
	CHECK(!ov_url_ok(""));
	CHECK(!ov_url_ok(NULL));
	char *long_url = malloc(OV_URL_MAX + 64);
	if (long_url) {
		memset(long_url, 'a', OV_URL_MAX + 63);
		memcpy(long_url, "http://127.0.0.1/o/", 19);
		long_url[OV_URL_MAX + 63] = '\0';
		CHECK(!ov_url_ok(long_url));
		long_url[OV_URL_MAX - 1] = '\0';
		CHECK(ov_url_ok(long_url));
		free(long_url);
	}
}

static bool parse(const char *json, struct ov_list *list)
{
	return ov_list_parse(json, strlen(json), list);
}

static const char LIST[] =
	"{\"overlays\":["
	"{\"id\":\"scoreboard\",\"name\":\"Scoreboard\",\"problem\":null,\"canvases\":["
	"{\"id\":\"vertical\",\"width\":1080,\"height\":1920,\"url\":\"" URL_V "\"},"
	"{\"id\":\"landscape\",\"width\":1920,\"height\":1080,\"url\":\"" URL_A "\"}]},"
	"{\"id\":\"lower-3rd\",\"name\":\"  Lower\\tthird\\u0007 bar \",\"problem\":\"Its template is missing.\","
	"\"canvases\":[{\"id\":\"main\",\"width\":null,\"height\":null,\"url\":\"http://127.0.0.1:41001/o/l3?key=" KEY_B
	"\"}]},"
	"{\"id\":\"empty\",\"name\":\"\",\"problem\":null,\"canvases\":[]},"
	"{\"id\":\"bad address\",\"name\":\"skipped\",\"canvases\":[]},"
	"{\"id\":\"scoreboard\",\"name\":\"a second one with the same id\",\"canvases\":[]},"
	"{\"id\":\"elsewhere\",\"name\":\"Elsewhere\",\"problem\":null,\"canvases\":["
	"{\"id\":\"c1\",\"width\":1280,\"height\":720,\"url\":\"http://192.0.2.7/o/x?key=" KEY_A "\"}]},"
	"7, null, \"text\","
	"{\"id\":\"square\",\"name\":\"Square\",\"canvases\":["
	"{\"id\":\"tall\",\"width\":500,\"height\":900,\"url\":\"http://127.0.0.1:41001/o/sq?c=tall&key=" KEY_A "\"},"
	"{\"id\":\"sq\",\"width\":800,\"height\":800,\"url\":\"http://127.0.0.1:41001/o/sq?c=sq&key=" KEY_A "\"},"
	"{\"width\":0,\"height\":99999},"
	"\"not a canvas\"]}"
	"]}";

static void test_parse(void)
{
	struct ov_list list;
	CHECK(parse(LIST, &list));
	CHECK(list.count == 5);

	const struct ov_overlay *o = ov_list_find(&list, "scoreboard");
	CHECK(o && strcmp(o->name, "Scoreboard") == 0 && !*o->problem && o->canvas_count == 2);
	if (o && o->canvas_count == 2) {
		CHECK(strcmp(o->canvases[0].id, "vertical") == 0 && o->canvases[0].width == 1080 &&
		      o->canvases[0].height == 1920);
		CHECK(o->canvases[1].url && strcmp(o->canvases[1].url, URL_A) == 0 && !o->canvases[1].refused);
	}

	/* a name loses its control characters and the space around it; null sizes are 1920x1080 */
	o = ov_list_find(&list, "lower-3rd");
	CHECK(o && strcmp(o->name, "Lower third  bar") == 0);
	CHECK(o && strcmp(o->problem, "Its template is missing.") == 0);
	CHECK(o && o->canvas_count == 1 && o->canvases[0].width == OV_DEFAULT_W &&
	      o->canvases[0].height == OV_DEFAULT_H);

	/* no name: the id stands in */
	o = ov_list_find(&list, "empty");
	CHECK(o && strcmp(o->name, "empty") == 0 && o->canvas_count == 0);

	/* an address off this machine is dropped; the canvas says so */
	o = ov_list_find(&list, "elsewhere");
	CHECK(o && o->canvas_count == 1 && !o->canvases[0].url && o->canvases[0].refused);

	/* an entry that isn't a canvas is left out; a size out of range is 1920x1080; no address is not a refusal */
	o = ov_list_find(&list, "square");
	CHECK(o && o->canvas_count == 3);
	if (o && o->canvas_count == 3)
		CHECK(!*o->canvases[2].id && o->canvases[2].width == OV_DEFAULT_W && !o->canvases[2].url &&
		      !o->canvases[2].refused);

	CHECK(!ov_list_find(&list, "bad address"));
	CHECK(!ov_list_find(&list, ""));
	CHECK(!ov_list_find(&list, NULL));
	CHECK(!ov_list_find(NULL, "scoreboard"));
	ov_list_free(&list);
	CHECK(list.count == 0 && !list.items);

	/* not the list */
	CHECK(!parse("", &list));
	CHECK(!parse("null", &list));
	CHECK(!parse("[]", &list));
	CHECK(!parse("{}", &list));
	CHECK(!parse("{\"overlays\":{}}", &list));
	CHECK(!parse("{\"overlays\":[", &list));
	CHECK(!parse("<html>Bad gateway</html>", &list));
	CHECK(!ov_list_parse(NULL, 0, &list));
	CHECK(list.count == 0 && !list.items);
	/* an empty list is a list: every overlay was deleted */
	CHECK(parse("{\"overlays\":[]}", &list) && list.count == 0);
	ov_list_free(&list);
}

/* never more than 500 overlays or 16 canvases, whatever Relay sends */
static void test_parse_limits(void)
{
	const size_t n = OV_MAX_OVERLAYS + 20;
	char *json = malloc(n * 96 + 4096);
	if (!json)
		return;
	size_t at = (size_t)sprintf(json, "{\"overlays\":[");
	for (size_t i = 0; i < n; i++)
		at += (size_t)sprintf(json + at, "%s{\"id\":\"o%zu\",\"name\":\"Overlay %zu\",\"canvases\":[]}",
				      i ? "," : "", i, i);
	at += (size_t)sprintf(json + at, ",{\"id\":\"many\",\"name\":\"Many\",\"canvases\":[");
	for (int i = 0; i < OV_MAX_CANVASES + 5; i++)
		at += (size_t)sprintf(json + at, "%s{\"id\":\"c%d\"}", i ? "," : "", i);
	sprintf(json + at, "]}]}");
	struct ov_list list;
	CHECK(parse(json, &list));
	CHECK(list.count == OV_MAX_OVERLAYS);
	CHECK(ov_list_find(&list, "o499") && !ov_list_find(&list, "o500") && !ov_list_find(&list, "many"));
	ov_list_free(&list);

	sprintf(json, "{\"overlays\":[{\"id\":\"many\",\"canvases\":[");
	at = strlen(json);
	for (int i = 0; i < OV_MAX_CANVASES + 5; i++)
		at += (size_t)sprintf(json + at, "%s{\"id\":\"c%d\"}", i ? "," : "", i);
	sprintf(json + at, "]}]}");
	CHECK(parse(json, &list) && list.count == 1 && list.items[0].canvas_count == OV_MAX_CANVASES);
	ov_list_free(&list);

	/* a long name is cut at a character boundary (é is two bytes) */
	at = (size_t)sprintf(json, "{\"overlays\":[{\"id\":\"long\",\"name\":\"");
	for (int i = 0; i < 100; i++)
		at += (size_t)sprintf(json + at, "\xc3\xa9");
	sprintf(json + at, "\",\"canvases\":[]}]}");
	CHECK(parse(json, &list) && list.count == 1);
	if (list.count == 1) {
		const size_t len = strlen(list.items[0].name);
		CHECK(len == OV_NAME_MAX && len % 2 == 0);
		CHECK((unsigned char)list.items[0].name[len - 1] == 0xa9);
	}
	ov_list_free(&list);
	free(json);
}

static void test_equal(void)
{
	struct ov_list a, b;
	CHECK(parse(LIST, &a) && parse(LIST, &b));
	CHECK(ov_list_equal(&a, &b));
	CHECK(ov_list_equal(NULL, NULL));
	CHECK(!ov_list_equal(&a, NULL));
	ov_list_free(&b);
	/* one key changed */
	CHECK(parse("{\"overlays\":[{\"id\":\"a\",\"name\":\"A\",\"canvases\":[{\"id\":\"c\",\"width\":1,\"height\":1,"
		    "\"url\":\"" URL_A "\"}]}]}",
		    &b));
	struct ov_list c;
	CHECK(parse("{\"overlays\":[{\"id\":\"a\",\"name\":\"A\",\"canvases\":[{\"id\":\"c\",\"width\":1,\"height\":1,"
		    "\"url\":\"" URL_A2 "\"}]}]}",
		    &c));
	CHECK(!ov_list_equal(&b, &c));
	CHECK(ov_list_equal(&b, &b));
	ov_list_free(&a);
	ov_list_free(&b);
	ov_list_free(&c);
}

static void test_pick(void)
{
	struct ov_list list;
	CHECK(parse(LIST, &list));
	const struct ov_overlay *o = ov_list_find(&list, "scoreboard");
	/* "" or nothing: the first landscape canvas, though the vertical one is listed first */
	const struct ov_canvas *c = ov_pick_canvas(o, "");
	CHECK(c && strcmp(c->id, "landscape") == 0);
	c = ov_pick_canvas(o, NULL);
	CHECK(c && strcmp(c->id, "landscape") == 0);
	c = ov_pick_canvas(o, "vertical");
	CHECK(c && strcmp(c->id, "vertical") == 0);
	/* a canvas that is gone: the default one, not nothing */
	c = ov_pick_canvas(o, "removed-canvas");
	CHECK(c && strcmp(c->id, "landscape") == 0);
	/* as wide as tall counts as landscape */
	o = ov_list_find(&list, "square");
	c = ov_pick_canvas(o, "");
	CHECK(c && strcmp(c->id, "sq") == 0);
	CHECK(!ov_pick_canvas(ov_list_find(&list, "empty"), ""));
	CHECK(!ov_pick_canvas(NULL, ""));
	ov_list_free(&list);

	/* no landscape canvas at all: the first there is */
	CHECK(parse("{\"overlays\":[{\"id\":\"v\",\"canvases\":[{\"id\":\"a\",\"width\":9,\"height\":16},"
		    "{\"id\":\"b\",\"width\":3,\"height\":4}]}]}",
		    &list));
	c = ov_pick_canvas(ov_list_find(&list, "v"), "");
	CHECK(c && strcmp(c->id, "a") == 0);
	ov_list_free(&list);

	/* a canvas without a size is not "the landscape one" (Relay's rule: both sides known): the sized one after it
	 * is; with no sized landscape canvas at all, the first there is */
	CHECK(parse("{\"overlays\":[{\"id\":\"n\",\"canvases\":[{\"id\":\"a\",\"width\":null,\"height\":null},"
		    "{\"id\":\"b\",\"width\":1280,\"height\":720}]},"
		    "{\"id\":\"m\",\"canvases\":[{\"id\":\"a\",\"width\":9,\"height\":16},{\"id\":\"b\"}]}]}",
		    &list));
	c = ov_pick_canvas(ov_list_find(&list, "n"), "");
	CHECK(c && strcmp(c->id, "b") == 0 && c->sized);
	c = ov_pick_canvas(ov_list_find(&list, "n"), "a");
	CHECK(c && strcmp(c->id, "a") == 0 && !c->sized && c->width == OV_DEFAULT_W && c->height == OV_DEFAULT_H);
	c = ov_pick_canvas(ov_list_find(&list, "m"), "");
	CHECK(c && strcmp(c->id, "a") == 0);
	ov_list_free(&list);
}

static void test_answers(void)
{
	/* the events after which the list is read again */
	CHECK(ov_event_rereads("video.overlays.changed") && ov_event_rereads("system.reset"));
	CHECK(!ov_event_rereads("guest.feeds.changed") && !ov_event_rereads("apps.changed") && !ov_event_rereads("") &&
	      !ov_event_rereads(NULL));
	CHECK(ov_classify(200, true) == OV_ANSWER_LIST);
	CHECK(ov_classify(200, false) == OV_ANSWER_UNAVAILABLE); /* a 200 that isn't the list */
	CHECK(ov_classify(503, false) == OV_ANSWER_UNAVAILABLE);
	CHECK(ov_classify(503, true) == OV_ANSWER_UNAVAILABLE);
	CHECK(ov_classify(500, false) == OV_ANSWER_UNAVAILABLE);
	CHECK(ov_classify(0, false) == OV_ANSWER_UNAVAILABLE);
	CHECK(ov_classify(429, false) == OV_ANSWER_UNAVAILABLE);
	CHECK(ov_classify(404, false) == OV_ANSWER_UNSUPPORTED);
	CHECK(ov_classify(403, false) == OV_ANSWER_FORBIDDEN);
	CHECK(ov_classify(401, false) == OV_ANSWER_REFUSED);
}

static void test_poll(void)
{
	struct ov_poll p = {0};
	uint64_t now = 100000;
	ov_poll_reset(&p, now);
	CHECK(ov_poll_due(&p, now)); /* at the start: at once */

	/* the list: again in 60 s */
	CHECK(ov_poll_answer(&p, OV_ANSWER_LIST, now) == OV_LINK_OK);
	CHECK(!ov_poll_due(&p, now + 59999) && ov_poll_due(&p, now + 60000));

	/* a burst of events is one ask, never sooner than 500 ms after the last one */
	ov_poll_event(&p, now + 10);
	ov_poll_event(&p, now + 20);
	ov_poll_event(&p, now + 30);
	CHECK(!ov_poll_due(&p, now + 499) && ov_poll_due(&p, now + 500));
	now += 500;
	CHECK(ov_poll_answer(&p, OV_ANSWER_LIST, now) == OV_LINK_OK);
	CHECK(!ov_poll_due(&p, now + 1));
	/* an event long after the last ask: now */
	ov_poll_event(&p, now + 5000);
	CHECK(ov_poll_due(&p, now + 5000));
	/* an event never pushes a due ask back */
	const uint64_t before = p.next_ms;
	ov_poll_event(&p, now + 9000);
	CHECK(p.next_ms == before);
	now += 9000;

	/* 503: what is drawn stays (ov_decide), and it is asked again 1, 2, 4, 8, 15, 30, 30 s later */
	static const unsigned waits[] = {1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000};
	for (size_t i = 0; i < sizeof(waits) / sizeof(waits[0]); i++) {
		CHECK(ov_poll_answer(&p, OV_ANSWER_UNAVAILABLE, now) == OV_LINK_UNAVAILABLE);
		CHECK(!ov_poll_due(&p, now + waits[i] - 1) && ov_poll_due(&p, now + waits[i]));
		now += waits[i];
	}
	/* an event while it waits asks at once (the overlay server may be back) */
	CHECK(ov_poll_answer(&p, OV_ANSWER_UNAVAILABLE, now) == OV_LINK_UNAVAILABLE);
	ov_poll_event(&p, now + 700);
	CHECK(ov_poll_due(&p, now + 700));
	now += 700;
	/* back: the backoff starts over */
	CHECK(ov_poll_answer(&p, OV_ANSWER_LIST, now) == OV_LINK_OK && p.failures == 0);
	CHECK(ov_poll_answer(&p, OV_ANSWER_UNAVAILABLE, now) == OV_LINK_UNAVAILABLE);
	CHECK(ov_poll_due(&p, now + 1000) && !ov_poll_due(&p, now + 999));

	/* 404 and 403: asking sooner can't help */
	CHECK(ov_poll_answer(&p, OV_ANSWER_UNSUPPORTED, now) == OV_LINK_UNSUPPORTED);
	CHECK(!ov_poll_due(&p, now + 59999) && ov_poll_due(&p, now + 60000));
	CHECK(ov_poll_answer(&p, OV_ANSWER_FORBIDDEN, now) == OV_LINK_FORBIDDEN);
	CHECK(!ov_poll_due(&p, now + 59999) && ov_poll_due(&p, now + 60000));
	/* 401: the link reads the token again; until then nothing is connected */
	CHECK(ov_poll_answer(&p, OV_ANSWER_REFUSED, now) == OV_LINK_NOT_CONNECTED);
	/* a new connection: at once, whatever was waiting */
	ov_poll_reset(&p, now + 5);
	CHECK(ov_poll_due(&p, now + 5) && p.failures == 0);
}

static struct ov_applied opened(const char *id, const char *canvas, const char *url, int w, int h)
{
	const struct ov_applied a = {true, id, canvas, url, w, h};
	return a;
}

static void test_decide(void)
{
	struct ov_list list;
	struct ov_decision d;
	const struct ov_applied none = {0};
	CHECK(parse(LIST, &list));

	/* nothing chosen */
	ov_decide(OV_LINK_OK, &list, "", "", true, &none, &d);
	CHECK(d.state == OV_STATE_NOT_CHOSEN && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_OK, &list, "not an id", "", true, &none, &d);
	CHECK(d.state == OV_STATE_NOT_CHOSEN && d.action == OV_ACT_NONE);
	struct ov_applied a = opened("scoreboard", "", URL_A, 1920, 1080);
	ov_decide(OV_LINK_OK, &list, "", "", true, &a, &d);
	CHECK(d.state == OV_STATE_NOT_CHOSEN && d.action == OV_ACT_RELEASE);
	ov_decide(OV_LINK_OK, &list, NULL, NULL, true, NULL, &d);
	CHECK(d.state == OV_STATE_NOT_CHOSEN && d.action == OV_ACT_NONE);

	/* the first time: open the landscape page at the overlay's size */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_LOADING && d.why == OV_WHY_OPENING && d.action == OV_ACT_CREATE);
	CHECK(d.url && strcmp(d.url, URL_A) == 0 && d.width == 1920 && d.height == 1080);
	CHECK(d.name && strcmp(d.name, "Scoreboard") == 0 && d.canvases == 2);

	/* the same list again (a poll, an event): nothing happens, so nothing blinks */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &a, &d);
	CHECK(d.state == OV_STATE_DRAWING && d.why == OV_WHY_DRAWING && d.action == OV_ACT_NONE);

	/* a new key, a new port or a new size: the same page object, pointed again */
	struct ov_applied old_key = opened("scoreboard", "", URL_A2, 1920, 1080);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &old_key, &d);
	CHECK(d.action == OV_ACT_REPOINT && strcmp(d.url, URL_A) == 0 && d.state == OV_STATE_LOADING);
	struct ov_applied old_port = opened("scoreboard", "", URL_A3, 1920, 1080);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &old_port, &d);
	CHECK(d.action == OV_ACT_REPOINT && strcmp(d.url, URL_A) == 0);
	struct ov_applied old_size = opened("scoreboard", "", URL_A, 1280, 720);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &old_size, &d);
	CHECK(d.action == OV_ACT_REPOINT && d.width == 1920 && d.height == 1080);

	/* the vertical canvas, by name */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "vertical", true, &a, &d);
	CHECK(d.action == OV_ACT_REPOINT && strcmp(d.url, URL_V) == 0 && d.width == 1080 && d.height == 1920);
	/* a canvas that is gone falls back to the default one: the same page, nothing to do */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "gone", true, &a, &d);
	CHECK(d.action == OV_ACT_NONE && d.state == OV_STATE_DRAWING);

	/* deleted: draw nothing and say so; back in the list: draw again */
	ov_decide(OV_LINK_OK, &list, "deleted-one", "", true, &a, &d);
	CHECK(d.state == OV_STATE_REMOVED && d.action == OV_ACT_RELEASE && !d.name && d.width == 0);
	ov_decide(OV_LINK_OK, &list, "deleted-one", "", true, &none, &d);
	CHECK(d.state == OV_STATE_REMOVED && d.action == OV_ACT_NONE);
	struct ov_list empty;
	CHECK(parse("{\"overlays\":[]}", &empty));
	ov_decide(OV_LINK_OK, &empty, "scoreboard", "", true, &a, &d);
	CHECK(d.state == OV_STATE_REMOVED && d.action == OV_ACT_RELEASE);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &none, &d);
	CHECK(d.action == OV_ACT_CREATE);
	ov_list_free(&empty);

	/* Relay's own problem words: said, and the page is still drawn when it has one */
	ov_decide(OV_LINK_OK, &list, "lower-3rd", "", true, &none, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_OVERLAY_PROBLEM && d.action == OV_ACT_CREATE);
	CHECK(d.problem && strcmp(d.problem, "Its template is missing.") == 0);
	/* no canvas, an address off this machine, a canvas without an address: nothing is drawn */
	ov_decide(OV_LINK_OK, &list, "empty", "", true, &a, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_NO_PAGE && d.action == OV_ACT_RELEASE);
	ov_decide(OV_LINK_OK, &list, "elsewhere", "", true, &none, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_ADDRESS_REFUSED && d.action == OV_ACT_NONE && !d.url);
	CHECK(d.width == 1280 && d.height == 720);

	/* 503 (the overlay server is off or restarting): what is drawn stays exactly as it is */
	ov_decide(OV_LINK_UNAVAILABLE, &list, "scoreboard", "", true, &a, &d);
	CHECK(d.state == OV_STATE_WAITING && d.why == OV_WHY_RESTARTING_KEPT && d.action == OV_ACT_NONE);
	CHECK(d.width == 1920 && d.height == 1080 && d.name);
	/* ... even with an address the last list no longer has */
	ov_decide(OV_LINK_UNAVAILABLE, &list, "scoreboard", "", true, &old_port, &d);
	CHECK(d.action == OV_ACT_NONE && !d.url);
	/* ... and an overlay the last list didn't have isn't taken away either: only a 200 says it was deleted */
	struct ov_applied other = opened("deleted-one", "", URL_A, 1920, 1080);
	ov_decide(OV_LINK_UNAVAILABLE, &list, "deleted-one", "", true, &other, &d);
	CHECK(d.state == OV_STATE_WAITING && d.action == OV_ACT_NONE);
	/* nothing new is opened while Relay can't say where it is */
	ov_decide(OV_LINK_UNAVAILABLE, &list, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_WAITING && d.why == OV_WHY_RESTARTING && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_UNAVAILABLE, NULL, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_WAITING && d.action == OV_ACT_NONE && d.width == 0 && !d.name);
	/* the settings now name another overlay or canvas: its page isn't this one's picture */
	ov_decide(OV_LINK_UNAVAILABLE, &list, "lower-3rd", "", true, &a, &d);
	CHECK(d.state == OV_STATE_WAITING && d.why == OV_WHY_RESTARTING && d.action == OV_ACT_RELEASE);
	ov_decide(OV_LINK_UNAVAILABLE, &list, "scoreboard", "vertical", true, &a, &d);
	CHECK(d.action == OV_ACT_RELEASE);

	/* before the first answer, without a connection, 404, 403: nothing is touched */
	ov_decide(OV_LINK_ASKING, NULL, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_LOADING && d.why == OV_WHY_ASKING && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_NOT_CONNECTED, &list, "scoreboard", "", true, &a, &d);
	CHECK(d.state == OV_STATE_WAITING && d.why == OV_WHY_NOT_CONNECTED && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_UNSUPPORTED, NULL, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_UNSUPPORTED && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_FORBIDDEN, NULL, "scoreboard", "", true, &none, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_FORBIDDEN && d.action == OV_ACT_NONE);
	ov_decide(OV_LINK_FORBIDDEN, &list, "scoreboard", "", true, &a, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.action == OV_ACT_NONE);

	/* an engine without a browser source: said, never opened */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", false, &none, &d);
	CHECK(d.state == OV_STATE_PROBLEM && d.why == OV_WHY_NO_BROWSER && d.action == OV_ACT_NONE);
	CHECK(d.width == 1920 && d.name);
	ov_list_free(&list);

	/* an overlay that gets a problem and comes without a size: an open page of it stays as large as it is */
	struct ov_list unsized;
	CHECK(parse("{\"overlays\":[{\"id\":\"tall\",\"problem\":\"Its template is missing.\",\"canvases\":[{\"id\":"
		    "\"main\",\"width\":null,\"height\":null,\"url\":\"" URL_A "\"}]}]}",
		    &unsized));
	const struct ov_applied tall = opened("tall", "", URL_A, 1080, 1920);
	ov_decide(OV_LINK_OK, &unsized, "tall", "", true, &tall, &d);
	CHECK(d.action == OV_ACT_NONE && d.width == 1080 && d.height == 1920 && !d.sized &&
	      d.state == OV_STATE_PROBLEM);
	/* a new key meanwhile: pointed there at the size it has */
	const struct ov_applied tall_old_key = opened("tall", "", URL_A2, 1080, 1920);
	ov_decide(OV_LINK_OK, &unsized, "tall", "", true, &tall_old_key, &d);
	CHECK(d.action == OV_ACT_REPOINT && d.width == 1080 && d.height == 1920);
	/* nothing open, or a page of another overlay or canvas: the stand-in size */
	ov_decide(OV_LINK_OK, &unsized, "tall", "", true, &none, &d);
	CHECK(d.action == OV_ACT_CREATE && d.width == OV_DEFAULT_W && d.height == OV_DEFAULT_H && !d.sized);
	const struct ov_applied elsewhere = opened("scoreboard", "", URL_A2, 1080, 1920);
	ov_decide(OV_LINK_OK, &unsized, "tall", "", true, &elsewhere, &d);
	CHECK(d.action == OV_ACT_REPOINT && d.width == OV_DEFAULT_W && d.height == OV_DEFAULT_H);
	const struct ov_applied other_canvas = opened("tall", "side", URL_A2, 1080, 1920);
	ov_decide(OV_LINK_OK, &unsized, "tall", "", true, &other_canvas, &d);
	CHECK(d.width == OV_DEFAULT_W && d.height == OV_DEFAULT_H);
	ov_list_free(&unsized);
}

/* an overlay on air is never taken away for a reason that isn't its own deletion */
static void test_stays_on_air(void)
{
	struct ov_list list;
	struct ov_decision d;
	const struct ov_applied none = {0};
	const struct ov_applied a = opened("scoreboard", "", URL_A, 1920, 1080);

	/* the automatic canvas, then the same one chosen by name: the same page, also when Relay can't be asked next */
	CHECK(parse(LIST, &list));
	CHECK(!list.full);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "landscape", true, &a, &d);
	CHECK(d.action == OV_ACT_NONE && d.state == OV_STATE_DRAWING);
	CHECK(d.same_page); /* the source remembers the canvas's name for the page from now on */
	ov_decide(OV_LINK_OK, &list, "scoreboard", "vertical", true, &a, &d);
	CHECK(!d.same_page && d.action == OV_ACT_REPOINT);
	ov_decide(OV_LINK_UNAVAILABLE, &list, "scoreboard", "landscape", true, &a, &d);
	CHECK(d.action == OV_ACT_NONE && d.why == OV_WHY_RESTARTING_KEPT);
	ov_decide(OV_LINK_NOT_CONNECTED, &list, "scoreboard", "landscape", true, &a, &d);
	CHECK(d.action == OV_ACT_NONE);
	ov_list_free(&list);

	/* a full list without it: it may be past the end. One less, and it was deleted */
	for (int count = OV_MAX_OVERLAYS - 1; count <= OV_MAX_OVERLAYS + 1; count++) {
		char *json = malloc((size_t)count * 24 + 32);
		size_t n = (size_t)sprintf(json, "{\"overlays\":[");
		for (int i = 0; i < count; i++)
			n += (size_t)sprintf(json + n, "%s{\"id\":\"o%d\"}", i ? "," : "", i);
		sprintf(json + n, "]}");
		CHECK(parse(json, &list));
		free(json);
		const bool full = count >= OV_MAX_OVERLAYS;
		CHECK(list.full == full);
		ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &a, &d);
		CHECK(d.action == (full ? OV_ACT_NONE : OV_ACT_RELEASE));
		CHECK(d.state == (full ? OV_STATE_DRAWING : OV_STATE_REMOVED));
		ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &none, &d);
		CHECK(d.action == OV_ACT_NONE && d.why == (full ? OV_WHY_NOT_LISTED : OV_WHY_REMOVED));
		/* a page of another overlay than the settings name is closed all the same */
		ov_decide(OV_LINK_OK, &list, "another", "", true, &a, &d);
		CHECK(d.action == OV_ACT_RELEASE);
		ov_list_free(&list);
	}

	/* a problem and no page to go with it: said, and the running page stays; nothing running: nothing opens */
	CHECK(parse("{\"overlays\":[{\"id\":\"scoreboard\",\"problem\":\"Its template is missing.\",\"canvases\":[]}]}",
		    &list));
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &a, &d);
	CHECK(d.action == OV_ACT_NONE && d.state == OV_STATE_PROBLEM && d.problem && d.width == 0);
	const struct ov_applied by_name = opened("scoreboard", "landscape", URL_A, 1920, 1080);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "landscape", true, &by_name, &d);
	CHECK(d.action == OV_ACT_NONE && d.same_page);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &none, &d);
	CHECK(d.action == OV_ACT_NONE && d.state == OV_STATE_PROBLEM);
	const struct ov_applied other = opened("lower-3rd", "", URL_A2, 1920, 1080);
	ov_decide(OV_LINK_OK, &list, "scoreboard", "", true, &other, &d);
	CHECK(d.action == OV_ACT_RELEASE);
	ov_list_free(&list);
}

static void test_words(void)
{
	/* the contract's six words, exactly */
	CHECK(strcmp(ov_state_name(OV_STATE_DRAWING), "drawing") == 0);
	CHECK(strcmp(ov_state_name(OV_STATE_LOADING), "loading") == 0);
	CHECK(strcmp(ov_state_name(OV_STATE_WAITING), "waiting") == 0);
	CHECK(strcmp(ov_state_name(OV_STATE_REMOVED), "removed") == 0);
	CHECK(strcmp(ov_state_name(OV_STATE_PROBLEM), "problem") == 0);
	CHECK(strcmp(ov_state_name(OV_STATE_NOT_CHOSEN), "not-chosen") == 0);
	/* every reason has its own sentence */
	for (int a = 0; a < OV_WHY_COUNT; a++) {
		const char *key = ov_why_text_key((enum ov_why)a);
		CHECK(key && strncmp(key, "OverlaySource.Why.", 18) == 0 && key[18]);
		for (int b = a + 1; b < OV_WHY_COUNT; b++)
			CHECK(strcmp(key, ov_why_text_key((enum ov_why)b)) != 0);
	}
	CHECK(!ov_state_is_warning(OV_STATE_DRAWING) && !ov_state_is_warning(OV_STATE_LOADING) &&
	      !ov_state_is_warning(OV_STATE_NOT_CHOSEN));
	CHECK(ov_state_is_warning(OV_STATE_REMOVED) && ov_state_is_warning(OV_STATE_PROBLEM) &&
	      ov_state_is_warning(OV_STATE_WAITING));
}

static bool mask(const char *line, const char *const *keys, size_t count, char *out, size_t size)
{
	return ov_mask_line(line, keys, count, out, size);
}

static void test_mask(void)
{
	char key[64], out[512];
	CHECK(ov_url_key(URL_A, key, sizeof(key)) && strcmp(key, KEY_A) == 0);
	CHECK(ov_url_key(URL_V, key, sizeof(key)) && strcmp(key, KEY_A) == 0);
	CHECK(ov_url_key("http://127.0.0.1/o/x?key=" KEY_B "#top", key, sizeof(key)) && strcmp(key, KEY_B) == 0);
	CHECK(!ov_url_key("http://127.0.0.1/o/x", key, sizeof(key)) && !*key);
	CHECK(!ov_url_key("http://127.0.0.1/o/x?monkey=1&keys=2", key, sizeof(key)));
	CHECK(!ov_url_key("http://127.0.0.1/o/x?key=", key, sizeof(key)));
	CHECK(!ov_url_key("http://127.0.0.1/o/key=abc", key, sizeof(key)));
	CHECK(!ov_url_key(URL_A, key, 8)); /* it doesn't fit: nothing, not a piece of it */
	CHECK(!ov_url_key(NULL, key, sizeof(key)));

	/* what the browser source writes with a JavaScript error: the page's address, key and all */
	const char *const keys[] = {KEY_A};
	CHECK(mask("[obs-browser: 'Overlay'] Error: Uncaught TypeError: x is not a function (" URL_A ":12)", NULL, 0,
		   out, sizeof(out)));
	CHECK(!strstr(out, KEY_A));
	/* the line number goes with it: better a little too much than a piece of a key */
	CHECK(strcmp(out, "[obs-browser: 'Overlay'] Error: Uncaught TypeError: x is not a function "
			  "(http://127.0.0.1:41001/o/scoreboard?key=" OV_MASK ")") == 0);
	/* not the first parameter; quoted; at the end of the line */
	CHECK(mask("GET " URL_V " failed", NULL, 0, out, sizeof(out)));
	CHECK(strcmp(out, "GET http://127.0.0.1:41001/o/scoreboard?canvas=vertical&key=" OV_MASK " failed") == 0);
	CHECK(mask("at '" URL_A "'", NULL, 0, out, sizeof(out)) && !strstr(out, KEY_A));
	CHECK(strcmp(out, "at 'http://127.0.0.1:41001/o/scoreboard?key=" OV_MASK "'") == 0);
	CHECK(mask(URL_A, NULL, 0, out, sizeof(out)) && !strstr(out, KEY_A));
	CHECK(mask(URL_A "&scene=2 and " URL_A2, NULL, 0, out, sizeof(out)));
	CHECK(!strstr(out, KEY_A) && !strstr(out, KEY_B) && strstr(out, "&scene=2 and "));
	/* a key that stands alone (a page that prints it): only a key in use is known */
	CHECK(!mask("the key is " KEY_A " here", NULL, 0, out, sizeof(out)));
	CHECK(mask("the key is " KEY_A " here", keys, 1, out, sizeof(out)));
	CHECK(strcmp(out, "the key is " OV_MASK " here") == 0);
	const char *const short_keys[] = {"abc", "", NULL}; /* too short to be a key: never replaced */
	CHECK(!mask("abc and abcabc", short_keys, 3, out, sizeof(out)) && strcmp(out, "abc and abcabc") == 0);
	/* nothing to take out: the line as it was */
	CHECK(!mask("[CTD] relay: event stream open", keys, 1, out, sizeof(out)));
	CHECK(strcmp(out, "[CTD] relay: event stream open") == 0);
	CHECK(!mask("monkey=1 turkey=2 ?keys=3 key=4", keys, 1, out, sizeof(out)));
	CHECK(!mask("?key=", NULL, 0, out, sizeof(out)) && strcmp(out, "?key=") == 0);
	/* masked once: masking it again changes nothing */
	CHECK(!mask("http://127.0.0.1:41001/o/x?key=" OV_MASK, NULL, 0, out, sizeof(out)));
	CHECK(strcmp(out, "http://127.0.0.1:41001/o/x?key=" OV_MASK) == 0);
	/* a small buffer: cut, never past its end, and still no key */
	char small[64];
	memset(small, 'Z', sizeof(small));
	CHECK(mask(URL_A, NULL, 0, small, 46));
	CHECK(strlen(small) == 45 && small[46] == 'Z' && !strstr(small, "k3y"));
	CHECK(strcmp(small, "http://127.0.0.1:41001/o/scoreboard?key=[reda") == 0);
	CHECK(!mask(NULL, NULL, 0, out, sizeof(out)) && !*out);
	CHECK(!mask(URL_A, NULL, 0, out, 0));
	out[0] = 'Z';
	CHECK(!mask("abc", NULL, 0, out, 1) && !*out);
}

int main(void)
{
	test_ids();
	test_urls();
	test_parse();
	test_parse_limits();
	test_equal();
	test_pick();
	test_answers();
	test_poll();
	test_decide();
	test_stays_on_air();
	test_words();
	test_mask();
	if (failures) {
		fprintf(stderr, "%d check(s) failed\n", failures);
		return 1;
	}
	printf("overlay source: all checks passed\n");
	return 0;
}
