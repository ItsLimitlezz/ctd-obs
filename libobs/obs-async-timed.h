/*
 * CTD: which picture of an asynchronous source is due, by its own timestamp (obs_source_set_async_timed).
 *
 * Without it, OBS shows a source's first picture when it comes and keeps that distance from then on; every time the
 * queue runs empty the distance grows. The sound is placed exactly at its timestamps, so it runs ahead of the picture.
 */
#pragma once

#include <stddef.h>
#include <stdint.h>

#define ASYNC_TIMED_FAR_NS 2000000000ULL /* further ahead than this isn't on our clock: shown at once */
#define ASYNC_TIMED_SLACK_NS 2000000ULL  /* a picture just due waits a frame rather than pushing out the one before */

/* How many of the queue's pictures, from the oldest, are due at sys_time: the last of them is shown, the ones before it
 * are skipped. 0: nothing new yet. Due is up to half a frame ahead, so a picture is never off by more than that. */
static inline size_t async_timed_due(uint64_t (*timestamp)(const void *queue, size_t i), const void *queue, size_t num,
				     uint64_t sys_time, uint64_t half_interval)
{
	const uint64_t until = sys_time + half_interval;
	size_t due = 0;
	while (due < num) {
		const uint64_t ts = timestamp(queue, due);
		if (ts > until && ts - until < ASYNC_TIMED_FAR_NS)
			break;
		if (due && ts <= until && until - ts < ASYNC_TIMED_SLACK_NS)
			break;
		due++;
	}
	return due;
}
