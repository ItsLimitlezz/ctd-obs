/*
 * Failure pictures: what a camera or a capture card shows when it fails (a "no signal" slate, plain blue, black), as
 * the operator saved it. Pure C, no libobs, so it is unit-tested on its own (test/failover). Looking at a source is
 * failure-probe.c; what follows from a match is failover-core.c.
 *
 * A picture is kept as 64 x 36 cells of RGB, each the average of its part of the picture: small enough to compare on
 * every video frame and to keep in the scene collection, big enough for a person to recognise it in the settings.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FP_WIDTH 64
#define FP_HEIGHT 36
#define FP_CELLS (FP_WIDTH * FP_HEIGHT)
#define FP_BYTES (FP_CELLS * 3) /* R, G, B, row by row from the top left */
#define FP_MAX 4                /* pictures per camera: a card can go black first and show its slate a moment later */
#define FP_BASE64_SIZE (FP_BYTES / 3 * 4 + 1)

/* A picture four times as wide and high (BGRA, linesize bytes per row) into its cells. */
#define FP_LOOK_WIDTH (FP_WIDTH * 4)
#define FP_LOOK_HEIGHT (FP_HEIGHT * 4)
void fp_shrink(const uint8_t *bgra, uint32_t linesize, uint8_t out[FP_BYTES]);
/* The same picture as the 16 x 16 brightness grid that failover-core.h finds colour bars in. */
void fp_luma_grid(const uint8_t *bgra, uint32_t linesize, uint8_t out[16 * 16]);

/* Is `now` that saved picture? Nearly every cell has to be nearly the same colour, which forgives compression and a
 * small part that moves (a clock) but not another shot. In the dark it is stricter: a dark shot is not a black one. */
bool fp_matches(const uint8_t saved[FP_BYTES], const uint8_t now[FP_BYTES]);
/* One colour all over, so that a camera pointed at nothing could look the same: people are told. */
bool fp_is_plain(const uint8_t picture[FP_BYTES]);

/* A picture's name for as long as it is saved: made from what is in it, never 0. */
uint32_t fp_id(const uint8_t picture[FP_BYTES]);
void fp_to_base64(const uint8_t picture[FP_BYTES], char out[FP_BASE64_SIZE]);
bool fp_from_base64(const char *text, uint8_t out[FP_BYTES]);

/* ------------------------------------------- every camera's pictures -- */

struct fp_camera {
	char *source;
	size_t count;
	uint8_t pictures[FP_MAX][FP_BYTES];
};

struct fp_store {
	struct fp_camera **cameras; /* only those with a picture */
	size_t count;
};

void fp_store_free(struct fp_store *s);                               /* what is in it, not `s` itself */
bool fp_store_copy(struct fp_store *to, const struct fp_store *from); /* `to` is overwritten, not freed */
/* NULL: that camera has none. Good until the store changes. */
const struct fp_camera *fp_store_find(const struct fp_store *s, const char *source);
/* true: it is saved now (or already was). false: that camera has FP_MAX of them, or there is no memory. */
bool fp_store_add(struct fp_store *s, const char *source, const uint8_t picture[FP_BYTES]);
bool fp_store_remove(struct fp_store *s, const char *source, uint32_t id);
void fp_store_clear(struct fp_store *s, const char *source);

#ifdef __cplusplus
}
#endif
