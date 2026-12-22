#include "chat-emotes.hpp"

#include <obs-module.h>

#include <QCryptographicHash>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QHelpEvent>
#include <QImageReader>
#include <QMimeData>
#include <QPainter>
#include <QTextBlock>
#include <QTextCursor>
#include <QTextDocument>
#include <QToolTip>
#include <QUrl>

#include <algorithm>
#include <cstring>
#include <deque>
#include <mutex>
#include <vector>

extern "C" {
#include "../http-client.h"
}
#include "ui-workers.hpp"

namespace ctd {

void loadParts(obs_data_t *data, std::vector<obs_data_t *> &fragments, std::vector<struct producer_part> &parts)
{
	obs_data_array_t *array = obs_data_get_array(data, "fragments");
	const size_t count = array ? obs_data_array_count(array) : 0;
	/* most messages are one piece of text, and one with too many parts is shown as text anyway */
	if (count > 0 && count <= PRODUCER_PARTS_MAX) {
		for (size_t i = 0; i < count; i++) {
			obs_data_t *fragment = obs_data_array_item(array, i);
			fragments.push_back(fragment);
			const bool emote = strcmp(obs_data_get_string(fragment, "type"), "emote") == 0;
			parts.push_back({obs_data_get_string(fragment, "text"),
					 emote ? obs_data_get_string(fragment, "image") : nullptr});
		}
	}
	obs_data_array_release(array);
}

} // namespace ctd

namespace ctd::emotes {

namespace {

constexpr int kWorkers = 3;
constexpr uint64_t kFileMax = 2 * 1024 * 1024; /* an emote is a few KB; Kick's full-size ones can be animations */
constexpr int kSideMax = 1024;                 /* a picture bigger than this isn't an emote, and isn't decoded */
constexpr int kKeepHeight = kHeight * 3;       /* sharp on a 3x screen */
constexpr int kKeepImages = 1000;              /* in memory */
constexpr int kKeepFiles = 3000;               /* on disk */
constexpr int kTries = 3;
constexpr int64_t kRetryMs = 60000;

constexpr int kObjectType = QTextFormat::UserObject + 1;
constexpr int kUrlProperty = QTextFormat::UserProperty + 1;
constexpr int kNameProperty = QTextFormat::UserProperty + 2;

struct Download {
	bool tooBig = false;
};

int interrupted(void *opaque)
{
	return workers::stopping() || static_cast<Download *>(opaque)->tooBig ? 1 : 0;
}

void progressed(void *opaque, uint64_t done, uint64_t total)
{
	if (done > kFileMax || total > kFileMax)
		static_cast<Download *>(opaque)->tooBig = true;
}

bool download(const QString &url, const QString &file)
{
	Download d;
	return http_get_file(url.toUtf8().constData(), nullptr, file.toUtf8().constData(), nullptr, interrupted,
			     progressed, &d) == HTTP_OK;
}

/* The picture in a file (an animation's first), no bigger than it needs to be. Null when it isn't one we draw. */
QImage decode(const QString &file)
{
	QImageReader reader(file);
	reader.setDecideFormatFromContent(true);
	const QByteArray format = reader.format();
	if (format != "png" && format != "gif" && format != "webp" && format != "jpeg")
		return QImage();
	const QSize size = reader.size();
	if (size.isEmpty() || size.width() > kSideMax || size.height() > kSideMax || size.width() > size.height() * 8)
		return QImage();
	QImage image = reader.read();
	if (image.height() > kKeepHeight)
		image = image.scaledToHeight(kKeepHeight, Qt::SmoothTransformation);
	return image.isNull() ? image : image.convertToFormat(QImage::Format_ARGB32_Premultiplied);
}

/* Removes the oldest pictures beyond the newest `keep`, never a download under way. Returns how many are left. */
int prune(const QString &folder, int keep)
{
	QDir dir(folder);
	QStringList files = dir.entryList(QDir::Files, QDir::Time); /* newest first */
	files.removeIf([](const QString &file) { return file.endsWith(".part"); });
	int left = static_cast<int>(files.size());
	for (qsizetype i = keep; i < files.size(); i++)
		if (dir.remove(files[i]))
			left--;
	return left;
}

int64_t nowMs()
{
	return QDateTime::currentMSecsSinceEpoch();
}

QSizeF drawnSize(const QImage &image)
{
	return QSizeF(static_cast<double>(kHeight) * image.width() / image.height(), kHeight);
}

/* the selected text, with each emote as its name; nameOf gives the name of the one with a format */
template<typename NameOf> QMimeData *copied(const QTextCursor &selection, NameOf nameOf)
{
	const QTextDocument *document = selection.document();
	QString text;
	QTextCursor at(selection);
	for (int i = selection.selectionStart(); i < selection.selectionEnd(); i++) {
		const QChar c = document->characterAt(i);
		if (c == QChar::ObjectReplacementCharacter) {
			at.setPosition(i + 1); /* a cursor's format is that of the character before it */
			text += nameOf(at.charFormat());
		} else if (c == QChar::ParagraphSeparator || c == QChar::LineSeparator) {
			text += '\n';
		} else {
			text += c == QChar::Nbsp ? QChar(' ') : c;
		}
	}
	auto *data = new QMimeData();
	data->setText(text);
	return data;
}

} // namespace

/* ------------------------------------------------------------- the pictures --- */

struct Store::Shared {
	std::mutex mutex;
	std::deque<QString> queue;
	std::vector<std::pair<QString, QImage>> done;
	int workers = 0;
	Fetch fetch = download;

	std::mutex disk; /* for these two */
	int files = -1;  /* pictures in the folder; -1 before it is first used */
	int keepFiles = kKeepFiles;

	/* before a worker writes to the folder: makes it, and removes what a crash left half downloaded */
	void openFolder(const QString &folder)
	{
		std::lock_guard<std::mutex> lock(disk);
		if (files >= 0)
			return;
		QDir dir(folder);
		dir.mkpath(".");
		for (const QString &part : dir.entryList({"*.part"}, QDir::Files))
			dir.remove(part);
		files = prune(folder, keepFiles);
	}

	/* a picture was added: now and then the oldest go, a tenth over the limit so this isn't done for every one */
	void added(const QString &folder)
	{
		std::lock_guard<std::mutex> lock(disk);
		if (++files > keepFiles + keepFiles / 10)
			files = prune(folder, keepFiles);
	}

	/* one worker: takes addresses until there are none */
	void work(const QString &folder)
	{
		for (;;) {
			QString url;
			Fetch get;
			{
				std::lock_guard<std::mutex> lock(mutex);
				if (queue.empty() || workers::stopping()) {
					workers--;
					return;
				}
				url = queue.front();
				queue.pop_front();
				get = fetch;
			}
			openFolder(folder);
			const QString file =
				folder + "/" +
				QString::fromLatin1(
					QCryptographicHash::hash(url.toUtf8(), QCryptographicHash::Sha256).toHex());
			QImage image;
			if (QFile::exists(file))
				image = decode(file);
			if (image.isNull() && get(url, file)) {
				image = decode(file);
				if (image.isNull())
					QFile::remove(file);
				else
					added(folder);
			}
			std::lock_guard<std::mutex> lock(mutex);
			done.emplace_back(url, image);
		}
	}
};

Store &Store::get()
{
	static Store store;
	return store;
}

Store::Store() : shared_(std::make_shared<Shared>())
{
	char *folder = obs_module_config_path("emotes");
	folder_ = QString::fromUtf8(folder ? folder : "");
	bfree(folder);
}

void Store::setFetch(Fetch fetch, const QString &folder, int keepFiles)
{
	std::scoped_lock lock(shared_->mutex, shared_->disk);
	shared_->fetch = fetch;
	shared_->files = -1;
	shared_->keepFiles = keepFiles;
	folder_ = folder;
}

QImage Store::image(const QString &url)
{
	Entry &entry = entries_[url];
	entry.used = ++clock_;
	if (entry.image.isNull() && !entry.loading && entry.failures < kTries && nowMs() >= entry.retryAt) {
		entry.loading = true;
		request(url);
	}
	return entry.image;
}

void Store::request(const QString &url)
{
	bool start;
	{
		std::lock_guard<std::mutex> lock(shared_->mutex);
		shared_->queue.push_back(url);
		start = shared_->workers < kWorkers;
		if (start)
			shared_->workers++;
	}
	if (!start)
		return;
	auto shared = shared_;
	if (!workers::run([shared, folder = folder_] { shared->work(folder); })) {
		std::lock_guard<std::mutex> lock(shared_->mutex); /* CTD OBS is quitting */
		shared_->workers--;
	}
}

uint64_t Store::poll()
{
	std::vector<std::pair<QString, QImage>> done;
	{
		std::lock_guard<std::mutex> lock(shared_->mutex);
		done.swap(shared_->done);
	}
	bool any = false;
	for (auto &[url, image] : done) {
		Entry &entry = entries_[url];
		entry.loading = false;
		if (image.isNull()) {
			entry.failures++;
			entry.retryAt = nowMs() + kRetryMs;
			continue;
		}
		entry.image = image;
		entry.failures = 0;
		any = true;
	}
	if (any) {
		makeRoom();
		version_++;
	}
	return version_;
}

/* Lets the pictures go that were drawn longest ago. One that is needed again comes back from disk. */
void Store::makeRoom()
{
	if (entries_.size() <= kKeepImages)
		return;
	std::vector<std::pair<uint64_t, QString>> old;
	for (auto it = entries_.cbegin(); it != entries_.cend(); ++it)
		if (!it->loading)
			old.emplace_back(it->used, it.key());
	std::sort(old.begin(), old.end());
	/* a quarter at once, so this doesn't run for every picture from now on */
	const size_t drop = std::min(old.size(), static_cast<size_t>(entries_.size() - kKeepImages * 3 / 4));
	for (size_t i = 0; i < drop; i++)
		entries_.remove(old[i].second);
}

/* ------------------------------------------------------------- in a document --- */

QSizeF EmoteObject::intrinsicSize(QTextDocument *document, int, const QTextFormat &format)
{
	const QImage image = Store::get().image(format.stringProperty(kUrlProperty));
	const QFontMetricsF text(document->defaultFont());
	if (image.isNull())
		return QSizeF(text.horizontalAdvance(format.stringProperty(kNameProperty)), text.ascent());
	/* it stands a little below the line the text stands on, so it is that much shorter above it */
	return QSizeF(drawnSize(image).width(), kHeight - text.descent());
}

void EmoteObject::drawObject(QPainter *painter, const QRectF &rect, QTextDocument *document, int,
			     const QTextFormat &format)
{
	const QImage image = Store::get().image(format.stringProperty(kUrlProperty));
	painter->save();
	if (image.isNull()) {
		painter->setFont(document->defaultFont());
		painter->setPen(format.foreground().color());
		painter->drawText(rect.bottomLeft(), format.stringProperty(kNameProperty));
	} else {
		painter->setRenderHint(QPainter::SmoothPixmapTransform);
		painter->drawImage(QRectF(rect.topLeft(), drawnSize(image)), image);
	}
	painter->restore();
}

PlainView::PlainView(QWidget *parent) : QPlainTextEdit(parent)
{
	document()->documentLayout()->registerHandler(kObjectType, new EmoteObject(this));
}

void PlainView::insertEmote(QTextCursor &cursor, const QString &url, const QString &name, const QTextCharFormat &format)
{
	QTextCharFormat emote(format);
	emote.setObjectType(kObjectType);
	emote.setProperty(kUrlProperty, url);
	emote.setProperty(kNameProperty, name);
	cursor.insertText(QString(QChar::ObjectReplacementCharacter), emote);
}

void PlainView::redrawEmotes()
{
	document()->markContentsDirty(0, document()->characterCount());
	viewport()->update();
}

QMimeData *PlainView::createMimeDataFromSelection() const
{
	return copied(textCursor(), [](const QTextCharFormat &f) { return f.stringProperty(kNameProperty); });
}

bool PlainView::viewportEvent(QEvent *event)
{
	if (event->type() == QEvent::ToolTip) {
		const auto *help = static_cast<QHelpEvent *>(event);
		/* the cursor position nearest to the mouse is on one side of the emote or the other */
		QTextCursor at = cursorForPosition(help->pos());
		const int nearest = at.position();
		QString name;
		for (int i = nearest; i <= nearest + 1 && name.isEmpty(); i++) {
			if (i < 1 || i >= document()->characterCount() ||
			    document()->characterAt(i - 1) != QChar::ObjectReplacementCharacter)
				continue;
			at.setPosition(i - 1);
			const int left = cursorRect(at).left();
			at.setPosition(i);
			if (help->pos().x() >= left && help->pos().x() < cursorRect(at).left())
				name = at.charFormat().stringProperty(kNameProperty);
		}
		if (name.isEmpty())
			QToolTip::hideText();
		else
			QToolTip::showText(help->globalPos(), name.toHtmlEscaped(), viewport());
		return true;
	}
	return QPlainTextEdit::viewportEvent(event);
}

/* ------------------------------------------------------------- in HTML --- */

HtmlView::HtmlView(QWidget *parent) : QTextBrowser(parent) {}

QString HtmlView::html(const QString &url, const QString &name)
{
	if (Store::get().image(url).isNull())
		return name.toHtmlEscaped();
	shown_.insert(++last_, {url, name});
	return QString("<img src='emote:%1' height='%2' style='vertical-align: middle'>").arg(last_).arg(kHeight);
}

void HtmlView::forget()
{
	shown_.clear();
}

/* the number in "emote:<number>"; 0 for anything else */
static int emoteNumber(const QString &name)
{
	static const QString scheme("emote:");
	return name.startsWith(scheme) ? name.mid(scheme.size()).toInt() : 0;
}

QVariant HtmlView::loadResource(int type, const QUrl &name)
{
	if (type != QTextDocument::ImageResource)
		return QVariant();
	const auto shown = shown_.constFind(emoteNumber(name.toString()));
	QImage image = shown == shown_.constEnd() ? QImage() : Store::get().image(shown->first);
	if (image.isNull()) {
		/* not "nothing": Qt would then open the name as a file */
		QImage blank(1, 1, QImage::Format_ARGB32_Premultiplied);
		blank.fill(Qt::transparent);
		return blank;
	}
	/* the document draws it without smoothing: give it the size it is drawn at */
	const double scale = devicePixelRatioF();
	image = image.scaledToHeight(qRound(kHeight * scale), Qt::SmoothTransformation);
	image.setDevicePixelRatio(scale);
	return image;
}

QMimeData *HtmlView::createMimeDataFromSelection() const
{
	return copied(textCursor(), [this](const QTextCharFormat &f) {
		return shown_.value(emoteNumber(f.toImageFormat().name())).second;
	});
}

} // namespace ctd::emotes
