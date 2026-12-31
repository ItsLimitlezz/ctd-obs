/*
 * Is a camera that was gone really back?
 *
 * When a phone's connection dies, the server between it and OBS gives up seconds later, and one last picture can come
 * through then. That is not the camera coming back: with the loss picture up, it would be an old still between two
 * cards, and "live" for as long as the hold time. So after a loss, media only counts once it has kept coming for a
 * moment; until then none of it is shown.
 *
 * Worker thread only.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define SIGNAL_BACK_AFTER_NS 200000000ull  /* it has kept coming for this long, */
#define SIGNAL_BACK_GAP_NS   1500000000ull /* never this long apart (a slow camera sends a picture a second) */

struct signal_back {
	uint64_t first_ns; /* 0: nothing has come since the loss */
	uint64_t last_ns;
};

/* the loss picture has just gone up */
static inline void signal_back_lost(struct signal_back *b)
{
	b->first_ns = b->last_ns = 0;
}

/* a picture or a sound came while the loss picture is up. true: the camera is back */
static inline bool signal_back_media(struct signal_back *b, uint64_t now)
{
	if (!b->first_ns || now - b->last_ns > SIGNAL_BACK_GAP_NS)
		b->first_ns = now;
	b->last_ns = now;
	return now - b->first_ns >= SIGNAL_BACK_AFTER_NS;
}
