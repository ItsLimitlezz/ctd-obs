/*
 * Network discovery: announces this OBS on the local network over mDNS / DNS-SD (Bonjour), so CTD Live Studio (phone
 * and PC) can list the OBS machines on the network and connect to obs-websocket (and its "ctd" vendor requests)
 * without an address being typed in.
 *
 *   service  _ctd-obs._tcp.local, instance = this computer's name, port = obs-websocket's port
 *   TXT      v=1, auth=1|0 (a password is needed), plugin=<version>, obs=<OBS version>
 *
 * Only while obs-websocket's server is on and reachable from the network; the announcement follows its port, its
 * password requirement and the LAN address. The password itself is never announced. Never in CTD OBS Server or
 * supervised mode (docs/ctd/headless.md), nor when obs-websocket only listens on this computer (CTD_OBS_WS_BIND).
 * Windows 10 1809+ (dnsapi) and macOS (Bonjour); not Linux yet. The rules are in discovery-core.h.
 *
 * Setting: "Let CTD apps on this network find this OBS" in Settings ▸ CTD, on by default, saved in OBS's user config
 * ([CTDLive] Discoverable), like "keep scenes live": it belongs to this computer, so Profile ▸ Export leaves it out.
 */

#pragma once

#include <stdbool.h>
#include <stddef.h>

#include "discovery-core.h"

#ifdef __cplusplus
extern "C" {
#endif

/* obs_module_post_load (obs-websocket has loaded) / obs_module_unload; UI thread. Stop withdraws the announcement. */
void discovery_start(void);
void discovery_stop(void);

/* False where this build can't announce (Linux): Settings ▸ CTD shows the switch greyed out, with the reason. */
bool discovery_supported(void);

bool discovery_enabled(void);
/* UI thread. Saves the setting; turning it off withdraws the announcement at once (on discovery's own thread, so
 * the UI never waits for the network). */
void discovery_set_enabled(bool enabled);

/* For Settings ▸ CTD; any thread. DISC_ANNOUNCE: announced now, and name (may be NULL) gets the name the apps list,
 * or "" when the system didn't say. Anything else: why not. */
enum disc_state discovery_status(char *name, size_t size);

#ifdef __cplusplus
}
#endif
