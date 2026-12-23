/*
 * Auto-failover on dead feeds (CTD OBS F2): when a CTD Live Source that is visible on the program scene goes down
 * (no signal, colour bars, a saved picture, or frozen if asked), program moves to another scene: that source's own
 * scene, or the first scene of the fallback list that shows no down source. The rules are failover-core.c (and its
 * tests); this is the OBS side.
 *
 * The main canvas and the vertical canvas (plugins/ctd-vertical-canvas) are each judged on their own program scene,
 * with their own switch, fallback list and per-source scene; the feeds are read once for both.
 *
 * Settings belong to the scene collection (they name its scenes and sources) and travel in its file
 * (failover-settings.h). Every switch goes to the OBS log, obs-websocket (FailoverTriggered), the webhook and CTD
 * Relay (obs.failover, Relay API 1.12), with the canvas it was made on, so CTD Live can tell the operator.
 */

#pragma once

#include "failover-core.h"

#ifdef __cplusplus
extern "C" {
#endif

void failover_start(void);
void failover_stop(void);

/* The current scene collection's settings (a copy), and replacing them. Setting them marks nothing dirty: the
 * caller saves the collection (obs_frontend_save) when the user has confirmed. */
void failover_get_config(struct fo_config *out);
void failover_set_config(const struct fo_config *in);

/* The latest picture of a CTD Live Source, to save as "this is what its dead feed looks like". UI thread. */
bool failover_capture_picture(const char *source, uint8_t out[FO_GRID_BYTES]);

struct failover_status {
	char program[FO_NAME_MAX];          /* the main canvas's program scene */
	char vertical_program[FO_NAME_MAX]; /* the vertical canvas's; "" while it is off or missing */
	char last[256];                     /* the last switch, as shown to people; "" when there was none */
	int64_t last_at_ms;                 /* Unix epoch ms */
};
void failover_get_status(struct failover_status *out);

/* Whether the vertical canvas can fail over right now, and if not, why: failover does nothing there meanwhile. */
enum failover_vertical {
	FAILOVER_VERTICAL_READY,
	FAILOVER_VERTICAL_MISSING,   /* this OBS has no vertical canvas */
	FAILOVER_VERTICAL_OFF,       /* it is switched off */
	FAILOVER_VERTICAL_NO_SCENES, /* it has no scene yet */
};
/* Read now. Any thread. */
enum failover_vertical failover_vertical_state(void);
/* Every scene of the vertical canvas, by name: the scenes its fallback list and "Go to" can name (the main canvas's
 * are obs_frontend_get_scenes). Any thread. */
void failover_vertical_scenes(void (*found)(void *param, const char *name), void *param);

/* Where viewers can see a CTD Live Source right now (as of the last check, half a second ago at most): on the main
 * canvas's program scene, on the vertical canvas's (only while that canvas is on), or both. */
struct failover_seen {
	bool on_main;
	bool on_vertical;
	char scene[FO_NAME_MAX];          /* the main canvas's program scene, when on_main */
	char vertical_scene[FO_NAME_MAX]; /* the vertical canvas's, when on_vertical */
};
/* For the issues the plugin reports (onProgram, scene, canvas, verticalScene). True when it is on either. Any
 * thread. */
bool failover_source_seen(const char *source, struct failover_seen *out);

#ifdef __cplusplus
}
#endif
