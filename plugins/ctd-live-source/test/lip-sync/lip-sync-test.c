/*
 * Lip sync on a virtual clock: a 30 fps camera whose pictures are ready some time after their sound, shown by a 30 fps
 * OBS. The sound plays exactly at its timestamps, so a picture shown after its own is late by that much.
 *   test/run-unit-tests.sh build-tests lip-sync
 */
#include "av-lead.h"
#include "obs-async-timed.h"

#include <stdbool.h>
#include <stdio.h>

#define MS    1000000ll
#define FRAME 33333333ll

static int failures;

static void check(bool ok, const char *what, double got)
{
	printf("%s %s (%.1f)\n", ok ? "ok  " : "FAIL", what, got);
	if (!ok)
		failures++;
}

static uint64_t at(const void *queue, size_t i)
{
	return ((const uint64_t *)queue)[i];
}

struct result {
	double lead_ms;     /* at the end */
	int jumps;          /* holes in the sound */
	int late_jumps;     /* of those, after the first 8 s */
	double worst_ms;    /* the furthest a picture was shown from its time, in the last 10 s */
	double change_ms;   /* the most the lead moved in one picture after the first 8 s */
	int shown, skipped; /* in the last 10 s */
};

/* decode_ms: how long after its sound a picture is ready; from slow_s on it is slow_ms. A stall: nothing for 700 ms. */
static struct result play(double decode_ms, int slow_s, double slow_ms, int stall_s, int seconds, int64_t phase)
{
	struct result r = {0};
	struct av_lead lead;
	uint64_t queue[64];
	size_t queued = 0;
	int64_t ready[4096], stamp[4096];
	const int count = seconds * 30;
	av_lead_reset(&lead);
	const int64_t start = 1000000 * MS;
	double before = 0.0;
	for (int i = 0; i < count; i++) {
		const int64_t t = start + i * FRAME;
		const bool slow = slow_s && i >= slow_s * 30;
		int64_t now = t + (int64_t)((slow ? slow_ms : decode_ms) * (double)MS);
		if (stall_s && i >= stall_s * 30 && i < stall_s * 30 + 21)
			now = start + (stall_s * 30 + 21) * FRAME;
		if (i && now < ready[i - 1])
			now = ready[i - 1];
		if (lead.rate != 0.0)
			av_lead_step(&lead, (double)FRAME / 1e9);
		const double jump = av_lead_picture(&lead, (uint64_t)now, (double)(now - t) - lead.lead_ns);
		if (jump > 0.0) {
			r.jumps++;
			if (i > 8 * 30 + 8)
				r.late_jumps++;
		}
		if (i > 8 * 30 + 8 && lead.lead_ns - before > r.change_ms * 1e6)
			r.change_ms = (lead.lead_ns - before) / 1e6;
		before = lead.lead_ns;
		ready[i] = now;
		stamp[i] = t + (int64_t)lead.lead_ns;
	}
	r.lead_ms = lead.lead_ns / 1e6;
	/* OBS */
	int next = 0;
	for (int64_t tick = start + phase; tick < start + (count - 15) * FRAME; tick += FRAME) {
		while (next < count && ready[next] <= tick && queued < 64)
			queue[queued++] = (uint64_t)stamp[next++];
		const size_t due = async_timed_due(at, queue, queued, (uint64_t)tick, FRAME / 2);
		if (!due)
			continue;
		const double off = (double)(tick - (int64_t)queue[due - 1]) / 1e6;
		if (tick > start + (count - 300) * FRAME) {
			r.shown++;
			r.skipped += (int)due - 1;
			if (off > r.worst_ms)
				r.worst_ms = off;
			if (-off > r.worst_ms)
				r.worst_ms = -off;
		}
		queued -= due;
		for (size_t k = 0; k < queued; k++)
			queue[k] = queue[k + due];
	}
	return r;
}

/* The seconds held() counts, and a stall after 3 s: nothing for this long, then all of it at once */
static int from_s = 60, to_s = 120;
static double stall_ms;
/* From 15 s on every picture comes this much later (a slower network), until until_s; the lag of its own a picture gets,
 * the most, and the most from lag_from_s on */
static double slower_ms, most_lag_ms, late_lag_ms, until_s = 1e9, lag_from_s;
/* this much of the time after 15 s, in turns of turn_s */
static double slower_part = 1.0, turn_s = 2.0;
static int fps = 30;
static int flushed; /* how often OBS threw away what it held, after from_s */
#define OBS_HOLDS 30 /* MAX_ASYNC_FRAMES in obs-source.c */
static bool with_lag = true, together;

static bool slower(int i)
{
	const double s = (double)i / fps - 15.0;
	return s >= 0.0 && s < until_s - 15.0 && s / turn_s - (int)(s / turn_s) < slower_part;
}

/* Ticks without a new picture in the last minute, for a camera whose clock starts with its first picture (no sound).
 * jitter_ms: each is up to this much later; every key_every-th takes key_ms more. Worst of a few phases.
 * lead_ms: the most lead there was at to_s. */
static int held(double jitter_ms, int key_every, double key_ms, bool with_lead, double *lead_ms)
{
	int worst = 0;
	*lead_ms = 0.0;
	most_lag_ms = late_lag_ms = 0.0;
	flushed = 0;
	const int64_t frame = 1000 * MS / fps;
	for (int phase = 0; phase < 33; phase++) {
		struct av_lead lead;
		uint64_t queue[64];
		static int64_t ready[8192], stamp[8192];
		size_t queued = 0;
		unsigned random = 12345u + (unsigned)phase;
		const int count = to_s * fps;
		const int64_t start = 1000000 * MS;
		int next = 0, none = 0;
		av_lead_reset(&lead);
		for (int i = 0; i < count; i++) {
			random = random * 1103515245u + 12345u;
			const double extra = (double)(random >> 16 & 1023) / 1023.0 * jitter_ms +
					     (key_every && i && i % key_every == 0 ? key_ms : 0.0) +
					     (slower(i) ? slower_ms : 0.0);
			const int64_t t = start + i * frame;
			int64_t now = t + (int64_t)(extra * (double)MS);
			const int64_t stall = start + 3000 * MS, over = stall + (int64_t)(stall_ms * (double)MS);
			if (now > stall && now < over)
				now = over;
			if (i && now < ready[i - 1])
				now = ready[i - 1];
			if (lead.rate != 0.0)
				av_lead_step(&lead, (double)frame / 1e9);
			if (with_lead)
				av_lead_picture(&lead, (uint64_t)now, (double)(now - t) - lead.lead_ns);
			ready[i] = now;
			stamp[i] = t + (int64_t)lead.lead_ns;
			if (with_lead && with_lag) {
				const double lag = av_lead_lag(&lead, (uint64_t)now, 0.0, together);
				stamp[i] += (int64_t)lag;
				if (lag / 1e6 > most_lag_ms)
					most_lag_ms = lag / 1e6;
				if (i >= lag_from_s * fps && lag / 1e6 > late_lag_ms)
					late_lag_ms = lag / 1e6;
			}
		}
		for (int64_t tick = start + phase * MS; tick < start + (count - 15) * frame; tick += FRAME) {
			while (next < count && ready[next] <= tick) {
				if (queued < OBS_HOLDS) {
					queue[queued++] = (uint64_t)stamp[next++];
					continue;
				}
				queued = 0;
				next++;
				if (tick > start + from_s * 1000 * MS)
					flushed++;
			}
			const size_t due = async_timed_due(at, queue, queued, (uint64_t)tick, FRAME / 2);
			if (!due && tick > start + from_s * 1000 * MS)
				none++;
			queued -= due;
			for (size_t k = 0; k < queued; k++)
				queue[k] = queue[k + due];
		}
		if (none > worst)
			worst = none;
		if (lead.lead_ns / 1e6 > *lead_ms)
			*lead_ms = lead.lead_ns / 1e6;
	}
	return worst;
}

/* Pictures that are ready early_ms early, then a second of them 800 ms late, then a few 50 ms late and early again: the lag
 * this long after the last late one */
static double left_after(double early_ms, double seconds)
{
	struct av_lead l;
	uint64_t now = 1000000 * MS;
	double lag = 0.0;
	av_lead_reset(&l);
	for (int i = 0; i < 20 * 30 + 38 + (int)(seconds * 30); i++, now += FRAME) {
		const int k = i - 20 * 30;
		const double late_ms = k < 0 || k >= 38 ? -early_ms : k < 30 ? 800 : 50;
		av_lead_picture(&l, now, late_ms * 1e6);
		lag = av_lead_lag(&l, now, 0.0, false);
	}
	return lag / 1e6;
}

int main(void)
{
	double lead;
	int n = held(3, 0, 0, false, &lead);
	check(n > 20, "(the test sees the fault: no sound, no lead, pictures held)", n);
	n = held(3, 0, 0, true, &lead);
	check(n <= 1, "a camera without sound: none held", n);
	n = held(15, 0, 0, true, &lead);
	check(n <= 1, "  nor with 15 ms of jitter", n);
	n = held(3, 60, 90, true, &lead);
	check(n <= 2, "a keyframe every 2 s that takes 90 ms more: room is made for it", n);
	check(lead >= 85 && lead <= 140, "  as much as it takes", lead);
	n = held(3, 240, 90, true, &lead);
	check(n <= 2, "  also one every 8 s", n);
	n = held(3, 900, 90, true, &lead);
	check(lead <= 60, "one slow picture every 30 s adds no delay", lead);

	from_s = 2;
	to_s = 10;
	n = held(33, 0, 0, true, &lead);
	check(n <= 3, "pictures up to 33 ms uneven: smooth from 2 s after the start", n);
	for (stall_ms = 150; stall_ms <= 750; stall_ms += 100) {
		held(3, 0, 0, true, &lead);
		check(lead <= 60, "a stall just after the start adds no delay", lead);
		check(most_lag_ms <= 20, "  nor do its pictures fall behind the sound", most_lag_ms);
	}
	stall_ms = 0;

	from_s = 15;
	to_s = 30;
	slower_ms = 110;
	with_lag = false;
	n = held(20, 0, 0, true, &lead);
	check(n > 20, "(the test sees the fault: a slower network, no lag, pictures held)", n);
	with_lag = true;
	n = held(20, 0, 0, true, &lead);
	check(n <= 12, "the network gets 110 ms slower during a show: hardly any held", n);
	check(most_lag_ms >= 90 && most_lag_ms <= 150, "  they are shown later by as much", most_lag_ms);
	together = true;
	n = held(20, 0, 0, true, &lead);
	check(n <= 12, "  in a sync group too", n);
	slower_ms = 0;
	held(33, 0, 0, true, &lead);
	check(most_lag_ms == 0, "in a sync group uneven pictures alone don't part a camera from the others",
	      most_lag_ms);
	together = false;
	held(3, 240, 120, true, &lead);
	check(most_lag_ms <= 20, "one slow keyframe doesn't put the others behind the sound", most_lag_ms);

	for (int early = 95; early <= 155; early += 60) {
		check(left_after(early, 0) == 300,
		      "a stall of a camera whose pictures come early: they are shown later", left_after(early, 0));
		check(left_after(early, 2) == 0, "  and nothing of it is left after 2 s", left_after(early, 2));
	}

	/* a network that stalls for a second, and one that stays slow: over RTMP everything comes later, nothing is lost */
	to_s = 40;
	for (fps = 30; fps <= 60; fps += 30) {
		slower_ms = 900;
		double back_ms = 0;
		for (until_s = 16; until_s < 16.5; until_s += 0.05) {
			lag_from_s = until_s + 2.9; /* the last late picture comes after 0.9 s */
			held(20, 0, 0, true, &lead);
			if (late_lag_ms > back_ms)
				back_ms = late_lag_ms;
		}
		check(most_lag_ms >= 200, "900 ms slower for a second: the pictures are shown later", most_lag_ms);
		check(back_ms <= 10, "  and with the sound again 2 s after the last late one", back_ms);

		slower_ms = 400;
		until_s = 1e9;
		from_s = 20;
		n = held(20, 0, 0, true, &lead);
		check(n <= 12, "400 ms slower for good: hardly any held after 5 s", n);
		check(flushed == 0, "  OBS throws none away", flushed);
		check(most_lag_ms >= 350 && most_lag_ms <= 420, "  they are shown later by as much", most_lag_ms);
		until_s = 25;
		lag_from_s = 28;
		from_s = 24;
		n = held(20, 0, 0, true, &lead);
		check(late_lag_ms <= 10, "  fast again: with the sound 3 s later", late_lag_ms);
		check(n <= 3 && flushed == 0, "  no picture held, OBS throws none away", n);

		slower_ms = 1500;
		until_s = 25;
		from_s = 27;
		held(3, 0, 0, true, &lead);
		check(most_lag_ms > 350 && most_lag_ms <= 27000.0 / fps, "never more than 27 pictures behind",
		      most_lag_ms);
		check(flushed == 0, "  what OBS can hold when it is fast again", flushed);
	}
	fps = 30;
	until_s = 1e9;
	slower_part = 0.6;
	slower_ms = 600;
	held(3, 0, 0, true, &lead);
	check(most_lag_ms <= 300, "slow only now and then: not more than 300 ms", most_lag_ms);
	/* 2 s slow, 2 s fast: going back in every fast stretch costs a hiccup at every slow one */
	slower_part = 0.5;
	turn_s = 4;
	slower_ms = 300;
	from_s = 15;
	n = held(10, 0, 0, true, &lead);
	check(n <= 45, "a network that swings: a hiccup once or twice, not every time", n);
	slower_part = 1.0;
	slower_ms = 60;
	from_s = 60;
	to_s = 120;
	n = held(3, 0, 0, true, &lead);
	check(n <= 1, "a minute later: none held", n);

	for (int phase = 1; phase < 33; phase += 7) {
		const struct result r = play(60, 0, 0, 0, 30, phase * MS);
		check(r.worst_ms <= 20, "pictures 60 ms behind the sound: shown at their time", r.worst_ms);
		check(r.skipped <= 1 && r.shown >= 280, "  every picture once", r.skipped);
	}
	struct result r = play(60, 0, 0, 0, 30, 5 * MS);
	check(r.lead_ms >= 80 && r.lead_ms <= 95, "sound and picture play as much later as it takes", r.lead_ms);
	check(r.jumps == 1, "one hole in the sound, at the start", r.jumps);

	r = play(-60, 0, 0, 0, 30, 5 * MS);
	check(r.jumps == 0 && r.lead_ms == 0, "pictures that are early anyway: nothing changes", r.lead_ms);

	r = play(60, 15, 110, 0, 60, 5 * MS);
	check(r.late_jumps == 0 && r.change_ms <= 0.11, "a slower machine later: no hole, only a slow move",
	      r.change_ms);
	check(r.worst_ms <= 20, "  and in time again", r.worst_ms);

	r = play(110, 9, 30, 0, 120, 5 * MS);
	check(r.lead_ms <= 80, "a faster machine later: the delay goes down again", r.lead_ms);
	check(r.worst_ms <= 20, "  and still in time", r.worst_ms);

	r = play(60, 0, 0, 12, 40, 5 * MS);
	check(r.worst_ms <= 20, "a stall of 0.7 s leaves nothing behind", r.worst_ms);

	r = play(900, 0, 0, 0, 30, 5 * MS);
	check(r.lead_ms <= 300, "never more than 300 ms", r.lead_ms);

	const uint64_t far[] = {(uint64_t)(10000 * MS)};
	check(async_timed_due(at, far, 1, (uint64_t)(1000 * MS), FRAME / 2) == 1,
	      "a time that isn't on our clock is shown at once", 1);
	const uint64_t edge[] = {(uint64_t)(1000 * MS), (uint64_t)(1000 * MS + FRAME)};
	check(async_timed_due(at, edge, 2, (uint64_t)(1000 * MS + FRAME - FRAME / 2 + 1000), FRAME / 2) == 1,
	      "a picture only just due doesn't push out the one before", 1);
	printf("%s\n", failures ? "FAILED" : "all passed");
	return failures ? 1 : 0;
}
