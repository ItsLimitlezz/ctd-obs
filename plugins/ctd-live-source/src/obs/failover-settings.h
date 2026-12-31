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
 *
 * Each camera's failure pictures are a list of their own, written only when there are any:
 *     "pictures": [{ "source": "Capture card", "picture": "<64 x 36 RGB, base64>" }]
 * "picture" in "sources" is from before: it is still read, used and kept until the operator removes it.
 */

#pragma once

#include "failover-core.h"
#include "failure-picture.h"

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

/* The failure pictures in a saved block (none for NULL), and adding them to one. */
void failover_pictures_from_data(struct fp_store *pictures, obs_data_t *data);
void failover_pictures_to_data(const struct fp_store *pictures, obs_data_t *data);

#ifdef __cplusplus
}
#endif
