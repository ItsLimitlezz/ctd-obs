/*
 * After a loss, on a virtual clock: which picture says that the camera is back (src/engine/signal-back.h), and when the
 * "signal lost" card goes up while the failover is about to leave the camera (src/obs/loss-hold.h).
 *   test/run-unit-tests.sh build-tests signal-back
 */
#include "loss-hold.h"
#include "signal-back.h"

#include <stdio.h>

#define MS 1000000ull

static int failures;

static void check(bool ok, const char *what)
{
	printf("%s %s\n", ok ? "ok  " : "FAIL", what);
	if (!ok)
		failures++;
}

/* pictures every `every_ms` from `from_ms` on: when the camera is back, or 0 */
static uint64_t back_at(struct signal_back *b, uint64_t from_ms, uint64_t every_ms, int pictures)
{
	for (int i = 0; i < pictures; i++) {
		const uint64_t at = from_ms + every_ms * (uint64_t)i;
		if (signal_back_media(b, at * MS))
			return at;
	}
	return 0;
}

int main(void)
{
	struct signal_back b;
	signal_back_lost(&b);
	check(!back_at(&b, 5000, 1, 1), "one late picture is not the camera coming back");
	check(!back_at(&b, 7000, 1, 1), "nor is another one, 2 s later");
	check(!back_at(&b, 9000, 2, 30), "nor what a server had waiting, all at once");
	signal_back_lost(&b);
	check(back_at(&b, 5000, 33, 100) == 5231, "30 pictures a second: back after 0.2 s");
	signal_back_lost(&b);
	check(back_at(&b, 5000, 1000, 5) == 6000, "a picture a second: back with the second one");
	signal_back_lost(&b);
	back_at(&b, 5000, 33, 3);
	signal_back_lost(&b);
	check(!back_at(&b, 5300, 1, 1), "a new loss starts over");

	struct loss_hold h = {0};
	check(!loss_hold_card(&h, 0, 1000 * MS) && !loss_hold_over(&h, 9000 * MS), "no failover: the card at once");
	loss_hold_live(&h);
	check(loss_hold_card(&h, 5000, 1000 * MS), "the failover is about to leave: no card yet");
	check(loss_hold_card(&h, 0, 3000 * MS), "also when it is asked for again (another card was chosen)");
	check(!loss_hold_over(&h, 5999 * MS), "and none until the failover has had its time");
	check(loss_hold_over(&h, 6000 * MS) && !loss_hold_over(&h, 6001 * MS), "then the card, once");
	check(!loss_hold_card(&h, 5000, 7000 * MS), "it doesn't go away again in the same loss");
	loss_hold_live(&h);
	check(loss_hold_card(&h, 5000, 20000 * MS), "the next loss is looked at afresh");
	return failures ? 1 : 0;
}
