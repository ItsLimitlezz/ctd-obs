/*
 * CTD ▸ Failover… (Tools ▸ CTD failover outside CTD OBS; CTD OBS F2): what to do when a feed on program dies. A choice
 * of canvas at the top, Main or Vertical, and for the chosen one: its switch, its fallback scenes in order, and each
 * feed's own scene to go to ("Go to"). The rest is the same for both canvases and stays where it is whichever is
 * chosen: per feed what counts as dead (no signal, colour bars, its failure pictures, frozen), and the waits. The settings
 * belong to the scene collection; Save writes them into it. The rules themselves are src/obs/failover-core.c.
 */

#include <obs-frontend-api.h>
#include <obs-module.h>

#include <QAbstractItemView>
#include <QButtonGroup>
#include <QCheckBox>
#include <QComboBox>
#include <QDateTime>
#include <QDialog>
#include <QDialogButtonBox>
#include <QEvent>
#include <QFileDialog>
#include <QFormLayout>
#include <QHBoxLayout>
#include <QHeaderView>
#include <QImage>
#include <QImageReader>
#include <QLabel>
#include <QListWidget>
#include <QPixmap>
#include <QPushButton>
#include <QSpinBox>
#include <QStackedWidget>
#include <QStringList>
#include <QTableWidget>
#include <QTimer>
#include <QVBoxLayout>

#include <array>
#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "../obs/failover.h"
#include "icons.hpp"

extern "C" void ctd_failover_dialog_open(void);

namespace {

/* user-visible text, from data/locale */
QString uiText(const char *key)
{
	return QString::fromUtf8(obs_module_text(key));
}

void copyName(char *dst, const QString &text)
{
	snprintf(dst, FO_NAME_MAX, "%s", text.toUtf8().constData());
}

/* every scene of a canvas. Main's come from the frontend, in OBS's order; the vertical canvas's from that canvas.
 * The two are never mixed: the same name can be a different scene on each. */
QStringList sceneNames(enum fo_canvas canvas)
{
	QStringList names;
	if (canvas == FO_VERTICAL) {
		failover_vertical_scenes(
			[](void *param, const char *name) {
				static_cast<QStringList *>(param)->append(QString::fromUtf8(name));
			},
			&names);
		return names;
	}
	struct obs_frontend_source_list scenes = {};
	obs_frontend_get_scenes(&scenes);
	for (size_t i = 0; i < scenes.sources.num; i++) {
		const char *name = obs_source_get_name(scenes.sources.array[i]);
		if (name && *name)
			names << QString::fromUtf8(name);
	}
	obs_frontend_source_list_free(&scenes);
	return names;
}

/* why the vertical canvas can't fail over right now, in a short line; nullptr when it can */
const char *verticalNoteKey()
{
	switch (failover_vertical_state()) {
	case FAILOVER_VERTICAL_MISSING:
		return "Failover.Vertical.Missing";
	case FAILOVER_VERTICAL_OFF:
		return "Failover.Vertical.Off";
	case FAILOVER_VERTICAL_NO_SCENES:
		return "Failover.Vertical.NoScenes";
	case FAILOVER_VERTICAL_READY:
		break;
	}
	return nullptr;
}

bool collectFeed(void *param, obs_source_t *source)
{
	auto *names = static_cast<QStringList *>(param);
	const char *name = obs_source_get_name(source);
	if (failover_is_camera(source) && name && *name)
		names->append(QString::fromUtf8(name));
	return true;
}

/* every camera (CTD Live Source with video, CTD Relay Feed, capture card or other device), by name */
QStringList feedNames()
{
	QStringList names;
	obs_enum_sources(collectFeed, &names);
	names.sort(Qt::CaseInsensitive);
	return names;
}

QTableWidgetItem *checkItem(bool on)
{
	auto *item = new QTableWidgetItem();
	item->setFlags(Qt::ItemIsEnabled | Qt::ItemIsUserCheckable);
	item->setCheckState(on ? Qt::Checked : Qt::Unchecked);
	return item;
}

/* one "Go to" column per canvas; only the chosen canvas's is shown */
enum Column { ColFeed, ColWatch, ColSignal, ColBars, ColFrozen, ColPicture, ColTarget, ColTargetVertical, ColCount };

int targetColumn(int canvas)
{
	return canvas == FO_VERTICAL ? ColTargetVertical : ColTarget;
}

using Picture = std::array<uint8_t, FP_BYTES>;

/* One camera's failure pictures: what it shows now, to save when it is showing its failure, and the ones saved. What
 * is changed here is kept by the window that opened it, and saved with the rest there. */
class PicturesDialog : public QDialog {
public:
	PicturesDialog(QWidget *parent, const QString &source, std::vector<Picture> &pictures, bool &old)
		: QDialog(parent),
		  source_(source.toUtf8()),
		  pictures_(pictures),
		  old_(old)
	{
		setWindowTitle(uiText("Failover.Pictures.Title").arg(source));
		setWindowIcon(ctdIcon("obs-plugin-64.png"));
		ctd::applyTheme(this);
		auto *outer = new QVBoxLayout(this);
		outer->addWidget(text(uiText("Failover.Pictures.Intro")));

		outer->addWidget(ctd::eyebrow(uiText("Failover.Pictures.Now"), this));
		auto *nowRow = new QHBoxLayout();
		now_ = new QLabel(this);
		now_->setFixedSize(FP_LOOK_WIDTH, FP_LOOK_HEIGHT);
		now_->setAlignment(Qt::AlignCenter);
		now_->setWordWrap(true);
		nowRow->addWidget(now_);
		auto *buttons = new QVBoxLayout();
		save_ = new QPushButton(uiText("Failover.Pictures.Save"), this);
		ctd::button(save_, ctd::Role::Primary);
		file_ = new QPushButton(uiText("Failover.Pictures.File"), this);
		ctd::button(file_);
		buttons->addWidget(save_);
		buttons->addWidget(file_);
		buttons->addStretch(1);
		nowRow->addLayout(buttons);
		nowRow->addStretch(1);
		outer->addLayout(nowRow);

		outer->addWidget(ctd::eyebrow(uiText("Failover.Pictures.Saved"), this));
		saved_ = new QVBoxLayout();
		outer->addLayout(saved_);
		note_ = text(QString());
		outer->addWidget(note_);
		outer->addStretch(1);

		auto *close = new QDialogButtonBox(QDialogButtonBox::Close, this);
		for (QAbstractButton *b : close->buttons()) {
			if (auto *push = qobject_cast<QPushButton *>(b))
				ctd::button(push);
		}
		connect(close, &QDialogButtonBox::rejected, this, &QDialog::accept);
		outer->addWidget(close);

		connect(save_, &QPushButton::clicked, this, [this] {
			if (hasNow_)
				add(shown_);
		});
		connect(file_, &QPushButton::clicked, this, [this] { addFile(); });
		auto *look = new QTimer(this);
		connect(look, &QTimer::timeout, this, [this] { showNow(); });
		look->start(500);
		showNow();
		showSaved();
	}

private:
	QLabel *text(const QString &words)
	{
		auto *label = new QLabel(words, this);
		label->setWordWrap(true);
		return label;
	}

	static QPixmap pixmap(const Picture &picture, int width)
	{
		const QImage image(picture.data(), FP_WIDTH, FP_HEIGHT, FP_WIDTH * 3, QImage::Format_RGB888);
		return QPixmap::fromImage(
			image.scaled(width, width * FP_HEIGHT / FP_WIDTH, Qt::IgnoreAspectRatio, Qt::SmoothTransformation));
	}

	void showNow()
	{
		hasNow_ = failover_capture_picture(source_.constData(), shown_.data());
		if (hasNow_)
			now_->setPixmap(pixmap(shown_, FP_LOOK_WIDTH));
		else
			now_->setText(uiText("Failover.Picture.None").arg(QString::fromUtf8(source_)));
		save_->setEnabled(hasNow_ && pictures_.size() < FP_MAX);
	}

	void add(const Picture &picture)
	{
		for (const Picture &have : pictures_) {
			if (have == picture)
				return;
		}
		if (pictures_.size() < FP_MAX)
			pictures_.push_back(picture);
		showSaved();
	}

	void addFile()
	{
		QStringList kinds;
		for (const QByteArray &format : QImageReader::supportedImageFormats())
			kinds << "*." + QString::fromLatin1(format);
		const QString path = QFileDialog::getOpenFileName(
			this, uiText("Failover.Pictures.File"), QString(),
			QStringLiteral("%1 (%2)").arg(uiText("Failover.Pictures.Files"), kinds.join(' ')));
		if (path.isEmpty())
			return;
		const QImage image = QImage(path)
					     .scaled(FP_LOOK_WIDTH, FP_LOOK_HEIGHT, Qt::IgnoreAspectRatio,
						     Qt::SmoothTransformation)
					     .convertToFormat(QImage::Format_RGB32); /* B, G, R, - in memory */
		if (image.isNull()) {
			note_->setText(uiText("Failover.Pictures.BadFile"));
			return;
		}
		Picture picture;
		fp_shrink(image.constBits(), static_cast<uint32_t>(image.bytesPerLine()), picture.data());
		add(picture);
	}

	void showSaved()
	{
		/* a button in here can be what asked for this: it goes when its click is over */
		if (rows_)
			rows_->deleteLater();
		rows_ = new QWidget(this);
		auto *list = new QVBoxLayout(rows_);
		list->setContentsMargins(0, 0, 0, 0);
		if (old_)
			addRow(list, nullptr, [this] { old_ = false; });
		for (size_t i = 0; i < pictures_.size(); i++)
			addRow(list, &pictures_[i], [this, i] {
				pictures_.erase(pictures_.begin() + static_cast<std::ptrdiff_t>(i));
			});
		if (!old_ && pictures_.empty())
			list->addWidget(new QLabel(uiText("Failover.Pictures.None"), rows_));
		saved_->addWidget(rows_);
		const bool full = pictures_.size() >= FP_MAX;
		save_->setEnabled(hasNow_ && !full);
		file_->setEnabled(!full);
		note_->setText(full ? uiText("Failover.Pictures.Full").arg(FP_MAX) : QString());
	}

	void addRow(QVBoxLayout *list, const Picture *picture, std::function<void()> forget)
	{
		auto *row = new QHBoxLayout();
		if (picture) {
			auto *image = new QLabel(rows_);
			image->setPixmap(pixmap(*picture, 128));
			row->addWidget(image);
		}
		auto *remove = new QPushButton(uiText("Failover.Scenes.Remove"), rows_);
		ctd::button(remove);
		if (!picture || fp_is_plain(picture->data())) {
			auto *words = new QLabel(
				uiText(picture ? "Failover.Pictures.Plain" : "Failover.Pictures.Old"), rows_);
			words->setWordWrap(true);
			row->addWidget(words, 1);
		} else {
			row->addStretch(1);
		}
		row->addWidget(remove);
		list->addLayout(row);
		connect(remove, &QPushButton::clicked, this, [this, forget = std::move(forget)] {
			forget();
			showSaved();
		});
	}

	const QByteArray source_;
	std::vector<Picture> &pictures_;
	bool &old_;
	Picture shown_{};
	bool hasNow_ = false;
	QLabel *now_ = nullptr;
	QPushButton *save_ = nullptr;
	QPushButton *file_ = nullptr;
	QVBoxLayout *saved_ = nullptr;
	QWidget *rows_ = nullptr;
	QLabel *note_ = nullptr;
};

class FailoverDialog : public QDialog {
public:
	explicit FailoverDialog(QWidget *parent) : QDialog(parent), config_(std::make_unique<struct fo_config>())
	{
		setWindowTitle(uiText("Failover.Title"));
		setWindowIcon(ctdIcon("obs-plugin-64.png"));
		ctd::applyTheme(this);
		failover_get_config(config_.get());
		failover_get_pictures(&pictures_);

		auto *outer = new QVBoxLayout(this);
		outer->addLayout(ctdHeader(this, "obs-plugin-64.png", uiText("Failover.Title")));

		/* which canvas the part below is about */
		auto *choice = new QHBoxLayout();
		choice->setSpacing(0);
		canvasChoice_ = new QButtonGroup(this);
		canvasChoice_->setExclusive(true);
		const char *const choiceKeys[FO_CANVASES] = {"Failover.Canvas.Main", "Failover.Canvas.Vertical"};
		for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
			auto *b = new QPushButton(uiText(choiceKeys[canvas]), this);
			b->setCheckable(true);
			ctd::button(b);
			canvasChoice_->addButton(b, canvas);
			choice->addWidget(b);
		}
		choice->addStretch(1);
		outer->addLayout(choice);

		/* the chosen canvas's own: its switch and its fallback list */
		pages_ = new QStackedWidget(this);
		for (int canvas = 0; canvas < FO_CANVASES; canvas++)
			pages_->addWidget(canvasPage(static_cast<enum fo_canvas>(canvas)));
		outer->addWidget(pages_);

		/* per feed */
		outer->addWidget(ctd::eyebrow(uiText("Failover.Feeds"), this));
		table_ = new QTableWidget(this);
		table_->setColumnCount(ColCount);
		table_->setHorizontalHeaderLabels({uiText("Failover.Col.Feed"), uiText("Failover.Col.Watch"),
						   uiText("Failover.Col.Signal"), uiText("Failover.Col.Bars"),
						   uiText("Failover.Col.Frozen"), uiText("Failover.Col.Picture"),
						   uiText("Failover.Col.Target"), uiText("Failover.Col.Target")});
		table_->verticalHeader()->setVisible(false);
		table_->setSelectionMode(QAbstractItemView::NoSelection);
		table_->setEditTriggers(QAbstractItemView::NoEditTriggers);
		/* the widths are fitColumns()'s: a column Qt stretches is squeezed below what is in it in a narrow window */
		table_->horizontalHeader()->setSectionResizeMode(QHeaderView::Fixed);
		table_->setHorizontalScrollMode(QAbstractItemView::ScrollPerPixel);
		table_->viewport()->installEventFilter(this);
		table_->setMinimumHeight(140);
		fillFeeds();
		outer->addWidget(table_, 1);
		empty_ = new QLabel(uiText("Failover.Feeds.None"), this);
		empty_->setWordWrap(true);
		empty_->setVisible(rows_.empty());
		outer->addWidget(empty_);

		/* the same for both canvases */
		auto *more = new QFormLayout();
		delay_ = new QSpinBox(this);
		delay_->setRange(FO_DELAY_MIN_MS / 1000, FO_DELAY_MAX_MS / 1000);
		delay_->setSuffix(uiText("Failover.Seconds"));
		delay_->setValue(config_->delay_ms / 1000);
		more->addRow(uiText("Failover.Delay"), delay_);
		frozen_ = new QSpinBox(this);
		frozen_->setRange(1, 600);
		frozen_->setSuffix(uiText("Failover.Seconds"));
		frozen_->setValue(config_->frozen_ms / 1000);
		more->addRow(uiText("Failover.FrozenAfter"), frozen_);
		auto *returnRow = new QHBoxLayout();
		return_ = new QCheckBox(uiText("Failover.Return"), this);
		return_->setChecked(config_->return_when_back);
		returnAfter_ = new QSpinBox(this);
		returnAfter_->setRange(0, 600);
		returnAfter_->setSuffix(uiText("Failover.Seconds"));
		returnAfter_->setValue(config_->return_after_ms / 1000);
		returnRow->addWidget(return_);
		returnRow->addWidget(returnAfter_);
		returnRow->addStretch(1);
		more->addRow(returnRow);
		outer->addLayout(more);

		status_ = new QLabel(this);
		status_->setWordWrap(true);
		outer->addWidget(status_);
		showStatus();

		auto *buttons = new QDialogButtonBox(QDialogButtonBox::Save | QDialogButtonBox::Close, this);
		for (QAbstractButton *b : buttons->buttons()) {
			if (auto *push = qobject_cast<QPushButton *>(b))
				ctd::button(push, buttons->standardButton(b) == QDialogButtonBox::Save
							  ? ctd::Role::Primary
							  : ctd::Role::Secondary);
		}
		outer->addWidget(buttons);
		connect(buttons, &QDialogButtonBox::accepted, this, [this] {
			save();
			accept();
		});
		connect(buttons, &QDialogButtonBox::rejected, this, &QDialog::reject);
		connect(canvasChoice_, &QButtonGroup::idClicked, this, [this](int canvas) { showCanvas(canvas); });
		showCanvas(FO_MAIN);
		/* wide enough to show the feeds table whole, within reason; narrower, the table scrolls sideways */
		const QMargins around = outer->contentsMargins();
		const int tableWidth = fitColumns() + 2 * table_->frameWidth() + around.left() + around.right();
		resize(qBound(760, tableWidth, 1100), 680);
	}

	~FailoverDialog() override { fp_store_free(&pictures_); }

protected:
	bool eventFilter(QObject *watched, QEvent *event) override
	{
		if (watched == table_->viewport() && event->type() == QEvent::Resize)
			fitColumns();
		return QDialog::eventFilter(watched, event);
	}

private:
	struct Row {
		QString source;
		std::vector<Picture> pictures;
		bool oldPicture = false; /* one from before there were failure pictures */
		std::array<uint8_t, FO_GRID_BYTES> reference{};
		QPushButton *pictureButton = nullptr;
		QComboBox *target[FO_CANVASES] = {nullptr, nullptr};
	};

	/* what one canvas has of its own */
	struct Canvas {
		QStringList scenes; /* the scenes it has now */
		QCheckBox *enabled = nullptr;
		QListWidget *list = nullptr;
		QComboBox *scenePick = nullptr;
	};

	/* One canvas's page: its switch, what it does, and its fallback list. The vertical canvas's also says, in a
	 * line, when that canvas can't be switched at all. */
	QWidget *canvasPage(enum fo_canvas which)
	{
		const bool vertical = which == FO_VERTICAL;
		Canvas &canvas = canvas_[which];
		canvas.scenes = sceneNames(which);
		const struct fo_canvas_config &saved = config_->canvas[which];

		auto *page = new QWidget(this);
		auto *layout = new QVBoxLayout(page);
		layout->setContentsMargins(0, 0, 0, 0);
		canvas.enabled =
			new QCheckBox(uiText(vertical ? "Failover.Vertical.Enabled" : "Failover.Enabled"), page);
		canvas.enabled->setChecked(saved.enabled);
		layout->addWidget(canvas.enabled);
		if (const char *note = vertical ? verticalNoteKey() : nullptr) {
			auto *why = new QLabel(uiText(note), page);
			why->setWordWrap(true);
			ctd::setWarning(why, true);
			layout->addWidget(why);
		}
		auto *intro = new QLabel(uiText(vertical ? "Failover.Vertical.Intro" : "Failover.Intro"), page);
		intro->setWordWrap(true);
		layout->addWidget(intro);

		/* the fallback list */
		layout->addWidget(ctd::eyebrow(uiText("Failover.Scenes"), page));
		auto *scenesHelp = new QLabel(uiText("Failover.Scenes.Help"), page);
		scenesHelp->setWordWrap(true);
		layout->addWidget(scenesHelp);
		auto *sceneRow = new QHBoxLayout();
		canvas.list = new QListWidget(page);
		canvas.list->setMinimumHeight(96);
		for (size_t i = 0; i < saved.scene_count; i++)
			canvas.list->addItem(QString::fromUtf8(saved.scenes[i]));
		sceneRow->addWidget(canvas.list, 1);
		auto *sceneButtons = new QVBoxLayout();
		canvas.scenePick = new QComboBox(page);
		canvas.scenePick->addItems(canvas.scenes);
		canvas.scenePick->setSizeAdjustPolicy(QComboBox::AdjustToMinimumContentsLengthWithIcon);
		canvas.scenePick->setMinimumContentsLength(14);
		auto *add = new QPushButton(uiText("Failover.Scenes.Add"), page);
		auto *remove = new QPushButton(uiText("Failover.Scenes.Remove"), page);
		auto *up = new QPushButton(uiText("Failover.Scenes.Up"), page);
		auto *down = new QPushButton(uiText("Failover.Scenes.Down"), page);
		for (QPushButton *b : {add, remove, up, down})
			ctd::button(b);
		sceneButtons->addWidget(canvas.scenePick);
		sceneButtons->addWidget(add);
		sceneButtons->addWidget(remove);
		sceneButtons->addWidget(up);
		sceneButtons->addWidget(down);
		sceneButtons->addStretch(1);
		sceneRow->addLayout(sceneButtons);
		layout->addLayout(sceneRow);
		QListWidget *list = canvas.list;
		connect(add, &QPushButton::clicked, this, [this, which] { addScene(canvas_[which]); });
		connect(remove, &QPushButton::clicked, this, [list] { delete list->takeItem(list->currentRow()); });
		connect(up, &QPushButton::clicked, this, [this, which] { moveScene(canvas_[which], -1); });
		connect(down, &QPushButton::clicked, this, [this, which] { moveScene(canvas_[which], 1); });
		return page;
	}

	/* Main or Vertical was chosen: its page, and its "Go to" column in the feeds table */
	void showCanvas(int canvas)
	{
		pages_->setCurrentIndex(canvas);
		for (int other = 0; other < FO_CANVASES; other++) {
			QAbstractButton *b = canvasChoice_->button(other);
			b->setChecked(other == canvas);
			b->setProperty("ctdRole", other == canvas ? "primary" : "secondary");
			ctd::repolish(b);
			table_->setColumnHidden(targetColumn(other), other != canvas);
		}
		fitColumns();
	}

	/* Every column of the feeds table as wide as what is in it, and the last one ("Go to") takes what is left over.
	 * In a window too narrow for that the table scrolls sideways, so no name or label is ever cut off. Returns the
	 * width the columns need. */
	int fitColumns()
	{
		if (fitting_)
			return 0; /* a scroll bar coming or going resizes the viewport again */
		fitting_ = true;
		QHeaderView *header = table_->horizontalHeader();
		const QAbstractItemView *view = table_; /* where sizeHintForColumn is public */
		int needed = 0;
		int last = -1;
		for (int column = 0; column < ColCount; column++) {
			if (table_->isColumnHidden(column))
				continue;
			const int width = qMax(view->sizeHintForColumn(column), header->sectionSizeHint(column));
			header->resizeSection(column, width);
			needed += width;
			last = column;
		}
		const int spare = table_->viewport()->width() - needed;
		if (last >= 0 && spare > 0)
			header->resizeSection(last, header->sectionSize(last) + spare);
		fitting_ = false;
		return needed;
	}

	/* The width a label takes in that widget, in the widget's own font (the brand's buttons are spaced-out capitals).
	 * A little more than the font says: what is drawn can come out a few pixels wider than what is measured. */
	static int labelWidth(QWidget *widget, const QString &text)
	{
		widget->ensurePolished();
		const QFontMetrics metrics = widget->fontMetrics();
		return metrics.horizontalAdvance(text) + metrics.averageCharWidth() + 4;
	}

	void addScene(Canvas &canvas)
	{
		const QString name = canvas.scenePick->currentText();
		if (name.isEmpty() || canvas.list->count() >= FO_MAX_SCENES)
			return;
		for (int i = 0; i < canvas.list->count(); i++) {
			if (canvas.list->item(i)->text() == name)
				return; /* each scene once */
		}
		canvas.list->addItem(name);
		canvas.list->setCurrentRow(canvas.list->count() - 1);
	}

	void moveScene(Canvas &canvas, int by)
	{
		const int row = canvas.list->currentRow();
		const int to = row + by;
		if (row < 0 || to < 0 || to >= canvas.list->count())
			return;
		QListWidgetItem *item = canvas.list->takeItem(row);
		canvas.list->insertItem(to, item);
		canvas.list->setCurrentRow(to);
	}

	void fillFeeds()
	{
		const QStringList feeds = feedNames();
		table_->setRowCount(static_cast<int>(feeds.size()));
		rows_.clear();
		rows_.reserve(static_cast<size_t>(feeds.size()));
		for (int i = 0; i < feeds.size(); i++) {
			const QByteArray feed = feeds[i].toUtf8();
			struct fo_rule rule;
			fo_rule_defaults(&rule, feed.constData());
			/* its own rule, else the defaults; "watch" off only when a rule (or "only listed feeds") says so */
			const bool watched = fo_rule_for(config_.get(), feed.constData(), &rule);
			Row row;
			row.source = feeds[i];
			row.oldPicture = rule.has_reference;
			memcpy(row.reference.data(), rule.reference, FO_GRID_BYTES);
			const struct fp_camera *saved = fp_store_find(&pictures_, feed.constData());
			for (size_t k = 0; saved && k < saved->count; k++) {
				row.pictures.emplace_back();
				memcpy(row.pictures.back().data(), saved->pictures[k], FP_BYTES);
			}

			auto *name = new QTableWidgetItem(feeds[i]);
			name->setFlags(Qt::ItemIsEnabled);
			table_->setItem(i, ColFeed, name);
			table_->setItem(i, ColWatch, checkItem(watched));
			table_->setItem(i, ColSignal, checkItem(rule.on_signal_lost));
			table_->setItem(i, ColBars, checkItem(rule.on_bars));
			table_->setItem(i, ColFrozen, checkItem(rule.on_frozen));

			row.pictureButton = new QPushButton(table_);
			ctd::button(row.pictureButton);
			/* room for either label, with the brand's padding and border around it (brand.hpp) */
			row.pictureButton->setMinimumWidth(
				qMax(labelWidth(row.pictureButton, uiText("Failover.Picture.Choose")),
				     labelWidth(row.pictureButton, uiText("Failover.Picture.Count").arg(FP_MAX + 1))) +
				2 * (12 + 1));
			row.pictureButton->setToolTip(uiText("Failover.Picture.Tip"));
			table_->setCellWidget(i, ColPicture, row.pictureButton);
			connect(row.pictureButton, &QPushButton::clicked, this, [this, i] { choosePictures(i); });

			/* its own scene to go to, on each canvas: scenes of that canvas only */
			for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
				auto *pick = new QComboBox(table_);
				pick->addItem(uiText("Failover.Target.List"), QString());
				for (const QString &scene : canvas_[canvas].scenes)
					pick->addItem(scene, scene);
				const QString target = QString::fromUtf8(rule.target[canvas]);
				int index = pick->findData(target);
				if (index < 0 && !target.isEmpty()) {
					/* a scene that no longer exists (or a vertical canvas that is missing here): kept
					 * as it is, so nothing is lost by opening this window */
					pick->addItem(target, target);
					index = pick->count() - 1;
				}
				pick->setCurrentIndex(index < 0 ? 0 : index);
				/* room for every scene's name, with the brand's padding, border and arrow (brand.hpp) */
				int widest = 0;
				for (int item = 0; item < pick->count(); item++)
					widest = qMax(widest, labelWidth(pick, pick->itemText(item)));
				pick->setMinimumWidth(widest + 2 * (8 + 1) + 20);
				table_->setCellWidget(i, targetColumn(canvas), pick);
				row.target[canvas] = pick;
			}

			rows_.push_back(row);
			labelPicture(i);
		}
	}

	void labelPicture(int index)
	{
		const Row &row = rows_[static_cast<size_t>(index)];
		const int count = static_cast<int>(row.pictures.size()) + (row.oldPicture ? 1 : 0);
		row.pictureButton->setText(count ? uiText("Failover.Picture.Count").arg(count)
						 : uiText("Failover.Picture.Choose"));
	}

	void choosePictures(int index)
	{
		Row &row = rows_[static_cast<size_t>(index)];
		PicturesDialog(this, row.source, row.pictures, row.oldPicture).exec();
		labelPicture(index);
	}

	void showStatus()
	{
		struct failover_status status;
		failover_get_status(&status);
		if (!*status.last) {
			status_->setText(uiText("Failover.Status.None"));
			return;
		}
		const QString at = QDateTime::fromMSecsSinceEpoch(status.last_at_ms).toString("HH:mm:ss");
		status_->setText(uiText("Failover.Status.Last").arg(at, QString::fromUtf8(status.last)));
	}

	bool checked(int row, int column) const
	{
		const QTableWidgetItem *item = table_->item(row, column);
		return item && item->checkState() == Qt::Checked;
	}

	void save()
	{
		struct fo_config *c = config_.get();
		c->delay_ms = delay_->value() * 1000;
		c->frozen_ms = frozen_->value() * 1000;
		c->return_when_back = return_->isChecked();
		c->return_after_ms = returnAfter_->value() * 1000;
		for (int canvas = 0; canvas < FO_CANVASES; canvas++) {
			struct fo_canvas_config *own = &c->canvas[canvas];
			const QListWidget *list = canvas_[canvas].list;
			own->enabled = canvas_[canvas].enabled->isChecked();
			own->scene_count = 0;
			for (int i = 0; i < list->count() && own->scene_count < FO_MAX_SCENES; i++)
				copyName(own->scenes[own->scene_count++], list->item(i)->text());
		}

		/* the feeds listed here get the rule shown; rules for feeds that aren't in this collection right now
		 * (a source removed for tonight) are kept as they were */
		std::vector<struct fo_rule> kept;
		for (size_t i = 0; i < c->rule_count; i++) {
			bool listed = false;
			for (const Row &row : rows_)
				listed = listed || row.source == QString::fromUtf8(c->rules[i].source);
			if (!listed)
				kept.push_back(c->rules[i]);
		}
		c->rule_count = 0;
		for (size_t i = 0; i < rows_.size() && c->rule_count < FO_MAX_RULES; i++) {
			const Row &row = rows_[i];
			const int r = static_cast<int>(i);
			struct fo_rule *rule = &c->rules[c->rule_count++];
			fo_rule_defaults(rule, row.source.toUtf8().constData());
			rule->watch = checked(r, ColWatch);
			rule->on_signal_lost = checked(r, ColSignal);
			rule->on_bars = checked(r, ColBars);
			rule->on_frozen = checked(r, ColFrozen);
			rule->has_reference = row.oldPicture;
			memcpy(rule->reference, row.reference.data(), FO_GRID_BYTES);
			/* the pictures of a feed that isn't here right now stay too */
			const QByteArray feed = row.source.toUtf8();
			fp_store_clear(&pictures_, feed.constData());
			for (const Picture &picture : row.pictures)
				fp_store_add(&pictures_, feed.constData(), picture.data());
			for (int canvas = 0; canvas < FO_CANVASES; canvas++)
				copyName(rule->target[canvas], row.target[canvas]->currentData().toString());
		}
		for (size_t i = 0; i < kept.size() && c->rule_count < FO_MAX_RULES; i++)
			c->rules[c->rule_count++] = kept[i];

		failover_set_config(c);
		failover_set_pictures(&pictures_);
		obs_frontend_save(); /* into the scene collection's file */
	}

	std::unique_ptr<struct fo_config> config_; /* some tens of kilobytes: not on the stack */
	struct fp_store pictures_ = {};
	Canvas canvas_[FO_CANVASES];
	std::vector<Row> rows_;
	QButtonGroup *canvasChoice_ = nullptr;
	QStackedWidget *pages_ = nullptr;
	QSpinBox *delay_ = nullptr;
	QTableWidget *table_ = nullptr;
	bool fitting_ = false;
	QLabel *empty_ = nullptr;
	QSpinBox *frozen_ = nullptr;
	QCheckBox *return_ = nullptr;
	QSpinBox *returnAfter_ = nullptr;
	QLabel *status_ = nullptr;
};

void openFromMenu(void *)
{
	ctd_failover_dialog_open();
}

/* void ctd_failover_dialog_open(): for CTD OBS's CTD menu. UI thread only. */
void procOpen(void *, calldata_t *)
{
	ctd_failover_dialog_open();
}

/* void ctd_failover_available(out bool available): CTD OBS's CTD menu shows Failover… when this answers true */
void procAvailable(void *, calldata_t *cd)
{
	calldata_set_bool(cd, "available", true);
}

} // namespace

extern "C" void ctd_failover_dialog_open(void)
{
	FailoverDialog dialog(static_cast<QWidget *>(obs_frontend_get_main_window()));
	dialog.exec();
}

extern "C" void ctd_failover_dialog_register(void)
{
	proc_handler_t *ph = obs_get_proc_handler();
	proc_handler_add(ph, "void ctd_failover_dialog_open()", procOpen, nullptr);
	proc_handler_add(ph, "void ctd_failover_available(out bool available)", procAvailable, nullptr);

	/* CTD OBS registers ctd_menu_failover_available before modules load when its CTD menu has this window; a CTD
	 * OBS from before that, and stock OBS, get it under Tools */
	calldata_t cd = {0};
	const bool ctdMenu = proc_handler_call(ph, "ctd_menu_failover_available", &cd) &&
			     calldata_bool(&cd, "available");
	calldata_free(&cd);
	if (!ctdMenu)
		obs_frontend_add_tools_menu_item(obs_module_text("Failover.MenuItem"), openFromMenu, nullptr);
}
