/*
 * The "Overlay" source (id ctd_overlay_source, docs/supervised.md section 9): one of Relay's overlays, drawn by the
 * engine itself. Only in supervised mode (Relay Max), where the overlays are made in the same app and their pages are
 * served on this machine. The rules are in overlay-source-core.c; this is the libobs side.
 *
 * A source's settings name an overlay by id (overlay_id, canvas, overlay_name: nothing else). Its address, which
 * holds a key, comes from Relay's list (the link's thread, src/multistream.c) and lives in memory only: the page is a
 * private browser source this source owns, which is in no list, no saved scene and no obs-websocket answer, and the
 * log is masked (ov_mask_line).
 */

#pragma once

#include "overlay-source-core.h"
#include "ws-relay.h"

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Before ms_init (the link's thread reports to it). */
void overlay_source_init(void);
/* After ms_init: registers the kind and masks the log. Does nothing unless ms_managed(). */
void overlay_source_register(void);
/* After ms_shutdown. */
void overlay_source_shutdown(void);

/* The link's thread: Relay's list arrived (taken over: *list is empty afterwards). */
void overlay_source_set_list(struct ov_list *list);
/* The link's thread: Relay couldn't give the list (any link but OV_LINK_OK). What is drawn stays. */
void overlay_source_set_link(enum ov_link link);

/* obs-websocket vendor "ctd": GetOverlayChoices and GetOverlayState, in supervised mode only. */
bool overlay_source_ws_register(bool (*reg)(const char *type, ws_relay_request_fn fn));

#ifdef __cplusplus
}
#endif
