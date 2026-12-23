/******************************************************************************
    CTD OBS NDI module (ctd-ndi): NDI® send from inside CTD OBS's own
    process, with no system pieces (docs/ctd/ndi.md). CTD OBS only sends
    NDI; it doesn't receive it.

      program    "CTD OBS Program": the main video and audio
      vertical   "CTD OBS Vertical": the vertical canvas, main audio
      per source the "NDI® Output" filter on any source, scene or group
                 (ndi-filter.cpp), saved with the scene collection

    At most 8 senders run at once, all kinds together.

    Mode ([CTD] NDIMode in user.ini): off (default) / send. While off, the
    NDI library isn't loaded. CTD_OBS_NDI=send|off in the environment
    overrides it at launch (CTD OBS Server in a container), until someone
    chooses a mode: a SetNdiMode request, or OK/Apply in Settings.
    --ctd-no-ndi and OBS's safe mode force off for the launch. Switching to
    off stops every sender at once.

    obs-websocket vendor "ctd-ndi" (ndi-vendor.cpp): GetNdiStatus, SetNdiMode,
    SetupNdi, SetNdiPaused, GetNdiFilters.

    Global procs (obs_get_proc_handler()), for the CTD OBS app:

      void ctd_ndi_apply()
          Reads [CTD] NDIMode / NDISendProgram / NDISendVertical and applies
          them now (Settings ▸ CTD ▸ NDI, OK/Apply).
      void ctd_ndi_setup(out bool ok, out string message)
          Set up from the installed NDI 6 Runtime (allow-listed SHA-256
          only), then applies the mode.
      void ctd_ndi_pause(in bool paused)
          Pauses / resumes every sender without changing the setting
          (CTD ▸ NDI, the memory watchdog).
      void ctd_ndi_status(out string mode, out string configured,
                          out bool paused, out bool launch_disabled,
                          out bool loaded, out string version,
                          out string installed, out string message,
                          out int senders, out int max_senders,
                          out int dropped, out bool program,
                          out bool vertical, out string system_pieces)
      void ctd_ndi_filter_state(in ptr filter, out string state)
          The state line of one NDI Output filter (Settings' outputs list).
      void ctd_ndi_switch_over()
          The app's profile / scene collection switch code has returned,
          whether it worked or not, and no other switch is running. A switch
          that failed partway never gets its CHANGED event; this is what
          lets the senders start again after one. UI thread.
      void ctd_ndi_release_video(in ptr video)
          Stops what NDI sends from this video_t (the vertical canvas's, or
          the main one) and waits until its output has let go of it, so the
          caller can remake or remove that video: libobs refuses while an
          output uses it. UI thread.
      void ctd_ndi_video_changed()
          The change is over (also when it was given up): NDI starts again
          what it should be sending, on the video that exists now. UI thread.

    Called here, registered by the CTD OBS app before modules load:

      void ctd_ndi_launch_disabled(out bool disabled)
          true for a --ctd-no-ndi launch

    Copyright (C) 2026 CineTech Digital

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.
******************************************************************************/

#include "ndi-sender.hpp"

#include <obs-frontend-api.h>
#include <util/config-file.h>
#include <util/platform.h>

#include <atomic>
#include <cstdlib>
#include <cstring>

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE("ctd-ndi", "en-US")

MODULE_EXPORT const char *obs_module_description(void)
{
	return "NDI send for CTD OBS";
}

namespace ctd_ndi {

static const char *const kSection = "CTD";
static const char *const kKeyMode = "NDIMode";
static const char *const kKeySendProgram = "NDISendProgram";
static const char *const kKeySendVertical = "NDISendVertical";

static const char *const kProgramName = "CTD OBS Program";
static const char *const kVerticalName = "CTD OBS Vertical";
static const char *const kVerticalCanvas = "Vertical";

static Mode configuredMode = Mode::Off;
static std::atomic<Mode> currentMode{Mode::Off};
static std::atomic<bool> paused{false};
/* true until loading finishes, during profile / collection switches and from exit on: no sender starts. The other
 * threads' copy of gate.Switching() (video_tick reads it) */
static std::atomic<bool> switching{true};
static std::atomic<uint64_t> runGeneration{0};
/* true from exit on: vendor requests stop waiting for the UI thread */
static std::atomic<bool> quitting{false};
static bool launchDisabled = false;
static bool sendProgram = true;
static bool sendVertical = false;
static std::string lastMessage;

/* UI thread only: what OBS is doing (loading, switching profile / collection, exiting), ndi-logic.cpp */
static SwitchGate gate;

struct CanvasSend {
	obs_output_t *output = nullptr;
	SlotGuard slot;
};
static CanvasSend programSend;
static CanvasSend verticalSend;

static SenderSlots slots(kMaxSenders);

Mode CurrentMode()
{
	return currentMode.load();
}

bool Paused()
{
	return paused.load();
}

bool Running()
{
	return Lib() != nullptr && ModeSends(currentMode.load()) && !paused.load();
}

bool Switching()
{
	return switching.load();
}

bool Quitting()
{
	return quitting.load();
}

uint64_t RunGeneration()
{
	return runGeneration.load();
}

SenderSlots &Slots()
{
	return slots;
}

/* ------------------------------------------------------------------------------------------------ config */

/* true once someone has chosen the mode (a SetNdiMode request, or OK/Apply in Settings); CTD_OBS_NDI stops applying then */
static bool modeChosen = false;

static void ReadConfig()
{
	config_t *config = obs_frontend_get_user_config();
	if (!config) {
		configuredMode = Mode::Off;
		return;
	}
	config_set_default_string(config, kSection, kKeyMode, "off");
	config_set_default_bool(config, kSection, kKeySendProgram, true);
	config_set_default_bool(config, kSection, kKeySendVertical, false);
	configuredMode = ParseMode(config_get_string(config, kSection, kKeyMode));
	/* CTD OBS Server in a container: CTD_OBS_NDI=send|off overrides the saved setting at launch (#134), until
	 * Relay, CTD OBS Web or Settings chooses the mode; after that the choice stands, so Off is always off. */
	const char *env = modeChosen ? nullptr : std::getenv("CTD_OBS_NDI");
	if (env) {
		if (std::strcmp(env, "send") == 0) {
			configuredMode = Mode::Send;
		} else if (std::strcmp(env, "off") == 0) {
			configuredMode = Mode::Off;
		}
	}
	sendProgram = config_get_bool(config, kSection, kKeySendProgram);
	sendVertical = config_get_bool(config, kSection, kKeySendVertical);
}

/* ------------------------------------------------------------------------------------------------ program / vertical */

static void StopSend(CanvasSend &send)
{
	if (send.output) {
		if (obs_output_active(send.output)) {
			obs_output_force_stop(send.output);
			/* libobs lets go of the video on the output's own thread. The release below waits for that thread
			 * when it frees the output; should someone else hold a reference just now (an obs-websocket client
			 * listing outputs), it wouldn't, so wait here: whoever asked for the stop may remake the video
			 * next, which libobs refuses while the output still uses it. Normally a few milliseconds. */
			for (int i = 0; i < 2000 && obs_output_active(send.output); i++) {
				os_sleep_ms(1);
			}
		}
		obs_output_release(send.output);
		send.output = nullptr;
	}
	send.slot.Reset();
}

static void StartSend(CanvasSend &send, const char *ndiName, video_t *video, audio_t *audio)
{
	StopSend(send);
	if (!video || !audio) {
		CTD_NDI_LOG(LOG_WARNING, "'%s': nothing to send yet", ndiName);
		return;
	}
	send.slot = SlotGuard(&slots);
	if (!send.slot.Held()) {
		CTD_NDI_LOG(LOG_WARNING, "'%s' not started: %s (%d)", ndiName, SenderStateText(SenderState::Limit),
			    slots.Max());
		return;
	}
	obs_data_t *settings = obs_data_create();
	obs_data_set_string(settings, "ndi_name", ndiName);
	const std::string outputName = std::string("CTD NDI send: ") + ndiName;
	send.output = obs_output_create("ctd_ndi_output", outputName.c_str(), settings, nullptr);
	obs_data_release(settings);
	if (!send.output) {
		CTD_NDI_LOG(LOG_ERROR, "'%s': the NDI output could not be created", ndiName);
		send.slot.Reset();
		return;
	}
	obs_output_set_media(send.output, video, audio);
	if (!obs_output_start(send.output)) {
		const char *error = obs_output_get_last_error(send.output);
		CTD_NDI_LOG(LOG_WARNING, "'%s' did not start%s%s", ndiName, error ? ": " : "", error ? error : "");
		StopSend(send);
	}
}

static video_t *VerticalVideo()
{
	obs_canvas_t *canvas = obs_get_canvas_by_name(kVerticalCanvas);
	if (!canvas) {
		return nullptr;
	}
	video_t *video = obs_canvas_get_video(canvas);
	obs_canvas_release(canvas);
	return video;
}

/* What to do with the program or vertical sender (DecideCanvasSend, ndi-logic.cpp). `video` is what its canvas has
 * now. The output's own video pointer is only compared, never read: once a canvas's video has been remade, the old one
 * is freed. libobs doesn't remake a video an active output uses, and whoever remakes the vertical canvas's asks NDI to
 * let go first (ctd_ndi_release_video), so an active output on another video than its canvas's shouldn't exist; if it
 * ever does, it is restarted on the right one, not left running. */
static CanvasSendAction SendAction(const CanvasSend &send, bool wanted, video_t *video)
{
	const bool active = send.output && obs_output_active(send.output);
	const bool sameVideo = active && obs_output_video(send.output) == video;
	return DecideCanvasSend(wanted, active, sameVideo, video != nullptr);
}

/* Starts or stops every sender to match the mode, the settings and what OBS is doing. UI thread. */
static void ReconcileSends()
{
	const bool allowed = gate.Loaded() && !gate.Switching() && Running();
	video_t *programVideo = obs_get_video();
	video_t *verticalVideo = VerticalVideo();
	const CanvasSendAction program = SendAction(programSend, allowed && sendProgram, programVideo);
	const CanvasSendAction vertical = SendAction(verticalSend, allowed && sendVertical, verticalVideo);
	/* stops first, so their slots are free for what starts. An unwanted one is stopped even when it isn't running:
	 * that frees an output that failed or ended by itself, and its slot. */
	if (program != CanvasSendAction::None || !(allowed && sendProgram)) {
		StopSend(programSend);
	}
	if (vertical != CanvasSendAction::None || !(allowed && sendVertical)) {
		StopSend(verticalSend);
	}
	if (!allowed) {
		FiltersStopAll();
		return;
	}
	if (program == CanvasSendAction::Start || program == CanvasSendAction::Restart) {
		StartSend(programSend, kProgramName, programVideo, obs_get_audio());
	}
	if (vertical == CanvasSendAction::Start || vertical == CanvasSendAction::Restart) {
		StartSend(verticalSend, kVerticalName, verticalVideo, obs_get_audio());
	}
	FiltersReconcileAll();
}

/* ctd_ndi_release_video: the caller is about to remake or remove `video`. Stops the program / vertical sender that
 * runs on it; StopSend returns once the output has let go. The per-source senders aren't touched: each has a private
 * canvas with a video of its own. UI thread. */
static void ReleaseVideo(video_t *video)
{
	if (!video) {
		return;
	}
	CanvasSend *const sends[] = {&programSend, &verticalSend};
	const char *const names[] = {kProgramName, kVerticalName};
	for (size_t i = 0; i < 2; i++) {
		if (sends[i]->output && obs_output_video(sends[i]->output) == video) {
			CTD_NDI_LOG(LOG_INFO, "'%s' stops while its video is changed", names[i]);
			StopSend(*sends[i]);
		}
	}
}

static void StopEverything()
{
	StopSend(programSend);
	StopSend(verticalSend);
	FiltersStopAll();
}

/* ------------------------------------------------------------------------------------------------ apply */

static void Apply()
{
	const Mode mode = EffectiveMode(configuredMode, launchDisabled, obs_frontend_is_safe_mode_enabled());

	if (ModeSends(mode) && !Lib()) {
		if (InstalledVersion().empty()) {
			/* the first time NDI is switched on: set up from the NDI Runtime if it's there and approved */
			std::string message;
			SetupFromRuntime(message);
			lastMessage = message;
		}
		const LoadState state = LoadNdiLibrary();
		lastMessage = state.loaded ? std::string() : state.message;
	}

	if (currentMode.exchange(mode) != mode) {
		CTD_NDI_LOG(LOG_INFO, "NDI mode %s%s", ModeName(mode),
			    mode != configuredMode ? " (off for this launch)" : "");
	}
	runGeneration++;
	ReconcileSends();
}

/* ------------------------------------------------------------------------------------------------ procs */

/* The vendor actions (ndi-vendor.cpp calls them too), defined after the procs */
void StatusToData(obs_data_t *data);
bool Setup(std::string &message);
void SetPaused(bool want);

static void ProcApply(void *, calldata_t *)
{
	modeChosen = true; /* Settings has just saved it */
	ReadConfig();
	Apply();
}

static void ProcSetup(void *, calldata_t *cd)
{
	std::string message;
	const bool ok = Setup(message);
	calldata_set_bool(cd, "ok", ok);
	calldata_set_string(cd, "message", message.c_str());
}

static void ProcPause(void *, calldata_t *cd)
{
	SetPaused(calldata_bool(cd, "paused"));
}

static void ProcStatus(void *, calldata_t *cd)
{
	obs_data_t *data = obs_data_create();
	StatusToData(data);
	calldata_set_string(cd, "mode", obs_data_get_string(data, "mode"));
	calldata_set_string(cd, "configured", obs_data_get_string(data, "configured"));
	calldata_set_bool(cd, "paused", obs_data_get_bool(data, "paused"));
	calldata_set_bool(cd, "launch_disabled", obs_data_get_bool(data, "launchDisabled"));
	calldata_set_bool(cd, "loaded", obs_data_get_bool(data, "loaded"));
	calldata_set_string(cd, "version", obs_data_get_string(data, "version"));
	calldata_set_string(cd, "installed", obs_data_get_string(data, "installed"));
	calldata_set_string(cd, "message", obs_data_get_string(data, "message"));
	calldata_set_int(cd, "senders", obs_data_get_int(data, "senders"));
	calldata_set_int(cd, "max_senders", obs_data_get_int(data, "maxSenders"));
	calldata_set_int(cd, "dropped", obs_data_get_int(data, "dropped"));
	calldata_set_bool(cd, "program", obs_data_get_bool(data, "program"));
	calldata_set_bool(cd, "vertical", obs_data_get_bool(data, "vertical"));
	std::string pieces;
	obs_data_array_t *arr = obs_data_get_array(data, "systemPieces");
	const size_t count = arr ? obs_data_array_count(arr) : 0;
	for (size_t i = 0; i < count; i++) {
		obs_data_t *item = obs_data_array_item(arr, i);
		if (!pieces.empty()) {
			pieces += "\n";
		}
		pieces += obs_data_get_string(item, "path");
		obs_data_release(item);
	}
	obs_data_array_release(arr);
	obs_data_release(data);
	calldata_set_string(cd, "system_pieces", pieces.c_str());
}

static void ProcFilterState(void *, calldata_t *cd)
{
	auto *filter = static_cast<obs_source_t *>(calldata_ptr(cd, "filter"));
	calldata_set_string(cd, "state", FilterState(filter).c_str());
}

static void GateEvent(SwitchGate::Event event);

static void ProcSwitchOver(void *, calldata_t *)
{
	GateEvent(SwitchGate::Event::SwitchOver);
}

static void ProcReleaseVideo(void *, calldata_t *cd)
{
	ReleaseVideo(static_cast<video_t *>(calldata_ptr(cd, "video")));
}

static void ProcVideoChanged(void *, calldata_t *)
{
	ReconcileSends();
}

/* ------------------------------------------------------------------------------------------------ actions for the vendor requests */

void StatusToData(obs_data_t *data)
{
	const LoadState state = CurrentLoadState();
	obs_data_set_string(data, "mode", ModeName(currentMode.load()));
	obs_data_set_string(data, "configured", ModeName(configuredMode));
	obs_data_set_bool(data, "paused", paused.load());
	obs_data_set_bool(data, "launchDisabled", launchDisabled || obs_frontend_is_safe_mode_enabled());
	obs_data_set_bool(data, "loaded", state.loaded);
	obs_data_set_string(data, "version", state.version.c_str());
	obs_data_set_string(data, "installed", InstalledVersion().c_str());
	obs_data_set_string(data, "message", (lastMessage.empty() ? state.message : lastMessage).c_str());
	obs_data_set_int(data, "senders", slots.InUse());
	obs_data_set_int(data, "maxSenders", slots.Max());
	obs_data_set_int(data, "dropped", static_cast<long long>(Sender::DroppedTotal()));
	obs_data_set_bool(data, "program", programSend.output && obs_output_active(programSend.output));
	obs_data_set_bool(data, "vertical", verticalSend.output && obs_output_active(verticalSend.output));
	/* the saved choices (program / vertical above say what is running now) */
	obs_data_set_bool(data, "sendProgram", sendProgram);
	obs_data_set_bool(data, "sendVertical", sendVertical);
	obs_data_array_t *pieces = obs_data_array_create();
	for (const std::string &piece : SystemPiecesFound()) {
		obs_data_t *item = obs_data_create();
		obs_data_set_string(item, "path", piece.c_str());
		obs_data_array_push_back(pieces, item);
		obs_data_release(item);
	}
	obs_data_set_array(data, "systemPieces", pieces);
	obs_data_array_release(pieces);
}

bool SetMode(const char *mode, int program, int vertical, std::string &error)
{
	if (!mode || (std::strcmp(mode, "off") != 0 && std::strcmp(mode, "send") != 0)) {
		error = std::string("mode must be \"off\" or \"send\", not \"") + (mode ? mode : "") + "\"";
		return false;
	}
	config_t *config = obs_frontend_get_user_config();
	if (!config) {
		error = "no user config";
		return false;
	}
	config_set_string(config, kSection, kKeyMode, mode);
	if (program >= 0) {
		config_set_bool(config, kSection, kKeySendProgram, program != 0);
	}
	if (vertical >= 0) {
		config_set_bool(config, kSection, kKeySendVertical, vertical != 0);
	}
	config_save_safe(config, "tmp", nullptr);
	modeChosen = true;
	ReadConfig();
	Apply();
	return true;
}

bool Setup(std::string &message)
{
	const bool ok = SetupFromRuntime(message);
	lastMessage = message;
	if (ok) {
		ReadConfig();
		Apply();
		const LoadState state = CurrentLoadState();
		if (ModeSends(currentMode.load()) && !state.loaded) {
			message += " " + state.message;
		}
	}
	return ok;
}

void SetPaused(bool want)
{
	if (paused.exchange(want) != want) {
		CTD_NDI_LOG(LOG_INFO, "NDI %s", want ? "paused: every sender stopped" : "resumed");
	}
	runGeneration++;
	ReconcileSends();
}

static void AddFilterEntry(obs_source_t *source, obs_source_t *filter, void *data)
{
	const char *id = obs_source_get_unversioned_id(filter);
	if (!id || std::strcmp(id, "ctd_ndi_filter") != 0) {
		return;
	}
	obs_data_t *item = obs_data_create();
	obs_data_set_string(item, "sourceName", obs_source_get_name(source));
	obs_data_set_string(item, "filterName", obs_source_get_name(filter));
	obs_data_set_bool(item, "enabled", obs_source_enabled(filter));
	obs_data_set_string(item, "state", FilterState(filter).c_str());
	obs_data_array_push_back(static_cast<obs_data_array_t *>(data), item);
	obs_data_release(item);
}

static bool EnumSourceForFilters(void *data, obs_source_t *source)
{
	obs_source_enum_filters(source, AddFilterEntry, data);
	return true;
}

void FiltersToArray(obs_data_array_t *array)
{
	obs_enum_all_sources(EnumSourceForFilters, array);
}

/* ------------------------------------------------------------------------------------------------ frontend events */

/* Every change of what OBS is doing goes through the gate (SwitchGate, ndi-logic.cpp). UI thread. */
static void GateEvent(SwitchGate::Event event)
{
	const bool recheck = gate.On(event);
	switching = gate.Switching();

	switch (event) {
	case SwitchGate::Event::FinishedLoading:
		runGeneration++;
		/* on the next turn of the UI loop: the vertical canvas creates its canvas in its own FINISHED_LOADING */
		obs_queue_task(OBS_TASK_UI, [](void *) { ReconcileSends(); }, nullptr, false);
		break;
	/* a profile or collection switch may reset video, which OBS refuses while an output is active */
	case SwitchGate::Event::Changing:
	case SwitchGate::Event::Exit:
		StopEverything();
		break;
	case SwitchGate::Event::Changed:
		runGeneration++;
		ReconcileSends();
		break;
	case SwitchGate::Event::SwitchOver:
		/* Only when a switch was left open: one that failed after its CHANGING event (a file that couldn't be
		 * moved, a profile or collection that didn't load) never gets its CHANGED. The app says here that its
		 * switch code has returned, so the senders come back now and not at the next switch that works. */
		if (recheck) {
			CTD_NDI_LOG(LOG_INFO, "A profile or scene collection switch ended without finishing: "
					      "NDI senders start again");
			runGeneration++;
			ReconcileSends();
		}
		break;
	}
}

static void OnFrontendEvent(enum obs_frontend_event event, void *)
{
	switch (event) {
	case OBS_FRONTEND_EVENT_FINISHED_LOADING:
		GateEvent(SwitchGate::Event::FinishedLoading);
		break;
	case OBS_FRONTEND_EVENT_PROFILE_CHANGING:
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGING:
		GateEvent(SwitchGate::Event::Changing);
		break;
	case OBS_FRONTEND_EVENT_PROFILE_CHANGED:
	case OBS_FRONTEND_EVENT_SCENE_COLLECTION_CHANGED:
		GateEvent(SwitchGate::Event::Changed);
		break;
	case OBS_FRONTEND_EVENT_EXIT:
		quitting = true;
		GateEvent(SwitchGate::Event::Exit); /* nothing starts again */
		break;
	default:
		break;
	}
}

} // namespace ctd_ndi

using namespace ctd_ndi;

bool obs_module_load(void)
{
	RegisterOutputs();
	RegisterFilter();

	proc_handler_t *ph = obs_get_proc_handler();
	proc_handler_add(ph, "void ctd_ndi_apply()", ProcApply, nullptr);
	proc_handler_add(ph, "void ctd_ndi_setup(out bool ok, out string message)", ProcSetup, nullptr);
	proc_handler_add(ph, "void ctd_ndi_pause(in bool paused)", ProcPause, nullptr);
	proc_handler_add(ph,
			 "void ctd_ndi_status(out string mode, out string configured, out bool paused, "
			 "out bool launch_disabled, out bool loaded, out string version, out string installed, "
			 "out string message, out int senders, out int max_senders, out int dropped, out bool program, "
			 "out bool vertical, out string system_pieces)",
			 ProcStatus, nullptr);
	proc_handler_add(ph, "void ctd_ndi_filter_state(in ptr filter, out string state)", ProcFilterState, nullptr);
	proc_handler_add(ph, "void ctd_ndi_switch_over()", ProcSwitchOver, nullptr);
	proc_handler_add(ph, "void ctd_ndi_release_video(in ptr video)", ProcReleaseVideo, nullptr);
	proc_handler_add(ph, "void ctd_ndi_video_changed()", ProcVideoChanged, nullptr);

	calldata_t cd = {};
	if (proc_handler_call(ph, "ctd_ndi_launch_disabled", &cd)) {
		launchDisabled = calldata_bool(&cd, "disabled");
	}
	calldata_free(&cd);

	obs_frontend_add_event_callback(OnFrontendEvent, nullptr);

	ReadConfig();
	CTD_NDI_LOG(LOG_INFO, "NDI setting: %s%s%s", ModeName(configuredMode),
		    launchDisabled ? "; started with --ctd-no-ndi" : "",
		    obs_frontend_is_safe_mode_enabled() ? "; safe mode" : "");
	return true;
}

void obs_module_post_load(void)
{
	RegisterVendor();
	/* loads the NDI library only if the mode needs it */
	Apply();
}

void obs_module_unload(void)
{
	obs_frontend_remove_event_callback(OnFrontendEvent, nullptr);
	quitting = true;
	GateEvent(SwitchGate::Event::Exit);
}
