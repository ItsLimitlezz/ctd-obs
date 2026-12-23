/******************************************************************************
    CTD OBS: headless mode (frontend/ctd/ctd-headless.hpp, docs/ctd/headless.md).

    The watchdog: every 500 ms on the UI thread it looks at QApplication::activeModalWidget(). A modal window there
    is waiting for someone who isn't there, so it's answered: a QMessageBox with its escape button (or, without one,
    the button a person pressing Esc would get: reject, then no role; else its default button), any other QDialog
    with reject(). Each answer is logged once with the window's title, and for a message box its text, so the log
    says what CTD OBS asked. A dialog's own fields are never logged (they can hold a stream key or a password).

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 2 of the License, or
    (at your option) any later version.
******************************************************************************/

#include "ctd-headless.hpp"

#include <widgets/OBSBasic.hpp>

#include <obs-frontend-api.h>
#include <obs.h>
#include <util/base.h>
#include <util/platform.h>

#include <QAbstractButton>
#include <QApplication>
#include <QDialog>
#include <QElapsedTimer>
#include <QMessageBox>
#include <QPointer>
#include <QPushButton>
#include <QRegularExpression>
#include <QTextDocument>
#include <QTimer>

#include <atomic>
#include <cstdlib>
#include <cstring>

namespace {

constexpr int kWatchdogIntervalMs = 500;
constexpr int kMaxLoggedTextChars = 300;

bool headless = false;

/* Plain text on one line, cut short: what a message box says, for the log */
QString LogText(const QString &text)
{
	QString plain = text;
	if (Qt::mightBeRichText(plain)) {
		plain.replace(QRegularExpression(QStringLiteral("<br\\s*/?>"),
						 QRegularExpression::CaseInsensitiveOption),
			      QStringLiteral(" "));
		plain.remove(QRegularExpression(QStringLiteral("<[^>]*>")));
		plain.replace(QStringLiteral("&nbsp;"), QStringLiteral(" "));
		plain.replace(QStringLiteral("&amp;"), QStringLiteral("&"));
		plain.replace(QStringLiteral("&lt;"), QStringLiteral("<"));
		plain.replace(QStringLiteral("&gt;"), QStringLiteral(">"));
	}
	plain = plain.simplified();
	if (plain.size() > kMaxLoggedTextChars) {
		plain = plain.left(kMaxLoggedTextChars) + QStringLiteral("…");
	}
	return plain;
}

QAbstractButton *ButtonWithRole(QMessageBox *box, QMessageBox::ButtonRole role)
{
	for (QAbstractButton *button : box->buttons()) {
		if (box->buttonRole(button) == role) {
			return button;
		}
	}
	return nullptr;
}

/* The button a person would get by pressing Esc, else the default one */
QAbstractButton *AnswerButton(QMessageBox *box)
{
	if (QAbstractButton *button = box->escapeButton()) {
		return button;
	}
	if (QAbstractButton *button = ButtonWithRole(box, QMessageBox::RejectRole)) {
		return button;
	}
	if (QAbstractButton *button = ButtonWithRole(box, QMessageBox::NoRole)) {
		return button;
	}
	if (QAbstractButton *button = box->defaultButton()) {
		return button;
	}
	const QList<QAbstractButton *> buttons = box->buttons();
	return buttons.size() == 1 ? buttons.first() : nullptr;
}

QPointer<QWidget> lastAnswered;
int lastAnsweredTries = 0;

void AnswerModal()
{
	QWidget *widget = QApplication::activeModalWidget();
	if (!widget) {
		return;
	}

	const bool again = widget == lastAnswered.data();
	lastAnsweredTries = again ? lastAnsweredTries + 1 : 1;
	lastAnswered = widget;

	const QString title = LogText(widget->windowTitle());
	QString what;

	if (lastAnsweredTries > 3) {
		/* it didn't close when answered: close it outright */
		what = QStringLiteral("closed");
		if (QDialog *dialog = qobject_cast<QDialog *>(widget)) {
			dialog->done(QDialog::Rejected);
		}
		widget->close();
		widget->hide();
	} else if (QMessageBox *box = qobject_cast<QMessageBox *>(widget)) {
		QAbstractButton *button = AnswerButton(box);
		if (!again) {
			blog(LOG_INFO, "[CTD] headless: answered \"%s\": %s (%s)", title.toUtf8().constData(),
			     LogText(box->text()).toUtf8().constData(),
			     button ? LogText(button->text()).toUtf8().constData() : "rejected");
		}
		if (button) {
			button->click();
		} else {
			box->reject();
		}
		return;
	} else if (QDialog *dialog = qobject_cast<QDialog *>(widget)) {
		what = QStringLiteral("rejected");
		dialog->reject();
	} else {
		what = QStringLiteral("closed");
		widget->close();
	}

	if (!again || lastAnsweredTries > 3) {
		blog(LOG_INFO, "[CTD] headless: answered \"%s\": %s %s", title.toUtf8().constData(),
		     widget->metaObject()->className(), what.toUtf8().constData());
	}
}

} // namespace

void CtdHeadlessInit(bool flag)
{
	auto envOn = [](const char *name) {
		const char *value = std::getenv(name);
		return value && (std::strcmp(value, "1") == 0 || std::strcmp(value, "true") == 0);
	};
	/* CTD_OBS_SUPERVISED=1: run by Relay Pro (server/ctd-obs-supervised.sh), which implies headless */
	headless = flag || envOn("CTD_OBS_HEADLESS") || envOn("CTD_OBS_SUPERVISED");
}

bool CtdHeadless()
{
	return headless;
}

bool CtdHeadlessBrowserGpu()
{
	const char *value = std::getenv("CTD_OBS_BROWSER_GPU");
	return value && std::strcmp(value, "1") == 0;
}

void CtdHeadlessStartWatchdog()
{
	static bool started = false;
	if (!headless || started || !qApp) {
		return;
	}
	started = true;

	QTimer *timer = new QTimer(qApp);
	timer->setInterval(kWatchdogIntervalMs);
	QObject::connect(timer, &QTimer::timeout, qApp, &AnswerModal);
	timer->start();
	blog(LOG_INFO, "[CTD] headless: on (no first run, update check or crash prompt; modal windows are answered)");
}

namespace {

/* Saved 3 s after the last change: one save for a burst, and a change that crashes CTD OBS at once is never written.
 * While changes keep coming (someone drags a fader) it is saved every 10 s. */
constexpr int kSavePollMs = 500;
constexpr uint64_t kSaveQuietNs = 3000000000ULL;
constexpr uint64_t kSaveLongestNs = 10000000000ULL;

std::atomic<uint64_t> lastChange{0}; /* when the show last changed; 0: nothing to save. Set on any thread */
uint64_t unsavedSince = 0;           /* UI thread */

void SaveChanges()
{
	uint64_t last = lastChange;
	if (!last) {
		return;
	}
	const uint64_t now = os_gettime_ns();
	if (!unsavedSince) {
		unsavedSince = last;
	}
	if (now < last + kSaveQuietNs && now < unsavedSince + kSaveLongestNs) {
		return;
	}
	OBSBasic *main = OBSBasic::Get();
	if (!main || main->isClosing() || main->SavingDisabled()) {
		return; /* it is loading, or another collection is being made: asked again at the next tick */
	}
	/* before saving, and only if it is still the last one: a change that comes meanwhile is saved the next time */
	lastChange.compare_exchange_strong(last, 0);
	unsavedSince = 0;
	obs_frontend_save();
}

} // namespace

void CtdHeadlessSaveChanges()
{
	static bool started = false;
	if (!headless || started) {
		return;
	}
	started = true;

	proc_handler_add(
		obs_get_proc_handler(), "void ctd_show_changed()",
		[](void *, calldata_t *) { lastChange = os_gettime_ns(); }, nullptr);

	QTimer *timer = new QTimer(qApp);
	timer->setInterval(kSavePollMs);
	QObject::connect(timer, &QTimer::timeout, qApp, &SaveChanges);
	timer->start();
}

void CtdShowMainWindow(QWidget *window)
{
	if (headless) {
		window->showMinimized();
	} else {
		window->show();
	}
}

namespace {

constexpr int kQuitPollMs = 200;
constexpr qint64 kQuitWaitMs = 15000;

bool OutputsActive()
{
	return obs_frontend_streaming_active() || obs_frontend_recording_active() ||
	       obs_frontend_replay_buffer_active() || obs_frontend_virtualcam_active();
}

} // namespace

void CtdHeadlessQuit()
{
	static bool quitting = false;
	if (quitting) {
		return;
	}
	quitting = true;

	const bool active = OutputsActive();
	blog(LOG_INFO, "[CTD] headless: quitting (SIGTERM)%s", active ? ", stopping the outputs first" : "");
	/* Relay Max: the CTD plugin keeps a person's "stop sending" across restarts; these stops are CTD OBS
	 * quitting, not a person (plugins/ctd-live-source/docs/supervised.md). Before any output stops. No-op without the proc. */
	calldata_t quitting_cd = {0};
	proc_handler_call(obs_get_proc_handler(), "ctd_supervised_quitting", &quitting_cd);
	calldata_free(&quitting_cd);
	if (obs_frontend_streaming_active()) {
		obs_frontend_streaming_stop();
	}
	if (obs_frontend_recording_active()) {
		obs_frontend_recording_stop();
	}
	if (obs_frontend_replay_buffer_active()) {
		obs_frontend_replay_buffer_stop();
	}
	if (obs_frontend_virtualcam_active()) {
		obs_frontend_stop_virtualcam();
	}

	auto close = []() {
		if (OBSBasic *main = OBSBasic::Get()) {
			main->saveAll();
			main->close();
		} else {
			qApp->quit();
		}
	};
	/* Never close from inside a modal window's event loop: an output's stop handler (the vertical canvas's
	 * OnStreamStop) can open a message box, and closing the main window under it deletes the dock that owns the box
	 * while QDialog::exec() is still on the stack (double free at exit). Answer the window, close on a later tick. */
	if (!active && !QApplication::activeModalWidget()) {
		close();
		return;
	}

	QTimer *timer = new QTimer(qApp);
	timer->setInterval(kQuitPollMs);
	QElapsedTimer *waited = new QElapsedTimer();
	waited->start();
	QObject::connect(timer, &QTimer::timeout, qApp, [timer, waited, close]() {
		if (QApplication::activeModalWidget()) {
			AnswerModal();
			return;
		}
		const bool stillActive = OutputsActive();
		if (stillActive && waited->elapsed() < kQuitWaitMs) {
			return;
		}
		if (stillActive) {
			blog(LOG_WARNING, "[CTD] headless: outputs still active after %lld s; quitting anyway",
			     static_cast<long long>(kQuitWaitMs / 1000));
		}
		timer->stop();
		timer->deleteLater();
		delete waited;
		close();
	});
	timer->start();
}
