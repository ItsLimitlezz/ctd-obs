/*
 * RTSP timestamps corrected in the middle of the stream (src/engine/clock-steps.h): 30 fps and AAC packets on a virtual
 * clock, with the steps CTD Relay's cameras showed.
 *   test/run-unit-tests.sh build-tests clock-steps
 */
#include "clock-steps.h"

#include <stdio.h>
#include <stdlib.h>

#define MS    1000000ll
#define FRAME 33333333ll
#define SOUND 21333333ll

static int failures;

static void check(bool ok, const char *what)
{
	printf("%s %s\n", ok ? "ok  " : "FAIL", what);
	if (!ok)
		failures++;
}

struct step {
	int track;
	int64_t at_ms, by_ms;
};

struct result {
	int refused;            /* went back, and not taken as a correction */
	int64_t back_ns;        /* the furthest a shifted time went back */
	int64_t hole_ns;        /* the largest distance between two shifted times, beyond a packet's own */
	int64_t apart_ns;       /* what the picture is off the sound by at the end, as the reports have it */
	int64_t ahead_max_ns;   /* the most a track's shifted time ran ahead of the clock */
	int64_t apart_at_12_ns; /* apart_ns 12 s in */
};

/* Both tracks for some seconds; every step moves a track's own timestamps from then on. gop: frames per keyframe. */
static struct result play(const struct step *steps, int count, int seconds, int gop)
{
	struct clock_steps s;
	struct result r = {0};
	int64_t raw_step[2] = {0}, last_out[2] = {0}, next[2] = {0};
	long n[2] = {0};
	bool taken[32] = {0};
	clock_steps_reset(&s, 1000 * MS);
	while (next[0] < seconds * 1000 * MS) {
		const int track = next[0] <= next[1] ? CLOCK_STEP_VIDEO : CLOCK_STEP_AUDIO;
		const int64_t length = track == CLOCK_STEP_VIDEO ? FRAME : SOUND;
		const int64_t t = next[track];
		for (int i = 0; i < count; i++)
			if (!taken[i] && steps[i].track == track && t >= steps[i].at_ms * MS) {
				raw_step[track] += steps[i].by_ms * MS;
				taken[i] = true;
			}
		const uint64_t now = (uint64_t)(1000 * MS + t);
		const int64_t raw = 5000 * MS + t + raw_step[track];
		const bool key = track == CLOCK_STEP_AUDIO || n[track] % gop == 0;
		const int64_t before = s.track[track].last_ns;
		int64_t step;
		if (!clock_steps_take(&s, track, raw, track == CLOCK_STEP_AUDIO ? length : 0, key, now, &step) &&
		    n[track] && raw < before) {
			r.refused++;
			clock_steps_reset(&s, now); /* as the engine does */
			clock_steps_take(&s, track, raw, 0, key, now, &step);
		}
		const int64_t out = raw + clock_steps_shift(&s, track, true, now);
		if (n[track]) {
			if (last_out[track] - out > r.back_ns)
				r.back_ns = last_out[track] - out;
			if (out - last_out[track] - length > r.hole_ns)
				r.hole_ns = out - last_out[track] - length;
		}
		if (out - (5000 * MS + t) > r.ahead_max_ns)
			r.ahead_max_ns = out - (5000 * MS + t);
		last_out[track] = out;
		r.apart_ns = llabs(s.track[0].shift_ns - s.track[1].shift_ns);
		if (t <= 12000 * MS)
			r.apart_at_12_ns = r.apart_ns;
		n[track]++;
		next[track] += length;
	}
	return r;
}

#define PLAY(steps, seconds) play(steps, (int)(sizeof(steps) / sizeof(steps[0])), seconds, 1000000)

static void test_start(void)
{
	/* the first reports, right after the connection, on both tracks 1.5 s apart */
	const struct step steps[] = {{CLOCK_STEP_AUDIO, 500, -194}, {CLOCK_STEP_VIDEO, 2000, -62}};
	const struct result r = PLAY(steps, 20);
	check(r.refused == 0, "start: both steps are corrections");
	check(r.back_ns == 0 && r.hole_ns <= FRAME / 10 + MS, "start: no time goes back, no hole");
	check(r.apart_at_12_ns == 0, "start: the picture is where the reports put it, within seconds");
}

static void test_running(void)
{
	/* the phone on an improving network: the sound's report first, the picture's 2 s later */
	const struct step steps[] = {{CLOCK_STEP_AUDIO, 10000, -363},
				     {CLOCK_STEP_VIDEO, 12000, -375},
				     {CLOCK_STEP_AUDIO, 20000, -111},
				     {CLOCK_STEP_VIDEO, 22000, -21}};
	const struct result r = PLAY(steps, 60);
	check(r.refused == 0, "running: all steps are corrections");
	check(r.back_ns == 0 && r.hole_ns <= FRAME / 10 + MS, "running: no time goes back, no hole");
	check(r.apart_ns == 0, "running: sound and picture together again");
}

static void test_every_report(void)
{
	/* a small step with every report: the picture still gets there */
	struct step steps[32];
	for (int i = 0; i < 32; i++)
		steps[i] = (struct step){i % 2 ? CLOCK_STEP_VIDEO : CLOCK_STEP_AUDIO,
					 5000 + i / 2 * 10000 + i % 2 * 3000, i == 0 ? -300 : -5};
	const struct result r = play(steps, 31, 160, 1000000);
	check(r.refused == 0 && r.back_ns == 0, "a step with every report: all taken");
	check(r.apart_ns <= 20 * MS, "a step with every report: the picture still follows");
}

static void test_back_and_forth(void)
{
	/* the network gets worse and better again, over and over: the delay must not add up */
	struct step steps[24];
	for (int i = 0; i < 24; i++)
		steps[i] = (struct step){i % 2 ? CLOCK_STEP_VIDEO : CLOCK_STEP_AUDIO,
					 5000 + i / 2 * 10000 + i % 2 * 1000, i / 2 % 2 ? 300 : -300};
	const struct result r = play(steps, 24, 130, 1000000);
	check(r.refused == 0 && r.back_ns == 0, "back and forth: no time goes back");
	check(r.hole_ns <= FRAME / 10 + MS, "back and forth: no hole");
	check(r.ahead_max_ns <= 310 * MS, "back and forth: the delay doesn't add up");
}

static void test_lost_sound(void)
{
	/* after a correction: ten packets that never come leave their hole, also when the next ones come in bursts */
	struct clock_steps s;
	int64_t step, out = 0, hole = 0;
	clock_steps_reset(&s, 0);
	for (int i = 0; i < 1000; i++) {
		if (i >= 600 && i < 610)
			continue;
		const int64_t raw = i * SOUND - (i >= 300 ? 363 * MS : 0);
		const uint64_t now = (uint64_t)(1000 * MS + i * SOUND + (3 - i % 4) * SOUND);
		clock_steps_take(&s, CLOCK_STEP_AUDIO, raw, SOUND, true, now, &step);
		const int64_t shifted = raw + clock_steps_shift(&s, CLOCK_STEP_AUDIO, true, now);
		if (i && shifted - out - SOUND > hole)
			hole = shifted - out - SOUND;
		out = shifted;
	}
	check(hole == 10 * SOUND, "lost sound after a correction stays a hole");
}

static void test_not_taken(void)
{
	const struct step far[] = {{CLOCK_STEP_VIDEO, 10000, -5000}};
	check(PLAY(far, 11).refused == 1, "5 s back is a new stream");
	const struct step key[] = {{CLOCK_STEP_VIDEO, 10000, -300}};
	check(play(key, 1, 11, 1).refused == 1, "back on a keyframe is a new encoder");
	const struct step sound[] = {{CLOCK_STEP_AUDIO, 10000, -300}};
	check(PLAY(sound, 11).refused == 0, "the sound's every packet is a keyframe: a correction all the same");
	const struct step lost[] = {{CLOCK_STEP_AUDIO, 10000, 300}};
	check(PLAY(lost, 11).hole_ns >= 290 * MS, "sound that is missing stays a hole");
}

static void test_picture_only(void)
{
	struct clock_steps s;
	int64_t step;
	clock_steps_reset(&s, 0);
	clock_steps_take(&s, CLOCK_STEP_VIDEO, 1000 * MS, 0, true, 0, &step);
	clock_steps_take(&s, CLOCK_STEP_VIDEO, 1040 * MS, 0, false, 0, &step);
	check(clock_steps_take(&s, CLOCK_STEP_VIDEO, 880 * MS, 0, false, 0, &step) && step == -200 * MS,
	      "picture only: a step of 200 ms");
	check(clock_steps_shift(&s, CLOCK_STEP_VIDEO, false, 60000000000ull) == 200 * MS,
	      "picture only: it stays where it is");
}

static void test_b_frames(void)
{
	/* 300 ms back in a stream with two B-frames: decode times are the presentation times until the old ones are past */
	const int order[] = {3, 1, 2, 6, 4, 5, 9, 7, 8, 12, 10, 11};
	struct clock_steps s;
	int64_t step;
	int steps = 0;
	bool all = true;
	clock_steps_reset(&s, 0);
	for (int i = 0; i < 30; i++)
		clock_steps_take(&s, CLOCK_STEP_VIDEO, i * FRAME, 0, i == 0, (uint64_t)(i * FRAME), &step);
	int64_t last = 29 * FRAME;
	for (int i = 0; i < 12; i++) {
		const int64_t dts = (29 + order[i]) * FRAME - 300 * MS;
		const bool taken = clock_steps_take(&s, CLOCK_STEP_VIDEO, dts, 0, false, 0, &step);
		if (dts < last && !taken)
			all = false;
		last = dts;
		steps += step != 0;
	}
	check(all && steps == 1, "B-frames: one step, and nothing after it is a jump");
	check(s.track[0].shift_ns > 150 * MS && s.track[0].shift_ns <= 300 * MS, "B-frames: the step is about right");
}

int main(void)
{
	test_start();
	test_running();
	test_every_report();
	test_back_and_forth();
	test_lost_sound();
	test_not_taken();
	test_picture_only();
	test_b_frames();
	printf("%s\n", failures ? "FAILED" : "all passed");
	return failures ? 1 : 0;
}
