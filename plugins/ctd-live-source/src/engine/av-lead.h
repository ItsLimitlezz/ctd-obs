/*
 * Lip sync: sound and picture are both handed out later by as long as the pictures take.
 *
 * The clock starts with whatever comes first, mostly the sound: it is played as it arrives. A picture of the same
 * moment is ready later, by the decoder's delay (a frame with frame threads) and the decoding itself, and can only be
 * shown when it is there. So both tracks are moved later, the lead, until the pictures are ready before their time.
 *
 * In the first seconds of a new clock the lead is set at once (the sound has a short hole); after that it only moves
 * slowly, and the sound is stretched with it. It never moves by itself below what the clock started with.
 *
 * Worker thread only. ns; "late" is when a picture was ready, minus its time.
 */
#pragma once

#include <stdint.h>
#include <string.h>

#define AV_LEAD_MARGIN_NS     25e6         /* ready this long before its time: half a frame, and OBS's copy */
#define AV_LEAD_SLACK_NS      10e6         /* not worth a hole */
#define AV_LEAD_SPARE_NS      20e6         /* more than this too early for a whole look: less lead */
#define AV_LEAD_MAX_NS        300e6
#define AV_LEAD_START_NS      8000000000ull /* a RTSP server's first clock corrections are over by then */
#define AV_LEAD_START_FRAMES  8
#define AV_LEAD_LOOK_NS       3000000000ull
#define AV_LEAD_UP_NS_PER_S   3e6 /* 0.3 % */
#define AV_LEAD_DOWN_NS_PER_S 1e6
#define AV_LEAD_FAR_NS 80e6 /* this much too early: down as fast as up */

struct av_lead {
	uint64_t first_ns; /* the first picture on this clock; 0: none yet */
	double lead_ns;
	double rate; /* ns a second, from the last look */
	/* the pictures of one jump decision */
	int frames;
	double least;
	/* the pictures of one look */
	uint64_t look_ns;
	int seen, unready;
	double most;
};

/* A new clock */
static inline void av_lead_reset(struct av_lead *l)
{
	memset(l, 0, sizeof(*l));
}

static inline void av_lead_look(struct av_lead *l, uint64_t now)
{
	l->look_ns = now;
	l->seen = l->unready = 0;
	l->most = -1e18;
	l->frames = 0;
	l->least = 1e18;
}

/* Every picture. Returns how far to move the clock at once, 0 for not. */
static inline double av_lead_picture(struct av_lead *l, uint64_t now, double late_ns)
{
	if (!l->first_ns) {
		l->first_ns = now;
		av_lead_look(l, now);
	}
	if (now - l->first_ns < AV_LEAD_START_NS) {
		if (late_ns < l->least)
			l->least = late_ns;
		if (++l->frames == AV_LEAD_START_FRAMES) {
			/* the least late of them: one slow keyframe is not what the camera takes */
			double jump = l->least > AV_LEAD_SLACK_NS - AV_LEAD_MARGIN_NS ? l->least + AV_LEAD_MARGIN_NS
										      : 0.0;
			l->frames = 0;
			l->least = 1e18;
			if (jump > AV_LEAD_MAX_NS - l->lead_ns)
				jump = AV_LEAD_MAX_NS - l->lead_ns;
			if (jump > 0.0) {
				l->lead_ns += jump;
				l->rate = 0.0;
				av_lead_look(l, now);
				return jump;
			}
		}
	}
	l->seen++;
	if (late_ns > -AV_LEAD_MARGIN_NS)
		l->unready++;
	if (late_ns > l->most)
		l->most = late_ns;
	if (now - l->look_ns >= AV_LEAD_LOOK_NS) {
		l->rate = l->unready * 10 > l->seen ? AV_LEAD_UP_NS_PER_S
			  : l->most < -AV_LEAD_MARGIN_NS - AV_LEAD_SPARE_NS && l->lead_ns > 0.0
				  ? (l->most < -AV_LEAD_MARGIN_NS - AV_LEAD_FAR_NS ? -AV_LEAD_UP_NS_PER_S
										   : -AV_LEAD_DOWN_NS_PER_S)
				  : 0.0;
		l->look_ns = now;
		l->seen = l->unready = 0;
		l->most = -1e18;
	}
	return 0.0;
}

/* The slow part: how far to move the clock for the last dt seconds */
static inline double av_lead_step(struct av_lead *l, double dt)
{
	double step = l->rate * dt;
	if (l->lead_ns + step > AV_LEAD_MAX_NS)
		step = AV_LEAD_MAX_NS - l->lead_ns;
	if (l->lead_ns + step < 0.0)
		step = -l->lead_ns;
	l->lead_ns += step;
	if (step == 0.0)
		l->rate = 0.0;
	return step;
}
