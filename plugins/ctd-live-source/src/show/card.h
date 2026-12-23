/* The Show profile card of the CTD Relay dock (src/ui/show-section.cpp), the part with no Qt and no libobs in it:
 * where one press of Update sends the setup once it is saved here, what the card says about the show profile in use,
 * and the one list of the other show profiles (this computer's and CTD Relay's together). Pure C: only the structs
 * of show.h and sync.h are used, none of their calls, so all of it runs in ctd-show-unit (test/show/card-test.c).
 *
 * The words themselves are the widget's (data/locale); what to say is decided here. */
#ifndef CTD_SHOW_CARD_H
#define CTD_SHOW_CARD_H

#include "show.h"
#include "sync.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* "2026-12-22T19:45:42Z" (also with fractions of a second, or +01:00 in place of Z) as Unix seconds. 0 when it isn't
 * a time. */
int64_t show_iso_to_epoch(const char *iso);

/* ---- Update: where the setup goes after it is saved on this computer ---- */

struct show_send_in {
	bool linked;        /* the show profile already belongs to a profile on CTD Relay */
	bool paired;        /* this CTD OBS holds a CTD Relay connection (reachable right now or not) */
	bool connected;     /* ... and CTD Relay answers now */
	bool allowed;       /* ... and lets this connection save show profiles (show:read + show:write) */
	bool target_chosen; /* a CTD Relay profile is chosen in the dock: where a show profile that isn't linked goes */
	bool target_taken;  /* ... and that one already holds another show profile of this computer */
};

enum show_send_plan {
	SHOW_SEND_NOW,          /* upload it (a first upload links it to the chosen CTD Relay profile) */
	SHOW_SEND_QUEUE,        /* CTD Relay can't be reached: the retry queue sends it once it can */
	SHOW_SEND_NO_RELAY,     /* never on CTD Relay, and this CTD OBS isn't paired with one: it stays here */
	SHOW_SEND_NOT_ALLOWED,  /* connected, but this connection may not save show profiles */
	SHOW_SEND_PICK_PROFILE, /* never on CTD Relay, and no CTD Relay profile is chosen */
	/* never on CTD Relay, and the chosen profile holds another show profile of this computer: sending this one
	 * there would put two different show profiles on one CTD Relay profile */
	SHOW_SEND_TAKEN,
};
enum show_send_plan show_send_plan(const struct show_send_in *in);

/* ---- the card: the show profile in use ---- */

enum show_card_state {
	SHOW_CARD_NONE,         /* no show profile is in use */
	SHOW_CARD_WORKING,      /* saving, sending, downloading, switching or deleting */
	SHOW_CARD_SYNCED,       /* saved here and on CTD Relay */
	SHOW_CARD_WAITING,      /* saved here; goes to CTD Relay by itself */
	SHOW_CARD_NOT_SENT,     /* saved here, not on CTD Relay yet: Update sends it */
	SHOW_CARD_LOCAL,        /* saved here; no CTD Relay to send it to */
	SHOW_CARD_NOT_ALLOWED,  /* saved here; CTD Relay hasn't allowed show profiles for this connection */
	SHOW_CARD_PICK_PROFILE, /* saved here; no CTD Relay profile chosen */
	SHOW_CARD_TAKEN,        /* saved here; the chosen CTD Relay profile holds another show profile */
	SHOW_CARD_NEWER,        /* CTD Relay has a newer version, nothing new here: it can be loaded */
	SHOW_CARD_CHANGED_BOTH, /* changed here and on CTD Relay: the next Update asks which one to keep */
	SHOW_CARD_QUESTION,     /* that question is being asked now */
};

enum show_card_button {
	SHOW_CARD_UPDATE,   /* "Update" */
	SHOW_CARD_SAVE_NEW, /* "Save this setup…": no show profile is in use yet */
};

struct show_card_in {
	bool has_active;    /* a show profile is in use */
	int busy;           /* enum show_busy */
	bool live;          /* an output is running: nothing may be loaded */
	bool question_here; /* a "changed on CTD Relay" question about the show profile in use waits for its answer */
	/* the show profile in use */
	bool dirty;       /* saved here since CTD Relay last had it */
	bool queued;      /* in the retry queue */
	bool newer_ready; /* a newer version from CTD Relay is on this computer already, not loaded yet */
	enum show_sync_status status;
	int64_t saved_at;   /* when its newest version was saved, Unix seconds (0 unknown) */
	int64_t checked_at; /* when Update last looked at the setup, with or without changes (0 never) */
	struct show_send_in send;
};

struct show_card {
	enum show_card_state state;
	enum show_card_button button;
	bool button_enabled;
	/* A press of Update first asks which one to keep: the newer version from CTD Relay is on this computer but not
	 * loaded, so saving the loaded setup would silently put it on top of that one (no refusal from CTD Relay would
	 * stop it, as its newest version is this computer's base by now). */
	bool ask_first;
	bool offer_load;   /* show "Load it" (the newer version from CTD Relay) */
	bool load_enabled; /* ... which is off while live or busy */
	bool load_pulls;   /* ... and has to download it first */
	bool offer_allow;  /* show the "Allow" step: connected without the permission */
	/* The time the sentence names: the last successful Update. checked: that Update found nothing changed, so the
	 * sentence says "up to date, checked …" and not "updated …". 0: no time is known. */
	int64_t when;
	bool checked;
};
void show_card_view(const struct show_card_in *in, struct show_card *out);

/* Fills *in from the two states the dock polls (neither is changed). */
void show_card_input(const struct show_state *st, const struct show_sync_state *sy, struct show_card_in *in);

/* ---- the list: every other show profile, this computer's and CTD Relay's ---- */

enum show_row_kind {
	SHOW_ROW_SAVED,        /* here and on CTD Relay, the same */
	SHOW_ROW_LOCAL_ONLY,   /* only on this computer */
	SHOW_ROW_NOT_SENT,     /* saved here since CTD Relay last had it */
	SHOW_ROW_WAITING,      /* ... and in the retry queue */
	SHOW_ROW_NEWER,        /* CTD Relay has a newer version */
	SHOW_ROW_CHANGED_BOTH, /* changed here and on CTD Relay */
	SHOW_ROW_ON_RELAY,     /* on CTD Relay, not on this computer yet */
};

struct show_row {
	enum show_row_kind kind;
	char id[37];                  /* "" for one that is only on CTD Relay */
	const char *name;             /* borrowed from the states: valid as long as they are */
	const char *relay_profile_id; /* borrowed; "" when it isn't on CTD Relay */
	const char *saved_by;         /* borrowed: the computer that saved CTD Relay's newest version, "" unknown */
	int64_t saved_at;             /* Unix seconds; 0 unknown (only on CTD Relay) */
	int64_t revision;             /* CTD Relay's number for it, 0 none: for a tooltip, never the main view */
	int needs_reentry;            /* passwords or keys it uses that have no value on this computer */
	bool pull_first;              /* Switch downloads it from CTD Relay first */
};

/* Every show profile but the one in use: this computer's by name, then the ones only on CTD Relay. Returns how many
 * there are; at most max are written. */
size_t show_card_rows(const struct show_state *st, const struct show_sync_state *sy, struct show_row *rows, size_t max);

#ifdef __cplusplus
}
#endif

#endif
