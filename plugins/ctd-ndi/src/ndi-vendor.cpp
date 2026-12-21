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

    Every request does its work on the UI thread and waits for it.

    Copyright (C) 2026 CineTech Digital

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.
 ******************************************************************************/

#include "ndi-module.hpp"

#include <obs-frontend-api.h>
#include <obs.h>

#include <functional>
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

/* Runs fn on the UI thread and waits for it */
void OnUi(const std::function<void()> &fn)
{
	auto *copy = new std::function<void()>(fn);
	obs_queue_task(OBS_TASK_UI, [](void *p) {
		auto *f = static_cast<std::function<void()> *>(p);
		(*f)();
		delete f;
	}, copy, true);
}

/* obs-websocket keeps the pointer to the callback struct, so each one is static and lives forever */

static CtdWsRequestCallback kGetNdiStatusCallback = {
	[](obs_data_t *, obs_data_t *response, void *) {
		OnUi([response] {
			StatusToData(response);
			obs_data_set_bool(response, "ok", true);
		});
	},
	nullptr,
};

static CtdWsRequestCallback kSetNdiModeCallback = {
	[](obs_data_t *request, obs_data_t *response, void *) {
		OnUi([request, response] {
			const char *mode = obs_data_get_string(request, "mode");
			const int program = obs_data_has_user_value(request, "program") ? obs_data_get_bool(request, "program") : -1;
			const int vertical = obs_data_has_user_value(request, "vertical") ? obs_data_get_bool(request, "vertical") : -1;
			std::string error;
			if (SetMode(mode, program, vertical, error)) {
				obs_data_set_bool(response, "ok", true);
				StatusToData(response);
			} else {
				obs_data_set_bool(response, "ok", false);
				obs_data_set_string(response, "error", error.c_str());
			}
		});
	},
	nullptr,
};

static CtdWsRequestCallback kSetupNdiCallback = {
	[](obs_data_t *, obs_data_t *response, void *) {
		OnUi([response] {
			std::string message;
			const bool ok = Setup(message);
			obs_data_set_bool(response, "ok", ok);
			obs_data_set_string(response, "message", message.c_str());
			StatusToData(response);
		});
	},
	nullptr,
};

static CtdWsRequestCallback kSetNdiPausedCallback = {
	[](obs_data_t *request, obs_data_t *response, void *) {
		OnUi([request, response] {
			if (!obs_data_has_user_value(request, "paused")) {
				obs_data_set_bool(response, "ok", false);
				obs_data_set_string(response, "error", "paused is required");
				return;
			}
			SetPaused(obs_data_get_bool(request, "paused"));
			obs_data_set_bool(response, "ok", true);
			StatusToData(response);
		});
	},
	nullptr,
};

static CtdWsRequestCallback kGetNdiFiltersCallback = {
	[](obs_data_t *, obs_data_t *response, void *) {
		OnUi([response] {
			obs_data_array_t *arr = obs_data_array_create();
			FiltersToArray(arr);
			obs_data_set_array(response, "filters", arr);
			obs_data_array_release(arr);
			obs_data_set_bool(response, "ok", true);
		});
	},
	nullptr,
};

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