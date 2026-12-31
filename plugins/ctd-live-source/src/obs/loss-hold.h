/*
 * A camera on program lost its signal and the failover is about to leave it: its last picture stays until the backup is
 * on, instead of the "signal lost" card for the seconds in between. When the failover hasn't left it by then, the card
 * comes after all. Once per loss. The engine's thread only.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>

struct loss_hold {
	bool asked;        /* this loss was looked at */
	uint64_t until_ns; /* 0: not holding */
};

static inline void loss_hold_live(struct loss_hold *h)
{
	h->asked = false;
	h->until_ns = 0;
}

/* The card is due. `leaves_in_ms`: failover_leaves_in_ms, only looked at the first time in a loss. true: not now */
static inline bool loss_hold_card(struct loss_hold *h, int leaves_in_ms, uint64_t now)
{
	if (!h->asked) {
		h->asked = true;
		h->until_ns = leaves_in_ms > 0 ? now + (uint64_t)leaves_in_ms * 1000000ull : 0;
	}
	return h->until_ns != 0 && now < h->until_ns;
}

/* true once: the failover has had its time, so the card goes up now */
static inline bool loss_hold_over(struct loss_hold *h, uint64_t now)
{
	if (!h->until_ns || now < h->until_ns)
		return false;
	h->until_ns = 0;
	return true;
}
