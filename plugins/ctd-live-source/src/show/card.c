/* The Show profile card's decisions. See card.h. */
#include "card.h"

#include <string.h>

/* ------------------------------------------------------------- times --- */

static bool digits(const char *s, int count, int *out)
{
	int value = 0;
	for (int i = 0; i < count; i++) {
		if (s[i] < '0' || s[i] > '9')
			return false;
		value = value * 10 + (s[i] - '0');
	}
	*out = value;
	return true;
}

/* days since 1970-01-01 of a civil date (the usual era arithmetic; right for every Gregorian date) */
static int64_t days_from_civil(int64_t y, int m, int d)
{
	y -= m <= 2;
	const int64_t era = (y >= 0 ? y : y - 399) / 400;
	const int64_t yoe = y - era * 400;
	const int64_t doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
	const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
	return era * 146097 + doe - 719468;
}

int64_t show_iso_to_epoch(const char *iso)
{
	int year, month, day, hour, minute, second;
	if (!iso || strlen(iso) < 19)
		return 0;
	if (!digits(iso, 4, &year) || iso[4] != '-' || !digits(iso + 5, 2, &month) || iso[7] != '-' ||
	    !digits(iso + 8, 2, &day) || (iso[10] != 'T' && iso[10] != ' ') || !digits(iso + 11, 2, &hour) ||
	    iso[13] != ':' || !digits(iso + 14, 2, &minute) || iso[16] != ':' || !digits(iso + 17, 2, &second))
		return 0;
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60)
		return 0;
	const char *rest = iso + 19;
	if (*rest == '.') { /* fractions of a second: dropped */
		rest++;
		while (*rest >= '0' && *rest <= '9')
			rest++;
	}
	int64_t offset = 0;
	if (*rest == '+' || *rest == '-') {
		int oh, om;
		if (!digits(rest + 1, 2, &oh) || rest[3] != ':' || !digits(rest + 4, 2, &om) || rest[6] != '\0')
			return 0;
		offset = (int64_t)(oh * 60 + om) * 60 * (*rest == '+' ? 1 : -1);
	} else if (!(rest[0] == 'Z' && rest[1] == '\0') && rest[0] != '\0') {
		return 0;
	}
	return days_from_civil(year, month, day) * 86400 + hour * 3600 + minute * 60 + second - offset;
}

/* ------------------------------------------------------------ Update --- */

enum show_send_plan show_send_plan(const struct show_send_in *in)
{
	if (!in->linked && !in->paired)
		return SHOW_SEND_NO_RELAY;
	if (in->connected && !in->allowed)
		return SHOW_SEND_NOT_ALLOWED;
	if (!in->linked) {
		if (!in->target_chosen)
			return SHOW_SEND_PICK_PROFILE;
		if (in->target_taken)
			return SHOW_SEND_TAKEN;
	}
	return in->connected ? SHOW_SEND_NOW : SHOW_SEND_QUEUE;
}

/* -------------------------------------------------------------- card --- */

void show_card_view(const struct show_card_in *in, struct show_card *out)
{
	memset(out, 0, sizeof(*out));
	const bool idle = in->busy == SHOW_IDLE;
	out->button = in->has_active ? SHOW_CARD_UPDATE : SHOW_CARD_SAVE_NEW;
	out->button_enabled = idle && !(in->has_active && in->question_here);
	out->offer_allow = in->send.connected && !in->send.allowed;
	if (!idle) {
		out->state = SHOW_CARD_WORKING;
		return;
	}
	if (!in->has_active) {
		out->state = SHOW_CARD_NONE;
		return;
	}

	/* the time: the last press of Update that worked. It found nothing changed when it is later than the save. */
	out->when = in->checked_at > in->saved_at ? in->checked_at : in->saved_at;
	out->checked = in->checked_at > in->saved_at && in->saved_at > 0;

	const bool unsent = in->dirty || !in->send.linked;
	if (in->question_here) {
		out->state = SHOW_CARD_QUESTION;
	} else if (in->newer_ready || (!unsent && in->status == SHOW_SYNC_UPDATE_READY)) {
		out->state = SHOW_CARD_NEWER;
		out->offer_load = true;
		out->load_enabled = !in->live;
		out->load_pulls = !in->newer_ready;
		out->ask_first = in->newer_ready;
	} else if (in->status == SHOW_SYNC_CONFLICT) {
		out->state = SHOW_CARD_CHANGED_BOTH;
	} else if (!unsent) {
		out->state = SHOW_CARD_SYNCED;
	} else if (in->queued) {
		out->state = SHOW_CARD_WAITING;
	} else {
		switch (show_send_plan(&in->send)) {
		case SHOW_SEND_NOW:
		case SHOW_SEND_QUEUE: /* not in the queue (saved by an older version, or an answer put off): Update does it */
			out->state = SHOW_CARD_NOT_SENT;
			break;
		case SHOW_SEND_NO_RELAY:
			out->state = SHOW_CARD_LOCAL;
			break;
		case SHOW_SEND_NOT_ALLOWED:
			out->state = SHOW_CARD_NOT_ALLOWED;
			break;
		case SHOW_SEND_PICK_PROFILE:
			out->state = SHOW_CARD_PICK_PROFILE;
			break;
		case SHOW_SEND_TAKEN:
			out->state = SHOW_CARD_TAKEN;
			break;
		}
	}
}

static const struct show_sync_entry *sync_entry(const struct show_sync_state *sy, const char *id)
{
	for (size_t i = 0; sy && i < sy->count; i++)
		if (strcmp(sy->entries[i].id, id) == 0)
			return &sy->entries[i];
	return NULL;
}

static bool has_text(const char *s)
{
	return s && *s;
}

/* another show profile of this computer already belongs to the CTD Relay profile chosen in the dock */
static bool target_taken(const struct show_state *st, const struct show_sync_state *sy, const char *self)
{
	if (!has_text(sy->relay_profile_id))
		return false;
	for (size_t i = 0; i < st->count; i++) {
		const struct show_entry *e = &st->entries[i];
		if (strcmp(e->id, self) != 0 && has_text(e->relay_profile_id) &&
		    strcmp(e->relay_profile_id, sy->relay_profile_id) == 0)
			return true;
	}
	return false;
}

void show_card_input(const struct show_state *st, const struct show_sync_state *sy, struct show_card_in *in)
{
	memset(in, 0, sizeof(*in));
	in->busy = st->busy;
	in->live = st->live;
	in->send.paired = sy->relay_paired;
	in->send.connected = sy->relay_connected;
	in->send.allowed = sy->relay_allowed;
	in->send.target_chosen = has_text(sy->relay_profile_id);
	const struct show_entry *active = NULL;
	for (size_t i = 0; has_text(st->active_id) && i < st->count && !active; i++)
		if (strcmp(st->entries[i].id, st->active_id) == 0)
			active = &st->entries[i];
	if (!active)
		return;
	const struct show_sync_entry *s = sync_entry(sy, active->id);
	in->has_active = true;
	in->question_here = sy->conflict && strcmp(sy->conflict_id, active->id) == 0;
	in->dirty = active->dirty;
	in->queued = s && s->queued;
	in->newer_ready = active->relay_unloaded || (s && s->update_ready);
	in->status = s ? s->status
		       : show_sync_classify(has_text(active->relay_profile_id), active->revision, active->dirty, -1);
	in->saved_at = show_iso_to_epoch(active->saved_at);
	in->checked_at = show_iso_to_epoch(active->checked_at);
	in->send.linked = has_text(active->relay_profile_id);
	in->send.target_taken = !in->send.linked && target_taken(st, sy, active->id);
}

/* -------------------------------------------------------------- list --- */

static enum show_row_kind row_kind(const struct show_entry *e, const struct show_sync_entry *s)
{
	const enum show_sync_status status = s ? s->status : SHOW_SYNC_UNKNOWN;
	if (!has_text(e->relay_profile_id))
		return SHOW_ROW_LOCAL_ONLY;
	if (status == SHOW_SYNC_CONFLICT)
		return SHOW_ROW_CHANGED_BOTH;
	if (e->dirty)
		return s && s->queued ? SHOW_ROW_WAITING : SHOW_ROW_NOT_SENT;
	if (status == SHOW_SYNC_UPDATE_READY)
		return SHOW_ROW_NEWER;
	return SHOW_ROW_SAVED;
}

size_t show_card_rows(const struct show_state *st, const struct show_sync_state *sy, struct show_row *rows, size_t max)
{
	size_t count = 0;
	for (size_t i = 0; i < st->count; i++) {
		const struct show_entry *e = &st->entries[i];
		if (e->active || (has_text(st->active_id) && strcmp(e->id, st->active_id) == 0))
			continue;
		if (count < max) {
			const struct show_sync_entry *s = sync_entry(sy, e->id);
			struct show_row *row = &rows[count];
			memset(row, 0, sizeof(*row));
			row->kind = row_kind(e, s);
			memcpy(row->id, e->id, sizeof(row->id));
			row->id[sizeof(row->id) - 1] = '\0';
			row->name = e->name ? e->name : "";
			row->relay_profile_id = e->relay_profile_id ? e->relay_profile_id : "";
			row->saved_by = "";
			for (size_t k = 0; k < sy->remote_count; k++)
				if (strcmp(sy->remotes[k].local_id, e->id) == 0 && sy->remotes[k].saved_by)
					row->saved_by = sy->remotes[k].saved_by;
			row->saved_at = show_iso_to_epoch(e->saved_at);
			row->revision = e->revision;
			row->needs_reentry = e->needs_reentry;
			/* the newer version is fetched before the switch; one already here (or CTD Relay out of reach)
			 * is switched to as it is */
			row->pull_first = row->kind == SHOW_ROW_NEWER && sy->relay_connected;
		}
		count++;
	}
	for (size_t i = 0; i < sy->remote_count; i++) {
		const struct show_sync_remote *r = &sy->remotes[i];
		if (r->local_id[0])
			continue;
		if (count < max) {
			struct show_row *row = &rows[count];
			memset(row, 0, sizeof(*row));
			row->kind = SHOW_ROW_ON_RELAY;
			row->name = r->name ? r->name : "";
			row->relay_profile_id = r->relay_profile_id ? r->relay_profile_id : "";
			row->saved_by = r->saved_by ? r->saved_by : "";
			row->revision = r->head;
			row->pull_first = true;
		}
		count++;
	}
	return count;
}
