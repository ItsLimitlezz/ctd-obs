/* CTD OBS: asks the CTD plugin (plugins/ctd-live-source) whether it has a paired CTD Relay.

     void ctd_relay_paired(out bool paired)
         Registered by the CTD plugin. Without the plugin, or a plugin that predates the proc, the call fails: that
         counts as not paired.

   Settings ▸ Stream, the Auto-Configuration Wizard and a fresh profile's service use it to pick CTD Relay only for a
   paired Relay, and OBS's own default otherwise. */

#pragma once

#include <obs.h>

static inline bool CtdRelayPaired()
{
	calldata_t cd = {};
	const bool paired = proc_handler_call(obs_get_proc_handler(), "ctd_relay_paired", &cd) &&
			    calldata_bool(&cd, "paired");
	calldata_free(&cd);
	return paired;
}
