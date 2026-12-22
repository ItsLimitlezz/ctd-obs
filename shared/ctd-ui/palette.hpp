/*
 * The CTD brand's colours and fonts (the Night theme of the CineTech Digital design system), for the Qt UI of every CTD
 * module: the CTD plugin (plugins/ctd-live-source, whose src/ui/brand.hpp adds the stylesheet, the buttons and the
 * stripe) and the vertical canvas (plugins/ctd-vertical-canvas, for its page tabs).
 *
 * The three families: Space Mono for everything you read or act on, Space Grotesk for titles, Chakra Petch for display.
 * The fonts ship in the CTD plugin's data/fonts (SIL Open Font License) and load once per module; without them the
 * system's mono and sans stand in.
 *
 * Header only. A target gets it by linking OBS::ctd-ui (CMakeLists.txt here), and includes "ctd-ui/palette.hpp".
 */

#pragma once

#include <obs-module.h>

#include <QColor>
#include <QFont>
#include <QFontDatabase>
#include <QString>
#include <QStringList>

namespace ctd {

/* Night theme tokens */
inline QColor voidColor()
{
	return QColor(0x04, 0x07, 0x0c);
}
inline QColor surface()
{
	return QColor(0x08, 0x11, 0x1a);
}
inline QColor surfaceRaised()
{
	return QColor(0x0b, 0x18, 0x21);
}
inline QColor line()
{
	return QColor(0x1a, 0x21, 0x27);
}
inline QColor lineStrong()
{
	return QColor(0x22, 0x2b, 0x34);
}
inline QColor ink()
{
	return QColor(0xf2, 0xfb, 0xff);
}
inline QColor inkBody()
{
	return QColor(0xb9, 0xc6, 0xce);
}
inline QColor inkMuted()
{
	return QColor(0x8b, 0xa3, 0xaf);
}
inline QColor cyan()
{
	return QColor(0x39, 0xe7, 0xff);
}
inline QColor cyanDeep()
{
	return QColor(0x0d, 0x2b, 0x33);
}
inline QColor magenta()
{
	return QColor(0xff, 0x00, 0xb8);
}
inline QColor onAccent()
{
	return QColor(0x04, 0x07, 0x0c);
}
/* tally red: only ever beside a word that says what it means (DOWN, PGM, NOT ON SERVER) */
inline QColor tallyRed()
{
	return QColor(0xff, 0x00, 0x00);
}

enum class Face { Mono, Heading, Display };

/* A font file of the brand, or nullptr (bfree it). The fonts ship with the CTD plugin (its data/fonts), so the CTD plugin
 * and every other module of CTD OBS that draws in the brand load the same files. */
inline char *fontFile(const char *file)
{
	obs_module_t *owner = obs_get_module("ctd-live-source");
	return obs_find_module_file(owner ? owner : obs_current_module(), file);
}

inline QString family(Face face)
{
	static bool loaded = false;
	/* the system's own faces, if the bundled ones can't be loaded */
#ifdef __APPLE__
	static QString mono = "Menlo", heading = "Helvetica Neue", display = "Helvetica Neue";
#else
	static QString mono = "Consolas", heading = "Segoe UI", display = "Segoe UI";
#endif
	if (!loaded) {
		loaded = true;
		const char *files[] = {"fonts/SpaceMono-Regular.ttf",    "fonts/SpaceMono-Bold.ttf",
				       "fonts/SpaceGrotesk-Medium.ttf",  "fonts/SpaceGrotesk-Bold.ttf",
				       "fonts/ChakraPetch-SemiBold.ttf", "fonts/ChakraPetch-Bold.ttf"};
		for (const char *file : files) {
			char *path = fontFile(file);
			if (!path) {
				continue;
			}
			const int id = QFontDatabase::addApplicationFont(QString::fromUtf8(path));
			bfree(path);
			const QStringList families = id >= 0 ? QFontDatabase::applicationFontFamilies(id)
							     : QStringList();
			if (families.isEmpty()) {
				continue;
			}
			if (families.first().contains("Mono")) {
				mono = families.first();
			} else if (families.first().contains("Grotesk")) {
				heading = families.first();
			} else if (families.first().contains("Chakra")) {
				display = families.first();
			}
		}
	}
	return face == Face::Mono ? mono : face == Face::Heading ? heading : display;
}

/* A brand font at a pixel size. upper: set in capitals; spacing: extra pixels between letters. */
inline QFont font(Face face, int px, int weight = QFont::Normal, bool upper = false, qreal spacing = 0)
{
	QFont f(family(face));
	f.setPixelSize(px);
	f.setWeight(static_cast<QFont::Weight>(weight));
	if (upper) {
		f.setCapitalization(QFont::AllUppercase);
	}
	if (spacing > 0) {
		f.setLetterSpacing(QFont::AbsoluteSpacing, spacing);
	}
	f.setStyleHint(face == Face::Mono ? QFont::Monospace : QFont::SansSerif);
	return f;
}

} // namespace ctd
