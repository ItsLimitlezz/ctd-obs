/******************************************************************************
    CTD OBS NDI module: obs-websocket vendor requests (vendor "ctd-ndi"), so
    Relay and CTD OBS Web can control NDI without the desktop Settings (#134).

      GetNdiStatus        {}                                 -> {ok:true, ...every StatusToData field}
      SetNdiMode          {mode:"off"|"send", program?:bool, vertical?:bool}
                                                               -> {ok, error?} then all StatusToData fields
      SetupNdi            {}                                 -> {ok, message} then all StatusToData fields
      SetNdiPaused        {paused:bool}                      -> {ok:true} then all StatusToData fields
      GetNdiFilters       {}                                 -> {ok:true, filters:[{sourceName, filterName, enabled, state}]}

    SetNdiMode's program / vertical only apply when the request has the key
    (obs_data_has_user_value); without it they stay as they are. CTD_OBS_NDI
    sets the mode at launch; once SetNdiMode is called, its mode stands (so
    Relay can turn NDI off in a container started with CTD_OBS_NDI=send).

    Adding or removing a per-source NDI filter is done with obs-websocket's own
    CreateSourceFilter / RemoveSourceFilter, filterKind "ctd_ndi_filter".

    Every request does its work on the UI thread and waits for it, but never
    without a limit: obs-websocket waits for its requests when CTD OBS quits,
    on the UI thread, so an endless wait here would hang the quit. A request
    that gives up answers {ok:false, error}.

    Copyright (C) 2026 CineTech Digital

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.
 ******************************************************************************/

#include "ndi-module.hpp"

#include <obs-frontend-api.h>
#include <obs.h>

#include <chrono>
#include <exception>
#include <future>
#include <memory>
#include <string>

namespace ctd_ndi {

namespace {

/* --- Minimal obs-websocket vendor bridge (same calls as obs-websocket-api.h) --- */

typedef void (*CtdWsRequestFn)(obs_data_t *request, obs_data_t *response, void *priv);

struct CtdWsRequestCallback {
	CtdWsRequestFn callback;
	void *priv_data;
};

proc_handler_t *wsProcHandler()
{
	calldata_t cd = {0, 0, 0, 0};
	proc_handler_t *ph = nullptr;
	if (proc_handler_call(obs_get_proc_handler(), "obs_websocket_api_get_ph", &cd)) {
		ph = static_cast<proc_handler_t *>(calldata_ptr(&cd, "ph"));
	}
	calldata_free(&cd);
	return ph;
}

using UiWork = void (*)(obs_data_t *request, obs_data_t *result);

constexpr std::chrono::seconds kReadWait{3};
constexpr std::chrono::seconds kChangeWait{15}; /* starting senders, or copying and hashing the library */

/* One request on its way to the UI thread. Shared by both threads: when the request gives up, the task can still run
 * later, on data of its own. */
struct UiCall {
	UiCall(obs_data_t *request_, UiWork work_) : request(request_), result(obs_data_create()), work(work_)
	{
		obs_data_addref(request);
	}
	~UiCall()
	{
		obs_data_release(request);
		obs_data_release(result);
	}
	UiCall(const UiCall &) = delete;
	UiCall &operator=(const UiCall &) = delete;

	obs_data_t *request;
	obs_data_t *result;
	UiWork work;
	std::promise<void> done;
};

void Fail(obs_data_t *data, const char *error)
{
	obs_data_set_bool(data, "ok", false);
	obs_data_set_string(data, "error", error);
}

void RunUiCall(void *param)
{
	std::unique_ptr<std::shared_ptr<UiCall>> held(static_cast<std::shared_ptr<UiCall> *>(param));
	UiCall &call = **held;
	if (Quitting()) {
		Fail(call.result, "CTD OBS is quitting");
	} else {
		try {
			call.work(call.request, call.result);
		} catch (const std::exception &e) {
			Fail(call.result, e.what());
		}
	}
	call.done.set_value();
}

/* Runs work on the UI thread and waits for it, at most `limit` and not once CTD OBS is quitting */
void OnUi(obs_data_t *request, obs_data_t *response, std::chrono::seconds limit, UiWork work)
{
	if (Quitting()) {
		Fail(response, "CTD OBS is quitting");
		return;
	}
	auto call = std::make_shared<UiCall>(request, work);
	std::future<void> ready = call->done.get_future();
	obs_queue_task(OBS_TASK_UI, RunUiCall, new std::shared_ptr<UiCall>(call), false);

	const auto deadline = std::chrono::steady_clock::now() + limit;
	while (ready.wait_for(std::chrono::milliseconds(100)) != std::future_status::ready) {
		if (Quitting()) {
			Fail(response, "CTD OBS is quitting");
			return;
		}
		if (std::chrono::steady_clock::now() >= deadline) {
			Fail(response, "CTD OBS is busy and hasn't answered yet; a change may still be made");
			return;
		}
	}
	obs_data_apply(response, call->result);
}

void GetNdiStatus(obs_data_t *, obs_data_t *result)
{
	StatusToData(result);
	obs_data_set_bool(result, "ok", true);
}

void SetNdiMode(obs_data_t *request, obs_data_t *result)
{
	const char *mode = obs_data_get_string(request, "mode");
	const int program = obs_data_has_user_value(request, "program") ? obs_data_get_bool(request, "program") : -1;
	const int vertical = obs_data_has_user_value(request, "vertical") ? obs_data_get_bool(request, "vertical") : -1;
	std::string error;
	if (!SetMode(mode, program, vertical, error)) {
		Fail(result, error.c_str());
		return;
	}
	obs_data_set_bool(result, "ok", true);
	StatusToData(result);
}

void SetupNdi(obs_data_t *, obs_data_t *result)
{
	std::string message;
	const bool ok = Setup(message);
	StatusToData(result); /* has a "message" of its own: the set-up's goes over it */
	obs_data_set_bool(result, "ok", ok);
	obs_data_set_string(result, "message", message.c_str());
}

void SetNdiPaused(obs_data_t *request, obs_data_t *result)
{
	if (!obs_data_has_user_value(request, "paused")) {
		Fail(result, "paused is required");
		return;
	}
	SetPaused(obs_data_get_bool(request, "paused"));
	obs_data_set_bool(result, "ok", true);
	StatusToData(result);
}

void GetNdiFilters(obs_data_t *, obs_data_t *result)
{
	obs_data_array_t *arr = obs_data_array_create();
	FiltersToArray(arr);
	obs_data_set_array(result, "filters", arr);
	obs_data_array_release(arr);
	obs_data_set_bool(result, "ok", true);
}

template<UiWork work, int seconds> void Handle(obs_data_t *request, obs_data_t *response, void *)
{
	OnUi(request, response, std::chrono::seconds(seconds), work);
}

/* obs-websocket copies the struct when a request is registered */
CtdWsRequestCallback kGetNdiStatusCallback = {Handle<GetNdiStatus, kReadWait.count()>, nullptr};
CtdWsRequestCallback kSetNdiModeCallback = {Handle<SetNdiMode, kChangeWait.count()>, nullptr};
CtdWsRequestCallback kSetupNdiCallback = {Handle<SetupNdi, kChangeWait.count()>, nullptr};
CtdWsRequestCallback kSetNdiPausedCallback = {Handle<SetNdiPaused, kChangeWait.count()>, nullptr};
CtdWsRequestCallback kGetNdiFiltersCallback = {Handle<GetNdiFilters, kReadWait.count()>, nullptr};

} // namespace

void RegisterVendor()
{
	proc_handler_t *ph = wsProcHandler();
	if (!ph) {
		CTD_NDI_LOG(LOG_INFO, "obs-websocket not loaded; NDI vendor requests not registered");
		return;
	}

	calldata_t cd = {0, 0, 0, 0};
	calldata_set_string(&cd, "name", "ctd-ndi");
	proc_handler_call(ph, "vendor_register", &cd);
	void *vendor = calldata_ptr(&cd, "vendor");
	calldata_free(&cd);
	if (!vendor) {
		CTD_NDI_LOG(LOG_WARNING, "obs-websocket vendor registration failed");
		return;
	}

	auto addRequest = [&](const char *type, CtdWsRequestCallback &cb) {
		calldata_t rcd = {0, 0, 0, 0};
		calldata_set_string(&rcd, "type", type);
		calldata_set_ptr(&rcd, "callback", &cb);
		calldata_set_ptr(&rcd, "vendor", vendor);
		proc_handler_call(ph, "vendor_request_register", &rcd);
		if (!calldata_bool(&rcd, "success")) {
			CTD_NDI_LOG(LOG_WARNING, "obs-websocket request '%s' not registered", type);
		}
		calldata_free(&rcd);
	};

	addRequest("GetNdiStatus", kGetNdiStatusCallback);
	addRequest("SetNdiMode", kSetNdiModeCallback);
	addRequest("SetupNdi", kSetupNdiCallback);
	addRequest("SetNdiPaused", kSetNdiPausedCallback);
	addRequest("GetNdiFilters", kGetNdiFiltersCallback);
}

} // namespace ctd_ndi
