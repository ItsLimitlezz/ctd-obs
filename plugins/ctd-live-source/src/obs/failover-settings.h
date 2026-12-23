/*
 * Auto-failover on dead feeds: its settings as they are saved in the scene collection (under "ctd-failover"). Only
 * libobs's obs_data is used, so the format is tested on its own (test/failover/settings).
 *
 * The format grows by adding: what the main canvas had before the vertical canvas got a failover of its own keeps its
 * keys and their meaning, so a collection saved by an older CTD OBS loads as it was, and an older CTD OBS that opens a
 * newer one still finds the main canvas's part (it doesn't see the vertical canvas's, and drops it if it saves).
 *
 *   { "enabled": true, "delayMs": 2000, "frozenMs": 10000, "tolerance": 6, "returnWhenBack": false,
 *     "returnAfterMs": 5000, "watchAll": true,
 *     "scenes": [{ "name": "BRB" }],                                  the main canvas's fallback list
 *     "vertical": { "enabled": true, "scenes": [{ "name": "BRB" }] }, the vertical canvas's switch and list
 *     "sources": [{ "source": "Club cam", "watch": true, "signalLost": true, "bars": true, "frozen": false,
 *                   "picture": "<512 hex digits>", "target": "DJ", "verticalTarget": "DJ tall" }] }
 *
 * "vertical" and "verticalTarget" are written only when they say something (the vertical canvas's failover is on, or
 * has a list; the feed has a scene of its own there), so settings that never touched the vertical canvas are saved
 * exactly as before.
 */

#pragma once

#include "failover-core.h"

#include <obs-data.h>

#ifdef __cplusplus
extern "C" {
#endif

/* The settings in a saved block; the defaults for whatever it doesn't say, and for no block at all (NULL). */
void failover_config_from_data(struct fo_config *c, obs_data_t *data);
/* A new block for the scene collection. The caller releases it. */
obs_data_t *failover_config_to_data(const struct fo_config *c);
/* Nothing the operator ever set: a missing block loads as exactly this, so none needs to be written. */
bool failover_config_is_default(const struct fo_config *c);

#ifdef __cplusplus
}
#endif
