#include "show-section.hpp"

#include "brand.hpp"
#include "device-map-dialog.hpp"
#include "../show/show.h"
#include "../multistream.h"
#include "../show/sync.h"

#include <obs-frontend-api.h>
#include <obs-module.h>

#include <QDateTime>
#include <QFrame>
#include <QGridLayout>
#include <QHBoxLayout>
#include <QInputDialog>
#include <QLabel>
#include <QLocale>
#include <QMenu>
#include <QMessageBox>
#include <QProgressBar>
#include <QPushButton>
#include <QUrl>
#include <QVBoxLayout>

#include <vector>

namespace {

constexpr int kMaxNameLength = 64;

/* user-visible text, from data/locale */
QString uiText(const char *key)
{
	return QString::fromUtf8(obs_module_text(key));
}

/* "" when the name is fine, else why not */
QString nameProblem(const QString &name)
{
	if (name.isEmpty())
		return uiText("Show.NameEmpty");
	if (name.size() > kMaxNameLength)
		return uiText("Show.NameTooLong").arg(kMaxNameLength);
	static const QString bad = QStringLiteral("/\\:*?\"<>|");
	for (const QChar c : name)
		if (bad.contains(c))
			return uiText("Show.NameBadChars").arg(bad);
	return QString();
}

/* "just now", "5 min ago", "3 h ago", "2 d ago", then the date: always read against the clock of this refresh */
QString relativeTime(int64_t epoch)
{
	const QDateTime when = QDateTime::fromSecsSinceEpoch(static_cast<qint64>(epoch));
	const qint64 secs = when.secsTo(QDateTime::currentDateTime());
	if (secs < 60) /* also a clock that is a little behind the one that saved it */
		return uiText("Show.JustNow");
	if (secs < 3600)
		return uiText("Show.MinutesAgo").arg(secs / 60);
	if (secs < 86400)
		return uiText("Show.HoursAgo").arg(secs / 3600);
	if (secs < 7 * 86400)
		return uiText("Show.DaysAgo").arg(secs / 86400);
	return uiText("Show.OnDate").arg(QLocale().toString(when.toLocalTime().date(), QLocale::ShortFormat));
}

QLabel *wrapped(const QString &text, QWidget *parent, const char *role = nullptr)
{
	auto *label = new QLabel(text, parent);
	label->setWordWrap(true);
	label->setFont(ctd::font(ctd::Face::Mono, 12));
	if (role)
		label->setProperty("ctdRole", role);
	return label;
}

/* a link's words, kept together when the line wraps */
QString linkText(const char *key)
{
	return uiText(key).toHtmlEscaped().replace(' ', "&nbsp;");
}

/* A card: CTD Night's surface with a hairline border (the theme's #ctdDeviceCard rule) */
QFrame *cardFrame(QWidget *parent)
{
	auto *frame = new QFrame(parent);
	frame->setObjectName("ctdDeviceCard");
	return frame;
}

const struct show_sync_remote *remoteOf(const struct show_sync_state &sync, const QString &relay)
{
	for (size_t i = 0; i < sync.remote_count; i++)
		if (relay == QString::fromUtf8(sync.remotes[i].relay_profile_id))
			return &sync.remotes[i];
	return nullptr;
}

/* one short line about a show profile in the list */
QString rowLine(const struct show_row &row)
{
	const QString by = QString::fromUtf8(row.saved_by);
	QString line;
	switch (row.kind) {
	case SHOW_ROW_SAVED:
		line = uiText("Show.Row.Saved");
		break;
	case SHOW_ROW_LOCAL_ONLY:
		line = uiText("Show.Row.LocalOnly");
		break;
	case SHOW_ROW_NOT_SENT:
		line = uiText("Show.Row.NotSent");
		break;
	case SHOW_ROW_WAITING:
		line = uiText("Show.Row.Waiting");
		break;
	case SHOW_ROW_NEWER:
		line = by.isEmpty() ? uiText("Show.Row.Newer") : uiText("Show.Row.NewerFrom").arg(by);
		break;
	case SHOW_ROW_CHANGED_BOTH:
		line = uiText("Show.Row.ChangedBoth");
		break;
	case SHOW_ROW_ON_RELAY:
		line = by.isEmpty() ? uiText("Show.Row.OnRelay") : uiText("Show.Row.OnRelayFrom").arg(by);
		break;
	}
	if (row.needs_reentry > 0)
		line += " " + uiText("Show.Row.NeedsReentry").arg(row.needs_reentry);
	return line;
}

/* the details that stay out of the list: when it was saved, and CTD Relay's number for it */
QString rowTip(const struct show_row &row)
{
	QStringList parts;
	if (row.saved_at > 0)
		parts << uiText("Show.Row.Tip.Saved")
				 .arg(QLocale().toString(
					 QDateTime::fromSecsSinceEpoch(static_cast<qint64>(row.saved_at)).toLocalTime(),
					 QLocale::ShortFormat));
	if (row.revision > 0)
		parts << uiText("Show.Row.Tip.Version").arg(row.revision);
	return parts.join("\n");
}

} // namespace

ShowProfilesSection::ShowProfilesSection(QWidget *parent) : QWidget(parent)
{
	setObjectName("ctdBody"); /* transparent in the theme and in brand.hpp: the dock shows through */
	setProperty("ctdPart", "showProfile");
	auto *layout = new QVBoxLayout(this);
	layout->setContentsMargins(0, 0, 0, 0);
	layout->setSpacing(8);

	/* ---- the show profile in use ---- */
	card_ = cardFrame(this);
	auto *card = new QVBoxLayout(card_);
	card->setContentsMargins(10, 10, 10, 10);
	card->setSpacing(8);
	card->addWidget(ctd::eyebrow(uiText("Show.Card.InUse"), card_));
	name_ = wrapped(QString(), card_, "title");
	name_->setFont(ctd::font(ctd::Face::Heading, 17, QFont::Bold));
	card->addWidget(name_);
	sentence_ = wrapped(QString(), card_);
	card->addWidget(sentence_);

	progress_ = new QProgressBar(card_);
	progress_->setTextVisible(false);
	progress_->setFixedHeight(4);
	progress_->setStyleSheet("QProgressBar { background: #0b1821; border: none; }"
				 "QProgressBar::chunk { background: #39e7ff; }");
	progress_->hide();
	card->addWidget(progress_);

	/* "which one do you want to keep?": asked here, in the card, not in a window on top of OBS */
	question_ = new QWidget(card_);
	question_->setObjectName("ctdBody"); /* transparent in the theme and in brand.hpp: the card shows through */
	auto *question = new QVBoxLayout(question_);
	question->setContentsMargins(0, 0, 0, 0);
	question->setSpacing(6);
	questionText_ = wrapped(QString(), question_, "warning");
	question->addWidget(questionText_);
	question->addWidget(wrapped(uiText("Show.Ask.Which"), question_));
	useMine_ = ctd::button(new QPushButton(uiText("Show.Ask.UseMine"), question_));
	useTheirs_ = ctd::button(new QPushButton(uiText("Show.Ask.UseTheirs"), question_));
	question->addWidget(useMine_);
	question->addWidget(useTheirs_);
	questionLinks_ = wrapped(QString(), question_, "muted");
	questionLinks_->setTextFormat(Qt::RichText);
	questionLinks_->setTextInteractionFlags(Qt::LinksAccessibleByMouse | Qt::LinksAccessibleByKeyboard);
	question->addWidget(questionLinks_);
	question_->hide();
	card->addWidget(question_);

	load_ = ctd::button(new QPushButton(uiText("Show.Card.Load"), card_));
	load_->hide();
	card->addWidget(load_);

	/* this connection may not use show profiles (show:read, show:write): ask CTD Relay for them */
	allowNote_ = wrapped(QString(), card_, "muted");
	allowNote_->setOpenExternalLinks(true);
	allowNote_->setTextInteractionFlags(Qt::TextBrowserInteraction);
	allowNote_->hide();
	card->addWidget(allowNote_);
	allow_ = ctd::button(new QPushButton(uiText("Show.Allow"), card_));
	allow_->hide();
	card->addWidget(allow_);

	/* the one button, and the rare things behind "More" */
	auto *buttons = new QHBoxLayout();
	buttons->setContentsMargins(0, 2, 3, 3); /* room for the primary button's 3 px offset shadow */
	buttons->setSpacing(10);
	main_ = ctd::button(new QPushButton(uiText("Show.Card.Update"), card_), ctd::Role::Primary);
	more_ = ctd::button(new QPushButton(uiText("Show.Card.More"), card_));
	moreMenu_ = new QMenu(more_);
	more_->setMenu(moreMenu_);
	buttons->addWidget(main_, 1);
	buttons->addWidget(more_);
	card->addLayout(buttons);

	/* how the last action ended when it didn't end well, and what to know from it (missing files, keys to enter) */
	message_ = wrapped(QString(), card_, "muted");
	message_->hide();
	card->addWidget(message_);
	layout->addWidget(card_);

	/* ---- every other show profile ---- */
	othersTitle_ = ctd::eyebrow(uiText("Show.Card.Others"), this);
	othersTitle_->hide();
	layout->addSpacing(4);
	layout->addWidget(othersTitle_);
	liveLine_ = wrapped(QString(), this, "muted");
	liveLine_->hide();
	layout->addWidget(liveLine_);
	rows_ = new QVBoxLayout();
	rows_->setSpacing(6);
	layout->addLayout(rows_);

	QObject::connect(main_, &QPushButton::clicked, this, [this] { pressMain(); });
	QObject::connect(load_, &QPushButton::clicked, this, [this] { loadNewer(); });
	QObject::connect(useMine_, &QPushButton::clicked, this, [this] { answer(true); });
	QObject::connect(useTheirs_, &QPushButton::clicked, this, [this] { answer(false); });
	QObject::connect(questionLinks_, &QLabel::linkActivated, this,
			 [this](const QString &link) { answerLink(link); });
	QObject::connect(moreMenu_, &QMenu::aboutToShow, this, [this] { fillMore(); });
	QObject::connect(allow_, &QPushButton::clicked, this, [this] {
		/* doesn't wait: the request's state shows from the next refresh on */
		ms_request_scopes("show:read,show:write", obs_module_text("Show.Allow.Reason"));
		showAllow();
	});

	/* M4: the "Fix mapping" dialog opens itself after a switch when a device needs a look */
	ctd_device_map_dialog_install(static_cast<QWidget *>(obs_frontend_get_main_window()));

	hide(); /* until the first refresh says CTD OBS is here */
}

void ShowProfilesSection::refresh()
{
	struct show_state s;
	show_state_get(&s);
	available_ = s.available;
	if (!s.available) {
		setVisible(false);
		show_state_free(&s);
		return;
	}
	struct show_sync_state sync;
	show_sync_state_get(&sync);

	struct show_card_in in;
	show_card_input(&s, &sync, &in);
	show_card_view(&in, &view_);
	busy_ = s.busy;
	live_ = s.live;
	connected_ = sync.relay_connected;
	liveReason_ = QString::fromUtf8(s.live_reason);
	activeId_ = in.has_active ? QString::fromUtf8(s.active_id) : QString();
	activeName_.clear();
	activeRelay_.clear();
	locals_.clear();
	for (size_t i = 0; i < s.count; i++) {
		const show_entry &e = s.entries[i];
		if (activeId_ == QString::fromUtf8(e.id)) {
			activeName_ = QString::fromUtf8(e.name);
			activeRelay_ = QString::fromUtf8(e.relay_profile_id);
		} else {
			Other other;
			other.id = QString::fromUtf8(e.id);
			other.name = QString::fromUtf8(e.name);
			locals_.push_back(other);
		}
	}

	/* which question, if any: CTD Relay's refusal comes first, and nothing is asked while something runs */
	const bool idle = s.busy == SHOW_IDLE;
	if (!view_.ask_first)
		askOver_ = false;
	ask_ = !idle ? Ask::None : sync.conflict ? Ask::Conflict : askOver_ ? Ask::OverNewer : Ask::None;
	QString asked;
	if (ask_ == Ask::Conflict) {
		conflictId_ = QByteArray(sync.conflict_id);
		conflictSeq_ = sync.conflict_seq;
		const QString by = QString::fromUtf8(sync.conflict_by);
		const QString who = QString::fromUtf8(sync.conflict_name);
		asked = by.isEmpty() ? uiText("Show.Ask.Changed").arg(who)
				     : uiText("Show.Ask.ChangedFrom").arg(who, by);
	} else if (ask_ == Ask::OverNewer) {
		asked = uiText("Show.Ask.NewerHere").arg(activeName_);
	}
	if (asked != questionText_->text())
		questionText_->setText(asked);
	const QString links =
		(ask_ == Ask::Conflict ? QString("<a style=\"color:#39e7ff\" href=\"new\">%1</a> &nbsp;·&nbsp; ")
						 .arg(linkText("Show.Ask.KeepBoth"))
				       : QString()) +
		QString("<a style=\"color:#39e7ff\" href=\"later\">%1</a>").arg(linkText("Show.Ask.Later"));
	if (links != questionLinks_->text())
		questionLinks_->setText(links);
	/* the version on CTD Relay can't be loaded into OBS while an output runs; taking it for another show profile,
	 * or for later, can */
	const bool theirsLoads = ask_ == Ask::OverNewer ||
				 (ask_ == Ask::Conflict && activeId_ == QString::fromUtf8(sync.conflict_id));
	useTheirs_->setEnabled(!(ask_ == Ask::OverNewer && live_));
	useTheirs_->setToolTip(theirsLoads && live_ ? uiText("Show.Tip.LoadsLater").arg(liveReason_) : QString());
	question_->setVisible(ask_ != Ask::None);

	/* the name and the one sentence */
	const QString name = in.has_active ? activeName_ : uiText("Show.Card.None");
	if (name != name_->text())
		name_->setText(name);
	const QString line = sentence(view_, sync);
	if (line != sentence_->text())
		sentence_->setText(line);
	sentence_->setVisible(!line.isEmpty());

	/* one progress line while something runs */
	if (view_.state == SHOW_CARD_WORKING) {
		if (sync.total == 0) {
			progress_->setRange(0, 0); /* busy */
		} else {
			const double fraction = static_cast<double>(sync.done) / static_cast<double>(sync.total);
			progress_->setRange(0, 1000);
			progress_->setValue(static_cast<int>(fraction > 1.0 ? 1000.0 : fraction * 1000.0));
		}
	}
	progress_->setVisible(view_.state == SHOW_CARD_WORKING);

	/* the button: Update, or Save this setup… when no show profile is in use. Hidden while a question is open:
	 * the answer is the next step, not another Update. */
	const QString label = uiText(view_.button == SHOW_CARD_SAVE_NEW ? "Show.Card.SaveNew" : "Show.Card.Update");
	if (label != main_->text())
		main_->setText(label);
	main_->setEnabled(view_.button_enabled);
	main_->setToolTip(!idle                                ? uiText("Show.Working")
			  : view_.button == SHOW_CARD_SAVE_NEW ? uiText("Show.Tip.SaveNew")
							       : uiText("Show.Tip.Update"));
	main_->setVisible(ask_ == Ask::None);
	more_->setVisible(ask_ == Ask::None);
	more_->setEnabled(idle);

	load_->setVisible(view_.offer_load && ask_ == Ask::None);
	load_->setEnabled(view_.load_enabled && (connected_ || !view_.load_pulls));
	load_->setToolTip(live_ ? liveReason_ : QString());

	/* how the last action ended (nothing after an Update that worked: the sentence says it) */
	QString message = view_.state == SHOW_CARD_WORKING ? QString() : QString::fromUtf8(s.message);
	for (size_t i = 0; i < cj_size(s.warnings); i++) {
		const char *w = cj_str(cj_at(s.warnings, i));
		if (w)
			message += (message.isEmpty() ? QString() : QString("\n")) +
				   QString::fromUtf8("\xE2\x80\xA2 ") + QString::fromUtf8(w);
	}
	if (message != message_->text()) {
		ctd::setWarning(message_, s.message_is_error, "muted");
		message_->setText(message);
	}
	message_->setVisible(!message.isEmpty());

	showRows(s, sync);
	setVisible(true);
	showAllow();
	show_sync_state_free(&sync);
	show_state_free(&s);
}

/* What is being done right now, with how far it is when that is known */
QString ShowProfilesSection::workingLine(int busy, const struct show_sync_state &sync) const
{
	const char *key = busy == SHOW_SAVING      ? "Show.Working.Saving"
			  : busy == SHOW_SWITCHING ? "Show.Working.Switching"
			  : busy == SHOW_DELETING  ? "Show.Working.Deleting"
			  : busy == SHOW_UPLOADING ? "Show.Working.Sending"
						   : "Show.Working.Getting";
	QString line = uiText(key);
	if (sync.total > 100000)
		line += "  " + uiText("Show.Progress.Megabytes")
				       .arg(static_cast<double>(sync.done) / 1048576.0, 0, 'f', 1)
				       .arg(static_cast<double>(sync.total) / 1048576.0, 0, 'f', 1);
	else if (sync.total > 0)
		line += "  " + uiText("Show.Progress.Count").arg(sync.done).arg(sync.total);
	return line;
}

/* The one sentence about the show profile in use. The time in it is the last Update that worked ("up to date,
 * checked ..." when that one found nothing changed), never the time of an older save. */
QString ShowProfilesSection::sentence(const struct show_card &view, const struct show_sync_state &sync) const
{
	const QString when = view.when <= 0 ? uiText("Show.Card.SavedNoTime")
			     : view.checked ? uiText("Show.Card.Checked").arg(relativeTime(view.when))
					    : uiText("Show.Card.Updated").arg(relativeTime(view.when));
	switch (view.state) {
	case SHOW_CARD_NONE:
		return uiText("Show.Card.NoneLine");
	case SHOW_CARD_WORKING:
		return workingLine(busy_, sync);
	case SHOW_CARD_SYNCED:
		return when + " " + uiText("Show.Card.Synced");
	case SHOW_CARD_WAITING:
		return when + " " + uiText("Show.Card.Waiting");
	case SHOW_CARD_NOT_SENT:
		return when + " " + uiText("Show.Card.NotSent");
	case SHOW_CARD_LOCAL:
		return when + " " + uiText("Show.Card.Local");
	case SHOW_CARD_NOT_ALLOWED:
		return when + " " + uiText("Show.Card.NotAllowed");
	case SHOW_CARD_PICK_PROFILE:
		return when + " " + uiText("Show.Card.PickProfile");
	case SHOW_CARD_TAKEN:
		return when + " " + uiText("Show.Card.Taken").arg(QString::fromUtf8(sync.relay_profile_name));
	case SHOW_CARD_NEWER: {
		const struct show_sync_remote *remote = remoteOf(sync, activeRelay_);
		const QString by = remote ? QString::fromUtf8(remote->saved_by) : QString();
		QString line = by.isEmpty() ? uiText("Show.Card.Newer") : uiText("Show.Card.NewerFrom").arg(by);
		if (live_)
			line += " " + uiText("Show.Card.NewerLive").arg(liveReason_);
		return line;
	}
	case SHOW_CARD_CHANGED_BOTH:
		return uiText("Show.Card.ChangedBoth");
	case SHOW_CARD_QUESTION:
		return QString(); /* the question is the sentence */
	}
	return QString();
}

/* The one list: this computer's other show profiles, then the ones only on CTD Relay. Rebuilt only when something in
 * it changed, so a button isn't replaced under the mouse. */
void ShowProfilesSection::showRows(const struct show_state &state, const struct show_sync_state &sync)
{
	std::vector<struct show_row> rows(state.count + sync.remote_count + 1);
	const size_t count = show_card_rows(&state, &sync, rows.data(), rows.size());
	rows.resize(count < rows.size() ? count : rows.size());

	const bool idle = state.busy == SHOW_IDLE;
	QString key = QString("%1|%2|%3|%4\n").arg(int(idle)).arg(int(live_)).arg(int(connected_)).arg(liveReason_);
	for (const struct show_row &row : rows)
		key += QString("%1|%2|%3|%4|%5|%6|%7|%8|%9\n")
			       .arg(QString::fromUtf8(row.id), QString::fromUtf8(row.relay_profile_id),
				    QString::fromUtf8(row.name), QString::fromUtf8(row.saved_by))
			       .arg(static_cast<int>(row.kind))
			       .arg(row.needs_reentry)
			       .arg(int(row.pull_first))
			       .arg(row.saved_at)
			       .arg(row.revision);
	if (key == rowsKey_)
		return;
	rowsKey_ = key;

	while (QLayoutItem *item = rows_->takeAt(0)) {
		if (QWidget *widget = item->widget())
			widget->deleteLater();
		delete item;
	}
	for (const struct show_row &row : rows) {
		Other other;
		other.id = QString::fromUtf8(row.id);
		other.relay = QString::fromUtf8(row.relay_profile_id);
		other.name = QString::fromUtf8(row.name);
		other.pullFirst = row.pull_first;

		QFrame *frame = cardFrame(this);
		frame->setToolTip(rowTip(row));
		auto *grid = new QGridLayout(frame);
		grid->setContentsMargins(10, 8, 10, 8);
		grid->setHorizontalSpacing(8);
		grid->setVerticalSpacing(2);
		QLabel *name = wrapped(other.name, frame, "title");
		name->setFont(ctd::font(ctd::Face::Mono, 12, QFont::Bold));
		grid->addWidget(name, 0, 0);
		grid->addWidget(wrapped(rowLine(row), frame, "muted"), 1, 0);
		auto *go = ctd::button(new QPushButton(uiText("Show.Switch"), frame));
		/* downloading needs CTD Relay; one that is here already is switched to as it is */
		const bool reachable = !other.pullFirst || connected_;
		go->setEnabled(idle && !live_ && reachable);
		go->setToolTip(!idle             ? uiText("Show.Working")
			       : live_           ? liveReason_
			       : !reachable      ? uiText("Show.Tip.ConnectRelay")
			       : other.pullFirst ? uiText("Show.Tip.SwitchDownloads")
						 : QString());
		grid->addWidget(go, 0, 1, 2, 1, Qt::AlignVCenter);
		grid->setColumnStretch(0, 1);
		QObject::connect(go, &QPushButton::clicked, this, [this, other] { switchTo(other); });
		rows_->addWidget(frame);
	}
	othersTitle_->setVisible(!rows.empty());
	const QString liveLine = live_ && !rows.empty() ? uiText("Show.LiveLine").arg(liveReason_) : QString();
	if (liveLine != liveLine_->text())
		liveLine_->setText(liveLine);
	liveLine_->setVisible(!liveLine.isEmpty());
}

/* The line above the button: which show profile permission this connection lacks, with the button to ask CTD Relay
 * for it (the same token gets it once it is approved), or where to approve it. Nothing while connected with both. */
void ShowProfilesSection::showAllow()
{
	struct ms_snapshot snap;
	ms_snapshot_get(&snap);
	QStringList missing;
	if (snap.link == MS_CONNECTED) {
		if (!ms_snapshot_has_scope(&snap, "show:read"))
			missing << "show:read";
		if (!ms_snapshot_has_scope(&snap, "show:write"))
			missing << "show:write";
	}
	QString text;
	bool enabled = true;
	if (!missing.isEmpty()) {
		const QString approve = QString::fromUtf8(snap.upgrade_approve_url);
		const QUrl url(approve);
		if (snap.upgrade_state == MS_UPGRADE_PENDING && url.isValid() &&
		    (url.scheme() == "http" || url.scheme() == "https")) {
			text = uiText("Show.Allow.Pending").arg(approve.toHtmlEscaped());
		} else {
			/* the card's own sentence says it already when that is why the show profile isn't on CTD Relay */
			if (view_.state != SHOW_CARD_NOT_ALLOWED)
				text = uiText("Show.Allow.Missing").toHtmlEscaped();
			if (snap.upgrade_state == MS_UPGRADE_DENIED)
				text += (text.isEmpty() ? "" : " ") + uiText("RelayFeed.Allow.Denied").toHtmlEscaped();
			else if (snap.upgrade_state == MS_UPGRADE_EXPIRED)
				text += (text.isEmpty() ? "" : " ") + uiText("RelayFeed.Allow.Expired").toHtmlEscaped();
			else if (snap.upgrade_state == MS_UPGRADE_FAILED) {
				/* a CTD Relay older than 0.2.100 says so here */
				const QString why = QString::fromUtf8(snap.upgrade_message);
				text += (text.isEmpty() ? "" : " ") +
					(why.isEmpty() ? uiText("RelayFeed.Allow.Failed") : why).toHtmlEscaped();
			}
		}
		/* asking, or pending: one request at a time */
		enabled = snap.upgrade_state != MS_UPGRADE_ASKING && snap.upgrade_state != MS_UPGRADE_PENDING;
	}
	ms_snapshot_free(&snap);
	if (text != allowNote_->text())
		allowNote_->setText(text);
	allowNote_->setTextFormat(Qt::RichText);
	allowNote_->setToolTip(missing.join(", ")); /* the permissions' own names, for whoever approves them */
	allowNote_->setVisible(!text.isEmpty());
	allow_->setVisible(!missing.isEmpty());
	allow_->setEnabled(enabled);
}

/* Update: one press, no question, unless pressing it would put this setup on top of a newer one from CTD Relay that
 * was never loaded here (card.h, ask_first). Save this setup…: the name, then the same save and send. */
void ShowProfilesSection::pressMain()
{
	if (view_.button == SHOW_CARD_SAVE_NEW) {
		saveNew();
		return;
	}
	if (activeId_.isEmpty())
		return;
	if (view_.ask_first) {
		askOver_ = true;
		refresh();
		return;
	}
	if (!show_sync_update(activeId_.toUtf8().constData(), false))
		refresh(); /* the card says why */
}

void ShowProfilesSection::saveNew()
{
	bool ok = false;
	QString name = QInputDialog::getText(this, uiText("Common.DialogTitle"), uiText("Show.Ask.Name"),
					     QLineEdit::Normal, QString(), &ok);
	while (ok) {
		name = name.trimmed();
		const QString problem = nameProblem(name);
		if (problem.isEmpty())
			break;
		QMessageBox::warning(this, uiText("Common.DialogTitle"), problem);
		name = QInputDialog::getText(this, uiText("Common.DialogTitle"), uiText("Show.Ask.Name"),
					     QLineEdit::Normal, name, &ok);
	}
	if (!ok)
		return;
	if (!show_sync_save_new(name.toUtf8().constData()))
		refresh(); /* the card says why */
}

/* "Load it": the newer version from CTD Relay, downloaded first when it isn't here yet */
void ShowProfilesSection::loadNewer()
{
	if (activeId_.isEmpty())
		return;
	const bool started = view_.load_pulls ? show_sync_pull(activeRelay_.toUtf8().constData(), true)
					      : show_switch(activeId_.toUtf8().constData(), 0);
	if (!started)
		refresh();
}

/* "Use this computer's" / "Use the one on CTD Relay" */
void ShowProfilesSection::answer(bool mine)
{
	bool ok = true;
	if (ask_ == Ask::Conflict) {
		ok = show_sync_resolve(mine ? SHOW_CONFLICT_KEEP_MINE : SHOW_CONFLICT_TAKE_THEIRS,
				       conflictId_.constData(), conflictSeq_);
	} else if (ask_ == Ask::OverNewer) {
		askOver_ = false;
		ok = mine ? show_sync_update(activeId_.toUtf8().constData(), true)
			  : show_switch(activeId_.toUtf8().constData(), 0);
	}
	if (!ok)
		refresh();
}

/* the two quieter answers: keep both (this computer's as a new show profile), or decide later */
void ShowProfilesSection::answerLink(const QString &link)
{
	if (ask_ == Ask::Conflict && link == "new") {
		if (!show_sync_resolve(SHOW_CONFLICT_SAVE_AS_NEW, conflictId_.constData(), conflictSeq_))
			refresh();
		return;
	}
	if (ask_ == Ask::Conflict)
		show_sync_dismiss_conflict(conflictId_.constData(), conflictSeq_);
	askOver_ = false;
	refresh();
}

void ShowProfilesSection::switchTo(const Other &other)
{
	const auto asked =
		QMessageBox::question(this, uiText("Common.DialogTitle"), uiText("Show.Ask.Switch").arg(other.name));
	if (asked != QMessageBox::Yes)
		return;
	const bool started = other.pullFirst ? show_sync_pull(other.relay.toUtf8().constData(), true)
					     : show_switch(other.id.toUtf8().constData(), 0);
	if (!started)
		refresh(); /* the card says why */
}

/* More > Go back to the last saved version…: loads the show profile in use again as it was last saved */
void ShowProfilesSection::revert()
{
	if (activeId_.isEmpty())
		return;
	const auto asked =
		QMessageBox::question(this, uiText("Common.DialogTitle"), uiText("Show.Ask.Revert").arg(activeName_));
	if (asked != QMessageBox::Yes)
		return;
	if (!show_switch(activeId_.toUtf8().constData(), 0))
		refresh();
}

void ShowProfilesSection::openDevices()
{
	if (!activeId_.isEmpty())
		ctd_device_map_dialog_open(static_cast<QWidget *>(obs_frontend_get_main_window()),
					   activeId_.toUtf8().constData());
}

void ShowProfilesSection::deleteOne(const QString &id, const QString &name)
{
	const auto asked =
		QMessageBox::question(this, uiText("Common.DialogTitle"), uiText("Show.Ask.Delete").arg(name));
	if (asked != QMessageBox::Yes)
		return;
	if (!show_delete(id.toUtf8().constData()))
		refresh(); /* the card says why */
}

/* Everything rare, built when the menu opens from what the last refresh saw */
void ShowProfilesSection::fillMore()
{
	moreMenu_->clear();
	const bool idle = busy_ == SHOW_IDLE;
	const bool active = !activeId_.isEmpty();
	if (active) { /* without one, the main button is this already */
		QAction *saveAs = moreMenu_->addAction(uiText("Show.More.SaveAsNew"));
		saveAs->setEnabled(idle);
		QObject::connect(saveAs, &QAction::triggered, this, [this] { saveNew(); });
	}
	QAction *back = moreMenu_->addAction(uiText("Show.More.Revert"));
	back->setEnabled(idle && active && !live_);
	QObject::connect(back, &QAction::triggered, this, [this] { revert(); });
	QAction *devices = moreMenu_->addAction(uiText("Show.Devices"));
	devices->setEnabled(active);
	QObject::connect(devices, &QAction::triggered, this, [this] { openDevices(); });
	moreMenu_->addSeparator();
	QMenu *remove = moreMenu_->addMenu(uiText("Show.More.Delete"));
	remove->setEnabled(idle && !locals_.isEmpty());
	for (const Other &other : locals_) {
		QAction *one = remove->addAction(other.name);
		QObject::connect(one, &QAction::triggered, this, [this, other] { deleteOne(other.id, other.name); });
	}
}
