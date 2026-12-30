// CTD: what the NDI module relies on in libobs, checked against a real libobs (see run.sh). Not part of the build.
//
// Part A, a renamed source (docs/ctd/ndi.md, "Per-source senders"). Runs the module's own OnSourceRename / FilterAdd /
// FilterRemove (cut out of ndi-filter.cpp by run.sh) as the callbacks of a test filter.
//   proves:  libobs calls filter_add / filter_remove when a filter is put on a source, taken off, moved, and when its
//            source is destroyed (while that source's signal handler still exists); the source's "rename" signal
//            arrives for an input and for a scene, also from another thread, once per rename, and no longer after
//            filter_remove; a name read before a rename stays readable after it (libobs's rename cache), so reading
//            the new name on another thread than the renaming one is safe.
//   doesn't: that the sender restarts under the new name. That is the module's Reconcile, which needs NDI; the count
//            going into the decision is unit-tested (test/ctd-ndi, TestSenderFollowsRename).
//
// Part B, the vertical canvas's video (docs/ctd/ndi.md, "Program and vertical"). Runs the module's own StopSend (cut
// out of ndi-plugin.cpp) on a raw video output that starts and stops as ctd_ndi_output does.
//   proves:  obs_canvas_reset_video refuses, and changes nothing, while a raw output runs on the canvas's video (so a
//            caller that ignores its result reports a size that wasn't set); after StopSend it works at once, also
//            when someone else still holds a reference to the output (the wait in StopSend; without the wait it is
//            refused some of the time, counted below); an output started on the remade video gets frames; removing
//            the video (the canvas switched off) is refused and allowed in the same way.
//   doesn't: the vertical canvas plugin's own code (CtdApplyCanvasSize, DestroyVideo: Qt, compile-checked only), NDI
//            itself, or CTD OBS as a whole.
#include <obs.h>
#include <util/platform.h>

#include <atomic>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>

static int failures = 0;
static int checks = 0;
#define CHECK(cond)                                                    \
	do {                                                           \
		checks++;                                              \
		if (!(cond)) {                                         \
			failures++;                                    \
			std::printf("FAIL line %d: %s\n", __LINE__, #cond); \
		}                                                      \
	} while (0)

/* ---------------------------------------------------------------- the module's code */

struct NdiFilter {
	std::atomic<uint64_t> sourceNameGeneration{0};
	obs_source_t *renameSource = nullptr;
};
#include "filter.inc"

struct Slot {
	void Reset() {}
};
struct CanvasSend {
	obs_output_t *output = nullptr;
	Slot slot;
};
#include "stopsend.inc"

/* ---------------------------------------------------------------- test types */

static const char *Name(void *)
{
	return "check";
}
static void *SourceCreate(obs_data_t *, obs_source_t *)
{
	return new int(0);
}
static void SourceDestroy(void *data)
{
	delete static_cast<int *>(data);
}
static uint32_t Size(void *)
{
	return 64;
}
static void Render(void *, gs_effect_t *) {}
static void *FilterCreate(obs_data_t *, obs_source_t *)
{
	return new NdiFilter();
}
static std::atomic<int> filtersDestroyed{0};
static void FilterDestroy(void *data)
{
	delete static_cast<NdiFilter *>(data);
	filtersDestroyed++;
}

struct Out {
	obs_output_t *output;
};
static std::atomic<long> frames{0};
static void *OutCreate(obs_data_t *, obs_output_t *output)
{
	return new Out{output};
}
static void OutDestroy(void *data)
{
	delete static_cast<Out *>(data);
}
static bool OutStart(void *data)
{
	auto *o = static_cast<Out *>(data);
	return obs_output_can_begin_data_capture(o->output, 0) && obs_output_begin_data_capture(o->output, 0);
}
/* as ctd_ndi_output: stop only ends the data capture; libobs disconnects the callbacks on the output's own thread */
static void OutStop(void *data, uint64_t)
{
	obs_output_end_data_capture(static_cast<Out *>(data)->output);
}
static void OutRawVideo(void *, video_data *)
{
	frames++;
}

static void RegisterTypes()
{
	obs_source_info source = {};
	source.id = "check_source";
	source.type = OBS_SOURCE_TYPE_INPUT;
	source.output_flags = OBS_SOURCE_VIDEO;
	source.get_name = Name;
	source.create = SourceCreate;
	source.destroy = SourceDestroy;
	source.get_width = Size;
	source.get_height = Size;
	source.video_render = Render;
	obs_register_source(&source);

	obs_source_info filter = {};
	filter.id = "check_filter";
	filter.type = OBS_SOURCE_TYPE_FILTER;
	filter.output_flags = kFilterFlags; /* the module's: libobs decides by them which sources may have it */
	filter.get_name = Name;
	filter.create = FilterCreate;
	filter.destroy = FilterDestroy;
	filter.video_render = Render;
	filter.filter_add = FilterAdd;
	filter.filter_remove = FilterRemove;
	obs_register_source(&filter);

	obs_output_info output = {};
	output.id = "check_output";
	output.flags = OBS_OUTPUT_VIDEO;
	output.get_name = Name;
	output.create = OutCreate;
	output.destroy = OutDestroy;
	output.start = OutStart;
	output.stop = OutStop;
	output.raw_video = OutRawVideo;
	obs_register_output(&output);
}

static void DrainDestroyQueue()
{
	while (obs_wait_for_destroy_queue()) {
	}
}

/* ---------------------------------------------------------------- part A */

static uint64_t Count(obs_source_t *filter)
{
	return static_cast<NdiFilter *>(obs_obj_get_data(filter))->sourceNameGeneration.load();
}

static void RenameOnAnotherThread(obs_source_t *source, const char *name)
{
	std::thread([=] { obs_source_set_name(source, name); }).join();
}

static void PartA()
{
	obs_source_t *a = obs_source_create("check_source", "Camera 1", nullptr, nullptr);
	obs_source_t *b = obs_source_create("check_source", "Camera 2", nullptr, nullptr);
	obs_source_t *filter = obs_source_create_private("check_filter", "NDI Output", nullptr);
	CHECK(a && b && filter);
	auto *f = static_cast<NdiFilter *>(obs_obj_get_data(filter));

	/* not on a source yet: nothing is connected */
	CHECK(f->renameSource == nullptr);
	obs_source_filter_add(a, filter);
	CHECK(f->renameSource == a); /* libobs called filter_add */

	/* a rename on this thread and on another one: each counted once */
	const char *before = obs_source_get_name(a);
	uint64_t n = Count(filter);
	obs_source_set_name(a, "Stage left");
	CHECK(Count(filter) == n + 1);
	RenameOnAnotherThread(a, "Stage right");
	CHECK(Count(filter) == n + 2);
	CHECK(std::strcmp(obs_source_get_name(a), "Stage right") == 0);
	/* the pointer read before the renames is still a string: libobs keeps earlier names until the source is freed */
	CHECK(std::strcmp(before, "Camera 1") == 0);
	/* the same name again isn't a rename */
	obs_source_set_name(a, "Stage right");
	CHECK(Count(filter) == n + 2);
	/* another source's rename isn't this filter's */
	obs_source_set_name(b, "Camera B");
	CHECK(Count(filter) == n + 2);

	/* renames on one thread while another reads the name, as the UI thread does when it decides */
	{
		std::atomic<bool> stop{false};
		std::thread reader([&] {
			size_t total = 0;
			while (!stop.load()) {
				total += std::strlen(obs_source_get_name(a));
			}
			CHECK(total > 0);
		});
		n = Count(filter);
		for (int i = 0; i < 2000; i++) {
			obs_source_set_name(a, (i & 1) ? "Odd name" : "Even name, a longer one");
		}
		stop = true;
		reader.join();
		CHECK(Count(filter) == n + 2000);
	}

	/* moved to another source: libobs takes it off the first (filter_remove) and puts it on the second */
	obs_source_get_ref(filter); /* our own, across the move */
	obs_source_filter_remove(a, filter);
	CHECK(f->renameSource == nullptr);
	n = Count(filter);
	obs_source_set_name(a, "No longer watched");
	CHECK(Count(filter) == n); /* disconnected */
	obs_source_filter_add(b, filter);
	CHECK(f->renameSource == b);
	n = Count(filter);
	obs_source_set_name(a, "Still not watched");
	CHECK(Count(filter) == n);
	RenameOnAnotherThread(b, "Camera 2 again");
	CHECK(Count(filter) == n + 1);

	/* the source goes while the filter is on it: filter_remove comes first, with the source still there */
	obs_source_release(b);
	DrainDestroyQueue();
	CHECK(f->renameSource == nullptr);
	CHECK(obs_filter_get_parent(filter) == nullptr);
	CHECK(filtersDestroyed.load() == 0); /* ours is still alive (our reference) */

	/* a scene (a source that lives in a canvas: libobs renames those by another path) */
	obs_scene_t *scene = obs_scene_create("Scene 1");
	obs_source_t *sceneSource = obs_scene_get_source(scene);
	obs_source_filter_add(sceneSource, filter);
	CHECK(f->renameSource == sceneSource);
	n = Count(filter);
	RenameOnAnotherThread(sceneSource, "Opening");
	CHECK(Count(filter) == n + 1);
	CHECK(std::strcmp(obs_source_get_name(sceneSource), "Opening") == 0);

	/* the filter itself goes while it is on a source: disconnected before its data is freed */
	obs_source_filter_remove(sceneSource, filter);
	CHECK(f->renameSource == nullptr);
	obs_source_release(filter); /* ours */
	obs_source_release(filter); /* the creation's */
	DrainDestroyQueue();
	CHECK(filtersDestroyed.load() == 1);
	obs_source_set_name(sceneSource, "After the filter"); /* must not reach a freed filter */
	obs_source_set_name(a, "After the filter");

	obs_scene_release(scene);
	obs_source_release(a);
	DrainDestroyQueue();
	std::printf("part A (rename signal): done\n");
}

/* ---------------------------------------------------------------- part B */

static bool WaitFrames(long more)
{
	const long start = frames.load();
	for (int i = 0; i < 500 && frames.load() < start + more; i++) {
		os_sleep_ms(10);
	}
	return frames.load() >= start + more;
}

static obs_video_info Sized(uint32_t width, uint32_t height)
{
	obs_video_info ovi = {};
	obs_get_video_info(&ovi);
	ovi.base_width = ovi.output_width = width;
	ovi.base_height = ovi.output_height = height;
	return ovi;
}

static uint32_t CanvasWidth(obs_canvas_t *canvas)
{
	obs_video_info ovi = {};
	return obs_canvas_get_video_info(canvas, &ovi) ? ovi.output_width : 0;
}

static bool StartOn(CanvasSend &send, obs_canvas_t *canvas)
{
	send.output = obs_output_create("check_output", "CTD NDI send: check", nullptr, nullptr);
	obs_output_set_media(send.output, obs_canvas_get_video(canvas), obs_get_audio());
	return obs_output_start(send.output);
}

static void PartB()
{
	obs_video_info ovi = Sized(1080, 1920);
	obs_canvas_t *canvas = obs_canvas_create("Vertical", &ovi, PROGRAM);
	CHECK(canvas && obs_canvas_get_video(canvas));
	CHECK(CanvasWidth(canvas) == 1080);

	CanvasSend send;
	CHECK(StartOn(send, canvas));
	CHECK(WaitFrames(3)); /* it really sends */

	/* 1. while it sends, a new size is refused and nothing changes. The bug: the canvas ignored this result. */
	video_t *video = obs_canvas_get_video(canvas);
	obs_video_info smaller = Sized(720, 1280);
	CHECK(!obs_canvas_reset_video(canvas, &smaller));
	CHECK(obs_canvas_get_video(canvas) == video);
	CHECK(CanvasWidth(canvas) == 1080);
	CHECK(WaitFrames(3)); /* and it goes on sending the old size */

	/* 2. the module lets go (StopSend, what ctd_ndi_release_video runs): the new size is taken at once */
	StopSend(send);
	CHECK(send.output == nullptr);
	CHECK(obs_canvas_reset_video(canvas, &smaller));
	CHECK(CanvasWidth(canvas) == 720);
	CHECK(video_output_get_width(obs_canvas_get_video(canvas)) == 720);

	/* 3. and a sender started again (ctd_ndi_video_changed) gets frames from the remade video */
	CHECK(StartOn(send, canvas));
	CHECK(WaitFrames(3));
	CHECK(obs_output_video(send.output) == obs_canvas_get_video(canvas));

	/* 4. someone else holds a reference to the output (an obs-websocket client listing outputs): releasing it
	 * doesn't wait for the output's thread then, so StopSend waits itself. 20 rounds, every one must work. */
	int refused = 0;
	for (int i = 0; i < 20; i++) {
		obs_output_t *other = obs_output_get_ref(send.output);
		StopSend(send);
		obs_video_info next = Sized(i & 1 ? 720 : 1080, i & 1 ? 1280 : 1920);
		if (!obs_canvas_reset_video(canvas, &next)) {
			refused++;
		}
		obs_output_release(other);
		CHECK(StartOn(send, canvas));
		CHECK(WaitFrames(1));
	}
	CHECK(refused == 0);

	/* for comparison, the same without the wait: stop, release, reset at once. Not a check: how often libobs
	 * refuses depends on timing. */
	int refusedWithoutWait = 0;
	for (int i = 0; i < 20; i++) {
		obs_output_t *other = obs_output_get_ref(send.output);
		obs_output_force_stop(send.output);
		obs_output_release(send.output);
		send.output = nullptr;
		obs_video_info next = Sized(i & 1 ? 720 : 1080, i & 1 ? 1280 : 1920);
		if (!obs_canvas_reset_video(canvas, &next)) {
			refusedWithoutWait++;
		}
		obs_output_release(other); /* the last reference: this one waits for the output's thread */
		CHECK(StartOn(send, canvas));
		CHECK(WaitFrames(1));
	}
	std::printf("without the wait in StopSend: refused %d of 20 times\n", refusedWithoutWait);

	/* 5. the canvas switched off: its video is removed with an empty video info. Refused while the sender runs
	 * (the canvas would go on being rendered), allowed once it has let go. */
	obs_video_info none = {};
	obs_canvas_reset_video(canvas, &none);
	CHECK(obs_canvas_has_video(canvas));
	StopSend(send);
	obs_canvas_reset_video(canvas, &none);
	CHECK(!obs_canvas_has_video(canvas));
	CHECK(obs_canvas_get_video(canvas) == nullptr);

	/* switched on again: a video, and a sender on it */
	obs_video_info back = Sized(1080, 1920);
	CHECK(obs_canvas_reset_video(canvas, &back));
	CHECK(StartOn(send, canvas));
	CHECK(WaitFrames(3));
	StopSend(send);

	obs_canvas_remove(canvas);
	obs_canvas_release(canvas);
	std::printf("part B (canvas video): done\n");
}

int main(int argc, char **argv)
{
	if (argc < 3) {
		std::printf("usage: %s <libobs data folder> <path to libobs-opengl.so>\n", argv[0]);
		return 2;
	}
	if (!obs_startup("en-US", nullptr, nullptr)) {
		std::printf("obs_startup failed\n");
		return 2;
	}
	std::string data = argv[1];
	if (data.back() != '/') {
		data += '/';
	}
#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
#endif
	obs_add_data_path(data.c_str());
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

	obs_video_info ovi = {};
	ovi.graphics_module = argv[2];
	ovi.fps_num = 30;
	ovi.fps_den = 1;
	ovi.base_width = ovi.output_width = 1280;
	ovi.base_height = ovi.output_height = 720;
	ovi.output_format = VIDEO_FORMAT_NV12;
	ovi.colorspace = VIDEO_CS_709;
	ovi.range = VIDEO_RANGE_PARTIAL;
	ovi.scale_type = OBS_SCALE_BICUBIC;
	const int video = obs_reset_video(&ovi);
	if (video != OBS_VIDEO_SUCCESS) {
		std::printf("obs_reset_video failed (%d): is there an X display, and is the graphics module right?\n",
			    video);
		return 2;
	}
	obs_audio_info audio = {};
	audio.samples_per_sec = 48000;
	audio.speakers = SPEAKERS_STEREO;
	if (!obs_reset_audio(&audio)) {
		std::printf("obs_reset_audio failed\n");
		return 2;
	}
	RegisterTypes();

	PartA();
	PartB();

	obs_shutdown();
	std::printf("%d checks, %d failed\n", checks, failures);
	return failures == 0 ? 0 : 1;
}
