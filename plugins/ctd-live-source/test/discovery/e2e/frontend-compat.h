/* Ubuntu 24.04's libobs-dev (OBS 30) has no obs_frontend_get_user_config yet (OBS 31); discovery-e2e.c defines it.
 * Force-included into ctd-discovery-e2e only. */
#pragma once

struct config_data;
struct config_data *obs_frontend_get_user_config(void);
