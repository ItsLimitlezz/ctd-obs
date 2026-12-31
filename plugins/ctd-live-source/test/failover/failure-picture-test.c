/* ctd-failure-picture-tests: recognising what a camera or capture card shows when it fails (src/obs/failure-picture.c).
 * No libobs. The pictures are drawn here, as they come back from the graphics card: 256 x 144, B G R A. */
#include "failure-picture.h"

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

#define LINESIZE (FP_LOOK_WIDTH * 4 + 64) /* rows are wider than the picture on some graphics cards */
static uint8_t canvas[LINESIZE * FP_LOOK_HEIGHT];

static void fill(int x0, int y0, int w, int h, int r, int g, int b)
{
	for (int y = y0; y < y0 + h && y < FP_LOOK_HEIGHT; y++) {
		for (int x = x0; x < x0 + w && x < FP_LOOK_WIDTH; x++) {
			uint8_t *p = canvas + y * LINESIZE + x * 4;
			p[0] = (uint8_t)b;
			p[1] = (uint8_t)g;
			p[2] = (uint8_t)r;
			p[3] = 255;
		}
	}
}

static unsigned seed = 1;
static int noise(int up_to)
{
	seed = seed * 1103515245u + 12345u;
	return (int)((seed >> 16) % (unsigned)(2 * up_to + 1)) - up_to;
}

/* what an encoder and a cable do to it */
static void rough(int up_to)
{
	for (size_t i = 0; i < sizeof(canvas); i++) {
		const int v = canvas[i] + noise(up_to);
		canvas[i] = (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v);
	}
}

static void background(int r, int g, int b)
{
	memset(canvas, 0xAA, sizeof(canvas)); /* what is after each row is not looked at */
	fill(0, 0, FP_LOOK_WIDTH, FP_LOOK_HEIGHT, r, g, b);
}

/* a capture card's "no signal": a box with letters in it on blue */
static void slate(void)
{
	background(16, 32, 160);
	fill(70, 50, 116, 44, 20, 20, 20);
	for (int i = 0; i < 9; i++)
		fill(78 + i * 11, 62, 7, 20, 240, 240, 240);
}

/* people on a stage */
static void shot(unsigned which)
{
	seed = which;
	background(60, 50, 55);
	for (int i = 0; i < 40; i++)
		fill(128 + noise(128), 72 + noise(72), 30 + noise(20), 40 + noise(30), 128 + noise(120),
		     110 + noise(100), 100 + noise(90));
	rough(6);
}

static void see(uint8_t out[FP_BYTES])
{
	fp_shrink(canvas, LINESIZE, out);
}

static void test_shrink(void)
{
	uint8_t cells[FP_BYTES];
	background(10, 20, 30);
	fill(4, 0, 4, 4, 200, 100, 50);  /* the second cell */
	fill(0, 4, 2, 4, 210, 220, 230); /* half of the first cell of the second row */
	see(cells);
	CHECK(cells[0] == 10 && cells[1] == 20 && cells[2] == 30);
	CHECK(cells[3] == 200 && cells[4] == 100 && cells[5] == 50);
	CHECK(cells[FP_WIDTH * 3] == 110 && cells[FP_WIDTH * 3 + 1] == 120 && cells[FP_WIDTH * 3 + 2] == 130);
	CHECK(cells[FP_BYTES - 3] == 10 && cells[FP_BYTES - 1] == 30);

	uint8_t luma[16 * 16];
	background(255, 255, 255);
	fill(0, 0, FP_LOOK_WIDTH / 2, FP_LOOK_HEIGHT, 0, 0, 0);
	fp_luma_grid(canvas, LINESIZE, luma);
	CHECK(luma[0] == 0 && luma[7] == 0 && luma[8] == 255 && luma[255] == 255);
}

static void test_recognised(void)
{
	uint8_t saved[FP_BYTES], now[FP_BYTES];
	slate();
	see(saved);
	CHECK(fp_matches(saved, saved));
	slate();
	rough(20); /* through a bad encoder */
	see(now);
	CHECK(fp_matches(saved, now));
	/* a clock in the corner */
	slate();
	fill(220, 4, 30, 10, 255, 255, 255);
	see(now);
	CHECK(fp_matches(saved, now));
	/* live pictures, and the slate only half way in */
	for (unsigned i = 1; i <= 200; i++) {
		shot(i);
		see(now);
		CHECK(!fp_matches(saved, now));
	}
	shot(3);
	fill(0, 0, FP_LOOK_WIDTH, FP_LOOK_HEIGHT / 2, 16, 32, 160);
	see(now);
	CHECK(!fp_matches(saved, now));
	/* another card's: the same layout on another colour */
	slate();
	see(saved);
	background(16, 32, 200);
	fill(70, 50, 116, 44, 20, 20, 20);
	see(now);
	CHECK(!fp_matches(saved, now));
}

static void test_black(void)
{
	uint8_t saved[FP_BYTES], now[FP_BYTES];
	background(0, 0, 0);
	see(saved);
	CHECK(fp_is_plain(saved));
	background(1, 1, 1);
	rough(1);
	see(now);
	CHECK(fp_matches(saved, now));
	/* a dark club: next to nothing to see, but not black */
	background(9, 8, 12);
	rough(4);
	see(now);
	CHECK(!fp_matches(saved, now));
	/* black, with someone's face in it */
	background(0, 0, 0);
	fill(110, 40, 40, 50, 60, 45, 40);
	see(now);
	CHECK(!fp_matches(saved, now));
	CHECK(!fp_is_plain(now));
	background(0, 0, 255);
	see(saved);
	CHECK(fp_is_plain(saved));
	slate();
	see(saved);
	CHECK(!fp_is_plain(saved));
}

static void test_text(void)
{
	uint8_t saved[FP_BYTES], back[FP_BYTES];
	static char text[FP_BASE64_SIZE];
	shot(9);
	see(saved);
	fp_to_base64(saved, text);
	CHECK(strlen(text) == 9216);
	CHECK(fp_from_base64(text, back) && memcmp(saved, back, sizeof(back)) == 0);
	CHECK(fp_id(saved) == fp_id(back) && fp_id(saved) != 0);
	text[100] = '-';
	CHECK(!fp_from_base64(text, back));
	text[100] = '\0';
	CHECK(!fp_from_base64(text, back) && !fp_from_base64("", back) && !fp_from_base64(NULL, back));
	/* "abc" is "YWJj" wherever base64 is spoken: the web page uses its own */
	memcpy(saved, "abc", 3);
	fp_to_base64(saved, text);
	CHECK(strncmp(text, "YWJj", 4) == 0);
}

static void test_store(void)
{
	struct fp_store store = {0}, copy;
	uint8_t p[FP_MAX + 1][FP_BYTES];
	for (unsigned i = 0; i <= FP_MAX; i++) {
		shot(i + 50);
		see(p[i]);
	}
	CHECK(!fp_store_find(&store, "Card"));
	CHECK(!fp_store_add(&store, "", p[0]) && !fp_store_add(&store, NULL, p[0]));
	for (int i = 0; i < FP_MAX; i++)
		CHECK(fp_store_add(&store, "Card", p[i]));
	CHECK(fp_store_add(&store, "Card", p[1])); /* there already */
	CHECK(!fp_store_add(&store, "Card", p[FP_MAX]));
	CHECK(fp_store_find(&store, "Card")->count == FP_MAX);
	CHECK(fp_store_add(&store, "Other card", p[FP_MAX]));
	CHECK(fp_store_copy(&copy, &store));
	CHECK(fp_store_remove(&store, "Card", fp_id(p[1])));
	CHECK(!fp_store_remove(&store, "Card", fp_id(p[1])));
	CHECK(!fp_store_remove(&store, "No such card", fp_id(p[1])));
	CHECK(fp_store_find(&store, "Card")->count == FP_MAX - 1);
	CHECK(memcmp(fp_store_find(&store, "Card")->pictures[1], p[2], FP_BYTES) == 0);
	fp_store_clear(&store, "Card");
	fp_store_clear(&store, "Card");
	CHECK(!fp_store_find(&store, "Card") && store.count == 1);
	CHECK(fp_store_remove(&store, "Other card", fp_id(p[FP_MAX])) && store.count == 0);
	/* the copy is its own */
	CHECK(copy.count == 2 && fp_store_find(&copy, "Card")->count == FP_MAX);
	fp_store_free(&store);
	fp_store_free(&copy);
	CHECK(!copy.count && !copy.cameras);
}

int main(void)
{
	test_shrink();
	test_recognised();
	test_black();
	test_text();
	test_store();
	if (failures) {
		printf("%d check(s) failed\n", failures);
		return 1;
	}
	printf("ctd-failure-picture-tests: all passed\n");
	return 0;
}
