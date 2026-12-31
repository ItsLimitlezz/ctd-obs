/*
 * Looks at cameras for the failover: is one of a camera's failure pictures (failure-picture.h) on it right now, and,
 * for capture cards and other devices, which have no CTD engine behind them, its colour bars and frozen picture.
 *
 * It runs on OBS's graphics thread. A shown camera that has failure pictures is looked at on every video frame: drawn
 * small on the graphics card, and read back when the next frame is drawn, so nothing waits for the graphics card. A
 * failure picture is therefore known one frame after it first showed. Everything else is looked at about twice a second.
 */

#pragma once

#include "failure-picture.h"

#include <obs.h>

#ifdef __cplusplus
extern "C" {
#endif

struct fp_watch {
	obs_source_t *source;           /* a weak reference is kept */
	const struct fp_camera *camera; /* its failure pictures (copied), or NULL */
};

struct fp_seen {
	bool matches;          /* a failure picture is on it */
	long frozen_ms;        /* how long its picture has been the same to the last bit */
	uint8_t luma[16 * 16]; /* for fo_grid_is_bars */
};

/* found: called on the graphics thread the moment a failure picture appears on a camera. It must not wait. */
void failure_probe_start(void (*found)(void));
void failure_probe_stop(void);
/* The cameras to look at from the next frame on, in place of the ones before. Any thread but the graphics thread. */
void failure_probe_watch(const struct fp_watch *list, size_t count);
/* What was last seen of one. false: it isn't watched, has no picture, or wasn't looked at yet. */
bool failure_probe_seen(obs_source_t *source, struct fp_seen *out);

/* One look now, watched or not, waiting for the graphics card: to save what a camera shows, and for the settings.
 * Any thread but the graphics thread. false: it has no picture. */
bool failure_probe_look(obs_source_t *source, uint8_t picture[FP_BYTES], uint8_t luma[16 * 16]);

#ifdef __cplusplus
}
#endif
