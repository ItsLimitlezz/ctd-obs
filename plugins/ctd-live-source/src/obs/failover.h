/*
 * Auto-failover on dead feeds (CTD OBS F2): when a camera (a CTD Live Source, a CTD Relay Feed, a capture card or another
 * camera device) that is visible on the program scene goes down (no signal, colour bars, one of its failure pictures, or
 * frozen if asked), program moves to another
 * scene: that camera's own scene, or the first scene of the fallback list that shows no down camera. The rules are
 * failover-core.c (and its tests); this is the OBS side.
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
#include "failure-picture.h"

#include <obs.h>

#ifdef __cplusplus
extern "C" {
#endif

void failover_start(void);
void failover_stop(void);

/* The current scene collection's settings (a copy), and replacing them. Setting them marks nothing dirty: the
 * caller saves the collection (obs_frontend_save) when the user has confirmed. */
void failover_get_config(struct fo_config *out);
void failover_set_config(const struct fo_config *in);

/* Every camera's failure pictures, part of the same settings: a copy the caller frees (fp_store_free), and replacing
 * them (what is in `in` is taken over, and `in` left empty). */
void failover_get_pictures(struct fp_store *out);
void failover_set_pictures(struct fp_store *in);

/* What a camera shows now, to save as "this is what it looks like when it fails". UI thread. */
bool failover_capture_picture(const char *source, uint8_t out[FP_BYTES]);

/* Is it something the failover watches at all? A device is a capture card, webcam or network camera without a CTD
 * engine behind it. */
bool failover_is_camera(obs_source_t *source);
bool failover_is_device(obs_source_t *source);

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

/* Every scene of a canvas and the cameras visible in it, through groups and nested scenes. Any thread. */
void failover_scenes(enum fo_canvas canvas,
		     void (*found)(void *param, const char *name, const char *const *cameras, size_t count),
		     void *param);

enum failover_health {
	FAILOVER_CAMERA_OFF,   /* disconnected on purpose, or no feed chosen: not watched */
	FAILOVER_CAMERA_LIVE,  /* pictures arrive */
	FAILOVER_CAMERA_READY, /* nothing plays it right now; as far as CTD Relay knows it is there */
	FAILOVER_CAMERA_DOWN,  /* see reason */
};
struct failover_camera {
	char name[FO_NAME_MAX];
	bool relay;  /* a CTD Relay Feed */
	bool device; /* a capture card or another device */
	enum failover_health health;
	enum fo_reason reason; /* FO_OK with FAILOVER_CAMERA_DOWN: no signal, on a camera that isn't watched for it */
};
/* Every camera of the scene collection and how it is right now. Any thread but the graphics thread. */
void failover_cameras(void (*found)(void *param, const struct failover_camera *camera), void *param);

/* Where viewers can see a camera right now (as of the last check, half a second ago at most): on the main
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

/* A camera has just lost its signal: how long until the failover has certainly left it for a backup, its transition
 * included; 0 when it won't (off, nowhere to go, not on program) or only after a long wait. For what the camera's
 * source shows until then. Any thread. */
int failover_leaves_in_ms(const char *source);

#ifdef __cplusplus
}
#endif
