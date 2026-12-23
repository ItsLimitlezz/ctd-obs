/* The Show profile card (src/show/card.c): where an Update goes after the local save, what the card says in every
 * situation the dock can be in, and the one list of the other show profiles. */
#include "unit.h"
#include "card.h"

#define ACTIVE "0f8fad5b-d9cb-469f-a165-70867728950e"
#define OTHER "7c9e6679-7425-40de-944b-e07fc1f90ae7"
#define THIRD "5d1e7a9c-0000-4000-8000-000000000001"

static void test_times(void)
{
	CHECK(show_iso_to_epoch("1970-01-01T00:00:00Z") == 0);
	CHECK(show_iso_to_epoch("1970-01-02T00:00:01Z") == 86401);
	CHECK(show_iso_to_epoch("2026-12-22T19:45:42Z") == 1797968742);
	CHECK(show_iso_to_epoch("2026-12-22T19:45:42") == 1797968742);
	CHECK(show_iso_to_epoch("2026-12-22T19:45:42.123Z") == 1797968742);
	CHECK(show_iso_to_epoch("2026-12-22T20:45:42+01:00") == 1797968742);
	CHECK(show_iso_to_epoch("2026-12-22T14:15:42-05:30") == 1797968742);
	CHECK(show_iso_to_epoch("2024-02-29T12:00:00Z") == 1709208000); /* a leap day */
	CHECK(show_iso_to_epoch("2000-03-01T00:00:00Z") == 951868800);
	/* not a time: 0, which the dock shows as no time at all */
	CHECK(show_iso_to_epoch(NULL) == 0);
	CHECK(show_iso_to_epoch("") == 0);
	CHECK(show_iso_to_epoch("yesterday") == 0);
	CHECK(show_iso_to_epoch("2026-13-01T00:00:00Z") == 0);
	CHECK(show_iso_to_epoch("2026-12-22T19:45:42 UTC") == 0);
	CHECK(show_iso_to_epoch("2026-12-22T19:45:42+0100") == 0);
}

static enum show_send_plan plan(bool linked, bool paired, bool connected, bool allowed, bool chosen, bool taken)
{
	const struct show_send_in in = {linked, paired, connected, allowed, chosen, taken};
	return show_send_plan(&in);
}

static void test_send_plan(void)
{
	/* a show profile CTD Relay already has */
	CHECK(plan(true, true, true, true, true, false) == SHOW_SEND_NOW);
	CHECK(plan(true, true, true, true, false, false) == SHOW_SEND_NOW); /* it has its own place: no choice needed */
	CHECK(plan(true, true, true, true, true, true) == SHOW_SEND_NOW);
	CHECK(plan(true, true, false, true, true, false) == SHOW_SEND_QUEUE); /* CTD Relay out of reach */
	CHECK(plan(true, false, false, false, false, false) ==
	      SHOW_SEND_QUEUE); /* unpaired since: until paired again */
	CHECK(plan(true, true, true, false, true, false) == SHOW_SEND_NOT_ALLOWED);

	/* one that was never on CTD Relay */
	CHECK(plan(false, false, false, false, false, false) == SHOW_SEND_NO_RELAY); /* CTD OBS on its own */
	CHECK(plan(false, false, false, true, true, false) == SHOW_SEND_NO_RELAY);
	CHECK(plan(false, true, true, true, true, false) == SHOW_SEND_NOW); /* links to the chosen profile */
	CHECK(plan(false, true, false, true, true, false) == SHOW_SEND_QUEUE);
	CHECK(plan(false, true, true, false, true, false) == SHOW_SEND_NOT_ALLOWED); /* the first thing to put right */
	CHECK(plan(false, true, true, true, false, false) == SHOW_SEND_PICK_PROFILE);
	CHECK(plan(false, true, false, true, false, false) == SHOW_SEND_PICK_PROFILE);
	/* never onto a CTD Relay profile that holds another show profile of this computer, reachable or not */
	CHECK(plan(false, true, true, true, true, true) == SHOW_SEND_TAKEN);
	CHECK(plan(false, true, false, true, true, true) == SHOW_SEND_TAKEN);
}

/* a show profile in use, saved here and on CTD Relay, CTD Relay connected and allowed */
static struct show_card_in synced(void)
{
	struct show_card_in in;
	memset(&in, 0, sizeof(in));
	in.has_active = true;
	in.busy = SHOW_IDLE;
	in.status = SHOW_SYNC_UP_TO_DATE;
	in.saved_at = 1000;
	in.checked_at = 1000;
	in.send.linked = in.send.paired = in.send.connected = in.send.allowed = in.send.target_chosen = true;
	return in;
}

static void test_view(void)
{
	struct show_card_in in;
	struct show_card c;

	/* nothing saved yet: the button saves a new one, and works */
	memset(&in, 0, sizeof(in));
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NONE && c.button == SHOW_CARD_SAVE_NEW && c.button_enabled);
	CHECK(!c.offer_load && !c.offer_allow && !c.ask_first && c.when == 0);

	/* up to date after an Update that changed something: "Updated <when it was saved>" */
	in = synced();
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_SYNCED && c.button == SHOW_CARD_UPDATE && c.button_enabled);
	CHECK(c.when == 1000 && !c.checked && !c.ask_first && !c.offer_load);

	/* THE bug this card replaces: Update with nothing changed. The time is the press, not the old save. */
	in.checked_at = 5000;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_SYNCED && c.when == 5000 && c.checked);
	/* a profile saved before checkedAt existed: its save time, as an update */
	in.checked_at = 0;
	show_card_view(&in, &c);
	CHECK(c.when == 1000 && !c.checked);

	/* updating: every kind of work shows as working, and the button waits */
	const int working[] = {SHOW_SAVING, SHOW_UPLOADING, SHOW_PULLING, SHOW_SWITCHING, SHOW_DELETING};
	for (size_t i = 0; i < sizeof(working) / sizeof(*working); i++) {
		in = synced();
		in.busy = working[i];
		show_card_view(&in, &c);
		CHECK(c.state == SHOW_CARD_WORKING && c.button == SHOW_CARD_UPDATE && !c.button_enabled);
		in.has_active = false;
		show_card_view(&in, &c);
		CHECK(c.state == SHOW_CARD_WORKING && c.button == SHOW_CARD_SAVE_NEW && !c.button_enabled);
	}

	/* CTD Relay offline after an Update: saved here, queued, goes by itself */
	in = synced();
	in.dirty = in.queued = true;
	in.send.connected = false;
	in.status = SHOW_SYNC_UNKNOWN;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_WAITING && c.button_enabled && !c.offer_allow);
	/* offline with nothing new: still saved here and on CTD Relay, as far as anyone knows */
	in.dirty = in.queued = false;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_SYNCED);
	/* queued and CTD Relay is back: still waiting (the queue has its own pace), never "not sent" */
	in = synced();
	in.dirty = in.queued = true;
	in.status = SHOW_SYNC_NOT_BACKED_UP;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_WAITING);

	/* saved here by an older version's Update (never sent, not queued): Update sends it */
	in = synced();
	in.dirty = true;
	in.status = SHOW_SYNC_NOT_BACKED_UP;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NOT_SENT);
	in.send.connected = false;
	in.status = SHOW_SYNC_UNKNOWN;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NOT_SENT); /* out of reach and not queued: the next Update queues it */

	/* CTD OBS without any CTD Relay */
	memset(&in, 0, sizeof(in));
	in.has_active = in.dirty = true;
	in.saved_at = in.checked_at = 1000;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_LOCAL && c.button_enabled && !c.offer_allow);

	/* never linked: the chosen CTD Relay profile is where it goes */
	in.send.paired = in.send.connected = in.send.allowed = in.send.target_chosen = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NOT_SENT);
	in.send.target_chosen = false;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_PICK_PROFILE);
	in.send.target_chosen = in.send.target_taken = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_TAKEN);

	/* missing permission: said in the card, with the Allow step, and Update still saves here */
	in = synced();
	in.dirty = true;
	in.status = SHOW_SYNC_NOT_BACKED_UP;
	in.send.allowed = false;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NOT_ALLOWED && c.offer_allow && c.button_enabled);
	/* ... the Allow step shows whatever else is going on, and with nothing in use */
	in.busy = SHOW_SAVING;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_WORKING && c.offer_allow);
	memset(&in, 0, sizeof(in));
	in.send.paired = in.send.connected = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NONE && c.offer_allow);
	/* not connected: nothing to allow, whatever the stale flag says */
	in.send.connected = false;
	show_card_view(&in, &c);
	CHECK(!c.offer_allow);

	/* changed on CTD Relay by someone else, nothing new here, not downloaded yet: it can be loaded (downloading
	 * first), and an Update needn't ask: CTD Relay refuses it and the dock asks then */
	in = synced();
	in.status = SHOW_SYNC_UPDATE_READY;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NEWER && c.offer_load && c.load_enabled && c.load_pulls && !c.ask_first);
	/* ... downloaded but not loaded: an Update would go on top of it with no refusal, so it asks first */
	in.newer_ready = true;
	in.status = SHOW_SYNC_UP_TO_DATE;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NEWER && c.offer_load && !c.load_pulls && c.ask_first && c.button_enabled);
	/* ... and never loaded while live */
	in.live = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_NEWER && c.offer_load && !c.load_enabled && c.ask_first);

	/* changed here and on CTD Relay: the next Update asks */
	in = synced();
	in.dirty = true;
	in.status = SHOW_SYNC_CONFLICT;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_CHANGED_BOTH && c.button_enabled && !c.offer_load);
	/* queued or not makes no difference to that */
	in.queued = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_CHANGED_BOTH);
	/* the question is open: answer it first */
	in.question_here = true;
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_QUESTION && !c.button_enabled);
	/* a question about another show profile leaves this one's button alone (question_here is false for it) */
	in = synced();
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_SYNCED && c.button_enabled);
}

static struct show_entry entry(const char *id, const char *name, const char *relay, bool dirty, bool active)
{
	struct show_entry e;
	memset(&e, 0, sizeof(e));
	snprintf(e.id, sizeof(e.id), "%s", id);
	e.name = (char *)name;
	e.relay_profile_id = (char *)relay;
	e.dirty = dirty;
	e.active = active;
	e.saved_at = (char *)"2026-12-22T19:45:42Z";
	e.checked_at = (char *)"2026-12-22T19:50:00Z";
	e.last_applied_at = (char *)"";
	e.head_seq = 3;
	return e;
}

static struct show_sync_entry sync_entry_of(const char *id, enum show_sync_status status, bool queued)
{
	struct show_sync_entry s;
	memset(&s, 0, sizeof(s));
	snprintf(s.id, sizeof(s.id), "%s", id);
	s.status = status;
	s.queued = queued;
	s.remote_head = -1;
	return s;
}

static void test_states(void)
{
	struct show_entry entries[3] = {
		entry(ACTIVE, "DPRTMNT", "default", false, true),
		entry(OTHER, "Friday Night", "friday", true, false),
		entry(THIRD, "Rehearsal", "", true, false),
	};
	entries[1].revision = 7;
	entries[1].needs_reentry = 2;
	struct show_sync_entry sync[3] = {
		sync_entry_of(ACTIVE, SHOW_SYNC_UP_TO_DATE, false),
		sync_entry_of(OTHER, SHOW_SYNC_NOT_BACKED_UP, true),
		sync_entry_of(THIRD, SHOW_SYNC_LOCAL_ONLY, false),
	};
	struct show_sync_remote remotes[3];
	memset(remotes, 0, sizeof(remotes));
	remotes[0].relay_profile_id = (char *)"default";
	remotes[0].name = (char *)"Main";
	remotes[0].head = 4;
	remotes[0].saved_by = (char *)"this-pc";
	snprintf(remotes[0].local_id, sizeof(remotes[0].local_id), "%s", ACTIVE);
	remotes[1].relay_profile_id = (char *)"friday";
	remotes[1].name = (char *)"Friday";
	remotes[1].head = 7;
	remotes[1].saved_by = (char *)"mac-studio";
	snprintf(remotes[1].local_id, sizeof(remotes[1].local_id), "%s", OTHER);
	remotes[2].relay_profile_id = (char *)"tour";
	remotes[2].name = (char *)"Tour 2027";
	remotes[2].head = 12;
	remotes[2].saved_by = (char *)"mac-studio";

	struct show_state st;
	memset(&st, 0, sizeof(st));
	st.available = true;
	st.busy = SHOW_IDLE;
	st.active_id = (char *)ACTIVE;
	st.entries = entries;
	st.count = 3;
	struct show_sync_state sy;
	memset(&sy, 0, sizeof(sy));
	sy.relay_connected = sy.relay_paired = sy.relay_allowed = true;
	sy.relay_profile_id = (char *)"default";
	sy.entries = sync;
	sy.count = 3;
	sy.remotes = remotes;
	sy.remote_count = 3;

	/* the card's input, from what the dock polls */
	struct show_card_in in;
	struct show_card c;
	show_card_input(&st, &sy, &in);
	CHECK(in.has_active && !in.dirty && !in.queued && !in.newer_ready && !in.question_here);
	CHECK(in.status == SHOW_SYNC_UP_TO_DATE && in.saved_at == 1797968742 && in.checked_at == 1797969000);
	CHECK(in.send.linked && in.send.paired && in.send.connected && in.send.allowed && in.send.target_chosen);
	CHECK(!in.send.target_taken); /* its own CTD Relay profile isn't "taken" */
	show_card_view(&in, &c);
	CHECK(c.state == SHOW_CARD_SYNCED && c.checked && c.when == 1797969000);

	/* a newer version from CTD Relay that is on this computer and not loaded: from the store (after a restart) or
	 * from this run's download; either one makes Update ask first */
	entries[0].relay_unloaded = true;
	show_card_input(&st, &sy, &in);
	show_card_view(&in, &c);
	CHECK(in.newer_ready && c.state == SHOW_CARD_NEWER && c.ask_first && !c.load_pulls);
	entries[0].relay_unloaded = false;
	sync[0].update_ready = true;
	show_card_input(&st, &sy, &in);
	CHECK(in.newer_ready);
	sync[0].update_ready = false;

	/* a question about the show profile in use, and one about another */
	sy.conflict = true;
	snprintf(sy.conflict_id, sizeof(sy.conflict_id), "%s", ACTIVE);
	show_card_input(&st, &sy, &in);
	CHECK(in.question_here);
	snprintf(sy.conflict_id, sizeof(sy.conflict_id), "%s", OTHER);
	show_card_input(&st, &sy, &in);
	CHECK(!in.question_here);
	sy.conflict = false;

	/* the list: the others of this computer by name, then the one only on CTD Relay; never the one in use */
	struct show_row rows[8];
	size_t n = show_card_rows(&st, &sy, rows, 8);
	CHECK(n == 3);
	CHECK_STR(rows[0].name, "Friday Night");
	CHECK_STR(rows[0].id, OTHER);
	CHECK(rows[0].kind == SHOW_ROW_WAITING && !rows[0].pull_first && rows[0].revision == 7);
	CHECK(rows[0].needs_reentry == 2 && rows[0].saved_at == 1797968742);
	CHECK_STR(rows[0].saved_by, "mac-studio");
	CHECK_STR(rows[1].name, "Rehearsal");
	CHECK(rows[1].kind == SHOW_ROW_LOCAL_ONLY && !rows[1].pull_first);
	CHECK_STR(rows[1].relay_profile_id, "");
	CHECK_STR(rows[2].name, "Tour 2027");
	CHECK(rows[2].kind == SHOW_ROW_ON_RELAY && rows[2].pull_first && rows[2].id[0] == '\0');
	CHECK_STR(rows[2].relay_profile_id, "tour");
	CHECK_STR(rows[2].saved_by, "mac-studio");
	/* more than fit: the count says so, nothing past max is written */
	memset(rows, 0, sizeof(rows));
	CHECK(show_card_rows(&st, &sy, rows, 1) == 3 && rows[1].name == NULL);

	/* each state of a row */
	sync[1].queued = false;
	show_card_rows(&st, &sy, rows, 8);
	CHECK(rows[0].kind == SHOW_ROW_NOT_SENT);
	sync[1].status = SHOW_SYNC_CONFLICT;
	show_card_rows(&st, &sy, rows, 8);
	CHECK(rows[0].kind == SHOW_ROW_CHANGED_BOTH && !rows[0].pull_first);
	entries[1].dirty = false;
	sync[1].status = SHOW_SYNC_UPDATE_READY;
	show_card_rows(&st, &sy, rows, 8);
	CHECK(rows[0].kind == SHOW_ROW_NEWER && rows[0].pull_first); /* Switch downloads it first */
	sync[1].status = SHOW_SYNC_UP_TO_DATE;
	show_card_rows(&st, &sy, rows, 8);
	CHECK(rows[0].kind == SHOW_ROW_SAVED && !rows[0].pull_first);
	sync[1].status = SHOW_SYNC_UNKNOWN; /* CTD Relay out of reach: as saved here */
	show_card_rows(&st, &sy, rows, 8);
	CHECK(rows[0].kind == SHOW_ROW_SAVED && !rows[0].pull_first);

	/* nothing in use: every show profile is in the list, and the card offers to save a new one */
	st.active_id = (char *)"";
	entries[0].active = false;
	n = show_card_rows(&st, &sy, rows, 8);
	CHECK(n == 4);
	CHECK_STR(rows[0].name, "DPRTMNT");
	show_card_input(&st, &sy, &in);
	show_card_view(&in, &c);
	CHECK(!in.has_active && c.state == SHOW_CARD_NONE && c.button == SHOW_CARD_SAVE_NEW);

	/* the one in use was never on CTD Relay, and the chosen CTD Relay profile holds another show profile of this
	 * computer: it stays here and says so, instead of landing on top of that one */
	st.active_id = (char *)THIRD;
	entries[2].active = true;
	show_card_input(&st, &sy, &in);
	show_card_view(&in, &c);
	CHECK(!in.send.linked && in.send.target_taken && c.state == SHOW_CARD_TAKEN);
	/* another CTD Relay profile chosen, one no show profile of this computer belongs to: Update sends it there */
	sy.relay_profile_id = (char *)"tour";
	show_card_input(&st, &sy, &in);
	show_card_view(&in, &c);
	CHECK(!in.send.target_taken && c.state == SHOW_CARD_NOT_SENT);
	/* no sync entry yet (the first two seconds after a start): classified from what the store says */
	sy.count = 0;
	show_card_input(&st, &sy, &in);
	CHECK(in.has_active && in.status == SHOW_SYNC_LOCAL_ONLY && !in.queued);
}

void test_card(void);
void test_card(void)
{
	test_times();
	test_send_plan();
	test_view();
	test_states();
}
