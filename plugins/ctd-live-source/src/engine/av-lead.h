/*
 * Lip sync: sound and picture are both handed out later by as long as the pictures take.
 *
 * The clock starts with whatever comes first, mostly the sound: it is played as it arrives. A picture of the same
 * moment is ready later, by the decoder's delay (a frame with frame threads) and the decoding itself, and can only be
 * shown when it is there. So both tracks are moved later, the lead, until the pictures are ready before their time.
 *
 * In the first seconds of a new clock the lead is set at once (the sound has a short hole); after that it only moves
 * slowly, and the sound is stretched with it. It never moves by itself below what the clock started with. A camera
 * without sound gets a lead as well: OBS shows pictures at their times, and one that is ready just then is held or
 * skipped.
 *
 * Worker thread only. ns; "late" is when a picture was ready, minus its time.
 */
#pragma once

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#define AV_LEAD_MARGIN_NS     25e6         /* ready this long before its time: half a frame, and OBS's copy */
#define AV_LEAD_SLACK_NS      10e6         /* not worth a hole */
#define AV_LEAD_SPARE_NS      20e6         /* more than this too early for a whole look: less lead */
#define AV_LEAD_MAX_NS        300e6
#define AV_LEAD_START_NS      8000000000ull /* a RTSP server's first clock corrections are over by then */
#define AV_LEAD_START_FRAMES  8            /* a group: this many pictures, */
#define AV_LEAD_START_SPAN_NS 200000000ull /* and at least this long */
#define AV_LEAD_START_GROUPS  3
#define AV_LEAD_LOOK_NS       3000000000ull
#define AV_LEAD_LOOKS         4 /* a keyframe up to 9 s apart is seen as coming back */
#define AV_LEAD_UP_NS_PER_S   3e6 /* 0.3 % */
#define AV_LEAD_DOWN_NS_PER_S 1e6
#define AV_LEAD_FAR_NS 80e6 /* this much too early: down as fast as up */

struct av_lead {
	uint64_t first_ns; /* the first picture on this clock; 0: none yet */
	double lead_ns;
	double rate; /* ns a second, from the last look */
	/* the group of pictures of one jump decision */
	int frames;
	uint64_t group_ns;
	double least, latest, second; /* second: the second latest */
	/* the second latest of the groups before it */
	int groups;
	double seconds[AV_LEAD_START_GROUPS - 1];
	/* the pictures of one look */
	uint64_t look_ns;
	int seen, unready;
	double most;
	/* the looks before it */
	int looks, since_unready;
	double before[AV_LEAD_LOOKS - 1];
};

/* A new clock */
static inline void av_lead_reset(struct av_lead *l)
{
	memset(l, 0, sizeof(*l));
	l->since_unready = AV_LEAD_LOOKS;
}

static inline void av_lead_look(struct av_lead *l, uint64_t now)
{
	l->look_ns = now;
	l->seen = l->unready = 0;
	l->most = -1e18;
	l->frames = 0;
	l->looks = 0;
	l->since_unready = AV_LEAD_LOOKS;
	for (int i = 0; i < AV_LEAD_LOOKS - 1; i++)
		l->before[i] = -1e18;
}

/* The first seconds, every picture: how far to move the clock at once, 0 for not.
 * All pictures of a group late: that is what the camera takes. Pictures that come unevenly need more, room for the late
 * ones: as much as the second latest of three groups in a row. One slow keyframe is a group's latest only, and a stall
 * of the network, with everything it held back coming at once, is in two groups at most. */
static inline double av_lead_start(struct av_lead *l, uint64_t now, double late_ns)
{
	if (!l->frames++) {
		l->group_ns = now;
		l->least = 1e18;
		l->latest = l->second = -1e18;
	}
	if (late_ns < l->least)
		l->least = late_ns;
	if (late_ns > l->latest) {
		l->second = l->latest;
		l->latest = late_ns;
	} else if (late_ns > l->second) {
		l->second = late_ns;
	}
	if (l->frames < AV_LEAD_START_FRAMES || now - l->group_ns < AV_LEAD_START_SPAN_NS)
		return 0.0;
	l->frames = 0;
	double uneven = l->second;
	for (int i = AV_LEAD_START_GROUPS - 2; i >= 0; i--) {
		if (l->seconds[i] < uneven)
			uneven = l->seconds[i];
		l->seconds[i] = i ? l->seconds[i - 1] : l->second;
	}
	const double take = ++l->groups >= AV_LEAD_START_GROUPS && uneven > l->least ? uneven : l->least;
	double jump = take > AV_LEAD_SLACK_NS - AV_LEAD_MARGIN_NS ? take + AV_LEAD_MARGIN_NS : 0.0;
	if (jump > AV_LEAD_MAX_NS - l->lead_ns)
		jump = AV_LEAD_MAX_NS - l->lead_ns;
	if (jump <= 0.0)
		return 0.0;
	/* what was measured before moves with the clock */
	for (int i = 0; i < AV_LEAD_START_GROUPS - 1; i++)
		l->seconds[i] -= jump;
	l->lead_ns += jump;
	l->rate = 0.0;
	av_lead_look(l, now);
	return jump;
}

/* Every picture. Returns how far to move the clock at once, 0 for not. */
static inline double av_lead_picture(struct av_lead *l, uint64_t now, double late_ns)
{
	if (!l->first_ns) {
		l->first_ns = now;
		av_lead_look(l, now);
	}
	if (now - l->first_ns < AV_LEAD_START_NS) {
		const double jump = av_lead_start(l, now, late_ns);
		if (jump > 0.0)
			return jump;
	}
	l->seen++;
	if (late_ns > -AV_LEAD_MARGIN_NS)
		l->unready++;
	if (late_ns > l->most)
		l->most = late_ns;
	if (now - l->look_ns >= AV_LEAD_LOOK_NS) {
		/* many, or a few that come back look after look: a slow keyframe every few seconds */
		const bool often = l->unready * 10 > l->seen || (l->unready && l->since_unready < AV_LEAD_LOOKS);
		l->since_unready = l->unready ? 1 : l->since_unready + 1;
		/* room to spare only when the slowest picture of all the last looks says so */
		double most = l->most;
		for (int i = AV_LEAD_LOOKS - 2; i >= 0; i--) {
			if (l->before[i] > most)
				most = l->before[i];
			l->before[i] = i ? l->before[i - 1] : l->most;
		}
		l->rate = 0.0;
		if (often)
			l->rate = AV_LEAD_UP_NS_PER_S;
		else if (++l->looks >= AV_LEAD_LOOKS && l->lead_ns > 0.0 &&
			 most < -AV_LEAD_MARGIN_NS - AV_LEAD_SPARE_NS)
			l->rate = most < -AV_LEAD_MARGIN_NS - AV_LEAD_FAR_NS ? -AV_LEAD_UP_NS_PER_S
									     : -AV_LEAD_DOWN_NS_PER_S;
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
