/* Failure pictures: matching and keeping them (see failure-picture.h). Pure C, no libobs. */
#include "failure-picture.h"

#include <stdlib.h>
#include <string.h>

void fp_shrink(const uint8_t *bgra, uint32_t linesize, uint8_t out[FP_BYTES])
{
	const int scale = FP_LOOK_WIDTH / FP_WIDTH;
	for (int y = 0; y < FP_HEIGHT; y++) {
		for (int x = 0; x < FP_WIDTH; x++) {
			unsigned sum[3] = {0, 0, 0};
			for (int row = 0; row < scale; row++) {
				const uint8_t *p =
					bgra + (size_t)(y * scale + row) * linesize + (size_t)(x * scale) * 4;
				for (int i = 0; i < scale; i++, p += 4) {
					sum[0] += p[2];
					sum[1] += p[1];
					sum[2] += p[0];
				}
			}
			for (int c = 0; c < 3; c++)
				*out++ =
					(uint8_t)((sum[c] + (unsigned)(scale * scale) / 2) / (unsigned)(scale * scale));
		}
	}
}

void fp_luma_grid(const uint8_t *bgra, uint32_t linesize, uint8_t out[16 * 16])
{
	/* the middle of each cell, not its average: bars keep their edges */
	for (int y = 0; y < 16; y++) {
		const uint8_t *row = bgra + (size_t)((y * 2 + 1) * FP_LOOK_HEIGHT / 32) * linesize;
		for (int x = 0; x < 16; x++) {
			const uint8_t *p = row + (size_t)((x * 2 + 1) * FP_LOOK_WIDTH / 32) * 4;
			*out++ = (uint8_t)((54 * p[2] + 183 * p[1] + 19 * p[0] + 128) / 256); /* BT.709 */
		}
	}
}

/* how far each colour of a cell may be off, and in a cell that is all but black */
#define TOLERANCE 12
#define TOLERANCE_DARK 5
#define DARK_BELOW 24
/* how many cells may be something else: 4 in 100 */
#define OTHER_CELLS_MAX (FP_CELLS * 4 / 100)

bool fp_matches(const uint8_t saved[FP_BYTES], const uint8_t now[FP_BYTES])
{
	int other = 0;
	for (int i = 0; i < FP_BYTES; i += 3) {
		const uint8_t *a = saved + i, *b = now + i;
		const bool dark = a[0] < DARK_BELOW && a[1] < DARK_BELOW && a[2] < DARK_BELOW;
		const int tolerance = dark ? TOLERANCE_DARK : TOLERANCE;
		if (abs(a[0] - b[0]) > tolerance || abs(a[1] - b[1]) > tolerance || abs(a[2] - b[2]) > tolerance) {
			if (++other > OTHER_CELLS_MAX)
				return false; /* almost every live picture leaves here within a few rows */
		}
	}
	return true;
}

bool fp_is_plain(const uint8_t picture[FP_BYTES])
{
	uint8_t flat[FP_BYTES];
	long sum[3] = {0, 0, 0};
	for (int i = 0; i < FP_BYTES; i++)
		sum[i % 3] += picture[i];
	for (int i = 0; i < FP_BYTES; i++)
		flat[i] = (uint8_t)(sum[i % 3] / FP_CELLS);
	return fp_matches(flat, picture);
}

uint32_t fp_id(const uint8_t picture[FP_BYTES])
{
	uint32_t hash = 2166136261u; /* FNV-1a */
	for (int i = 0; i < FP_BYTES; i++)
		hash = (hash ^ picture[i]) * 16777619u;
	return hash ? hash : 1;
}

static const char base64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

void fp_to_base64(const uint8_t picture[FP_BYTES], char out[FP_BASE64_SIZE])
{
	for (int i = 0; i < FP_BYTES; i += 3) { /* a whole number of threes: no padding */
		const uint32_t v = (uint32_t)picture[i] << 16 | (uint32_t)picture[i + 1] << 8 | picture[i + 2];
		*out++ = base64[v >> 18];
		*out++ = base64[v >> 12 & 63];
		*out++ = base64[v >> 6 & 63];
		*out++ = base64[v & 63];
	}
	*out = '\0';
}

bool fp_from_base64(const char *text, uint8_t out[FP_BYTES])
{
	if (!text || strlen(text) != FP_BASE64_SIZE - 1)
		return false;
	for (int i = 0; i < FP_BYTES; i += 3) {
		uint32_t v = 0;
		for (int k = 0; k < 4; k++) {
			const char *at = strchr(base64, *text++);
			if (!at)
				return false;
			v = v << 6 | (uint32_t)(at - base64);
		}
		out[i] = (uint8_t)(v >> 16);
		out[i + 1] = (uint8_t)(v >> 8);
		out[i + 2] = (uint8_t)v;
	}
	return true;
}

/* ------------------------------------------- every camera's pictures -- */

static void free_camera(struct fp_camera *camera)
{
	free(camera->source);
	free(camera);
}

void fp_store_free(struct fp_store *s)
{
	for (size_t i = 0; i < s->count; i++)
		free_camera(s->cameras[i]);
	free(s->cameras);
	memset(s, 0, sizeof(*s));
}

bool fp_store_copy(struct fp_store *to, const struct fp_store *from)
{
	memset(to, 0, sizeof(*to));
	for (size_t i = 0; i < from->count; i++) {
		const struct fp_camera *camera = from->cameras[i];
		for (size_t k = 0; k < camera->count; k++) {
			if (!fp_store_add(to, camera->source, camera->pictures[k])) {
				fp_store_free(to);
				return false;
			}
		}
	}
	return true;
}

static size_t index_of(const struct fp_store *s, const char *source)
{
	size_t i = 0;
	while (i < s->count && strcmp(s->cameras[i]->source, source ? source : "") != 0)
		i++;
	return i;
}

const struct fp_camera *fp_store_find(const struct fp_store *s, const char *source)
{
	const size_t i = index_of(s, source);
	return i < s->count ? s->cameras[i] : NULL;
}

static struct fp_camera *new_camera(struct fp_store *s, const char *source)
{
	struct fp_camera **grown = realloc(s->cameras, (s->count + 1) * sizeof(*grown));
	if (!grown)
		return NULL;
	s->cameras = grown;
	struct fp_camera *camera = calloc(1, sizeof(*camera));
	const size_t size = strlen(source) + 1;
	if (camera)
		camera->source = malloc(size);
	if (!camera || !camera->source) {
		free(camera);
		return NULL;
	}
	memcpy(camera->source, source, size);
	s->cameras[s->count++] = camera;
	return camera;
}

bool fp_store_add(struct fp_store *s, const char *source, const uint8_t picture[FP_BYTES])
{
	if (!source || !*source)
		return false;
	const size_t i = index_of(s, source);
	struct fp_camera *camera = i < s->count ? s->cameras[i] : new_camera(s, source);
	if (!camera)
		return false;
	for (size_t k = 0; k < camera->count; k++) {
		if (memcmp(camera->pictures[k], picture, FP_BYTES) == 0)
			return true;
	}
	if (camera->count == FP_MAX)
		return false;
	memcpy(camera->pictures[camera->count++], picture, FP_BYTES);
	return true;
}

void fp_store_clear(struct fp_store *s, const char *source)
{
	const size_t i = index_of(s, source);
	if (i == s->count)
		return;
	free_camera(s->cameras[i]);
	memmove(&s->cameras[i], &s->cameras[i + 1], (--s->count - i) * sizeof(*s->cameras));
}

bool fp_store_remove(struct fp_store *s, const char *source, uint32_t id)
{
	const size_t i = index_of(s, source);
	struct fp_camera *camera = i < s->count ? s->cameras[i] : NULL;
	for (size_t k = 0; camera && k < camera->count; k++) {
		if (fp_id(camera->pictures[k]) != id)
			continue;
		memmove(camera->pictures[k], camera->pictures[k + 1], (--camera->count - k) * FP_BYTES);
		if (!camera->count)
			fp_store_clear(s, source);
		return true;
	}
	return false;
}
