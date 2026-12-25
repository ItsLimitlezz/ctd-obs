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
#define AV_LEAD_READY_NS      20e6  /* the lag's margin: half a frame, and OBS's copy */
#define AV_LEAD_LAG_DOWN_NS   10e6  /* a picture */
#define AV_LEAD_LAG_OVER_NS   100e6 /* the lag covers pictures this much later than the least late */
#define AV_LEAD_LAG_LONG_NS   1000e6 /* the most when a whole look needed more than AV_LEAD_MAX_NS, */
#define AV_LEAD_LAG_PICTURES 27 /* and with the lead at most this many pictures: OBS drops all it holds at 30 */
#define AV_LEAD_LAG_AGAIN_NS  10000000000ull /* up again this soon after a quick way back: the network swings, */
#define AV_LEAD_LAG_CALM_NS   30000000000ull /* and for this long only a whole look brings it back, */
#define AV_LEAD_LAG_REAL_NS   50e6 /* when it was at least this much, both ways */

struct av_lead {
	uint64_t first_ns; /* the first picture on this clock; 0: none yet */
	double lead_ns;
	double rate; /* ns a second, from the last look */
	/* a group of pictures: one decision on a jump and on the lag */
	int frames;
	uint64_t group_ns;
	double least, latest, second; /* second: the second latest */
	/* the second latest of the groups before it */
	int groups;
	double seconds[AV_LEAD_START_GROUPS - 1];
	double uneven;   /* the least of these and this group's */
	bool group_done; /* with this picture */
	/* the picture's own lag */
	double lag_ns, lag_goal, lag_most;
	double lag_least; /* what every group of this look needed */
	double lag_long;  /* and of the last whole one: the most the lag may be, when more than AV_LEAD_MAX_NS */
	uint64_t lag_look_ns;
	int lag_seen;
	uint64_t lag_back_ns; /* the last quick way back */
	uint64_t lag_calm_ns; /* no quick way back before this */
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
	l->lag_least = 1e18;
}

/* The clock moved for another reason: the same lead, everything else is measured afresh */
static inline void av_lead_again(struct av_lead *l)
{
	const double lead_ns = l->lead_ns;
	av_lead_reset(l);
	l->lead_ns = lead_ns;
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

/* Every picture: puts it in its group. When the group is full, l->least and l->uneven say how late its pictures are.
 * uneven: the second latest of three groups in a row, for pictures that come unevenly. One slow keyframe is a group's
 * latest only, and a stall of the network, with everything it held back coming at once, is in two groups at most. */
static inline void av_lead_group(struct av_lead *l, uint64_t now, double late_ns)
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
	l->group_done = l->frames >= AV_LEAD_START_FRAMES && now - l->group_ns >= AV_LEAD_START_SPAN_NS;
	if (!l->group_done)
		return;
	l->frames = 0;
	l->uneven = l->second;
	for (int i = AV_LEAD_START_GROUPS - 2; i >= 0; i--) {
		if (l->seconds[i] < l->uneven)
			l->uneven = l->seconds[i];
		l->seconds[i] = i ? l->seconds[i - 1] : l->second;
	}
	if (++l->groups < AV_LEAD_START_GROUPS)
		l->uneven = -1e18;
}

/* The first seconds, a full group: how far to move the clock at once, 0 for not. All its pictures late: that is what
 * the camera takes. Pictures that come unevenly need more, room for the late ones. */
static inline double av_lead_start(struct av_lead *l, uint64_t now)
{
	const double take = l->uneven > l->least ? l->uneven : l->least;
	double jump = take > AV_LEAD_SLACK_NS - AV_LEAD_MARGIN_NS ? take + AV_LEAD_MARGIN_NS : 0.0;
	if (jump > AV_LEAD_MAX_NS - l->lead_ns)
		jump = AV_LEAD_MAX_NS - l->lead_ns;
	if (jump <= 0.0)
		return 0.0;
	/* what was measured before moves with the clock */
	for (int i = 0; i < AV_LEAD_START_GROUPS - 1; i++)
		l->seconds[i] -= jump;
	l->least -= jump;
	l->uneven -= jump;
	l->lead_ns += jump;
	l->rate = 0.0;
	/* so does the lag: the sound catches up with the picture */
	l->lag_ns = l->lag_ns > jump ? l->lag_ns - jump : 0.0;
	l->lag_goal = l->lag_goal > jump ? l->lag_goal - jump : 0.0;
	l->lag_most -= jump;
	l->lag_least -= jump;
	l->lag_long -= jump;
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
	av_lead_group(l, now, late_ns);
	if (l->group_done && now - l->first_ns < AV_LEAD_START_NS) {
		const double jump = av_lead_start(l, now);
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

static inline void av_lead_lag_look(struct av_lead *l, uint64_t now, double most)
{
	l->lag_look_ns = now;
	l->lag_most = most;
	l->lag_least = 1e18;
	l->lag_seen = 0;
}

/* The picture's own lag: how much later than its time it is given to OBS. The lead only creeps after the first seconds.
 * Until it is there (a phone's network got slower), pictures would be shown as they come, unevenly: held and skipped.
 * So all of them are shown later by the same amount, and the lag goes back as the lead brings the sound along.
 * Every picture, after av_lead_picture. room_ns: a video delay is room already. together: in a sync group, where a
 * camera only leaves the others when all its pictures come too late anyway. At most AV_LEAD_MAX_NS: a machine that can't
 * keep up. More only when a whole look needed it all the time: then no picture is there earlier anyway. */
static inline double av_lead_lag(struct av_lead *l, uint64_t now, double room_ns, bool together)
{
	l->lag_seen++;
	/* down by less than a picture lasts: no picture's time is before the last one's */
	if (l->lag_ns > l->lag_goal)
		l->lag_ns = l->lag_ns - AV_LEAD_LAG_DOWN_NS > l->lag_goal ? l->lag_ns - AV_LEAD_LAG_DOWN_NS
									  : l->lag_goal;
	if (!l->group_done)
		return l->lag_ns;
	double need = l->uneven < l->least + AV_LEAD_LAG_OVER_NS ? l->uneven : l->least + AV_LEAD_LAG_OVER_NS;
	need += AV_LEAD_READY_NS - room_ns;
	if (need < 0.0 || (together && l->least < room_ns))
		need = 0.0;
	if (need < l->lag_least)
		l->lag_least = need;
	const double cap = l->lag_long > AV_LEAD_MAX_NS ? l->lag_long : AV_LEAD_MAX_NS;
	if (need > cap)
		need = cap;
	if (need > l->lag_most)
		l->lag_most = need;
	/* A stall is over, or the network is fast again: two groups that need much less will do, no whole look. Not on a
	 * network that swings: every way up again costs a few held pictures. */
	const double two = (l->seconds[0] > l->seconds[1] ? l->seconds[0] : l->seconds[1]) + AV_LEAD_READY_NS - room_ns;
	if (l->lag_goal > 0.0 && two + AV_LEAD_LAG_OVER_NS < l->lag_goal && now >= l->lag_calm_ns) {
		const double goal = two > 0.0 ? two : 0.0;
		if (l->lag_goal - goal >= AV_LEAD_LAG_REAL_NS)
			l->lag_back_ns = now;
		l->lag_goal = goal;
		l->lag_long = 0.0;
		av_lead_lag_look(l, now, l->lag_goal);
		return l->lag_ns;
	}
	/* up at once, down to what a whole look needed */
	const bool whole = now - l->lag_look_ns >= AV_LEAD_LOOK_NS;
	if (whole) {
		const double most = (double)(now - l->lag_look_ns) / l->lag_seen * AV_LEAD_LAG_PICTURES - l->lead_ns;
		l->lag_long = l->lag_least < most ? l->lag_least : most;
		if (l->lag_long > AV_LEAD_LAG_LONG_NS)
			l->lag_long = AV_LEAD_LAG_LONG_NS;
	}
	if (whole || need > l->lag_ns) {
		l->lag_goal = l->lag_most;
		if (l->lag_goal - l->lag_ns >= AV_LEAD_LAG_REAL_NS && l->lag_back_ns &&
		    now - l->lag_back_ns < AV_LEAD_LAG_AGAIN_NS)
			l->lag_calm_ns = now + AV_LEAD_LAG_CALM_NS;
		if (l->lag_ns < l->lag_goal)
			l->lag_ns = l->lag_goal;
		av_lead_lag_look(l, now, 0.0);
	}
	return l->lag_ns;
}
