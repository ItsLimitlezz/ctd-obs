/*
 * The pages of the CTD Relay dock. CTD OBS has two CTD docks: CTD Relay, where everything is set up, and CTD
 * Producer, the simple one for the show itself. What used to be docks of their own (CTD Overlays, CTD Relay · Feeds)
 * are pages of CTD Relay.
 *
 * The part with no OBS and no Qt in it is here (relay-pages.c, tested in test/producer): the pages' names, as procs
 * and links give them, and which page an old dock's id means.
 */

#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

enum ctd_relay_page {
	CTD_RELAY_PAGE_STREAM,   /* connect to CTD Relay, this computer's profile, destinations, Send stream */
	CTD_RELAY_PAGE_SHOW,     /* the show profile in use and the others (CTD OBS only) */
	CTD_RELAY_PAGE_OVERLAYS, /* CTD Overlay's overlays, their updates, the template kit */
	CTD_RELAY_PAGE_FEEDS,    /* incoming camera feeds, their issues, sync groups */
	CTD_RELAY_PAGE_CHAT,     /* the chat from every platform */
	CTD_RELAY_PAGE_COUNT,
};

/* "stream", "show", "overlays", "feeds", "chat": the names ctd_relay_dock_show_page and the proc take. */
const char *ctd_relay_page_name(enum ctd_relay_page page);

/* The page a name means: one of the names above (any case), or the id of the dock that became that page
 * ("ctd-overlays", "ctd-hub", and "ctd-multistream" for the first page). fallback for anything else, NULL included. */
enum ctd_relay_page ctd_relay_page_from(const char *name, enum ctd_relay_page fallback);

/* The page to show when `wanted` is asked for: itself, or the first page when it isn't there (Show profile on stock
 * OBS, where there are no show profiles). */
enum ctd_relay_page ctd_relay_page_shown(enum ctd_relay_page wanted, bool show_profiles_available);

/* Shows the CTD Relay dock with that page in view (see ctd_relay_page_from for the names). UI thread only.
 * Also the proc `void ctd_relay_show_page(in string page)` for CTD OBS and other modules. (multistream-dock.cpp) */
void ctd_relay_dock_show_page(const char *page);

#ifdef __cplusplus
}

class QWidget;
/* The widgets that used to be docks, made for the CTD Relay dock to hold as pages (overlays-dock.cpp,
 * feeds-dock.cpp). Each still runs only while it is in view, by its own rules. */
QWidget *ctd_overlays_page_create(QWidget *parent);
QWidget *ctd_feeds_page_create(QWidget *parent);
#endif
