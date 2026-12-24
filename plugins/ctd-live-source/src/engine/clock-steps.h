/*
 * RTSP: a track's timestamps corrected in the middle of the stream, without a gap in it.
 *
 * An RTSP server says now and then (a RTCP sender report per track, MediaMTX: right after the connection, then every
 * 10 s) which wall clock time a track's timestamps stand for, and FFmpeg moves the track's timestamps to it. When the
 * sender's network got better, that is a step of up to some hundred ms backward, first on one track and on the other
 * one with its own next report. The packets themselves go on without a gap, so the decoders have nothing to forget and
 * the picture must not wait for a keyframe.
 *
 * Each track gets a shift that keeps its timestamps even across such a step. A step forward takes the shift back
 * first, so a network that goes back and forth doesn't add delay with every report. Packets that got lost leave a step
 * forward as well: then the next one comes in its own time, while after a correction it seems to come early. What the two shifts differ by is
 * what the reports say about the sound and the picture belonging together: once every report due has come, the picture
 * is moved there by at most a tenth of a frame per frame, so nothing jumps and the sound is never touched.
 *
 * Only for RTSP, worker thread only. All times in ns. A step of more than 2 s back, or a picture's step back on a
 * keyframe (a new encoder starts with one), isn't taken: the caller starts over and calls clock_steps_reset.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define CLOCK_STEP_MAX_NS         2000000000ll
#define CLOCK_STEP_FORWARD_MAX_NS 1000000000ll   /* more is a discontinuity (SPEC R2) */
#define CLOCK_STEP_FORWARD_MIN_NS 40000000ll     /* less is one lost picture */
#define CLOCK_STEP_REORDER_NS     300000000ll    /* B-frames: how far a picture may lie before its neighbours */
#define CLOCK_STEP_START_NS       4000000000ull  /* the first reports come this soon after the connection */
#define CLOCK_STEP_SETTLE_FIRST   2000000000ull  /* and have all come this long after the last step they made */
#define CLOCK_STEP_SETTLE         12000000000ull /* later there is one per track every 10 s */
#define CLOCK_STEP_SLEW           10             /* a tenth of a frame per frame */
#define CLOCK_STEP_FRAME_NS       33333333ll     /* until two packets have shown it */

enum { CLOCK_STEP_VIDEO, CLOCK_STEP_AUDIO };

struct clock_steps {
	uint64_t connected_ns;
	uint64_t settled_ns; /* when the picture may move to where the reports put it; 0: no step yet */
	struct clock_step_track {
		bool seen;
		int64_t last_ns;     /* the last timestamp as it came */
		int64_t interval_ns; /* between two packets */
		int64_t shift_ns;    /* added to every timestamp */
		int64_t late_ns;     /* arrival minus shifted timestamp, averaged over some 16 packets */
		bool behind;         /* picture: stepped back, and not yet well past where it was (before_ns) */
		int64_t before_ns;
	} track[2];
};

/* A new session, or a jump the caller handles itself */
static inline void clock_steps_reset(struct clock_steps *s, uint64_t now)
{
	memset(s, 0, sizeof(*s));
	s->connected_ns = now;
}

/* When every report that belongs with this step has come. A step that comes while another one waits doesn't put that
 * off (with one every 10 s it would never be over), except right after the connection. */
static inline void clock_steps_wait(struct clock_steps *s, uint64_t now)
{
	if (now - s->connected_ns <= CLOCK_STEP_START_NS)
		s->settled_ns = now + CLOCK_STEP_SETTLE_FIRST;
	else if (now >= s->settled_ns)
		s->settled_ns = now + CLOCK_STEP_SETTLE;
}

static inline void clock_steps_arrived(struct clock_step_track *t, int64_t dts_ns, uint64_t now)
{
	t->late_ns += ((int64_t)now - dts_ns - t->shift_ns - t->late_ns) / 16;
}

/* Every packet's decode timestamp as it came. True: it went back, and that is only a correction: play on. *step_ns:
 * the correction taken here (either way), 0 for none. duration_ns: the packet's, 0 when unknown. */
static inline bool clock_steps_take(struct clock_steps *s, int track, int64_t dts_ns, int64_t duration_ns,
				    bool keyframe, uint64_t now, int64_t *step_ns)
{
	struct clock_step_track *t = &s->track[track];
	*step_ns = 0;
	if (!t->seen) {
		t->seen = true;
		t->last_ns = dts_ns;
		t->late_ns = (int64_t)now - dts_ns;
		return false;
	}
	const int64_t delta = dts_ns - t->last_ns;
	const int64_t even = track == CLOCK_STEP_AUDIO && duration_ns > 0 ? duration_ns
			     : t->interval_ns > 0                         ? t->interval_ns
									  : CLOCK_STEP_FRAME_NS;
	/* FFmpeg sorts B-frames' decode times by the times before the step: until those are past, they come unsorted */
	if (t->behind) {
		if (dts_ns > t->before_ns + CLOCK_STEP_REORDER_NS)
			t->behind = false;
		else if (delta > -CLOCK_STEP_REORDER_NS) {
			if (delta > 0)
				t->last_ns = dts_ns;
			return delta < 0;
		}
	}
	if (delta >= 0) {
		const int64_t ahead = delta - even;
		const int64_t early = t->late_ns - ((int64_t)now - dts_ns - t->shift_ns);
		t->last_ns = dts_ns;
		if (ahead > CLOCK_STEP_FORWARD_MIN_NS && delta <= CLOCK_STEP_FORWARD_MAX_NS && t->shift_ns > 0 &&
		    early > ahead / 2) {
			*step_ns = ahead < t->shift_ns ? ahead : t->shift_ns;
			t->shift_ns -= *step_ns;
			clock_steps_wait(s, now);
		} else if (delta > 0 && delta <= 200000000ll) {
			t->interval_ns = delta;
		}
		clock_steps_arrived(t, dts_ns, now);
		return false;
	}
	if (delta < -CLOCK_STEP_MAX_NS || (track == CLOCK_STEP_VIDEO && keyframe))
		return false;
	*step_ns = delta - even;
	t->shift_ns -= *step_ns;
	t->behind = track == CLOCK_STEP_VIDEO;
	t->before_ns = t->last_ns;
	t->last_ns = dts_ns;
	clock_steps_arrived(t, dts_ns, now);
	clock_steps_wait(s, now);
	return true;
}

/* What to add to this packet's timestamps. both: the session plays sound and picture. */
static inline int64_t clock_steps_shift(struct clock_steps *s, int track, bool both, uint64_t now)
{
	struct clock_step_track *video = &s->track[CLOCK_STEP_VIDEO];
	if (track == CLOCK_STEP_VIDEO && both && s->settled_ns && now >= s->settled_ns) {
		const int64_t frame = video->interval_ns > 0 ? video->interval_ns : CLOCK_STEP_FRAME_NS;
		const int64_t most = frame / CLOCK_STEP_SLEW;
		int64_t move = s->track[CLOCK_STEP_AUDIO].shift_ns - video->shift_ns;
		if (move > most)
			move = most;
		if (move < -most)
			move = -most;
		video->shift_ns += move;
	}
	return s->track[track].shift_ns;
}
