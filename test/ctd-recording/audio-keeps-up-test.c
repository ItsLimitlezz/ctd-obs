/* CTD OBS: test of the audio thread's turn at mixes_mutex (CTD-CHANGES.md, "Audio keeps up with slow rendering").
 *
 * The graphics thread holds obs->video.mixes_mutex for the whole time it draws a frame, and the audio thread needs it
 * for a moment every tick (about 47 times a second). On OBS 33.0.1, when drawing takes longer than a frame and the
 * machine has no CPU time to spare, the audio thread hardly ever gets in, audio runs far slower than real time, and
 * every output waits for it: a recording started then gets no data and its Stop never ends. Here a made-up source
 * takes 150 ms to draw, as software rendering on a loaded machine does, and every audio tick can be made to take 5 ms,
 * as it does on such a machine. The test measures how much audio comes out per second of real time, and how many
 * frames are drawn. Measured with drawing at 150 ms and ticks at 5 ms: OBS 33.0.1's libobs gives audio at 0.05 of
 * real time, a fixed turn of 20 ms per frame gives 0.62, and the turn that is as long as the last frame took gives
 * 1.0. The last cases show that an audio thread that doesn't come back costs the graphics thread a bounded wait, not
 * a freeze.
 *
 * Needs a built libobs and libobs-opengl and a display, so it is not in CI. From the repository's root, with libobs
 * built in $B (docs/ctd/recording-errors.md says how):
 *   cc -std=gnu17 -O1 -g test/ctd-recording/audio-keeps-up-test.c -I libobs -I $B/config -L $B/libobs -lobs \
 *      -lpthread -o audio-keeps-up-test
 *   LD_LIBRARY_PATH=$B/libobs:$B/libobs-opengl xvfb-run -a ./audio-keeps-up-test libobs/data/
 * It takes about 50 seconds. */
#include <obs.h>
#include <media-io/audio-io.h>
#include <util/platform.h>
#include <util/threading.h>

#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int checks, failures;

#define CHECK(cond)                                                              \
	do {                                                                     \
		checks++;                                                        \
		if (!(cond)) {                                                   \
			failures++;                                              \
			printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
			fflush(stdout);                                          \
		}                                                                \
	} while (0)

#define SAMPLE_RATE 48000

static volatile long draw_ms;      /* how long the source takes to draw a frame */
static volatile long tick_ms;      /* how long the audio thread's own work takes per tick */
static volatile long frames_drawn; /* by the graphics thread */
static volatile long audio_frames; /* audio frames that came out of the audio thread */

/* ------------------------------------------------------------------ a source that is slow to draw */

static const char *slow_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return "CTD test source";
}

static void *slow_create(obs_data_t *settings, obs_source_t *source)
{
	UNUSED_PARAMETER(settings);
	return source;
}

static void slow_destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static uint32_t slow_width(void *data)
{
	UNUSED_PARAMETER(data);
	return 320;
}

static uint32_t slow_height(void *data)
{
	UNUSED_PARAMETER(data);
	return 180;
}

/* called by the graphics thread while it holds mixes_mutex */
static void slow_render(void *data, gs_effect_t *effect)
{
	UNUSED_PARAMETER(data);
	UNUSED_PARAMETER(effect);
	const long ms = os_atomic_load_long(&draw_ms);
	if (ms) {
		os_sleep_ms((uint32_t)ms);
	}
	os_atomic_inc_long(&frames_drawn);
}

static struct obs_source_info slow_source = {
	.id = "ctd_test_slow_source",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_VIDEO | OBS_SOURCE_CUSTOM_DRAW,
	.get_name = slow_name,
	.create = slow_create,
	.destroy = slow_destroy,
	.get_width = slow_width,
	.get_height = slow_height,
	.video_render = slow_render,
};

/* ------------------------------------------------------------------ what comes out of the audio thread */

/* called by the audio thread once per tick, after it has had mixes_mutex */
static void on_audio(void *param, size_t mix_idx, struct audio_data *data)
{
	UNUSED_PARAMETER(param);
	UNUSED_PARAMETER(mix_idx);
	os_atomic_set_long(&audio_frames, os_atomic_load_long(&audio_frames) + (long)data->frames);
	const long ms = os_atomic_load_long(&tick_ms);
	if (ms) {
		os_sleep_ms((uint32_t)ms);
	}
}

/* ------------------------------------------------------------------ the measurement */

struct result {
	double audio_speed; /* seconds of audio per second of real time: 1.0 when audio keeps up */
	double fps;         /* frames drawn per second */
};

/* lets things settle for settle_ms, then measures for run_ms */
static struct result measure(long draw, long tick, uint32_t settle_ms, uint32_t run_ms)
{
	os_atomic_set_long(&draw_ms, draw);
	os_atomic_set_long(&tick_ms, tick);
	os_sleep_ms(settle_ms);

	const uint64_t t0 = os_gettime_ns();
	const long a0 = os_atomic_load_long(&audio_frames);
	const long f0 = os_atomic_load_long(&frames_drawn);
	os_sleep_ms(run_ms);
	const double secs = (double)(os_gettime_ns() - t0) / 1000000000.0;
	const long a1 = os_atomic_load_long(&audio_frames);
	const long f1 = os_atomic_load_long(&frames_drawn);

	struct result r = {(double)(a1 - a0) / SAMPLE_RATE / secs, (double)(f1 - f0) / secs};
	printf("    drawing takes %ld ms, an audio tick %ld ms: audio at %.2f of real time, %.1f frames a second\n",
	       draw, tick, r.audio_speed, r.fps);
	fflush(stdout);
	return r;
}

/* a machine that keeps up: audio in real time, and the graphics thread at its full frame rate (nothing waits) */
static void fast_drawing(void)
{
	const struct result r = measure(0, 0, 1000, 4000);
	CHECK(r.audio_speed > 0.93 && r.audio_speed < 1.07);
	CHECK(r.fps > 52.0);
}

/* drawing takes 9 frames' time. Audio ticks are quick here, so on OBS 33.0.1 audio gets through in bursts between
 * frames (it measured 1.21 of real time: behind, then catching up); with its turn it is even */
static void slow_drawing(void)
{
	const struct result r = measure(150, 0, 2000, 6000);
	CHECK(r.audio_speed > 0.93 && r.audio_speed < 1.07);
	CHECK(r.fps > 5.0); /* 6.7 with no waiting at all */
}

/* and audio is slow too: it needs about 45 ms of every frame, more than a fixed 20 ms turn gives it. This is the
 * case of the loaded server: 0.05 of real time on OBS 33.0.1 */
static void slow_drawing_slow_audio(void)
{
	const struct result r = measure(150, 5, 2000, 6000);
	CHECK(r.audio_speed > 0.93 && r.audio_speed < 1.07);
	CHECK(r.fps > 4.0); /* about 5.1 = 1000 / (150 + 45) */
}

/* audio that is always behind for a reason of its own (30 ms of work per 21 ms tick) while drawing holds the lock for
 * a small part of the frame: waiting for it would only cost frames, so nothing waits (a turn of at least 20 ms gave
 * about 40 frames a second here) */
static void behind_audio_fast_drawing(void)
{
	const struct result r = measure(3, 30, 2000, 5000);
	CHECK(r.audio_speed < 0.9); /* it really is behind */
	CHECK(r.fps > 52.0);
}

/* an audio thread that doesn't come back (3 s per tick) isn't waited for when drawing is fast: the frame rate stays */
static void stuck_audio_fast_drawing(void)
{
	const struct result r = measure(0, 3000, 4000, 5000);
	CHECK(r.audio_speed < 0.5); /* it really is stuck */
	CHECK(r.fps > 52.0);
}

/* and for as long as a frame takes to draw when drawing is slow: half the frame rate at worst, never a freeze */
static void stuck_audio_slow_drawing(void)
{
	const struct result r = measure(150, 3000, 4000, 6000);
	CHECK(r.audio_speed < 0.5);
	CHECK(r.fps > 2.8); /* 3.3 = 1000 / (150 + 150) */
}

#define RUN(test)                              \
	do {                                   \
		if (strstr(#test, only)) {     \
			printf("%s\n", #test); \
			fflush(stdout);        \
			test;                  \
		}                              \
	} while (0)

/* arguments: libobs's data folder (with the effects), and optionally a part of a test's name to run only those */
int main(int argc, char **argv)
{
	const char *only = argc > 2 ? argv[2] : "";

	if (argc < 2) {
		printf("usage: %s <libobs/data/> [test name]\n", argv[0]);
		return 2;
	}

	if (!obs_startup("en-US", NULL, NULL)) {
		printf("obs_startup failed\n");
		return 2;
	}
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
	obs_add_data_path(argv[1]); /* deprecated, and still the way to use libobs from its build folder */
#pragma GCC diagnostic pop

	struct obs_video_info ovi = {
		.graphics_module = "libobs-opengl",
		.fps_num = 60,
		.fps_den = 1,
		.base_width = 320,
		.base_height = 180,
		.output_width = 320,
		.output_height = 180,
		.output_format = VIDEO_FORMAT_NV12,
		.colorspace = VIDEO_CS_709,
		.range = VIDEO_RANGE_PARTIAL,
		.scale_type = OBS_SCALE_BILINEAR,
	};
	struct obs_audio_info oai = {.samples_per_sec = SAMPLE_RATE, .speakers = SPEAKERS_STEREO};

	if (!obs_reset_audio(&oai) || obs_reset_video(&ovi) != OBS_VIDEO_SUCCESS) {
		printf("no audio or video (is there a display? libobs-opengl on the library path?)\n");
		_exit(2);
	}

	obs_register_source(&slow_source);
	obs_source_t *source = obs_source_create("ctd_test_slow_source", "slow", NULL, NULL);
	obs_set_output_source(0, source);
	if (!source || !audio_output_connect(obs_get_audio(), 0, NULL, on_audio, NULL)) {
		printf("no source or no audio connection\n");
		_exit(2);
	}

	RUN(fast_drawing());
	RUN(slow_drawing());
	RUN(slow_drawing_slow_audio());
	RUN(fast_drawing()); /* audio that was behind is back in real time once drawing is fast again */
	RUN(behind_audio_fast_drawing());
	RUN(stuck_audio_fast_drawing());
	RUN(stuck_audio_slow_drawing());

	printf("%d checks, %d failures\n", checks, failures);
	fflush(stdout);

	/* let the audio thread out of its last 3 s tick before everything is taken down */
	os_atomic_set_long(&draw_ms, 0);
	os_atomic_set_long(&tick_ms, 0);
	os_sleep_ms(3500);
	audio_output_disconnect(obs_get_audio(), 0, on_audio, NULL);
	obs_set_output_source(0, NULL);
	obs_source_release(source);
	obs_shutdown();
	return failures ? 1 : 0;
}
