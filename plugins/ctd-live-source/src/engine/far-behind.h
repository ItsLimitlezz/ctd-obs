/*
 * A camera whose network got so slow that everything comes about a second late, and stays that late.
 *
 * OBS takes sound up to 960 ms after its time and drops what comes later: the camera has no sound. Before that, from
 * about 700 ms, the pictures are later than OBS can hold them (av-lead.h), so they stutter, and the sound stays that far
 * ahead of them. The clock's own limit (drift_cap_ms) is higher. So when it stays like that, sound and picture both move
 * later, once; and back when the network is fast again, or the camera would stay behind.
 *
 * Not while the camera catches up after a stall: it is on time again soon. And not back at once on a network that swings:
 * every way costs a piece of the sound.
 *
 * Worker thread only. ns; "late" is when a sound arrived, minus its time; with the lead (av-lead.h) added it is how far
 * behind the network is.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define FAR_BEHIND_LIMIT_NS  700e6 /* some of the sound later than this, */
#define FAR_BEHIND_ALL_NS    500e6 /* and all of it at least this late */
#define FAR_BEHIND_LOOK_NS   1000000000ull
#define FAR_BEHIND_SOUNDS    8
#define FAR_BEHIND_SOON      3.0    /* catching up: at this rate it is below the limit in this many looks */
#define FAR_BEHIND_BACK_NS   200e6  /* everything this much too early: back, */
#define FAR_BEHIND_STEADY_NS 30e6   /* when it isn't still getting earlier, */
#define FAR_BEHIND_MOST_NS   1000e6 /* or already this much: the queue has room for little more */
#define FAR_BEHIND_AGAIN_NS  10000000000ull /* later again this soon after a way back: the network swings, */
#define FAR_BEHIND_CALM_NS   30000000000ull /* and it stays there for this long */

struct far_behind {
	/* this look */
	uint64_t look_ns;
	int seen;
	double least, most;
	/* the one before it */
	bool before;
	double least_before, most_before;
	bool moved;       /* later than the camera's first clock */
	uint64_t back_ns; /* the last way back */
	uint64_t calm_ns; /* no way back before this */
};

static inline void far_behind_look(struct far_behind *b)
{
	b->seen = 0;
	b->before = false;
}

/* Every sound (every picture of a camera without any). Returns how far to move the clock: above 0 later, below 0 back,
 * 0 for not. */
static inline double far_behind_sound(struct far_behind *b, uint64_t now, double late_ns, double lead_ns)
{
	const double behind = late_ns + lead_ns;
	if (!b->seen++) {
		b->look_ns = now;
		b->least = b->most = behind;
	}
	if (behind < b->least)
		b->least = behind;
	if (behind > b->most)
		b->most = behind;
	if (now - b->look_ns < FAR_BEHIND_LOOK_NS || b->seen < FAR_BEHIND_SOUNDS)
		return 0.0;

	double move = 0.0;
	if (b->before && b->least > FAR_BEHIND_ALL_NS && b->least_before > FAR_BEHIND_ALL_NS) {
		const double better = b->least_before > b->least ? b->least_before - b->least : 0.0;
		if (b->most - lead_ns - better * FAR_BEHIND_SOON > FAR_BEHIND_LIMIT_NS)
			move = b->least;
	} else if (b->before && b->moved && now >= b->calm_ns && b->most < -FAR_BEHIND_BACK_NS &&
		   b->most_before < -FAR_BEHIND_BACK_NS &&
		   (b->most > b->most_before - FAR_BEHIND_STEADY_NS || b->most < -FAR_BEHIND_MOST_NS)) {
		move = b->most;
	}
	b->least_before = b->least;
	b->most_before = b->most;
	b->before = true;
	b->seen = 0;
	if (move > 0.0) {
		if (b->back_ns && now - b->back_ns < FAR_BEHIND_AGAIN_NS)
			b->calm_ns = now + FAR_BEHIND_CALM_NS;
		b->moved = true;
		b->before = false;
	} else if (move < 0.0) {
		b->back_ns = now;
		b->before = false;
	}
	return move;
}
