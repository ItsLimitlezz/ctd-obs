/*
 * Failover (failover.h) over the vendor "ctd", for CTD OBS Web, where the window of CTD ▸ Failover… can't be opened.
 * docs/api.md, "Failover":
 *
 *   GetFailover   its settings, the scenes and cameras to choose from, how each camera is, and the last switch
 *   SetFailover   changes the settings given, saves the scene collection, and answers like GetFailover
 */

#pragma once

#include <obs-data.h>

#include <stdbool.h>

typedef void (*ws_failover_request_fn)(obs_data_t *request, obs_data_t *response, void *param);

bool ws_failover_register(bool (*reg)(const char *type, ws_failover_request_fn fn));
