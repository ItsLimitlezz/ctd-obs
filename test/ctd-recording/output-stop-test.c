/* CTD OBS: test of the stop watchdog in libobs/obs-output.c (CTD-CHANGES.md, "Recording never hangs").
 *
 * An output that writes a file doesn't stop when it is told to: it notes the time and stops when a packet from that
 * time or later arrives. When audio stops coming while video goes on, libobs holds every packet back, none arrives,
 * and on OBS 33.0.1 that Stop never ended. Here a made-up output that stops the way the Hybrid MP4 output does is fed
 * by made-up encoders, and the audio encoder can be told to give nothing.
 *
 * Needs a built libobs and libobs-opengl and a display, so it is not in CI. From the repository's root, with libobs
 * built in $B (docs/ctd/recording-errors.md says how):
 *   cc -std=gnu17 -O1 -g test/ctd-recording/output-stop-test.c -I libobs -I $B/config -L $B/libobs -lobs -lpthread \
 *      -o output-stop-test
 *   LD_LIBRARY_PATH=$B/libobs:$B/libobs-opengl xvfb-run -a ./output-stop-test libobs/data/
 * It takes about a minute and a half (it waits out the watchdog's 30 s twice and its 5 s three times). */
#include <obs.h>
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

/* ------------------------------------------------------------------ made-up encoders */

static volatile bool audio_silent; /* the audio encoder takes its input and gives no packet */
static uint8_t payload[64];

static const char *enc_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return "CTD test encoder";
}

static void *enc_create(obs_data_t *settings, obs_encoder_t *encoder)
{
	UNUSED_PARAMETER(settings);
	return encoder;
}

static void enc_destroy(void *data)
{
	UNUSED_PARAMETER(data);
}

static bool video_encode(void *data, struct encoder_frame *frame, struct encoder_packet *packet, bool *received)
{
	UNUSED_PARAMETER(data);
	packet->data = payload;
	packet->size = sizeof(payload);
	packet->type = OBS_ENCODER_VIDEO;
	packet->pts = frame->pts;
	packet->dts = frame->pts;
	packet->keyframe = true;
	*received = true;
	return true;
}

static bool audio_encode(void *data, struct encoder_frame *frame, struct encoder_packet *packet, bool *received)
{
	UNUSED_PARAMETER(data);
	if (audio_silent) {
		*received = false;
		return true;
	}
	packet->data = payload;
	packet->size = sizeof(payload);
	packet->type = OBS_ENCODER_AUDIO;
	packet->pts = frame->pts;
	packet->dts = frame->pts;
	*received = true;
	return true;
}

static size_t audio_frame_size(void *data)
{
	UNUSED_PARAMETER(data);
	return 1024;
}

static struct obs_encoder_info test_video_encoder = {
	.id = "ctd_test_video_encoder",
	.type = OBS_ENCODER_VIDEO,
	.codec = "h264",
	.get_name = enc_name,
	.create = enc_create,
	.destroy = enc_destroy,
	.encode = video_encode,
};

static struct obs_encoder_info test_audio_encoder = {
	.id = "ctd_test_audio_encoder",
	.type = OBS_ENCODER_AUDIO,
	.codec = "aac",
	.get_name = enc_name,
	.create = enc_create,
	.destroy = enc_destroy,
	.encode = audio_encode,
	.get_frame_size = audio_frame_size,
};

/* ------------------------------------------------------------------ made-up file output (stops like mp4-output.c) */

struct test_output {
	obs_output_t *output;
	volatile bool stopping;
	volatile bool ended;
	int64_t stop_ts;
	volatile long packets;
};

static const char *out_name(void *type_data)
{
	UNUSED_PARAMETER(type_data);
	return "CTD test output";
}

static void *out_create(obs_data_t *settings, obs_output_t *output)
{
	UNUSED_PARAMETER(settings);
	struct test_output *out = bzalloc(sizeof(*out));
	out->output = output;
	return out;
}

static void out_destroy(void *data)
{
	bfree(data);
}

static bool out_start(void *data)
{
	struct test_output *out = data;

	if (!obs_output_can_begin_data_capture(out->output, 0)) {
		return false;
	}
	if (!obs_output_initialize_encoders(out->output, 0)) {
		return false;
	}

	os_atomic_set_bool(&out->stopping, false);
	os_atomic_set_bool(&out->ended, false);
	os_atomic_set_long(&out->packets, 0);
	obs_output_begin_data_capture(out->output, 0);
	return true;
}

static void out_stop(void *data, uint64_t ts)
{
	struct test_output *out = data;
	out->stop_ts = (int64_t)(ts / 1000);
	os_atomic_set_bool(&out->stopping, true);
}

static void out_packet(void *data, struct encoder_packet *packet)
{
	struct test_output *out = data;

	if (os_atomic_load_bool(&out->ended)) {
		return;
	}

	if (!packet) { /* "no more packets": from an encoder that failed, and from the stop watchdog */
		os_atomic_set_bool(&out->ended, true);
		obs_output_signal_stop(out->output, OBS_OUTPUT_ENCODE_ERROR);
		return;
	}

	if (os_atomic_load_bool(&out->stopping) && packet->sys_dts_usec >= out->stop_ts) {
		os_atomic_set_bool(&out->ended, true);
		obs_output_end_data_capture(out->output);
		return;
	}

	os_atomic_inc_long(&out->packets);
}

static struct obs_output_info test_output_info = {
	.id = "ctd_test_file_output",
	.flags = OBS_OUTPUT_AV | OBS_OUTPUT_ENCODED,
	.encoded_video_codecs = "h264",
	.encoded_audio_codecs = "aac",
	.get_name = out_name,
	.create = out_create,
	.destroy = out_destroy,
	.start = out_start,
	.stop = out_stop,
	.encoded_packet = out_packet,
};

/* ------------------------------------------------------------------ the tests */

static volatile long stop_signals;
static volatile long stop_code;

static void on_stop(void *param, calldata_t *cd)
{
	UNUSED_PARAMETER(param);
	os_atomic_set_long(&stop_code, (long)calldata_int(cd, "code"));
	os_atomic_inc_long(&stop_signals);
}

static obs_output_t *output;
static obs_encoder_t *video_encoder, *audio_encoder;

static void make_output(void)
{
	video_encoder = obs_video_encoder_create("ctd_test_video_encoder", "test video", NULL, NULL);
	audio_encoder = obs_audio_encoder_create("ctd_test_audio_encoder", "test audio", NULL, 0, NULL);
	obs_encoder_set_video(video_encoder, obs_get_video());
	obs_encoder_set_audio(audio_encoder, obs_get_audio());

	output = obs_output_create("ctd_test_file_output", "test output", NULL, NULL);
	obs_output_set_video_encoder(output, video_encoder);
	obs_output_set_audio_encoder(output, audio_encoder, 0);
	signal_handler_connect(obs_output_get_signal_handler(output), "stop", on_stop, NULL);
}

static long packets_received(void)
{
	/* the output's own data is not reachable from here: count what libobs says it was given */
	return (long)obs_output_get_total_frames(output);
}

/* waits until "stop" has been signalled, at most max_ms; returns the time it took, or -1 */
static long wait_for_stop(long signals_before, long max_ms)
{
	uint64_t start = os_gettime_ns();
	for (;;) {
		long waited = (long)((os_gettime_ns() - start) / 1000000);
		if (os_atomic_load_long(&stop_signals) > signals_before) {
			return waited;
		}
		if (waited >= max_ms) {
			return -1;
		}
		os_sleep_ms(20);
	}
}

static bool start_output(bool silent_audio)
{
	os_atomic_set_bool(&audio_silent, silent_audio);
	bool started = obs_output_start(output);
	CHECK(started);
	return started;
}

/* data arrives: Stop ends at once and well, and the watchdog does nothing */
static void healthy_stop(void)
{
	if (!start_output(false)) {
		return;
	}

	for (int i = 0; i < 500 && packets_received() < 15; i++) {
		os_sleep_ms(20);
	}
	CHECK(packets_received() >= 15);

	long before = os_atomic_load_long(&stop_signals);
	obs_output_stop(output);
	long waited = wait_for_stop(before, 5000);
	printf("    stopped after %ld ms\n", waited);
	CHECK(waited >= 0 && waited < 5000);
	CHECK(os_atomic_load_long(&stop_code) == OBS_OUTPUT_SUCCESS);
	CHECK(!obs_output_active(output));
	CHECK(obs_output_get_last_error(output) == NULL);
}

/* a recording started again right after a Stop is left alone when the watchdog of that Stop runs out (30 s) */
static void restart_outlives_watchdog(void)
{
	if (!start_output(false)) {
		return;
	}
	for (int i = 0; i < 500 && packets_received() < 15; i++) {
		os_sleep_ms(20);
	}

	long before = os_atomic_load_long(&stop_signals);
	obs_output_stop(output);
	CHECK(wait_for_stop(before, 5000) >= 0);
	for (int i = 0; i < 250 && obs_output_active(output); i++) { /* the stop finishes on another thread */
		os_sleep_ms(20);
	}

	if (!start_output(false)) {
		return;
	}
	before = os_atomic_load_long(&stop_signals);
	os_sleep_ms(33000);
	CHECK(obs_output_active(output));
	CHECK(os_atomic_load_long(&stop_signals) == before);
	long packets = packets_received();
	os_sleep_ms(1000);
	CHECK(packets_received() > packets);

	obs_output_stop(output);
	long waited = wait_for_stop(before, 5000);
	printf("    stopped after %ld ms\n", waited);
	CHECK(waited >= 0 && waited < 5000);
	CHECK(os_atomic_load_long(&stop_code) == OBS_OUTPUT_SUCCESS);
	for (int i = 0; i < 250 && obs_output_active(output); i++) {
		os_sleep_ms(20);
	}
	CHECK(!obs_output_active(output));
}

/* no data arrives: Stop ends after the watchdog's 30 s, not before, with an error and its text */
static void starved_stop(void)
{
	if (!start_output(true)) {
		return;
	}

	os_sleep_ms(2000);
	CHECK(packets_received() == 0);
	CHECK(obs_output_active(output));

	long before = os_atomic_load_long(&stop_signals);
	obs_output_stop(output);
	long waited = wait_for_stop(before, 45000);
	printf("    stopped after %ld ms\n", waited);
	CHECK(waited >= 29000 && waited < 40000);
	CHECK(os_atomic_load_long(&stop_code) == OBS_OUTPUT_ENCODE_ERROR);
	CHECK(!obs_output_active(output));
	const char *error = obs_output_get_last_error(output);
	CHECK(error && strstr(error, "closed without its last part"));
}

/* no data arrives and the stop is forced (as OBS does when it shuts down): it ends 5 s after that */
static void starved_forced_stop(void)
{
	if (!start_output(true)) {
		return;
	}

	os_sleep_ms(1000);
	long before = os_atomic_load_long(&stop_signals);
	obs_output_stop(output);
	os_sleep_ms(2000);
	CHECK(os_atomic_load_long(&stop_signals) == before);

	obs_output_force_stop(output);
	long waited = wait_for_stop(before, 15000);
	printf("    stopped %ld ms after the forced stop\n", waited);
	CHECK(waited >= 4000 && waited < 10000);
	CHECK(os_atomic_load_long(&stop_code) == OBS_OUTPUT_ENCODE_ERROR);
	CHECK(!obs_output_active(output));
}

/* no data arrives and the stop is forced from the start */
static void starved_only_forced_stop(void)
{
	if (!start_output(true)) {
		return;
	}

	os_sleep_ms(1000);
	long before = os_atomic_load_long(&stop_signals);
	obs_output_force_stop(output);
	long waited = wait_for_stop(before, 15000);
	printf("    stopped %ld ms after the forced stop\n", waited);
	CHECK(waited >= 4000 && waited < 10000);
	CHECK(!obs_output_active(output));
}

/* no data arrives and the output is destroyed while it is active: OBS 33.0.1 never returned from that */
static void starved_destroy(void)
{
	if (!start_output(true)) {
		return;
	}

	os_sleep_ms(1000);
	uint64_t start = os_gettime_ns();
	obs_output_release(output);
	output = NULL;
	long waited = (long)((os_gettime_ns() - start) / 1000000);
	printf("    destroyed after %ld ms\n", waited);
	CHECK(waited < 10000);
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
		.fps_num = 30,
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
	struct obs_audio_info oai = {.samples_per_sec = 48000, .speakers = SPEAKERS_STEREO};

	if (!obs_reset_audio(&oai) || obs_reset_video(&ovi) != OBS_VIDEO_SUCCESS) {
		printf("no audio or video (is there a display? libobs-opengl on the library path?)\n");
		_exit(2);
	}

	obs_register_encoder(&test_video_encoder);
	obs_register_encoder(&test_audio_encoder);
	obs_register_output(&test_output_info);
	make_output();

	RUN(healthy_stop());
	RUN(starved_stop());
	RUN(healthy_stop()); /* the same output works again after the watchdog ended it */
	RUN(restart_outlives_watchdog());
	RUN(starved_forced_stop());
	RUN(starved_only_forced_stop());
	RUN(starved_destroy());

	printf("%d checks, %d failures\n", checks, failures);
	fflush(stdout);

	if (failures) { /* an output that is still stuck would make the shutdown wait for ever too */
		_exit(1);
	}

	obs_output_release(output);
	obs_encoder_release(video_encoder);
	obs_encoder_release(audio_encoder);
	obs_shutdown();
	return 0;
}
