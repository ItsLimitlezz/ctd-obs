/*
 * Emotes in the docks' chat (the CTD Producer and CTD Relay docks). CTD Relay sends each emote's name and the address
 * of its picture; this loads the pictures and draws them in the text.
 *
 * Pictures come straight from the platform's own servers (Twitch, Kick), over https only, on worker threads, and are
 * kept in the plugin's config folder ("emotes"), so an emote is downloaded once. Until its picture is there, or when
 * it can't be had, an emote is its name. Everything here is for the UI thread.
 */
#pragma once

#include <obs-data.h>

#include <QHash>
#include <QImage>
#include <QObject>
#include <QPlainTextEdit>
#include <QString>
#include <QTextBrowser>
#include <QTextObjectInterface>

#include <cstdint>
#include <memory>
#include <utility>
#include <vector>

#include "producer-core.h"

namespace ctd {

/* A chat message's parts (the "fragments" of CTD Relay's chat.message data), for producer_parts_match. Their strings
 * live in `fragments`, which the caller releases. */
void loadParts(obs_data_t *data, std::vector<obs_data_t *> &fragments, std::vector<struct producer_part> &parts);

} // namespace ctd

namespace ctd::emotes {

constexpr int kHeight = 20; /* how tall an emote is drawn, in the docks' 12 px text */

/* The pictures, shared by both docks. */
class Store {
public:
	static Store &get();

	/* The picture at an address from producer_emote_image. Null while it loads (which this starts) or when it can't
	 * be had. */
	QImage image(const QString &url);
	/* Takes in what the workers loaded. The number changes whenever there are new pictures to draw. */
	uint64_t poll();

	/* How a picture gets into a file; the tests replace it. False when it didn't. */
	using Fetch = bool (*)(const QString &url, const QString &file);
	void setFetch(Fetch fetch, const QString &folder, int keepFiles = 3000);

private:
	struct Entry {
		QImage image;
		bool loading = false;
		int failures = 0;
		int64_t retryAt = 0; /* ms */
		uint64_t used = 0;
	};
	struct Shared;

	Store();
	void request(const QString &url);
	void makeRoom();

	QHash<QString, Entry> entries_;
	std::shared_ptr<Shared> shared_;
	QString folder_;
	uint64_t version_ = 0;
	uint64_t clock_ = 0;
};

/* Draws an emote inside a text document: its picture, or its name while there is none. */
class EmoteObject : public QObject, public QTextObjectInterface {
	Q_OBJECT
	Q_INTERFACES(QTextObjectInterface)
public:
	using QObject::QObject;
	QSizeF intrinsicSize(QTextDocument *document, int position, const QTextFormat &format) override;
	void drawObject(QPainter *painter, const QRectF &rect, QTextDocument *document, int position,
			const QTextFormat &format) override;
};

/* The CTD Producer dock's chat: plain text, with emotes. Copied text has the emotes' names, and so do tooltips. */
class PlainView : public QPlainTextEdit {
public:
	explicit PlainView(QWidget *parent);
	/* an emote at the cursor; `format` is the text's around it */
	void insertEmote(QTextCursor &cursor, const QString &url, const QString &name, const QTextCharFormat &format);
	/* new pictures arrived: lay the lines out again with them */
	void redrawEmotes();

protected:
	QMimeData *createMimeDataFromSelection() const override;
	bool viewportEvent(QEvent *event) override;
};

/* The CTD Relay dock's chat: HTML in which an <img> can only be an emote. Nothing else is ever loaded, least of all a
 * local file. */
class HtmlView : public QTextBrowser {
public:
	explicit HtmlView(QWidget *parent);
	/* the HTML for an emote: its picture, or its name while there is none */
	QString html(const QString &url, const QString &name);
	/* before the HTML is made anew: the emotes in what is shown now are done with */
	void forget();

protected:
	QVariant loadResource(int type, const QUrl &name) override;
	QMimeData *createMimeDataFromSelection() const override;

private:
	QHash<int, std::pair<QString, QString>> shown_; /* the address and name of <img src="emote:<number>"> */
	int last_ = 0;
};

} // namespace ctd::emotes
