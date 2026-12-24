/*
 * Lip sync's lead isn't drift (clock-steps-e2e.sh): the engine's own clock with the smallest drift cap, 100 ms, on a
 * virtual clock. Pictures are ready 90 ms after their sound, so both play 115 ms later and the sound comes in that
 * early. The clock must not take that for a jump and start over. Includes engine.c for its clock.
 */
#include "engine.c"

int main(void)
{
	struct live_clock clock = {.soft = true};
	const int64_t frame = 33333333, cap = 100000000;
	int snaps = 0, jumps = 0;
	for (int i = 0; i < 900; i++) {
		const int64_t t = 1000000000000ll + i * frame;
		int64_t late;
		bool snapped;
		live_clock_stamp(&clock, (uint64_t)t, i * frame, cap, &late, &snapped); /* the sound */
		snaps += snapped;
		const uint64_t ready = (uint64_t)(t + 90000000 - 2 * frame); /* the picture before last */
		if (i < 2)
			continue;
		live_clock_stamp(&clock, ready, (i - 2) * frame, cap, &late, &snapped);
		snaps += snapped;
		const double jump = av_lead_picture(&clock.lead, ready, (double)late);
		if (jump > 0.0) {
			live_clock_move(&clock, jump);
			jumps++;
		}
	}
	printf("snaps=%d jumps=%d lead_ms=%.0f\n", snaps, jumps, clock.lead.lead_ns / 1e6);
	return snaps == 0 && jumps == 1 && clock.lead.lead_ns > 95e6 && clock.lead.lead_ns < 120e6 ? 0 : 1;
}
