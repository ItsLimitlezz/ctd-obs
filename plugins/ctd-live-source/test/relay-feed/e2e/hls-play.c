/*
 * hls-e2e.sh's player: the CTD Live engine in its open_url mode (what the CTD Relay Feed source uses) against
 * relay_stub.py. Plays URL for SECONDS with "Authorization: Bearer TOKEN", then prints what it got:
 *   video=<frames> audio=<frames> early_max_ms=<how far ahead of its time a picture was handed out, at most>
 *   still_max_ms=<the longest time between two pictures, after the first 30> unready=<per cent of the pictures handed
 *   out too late for OBS to show them at their time, after 3 s> back=<pictures and sounds whose time went
 *   back> size=<w>x<h> state=<last engine state> attempts=<open_url calls>
 * Exit 0 when it played (video and audio frames arrived), 1 otherwise.
 *
 * unheard_ms=<how much sound was handed out so late that OBS drops it (960 ms)> behind_ms=<how late the last sound came>
 *
 * An rtsp:// URL (a Relay rtspReadUrl, supervised-e2e.sh) is checked with rf_rtsp_check as the CTD Relay Feed source
 * does and read over RTSP/TCP, its password in the URL's user info (TOKEN is ignored then).
 *
 * With a fourth argument, "nofill", gaps in the sound aren't filled. holes=<times a sound didn't start where the one
 * before it ended, within half a second after lip sync moved it; a server correcting its clock forward leaves one too>.
 *
 * With a fourth argument, "wake", the first attempt goes to a server that never answers and asks for a 15 s wait, and
 * ctd_engine_reconnect_now comes in the middle of it (CTD Relay says that the camera started). woken_ms=<how long
 * after that the next attempt began, -1 for none> is printed first.
 */

#include "engine.h"
#include "relay-feed-core.h"

#include <libavutil/log.h>

#include <arpa/inet.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static const char *url_arg, *token_arg;
static long video_frames, audio_frames, early_max_ns, width, height, attempts;
static uint64_t last_picture_ns, last_video_ts, last_audio_ts;
static long still_max_ns, back, unready, unready_of;
static uint64_t first_picture_ns, sound_end_ts;
static uint64_t moved_ns; /* lip sync moved the sound */
static long holes;
static double unheard_ms, behind_ms;
static enum ctd_feed_state last_state;
static int silent_port; /* "wake": a server that never answers */
static uint64_t second_attempt_ns;

static uint64_t now_ns(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

/* A picture's or a sound's time is before the last one's */
static void went_back(const char *what, uint64_t last_ts, uint64_t timestamp_ns)
{
	back++;
	fprintf(stderr, "player: a %s went back in time by %.1f ms, %.0f ms after its time\n", what,
		(double)(last_ts - timestamp_ns) / 1e6, ((double)now_ns() - (double)timestamp_ns) / 1e6);
}

static bool on_video(void *opaque, const AVFrame *picture, uint64_t timestamp_ns)
{
	(void)opaque;
	const uint64_t now = now_ns();
	const int64_t early = (int64_t)timestamp_ns - (int64_t)now;
	if (video_frames > 30 && (long)(now - last_picture_ns) > still_max_ns)
		still_max_ns = (long)(now - last_picture_ns);
	last_picture_ns = now;
	if (!first_picture_ns)
		first_picture_ns = now;
	if (now - first_picture_ns > 3000000000ull) {
		unready_of++;
		if (early < 16000000) /* half a frame at 30 fps */
			unready++;
	}
	if (timestamp_ns < last_video_ts)
		went_back("picture", last_video_ts, timestamp_ns);
	last_video_ts = timestamp_ns;
	if (early > early_max_ns && video_frames > 30) /* after the start */
		early_max_ns = early;
	video_frames++;
	width = picture->width;
	height = picture->height;
	return true;
}

static void on_audio(void *opaque, const float *const planes[2], int frames, uint64_t timestamp_ns)
{
	(void)opaque;
	(void)planes;
	behind_ms = ((double)now_ns() - (double)timestamp_ns) / 1e6;
	if (behind_ms > 960.0)
		unheard_ms += (double)frames / 48.0;
	if (timestamp_ns + 21333333 <
	    last_audio_ts) /* a server moves its clock by less than one sound: OBS joins them */
		went_back("sound", last_audio_ts, timestamp_ns);
	last_audio_ts = timestamp_ns;
	if (sound_end_ts && timestamp_ns > sound_end_ts + 5000000 && moved_ns && now_ns() - moved_ns < 500000000ull)
		holes++;
	sound_end_ts = timestamp_ns + (uint64_t)frames * 1000000000ull / 48000;
	audio_frames += frames;
}

static void on_state(void *opaque, enum ctd_feed_state state)
{
	(void)opaque;
	last_state = state;
}

static void on_log(void *opaque, enum ctd_log_level level, const char *message)
{
	(void)opaque;
	if (strstr(message, "lip sync:"))
		moved_ns = now_ns();
	if (level <= CTD_LOG_INFO)
		fprintf(stderr, "engine: %s\n", message);
}

static bool on_open_url(void *opaque, unsigned failures, char *url, size_t url_size, char *headers, size_t headers_size,
			int *wait_ms)
{
	(void)opaque;
	(void)failures;
	attempts++;
	if (attempts == 2)
		second_attempt_ns = now_ns();
	if (attempts == 1 && silent_port) {
		snprintf(url, url_size, "http://127.0.0.1:%d/live.m3u8", silent_port);
		headers[0] = '\0';
		*wait_ms = 15000;
		return true;
	}
	if (strncmp(url_arg, "rtsp://", 7) == 0) {
		if (!rf_rtsp_check(url_arg, NULL, 0))
			return false;
		snprintf(url, url_size, "%s", url_arg);
		headers[0] = '\0';
		return true;
	}
	snprintf(url, url_size, "%s", url_arg);
	snprintf(headers, headers_size, "Authorization: Bearer %s\r\n", token_arg);
	*wait_ms = 500;
	return true;
}

/* Listens and never accepts: a connection opens, and no answer ever comes. */
static int listen_silently(void)
{
	const int fd = socket(AF_INET, SOCK_STREAM, 0);
	struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
	socklen_t size = sizeof(at);
	if (fd < 0 || bind(fd, (struct sockaddr *)&at, sizeof(at)) != 0 || listen(fd, 8) != 0 ||
	    getsockname(fd, (struct sockaddr *)&at, &size) != 0)
		return 0;
	return ntohs(at.sin_port);
}

static void *run(void *engine)
{
	ctd_engine_run(engine);
	return NULL;
}

int main(int argc, char **argv)
{
	if (argc < 4) {
		fprintf(stderr, "usage: hls-play URL TOKEN SECONDS [wake|nofill]\n");
		return 2;
	}
	av_log_set_level(AV_LOG_ERROR);
	url_arg = argv[1];
	token_arg = argv[2];
	const int seconds = atoi(argv[3]);
	const bool wake = argc > 4 && strcmp(argv[4], "wake") == 0;
	if (wake && !(silent_port = listen_silently()))
		return 2;
	const struct ctd_engine_config config = {.path = "",
						 .drift_cap_ms = 3000,
						 .reconnect_s = 1,
						 .stall_s = 6,
						 .decoder = CTD_DECODER_SOFTWARE,
						 .pace = true};
	const struct ctd_engine_callbacks cb = {.now_ns = now_ns,
						.video = on_video,
						.audio = on_audio,
						.state = on_state,
						.log = on_log,
						.open_url = on_open_url};
	struct ctd_engine *engine = ctd_engine_create(&config, &cb);
	if (!engine)
		return 2;
	ctd_engine_set_delay(engine, 0, 0, 256);
	if (argc > 4 && strcmp(argv[4], "nofill") == 0)
		ctd_engine_set_audio_repair(engine, CTD_CHANNELS_STEREO, false, false, 0);
	pthread_t thread;
	pthread_create(&thread, NULL, run, engine);
	uint64_t woken_ns = 0;
	if (wake) {
		sleep(1);
		woken_ns = now_ns();
		ctd_engine_reconnect_now(engine);
	}
	sleep((unsigned)seconds);
	ctd_engine_stop(engine);
	pthread_join(thread, NULL);
	ctd_engine_destroy(engine);
	if (wake)
		printf("woken_ms=%ld ",
		       second_attempt_ns > woken_ns ? (long)((second_attempt_ns - woken_ns) / 1000000) : -1L);
	printf("video=%ld audio=%ld early_max_ms=%ld still_max_ms=%ld unready=%ld holes=%ld back=%ld unheard_ms=%.0f behind_ms=%.0f size=%ldx%ld state=%s attempts=%ld\n",
	       video_frames, audio_frames, early_max_ns / 1000000, still_max_ns / 1000000,
	       unready_of ? unready * 100 / unready_of : -1, holes, back, unheard_ms, behind_ms, width, height,
	       ctd_feed_state_name(last_state), attempts);
	return video_frames > 0 && audio_frames > 0 ? 0 : 1;
}
