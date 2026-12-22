#include "relay-pages.h"

#include <stddef.h>

static const char *const names[CTD_RELAY_PAGE_COUNT] = {"stream", "show", "overlays", "feeds", "chat"};

const char *ctd_relay_page_name(enum ctd_relay_page page)
{
	const int index = (int)page;
	return index >= 0 && index < CTD_RELAY_PAGE_COUNT ? names[index] : names[CTD_RELAY_PAGE_STREAM];
}

/* ASCII only: these are ids, never user text */
static bool same_word(const char *a, const char *b)
{
	for (; *a && *b; a++, b++) {
		const char x = *a >= 'A' && *a <= 'Z' ? (char)(*a - 'A' + 'a') : *a;
		const char y = *b >= 'A' && *b <= 'Z' ? (char)(*b - 'A' + 'a') : *b;
		if (x != y)
			return false;
	}
	return *a == *b;
}

enum ctd_relay_page ctd_relay_page_from(const char *name, enum ctd_relay_page fallback)
{
	/* the docks from before there were two: saved links and other modules may still name them */
	static const struct {
		const char *dock;
		enum ctd_relay_page page;
	} docks[] = {
		{"ctd-multistream", CTD_RELAY_PAGE_STREAM},
		{"ctd-overlays", CTD_RELAY_PAGE_OVERLAYS},
		{"ctd-hub", CTD_RELAY_PAGE_FEEDS},
	};
	if (!name || !*name)
		return fallback;
	for (int i = 0; i < CTD_RELAY_PAGE_COUNT; i++)
		if (same_word(name, names[i]))
			return (enum ctd_relay_page)i;
	for (size_t i = 0; i < sizeof(docks) / sizeof(docks[0]); i++)
		if (same_word(name, docks[i].dock))
			return docks[i].page;
	return fallback;
}

enum ctd_relay_page ctd_relay_page_shown(enum ctd_relay_page wanted, bool show_profiles_available)
{
	const int index = (int)wanted;
	if (index < 0 || index >= CTD_RELAY_PAGE_COUNT)
		return CTD_RELAY_PAGE_STREAM;
	if (wanted == CTD_RELAY_PAGE_SHOW && !show_profiles_available)
		return CTD_RELAY_PAGE_STREAM;
	return wanted;
}
