/* CTD OBS: asks the CTD plugin (plugins/ctd-live-source) whether it has a paired CTD Relay.

     void ctd_relay_paired(out bool paired)
         Registered by the CTD plugin. Without the plugin, or a plugin that predates the proc, the call fails: that
         counts as not paired.

   Without a paired Relay, CTD OBS behaves like OBS Studio (Juan, 2026-11-28). Users: Settings ▸ Stream, the
   Auto-Configuration Wizard and a fresh profile's service (CTD Relay or OBS's own default), the scene collection /
   profile switch guard for CTD Relay's Show Profiles, which CTD docks a fresh layout shows, and the main stream's 2 s
   keyframe interval (CtdStreamFeedsRelay). */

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

/* CTD OBS: whether Relay-only stream behaviour (the 2 s keyframe interval CTD Relay needs) applies to the main stream:
   the stream service is CTD Relay (a custom server saved with "ctd_relay": true, as Settings ▸ Stream and the CTD
   Relay dock's Send stream save it), or CTD OBS is paired with CTD Relay. Otherwise the stream is left as OBS Studio
   would send it. */
static inline bool CtdStreamFeedsRelay(obs_service_t *service)
{
	if (service) {
		obs_data_t *settings = obs_service_get_settings(service);
		const bool relay = settings && obs_data_get_bool(settings, "ctd_relay");
		obs_data_release(settings);
		if (relay) {
			return true;
		}
	}
	return CtdRelayPaired();
}
