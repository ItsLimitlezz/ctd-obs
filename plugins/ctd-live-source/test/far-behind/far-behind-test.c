/*
 * Sound over a network that gets slower and faster again, on a virtual clock: 48 kHz, 1024 samples at a time, for an OBS
 * that drops what comes more than 960 ms after its time.
 *   test/run-unit-tests.sh build-tests far-behind
 */
#include "far-behind.h"

#include <stdio.h>

#define SOUND_NS 21333333.0
#define LEAD_NS  100e6 /* lip sync: everything plays this much later than it comes */
#define FROM_S   20.0

static int failures;

static void check(bool ok, const char *what, double got)
{
	printf("%s %s (%.1f)\n", ok ? "ok  " : "FAIL", what, got);
	if (!ok)
		failures++;
}

struct network {
	double slower_ms, until_s; /* this much slower from FROM_S to until_s, */
	double turn_s;             /* and in turns of this long */
	double jitter_ms;          /* each up to this much later */
	double grows_ms_per_s;     /* gets this much slower every second, up to slower_ms */
	double phase_s;            /* starts this much later */
	double stall_ms, faster;   /* nothing for this long, then what waited comes this much faster than it plays */
};

struct result {
	double unheard_s; /* dropped by OBS */
	int later, back;
	double end_ms;   /* how much later it plays than at the start */
	double most_ms;  /* the most */
	double early_ms; /* the longest a sound waited for its time after FROM_S */
};

static struct result play(struct network n, double seconds)
{
	struct result r = {0};
	struct far_behind far = {0};
	double offset = LEAD_NS, came = 0.0;
	unsigned random = 12345;
	const double start = 1e15;
	for (int i = 0; i * SOUND_NS < seconds * 1e9; i++) {
		const double t = i * SOUND_NS, s = t / 1e9 - n.phase_s;
		random = random * 1103515245u + 12345u;
		double late = (double)(random >> 16 & 1023) / 1023.0 * n.jitter_ms;
		if (s >= FROM_S && s < n.until_s && (n.turn_s <= 0.0 || (int)((s - FROM_S) / n.turn_s) % 2 == 0)) {
			const double grown = (s - FROM_S) * n.grows_ms_per_s;
			late += n.grows_ms_per_s > 0.0 && grown < n.slower_ms ? grown : n.slower_ms;
		}
		double now = t + late * 1e6;
		if (n.stall_ms > 0.0 && s >= FROM_S) {
			const double from = (FROM_S + n.phase_s) * 1e9, first = from + n.stall_ms * 1e6;
			const double waited = first + (t - from) / n.faster;
			if (now < waited)
				now = waited;
		}
		if (now < came)
			now = came;
		came = now;
		const double move = far_behind_sound(&far, (uint64_t)(start + now), now - t - offset, LEAD_NS);
		offset += move;
		r.later += move > 0.0;
		r.back += move < 0.0;
		const double behind = now - t - offset;
		if (behind > 960e6)
			r.unheard_s += SOUND_NS / 1e9;
		if (s > FROM_S && -behind / 1e6 > r.early_ms)
			r.early_ms = -behind / 1e6;
		if ((offset - LEAD_NS) / 1e6 > r.most_ms)
			r.most_ms = (offset - LEAD_NS) / 1e6;
	}
	r.end_ms = (offset - LEAD_NS) / 1e6;
	return r;
}

int main(void)
{
	struct result r = play((struct network){.jitter_ms = 60}, 120);
	check(!r.later && !r.back, "an ordinary network: the clock stays", r.later + r.back);

	double worst = 0.0;
	for (int k = 0; k < 10; k++) {
		r = play((struct network){.slower_ms = 1500, .until_s = 32, .jitter_ms = 20, .phase_s = k / 10.0}, 60);
		if (r.later != 1 || r.unheard_s > worst)
			worst = r.later != 1 ? 99.0 : r.unheard_s;
	}
	check(worst < 2.2, "1500 ms slower for 12 s: the sound is back in 2.2 s", worst);
	check(r.back == 1 && r.end_ms < 60 && r.end_ms > -60, "and it is live again after it", r.end_ms);

	r = play((struct network){.slower_ms = 2500, .until_s = 32, .jitter_ms = 20}, 60);
	check(r.later == 1 && r.back == 1 && r.unheard_s < 2.6 && r.end_ms < 60, "2500 ms slower: the same",
	      r.unheard_s);

	r = play((struct network){.slower_ms = 1000, .until_s = 32, .jitter_ms = 20}, 60);
	check(r.later == 1 && r.back == 1 && r.end_ms < 60, "1000 ms slower: the same, or the sound stays ahead",
	      r.later);
	r = play((struct network){.slower_ms = 600, .until_s = 32, .jitter_ms = 60}, 60);
	check(!r.later && r.unheard_s == 0.0, "600 ms slower: lip sync does it, the clock stays", r.later);

	r = play((struct network){.slower_ms = 750, .until_s = 50, .jitter_ms = 500}, 80);
	check(r.later >= 1 && r.unheard_s < 2.3, "750 ms slower and uneven: some is too late, so it moves",
	      r.unheard_s);

	r = play((struct network){.slower_ms = 2500, .until_s = 60, .jitter_ms = 20, .grows_ms_per_s = 100}, 90);
	check(r.unheard_s < 3.0, "slower by 100 ms every second: the sound hardly stops", r.unheard_s);
	check(r.end_ms < 220, "and it is live again after it", r.end_ms);

	r = play((struct network){.stall_ms = 1500, .faster = 50, .jitter_ms = 20}, 60);
	check(!r.later, "a stall of 1.5 s, then all of it at once: the clock stays", r.later);
	r = play((struct network){.stall_ms = 1500, .faster = 1.5, .jitter_ms = 20}, 60);
	check(!r.later, "a stall of 1.5 s, then half as fast again: the clock stays", r.later);
	r = play((struct network){.stall_ms = 2500, .faster = 1.6, .jitter_ms = 20}, 60);
	check(!r.later, "a stall of 2.5 s that is made up for in 4 s: the clock stays", r.later);

	r = play((struct network){.stall_ms = 2300, .faster = 1.05, .jitter_ms = 20}, 120);
	check(r.later == 1 && r.unheard_s < 3.2, "a stall of 2.3 s, then 5 % too fast: the sound is back", r.unheard_s);
	check(r.back >= 1 && r.back <= 3 && r.end_ms < 220, "live again in at most three steps", r.back);
	check(r.early_ms < 1300, "and never far more waiting than the queue holds", r.early_ms);

	r = play((struct network){.slower_ms = 1500, .until_s = 80, .turn_s = 5, .jitter_ms = 20}, 140);
	check(r.later + r.back <= 6, "swings, 5 s slow and 5 s fast, for a minute: few moves", r.later + r.back);
	check(r.unheard_s < 8.0, "and the sound stays most of the time (OBS alone: 30 s without)", r.unheard_s);
	check(r.end_ms < 60, "live again after it", r.end_ms);

	return failures ? 1 : 0;
}
