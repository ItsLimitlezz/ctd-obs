/* The Show profile card of the CTD Relay dock: the show profile in use with one sentence about it and one button
 * (Update), then one list of the other show profiles, this computer's and CTD Relay's together, each with Switch.
 *
 * What the card says and which button it shows is decided in src/show/card.c (pure C, unit-tested); this file only
 * puts it into words and widgets and calls the show_* / show_sync_* API. It is polled by the dock's own timer through
 * refresh(), and hides itself on stock OBS (no CTD OBS core procs), so the rest of the dock is unchanged there. */
#ifndef CTD_UI_SHOW_SECTION_HPP
#define CTD_UI_SHOW_SECTION_HPP

#include <QString>
#include <QVector>
#include <QWidget>

#include <cstdint>

#include "../show/card.h"

class QFrame;
class QLabel;
class QMenu;
class QProgressBar;
class QPushButton;
class QVBoxLayout;

class ShowProfilesSection : public QWidget {
public:
	explicit ShowProfilesSection(QWidget *parent = nullptr);

	/* Call from the dock's existing 500 ms timer. */
	void refresh();

	/* False on stock OBS: there are no show profiles, and the dock leaves the page out. */
	bool available() const { return available_; }
	/* The card is waiting for an answer (which version to keep): the dock marks the page's tab. */
	bool asks() const { return ask_ != Ask::None; }

private:
	/* which "which one do you want to keep?" the card is asking */
	enum class Ask {
		None,
		Conflict, /* CTD Relay refused an upload: someone else saved a newer version there */
		OverNewer /* Update was pressed while a newer version from CTD Relay waits here, not loaded */
	};
	struct Other {
		QString id, relay, name;
		bool pullFirst = false;
	};

	void pressMain();
	void saveNew();
	void loadNewer();
	void answer(bool mine);
	void answerLink(const QString &link);
	void switchTo(const Other &other);
	void revert();
	void openDevices();
	void fillMore();
	void deleteOne(const QString &id, const QString &name);
	void showAllow();
	void showRows(const struct show_state &state, const struct show_sync_state &sync);
	QString sentence(const struct show_card &view, const struct show_sync_state &sync) const;
	QString workingLine(int busy, const struct show_sync_state &sync) const;

	QFrame *card_;
	QLabel *name_;
	QLabel *sentence_;
	QProgressBar *progress_;
	QPushButton *main_;
	QPushButton *more_;
	QMenu *moreMenu_;
	QPushButton *load_;
	QWidget *question_;
	QLabel *questionText_;
	QPushButton *useMine_;
	QPushButton *useTheirs_;
	QLabel *questionLinks_;
	QLabel *allowNote_;
	QPushButton *allow_;
	QLabel *message_;
	QLabel *othersTitle_;
	QLabel *liveLine_;
	QVBoxLayout *rows_;
	QString rowsKey_;

	/* from the last refresh: what the buttons act on */
	bool available_ = false;
	struct show_card view_ = {};
	int busy_ = 0;
	bool live_ = false;
	bool connected_ = false;
	QString liveReason_;
	QString activeId_;
	QString activeName_;
	QString activeRelay_;
	QVector<Other> locals_; /* this computer's other show profiles: More > Delete */
	Ask ask_ = Ask::None;
	bool askOver_ = false;
	/* the conflict the card asks about: an answer applies to it only, not to one that replaces it meanwhile */
	QByteArray conflictId_;
	uint64_t conflictSeq_ = 0;
};

#endif
