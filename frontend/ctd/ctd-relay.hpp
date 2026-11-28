/* CTD OBS: asks the CTD plugin (plugins/ctd-live-source) whether it has a paired CTD Relay.

     void ctd_relay_paired(out bool paired)
         Registered by the CTD plugin. Without the plugin, or a plugin that predates the proc, the call fails: that
         counts as not paired.

   Without a paired Relay, CTD OBS behaves like OBS Studio (Juan, 2026-11-28). Users: Settings ▸ Stream, the
   Auto-Configuration Wizard and a fresh profile's service (CTD Relay or OBS's own default), the scene collection /
   profile switch guard for CTD Relay's Show Profiles, and which CTD docks a fresh layout shows. */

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
