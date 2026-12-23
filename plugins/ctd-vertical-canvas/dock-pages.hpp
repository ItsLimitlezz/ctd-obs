/*
 * CTD: the lower half of the CTD Vertical dock. The dock is one: the preview and its buttons stay in view on top, and
 * under them are the Scenes, Sources and Transitions pages, picked with the same tabs as the CTD Relay dock's pages
 * (shared/ctd-ui/page-tabs.hpp). Until December 2026 each page was a dock of its own (VerticalCanvasDockScenes,
 * VerticalCanvasDockSources, VerticalCanvasDockTransitions); the widgets are the same ones (scenes-dock.cpp,
 * sources-dock.cpp, transitions-dock.cpp).
 *
 * Between the two halves is a bar the user drags (CanvasDockSplitter). The pages keep the height the user gave them
 * and the preview takes the rest, so a taller dock means a bigger picture.
 *
 * Header only, no signals of its own: nothing here needs moc.
 */

#pragma once

#include "ctd-ui/page-tabs.hpp"

#include <QEvent>
#include <QPainter>
#include <QScrollArea>
#include <QSplitter>
#include <QSplitterHandle>
#include <QStackedWidget>
#include <QVBoxLayout>

#include <functional>

/* The upper half: the preview and its buttons, laid out by CanvasDock (its mainLayout). Compact, when there is no
 * picture to show (the preview hidden, or the vertical canvas off): only as tall as what is left in it, so the pages get
 * the rest of the dock. */
class CanvasDockPreviewPane : public QWidget {
public:
	/* what the picture keeps above its smallest height for as long as the pages can give it: in a short dock the
	 * pages give way first, down to their own smallest height */
	static constexpr int kPictureRoom = 80;

	explicit CanvasDockPreviewPane(QWidget *parent) : QWidget(parent) {}

	bool compact() const { return compact_; }
	void setCompact(bool compact)
	{
		compact_ = compact;
		fit();
	}

protected:
	bool event(QEvent *e) override
	{
		const bool result = QWidget::event(e);
		/* what is left in it changed (a button's text, the theme's font): its height follows */
		if (compact_ && e->type() == QEvent::LayoutRequest) {
			fit();
		}
		return result;
	}

private:
	void fit()
	{
		const int height = compact_ && layout() ? layout()->sizeHint().height() : QWIDGETSIZE_MAX;
		if (maximumHeight() != height) {
			setMaximumHeight(height);
		}
	}

	bool compact_ = false;
};

class CanvasDockPages : public QWidget {
public:
	/* the height the pages start with, until the user drags the bar: the tabs, six scenes and the list's buttons */
	static constexpr int kDefaultHeight = 260;
	/* the pages can't be dragged smaller than the tabs, two rows of a list and its buttons, or bigger than a saved
	 * value could sensibly be */
	static constexpr int kMinHeight = 136;
	static constexpr int kMaxSavedHeight = 4000;

	explicit CanvasDockPages(QWidget *parent) : QWidget(parent)
	{
		auto *layout = new QVBoxLayout(this);
		layout->setContentsMargins(0, 0, 0, 0);
		layout->setSpacing(0);
		band_ = new ctd::PageTabsBand(this);
		layout->addWidget(band_);
		stack_ = new QStackedWidget(this);
		layout->addWidget(stack_, 1);
		band_->tabs()->onSelected = [this](int index) {
			stack_->setCurrentIndex(index);
		};
		setMinimumHeight(kMinHeight);
	}

	/* Adds a page under the tab `title`; the first one added is the one in view. scrolls: a page that is not a
	 * list (Transitions) goes in a scroll area, so a short dock scrolls it instead of cutting it off. */
	int add(const QString &title, QWidget *page, bool scrolls = false)
	{
		if (scrolls) {
			auto *scroll = new QScrollArea(stack_);
			scroll->setFrameShape(QFrame::NoFrame);
			scroll->setWidgetResizable(true);
			scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
			scroll->setWidget(page);
			/* setWidget() makes the page fill its whole rectangle with the palette's window colour, and
			 * OBS's themes give a page a top margin: nothing of its own is painted there, so the dock
			 * shows through as it does for the other pages */
			page->setAutoFillBackground(false);
			scroll->viewport()->setAutoFillBackground(false);
			stack_->addWidget(scroll);
		} else {
			stack_->addWidget(page);
		}
		const int index = band_->tabs()->add(title);
		if (index == 0) {
			band_->tabs()->select(0);
		}
		return index;
	}

	int current() const { return band_->tabs()->current(); }
	void select(int index) { band_->tabs()->select(index); }

	/* The height the user gave the pages (the bar between the preview and the pages), kept in config.json */
	int preferredHeight() const { return preferredHeight_; }
	void setPreferredHeight(int height)
	{
		preferredHeight_ = qBound(static_cast<int>(kMinHeight), height, static_cast<int>(kMaxSavedHeight));
		updateGeometry();
	}

	QSize sizeHint() const override { return QSize(QWidget::sizeHint().width(), preferredHeight_); }

private:
	ctd::PageTabsBand *band_;
	QStackedWidget *stack_;
	int preferredHeight_ = kDefaultHeight;
};

/* The bar between the preview and the pages: the colour of the tabs under it, with a short grip in the middle that
 * lights up under the mouse, so it reads as the top edge of the pages and as something to drag. */
class CanvasDockSplitterHandle : public QSplitterHandle {
public:
	CanvasDockSplitterHandle(Qt::Orientation orientation, QSplitter *parent) : QSplitterHandle(orientation, parent)
	{
		setAttribute(Qt::WA_Hover, true);
	}

protected:
	void paintEvent(QPaintEvent *) override
	{
		QPainter p(this);
		p.fillRect(rect(), ctd::voidColor());
		const int gripWidth = qMin(36, width());
		p.fillRect(QRect((width() - gripWidth) / 2, (height() - kGrip) / 2, gripWidth, kGrip),
			   underMouse() ? ctd::cyan() : ctd::lineStrong());
	}

	bool event(QEvent *e) override
	{
		if (e->type() == QEvent::HoverEnter || e->type() == QEvent::HoverLeave) {
			update();
		}
		return QSplitterHandle::event(e);
	}

private:
	static constexpr int kGrip = 2;
};

class CanvasDockSplitter : public QSplitter {
public:
	explicit CanvasDockSplitter(QWidget *parent) : QSplitter(Qt::Vertical, parent)
	{
		setHandleWidth(8);
		setChildrenCollapsible(false); /* neither half can be dragged away: both are always there */
	}

	/* called when the dock gave the two halves another height to share */
	std::function<void()> onResized;

protected:
	QSplitterHandle *createHandle() override { return new CanvasDockSplitterHandle(orientation(), this); }

	void resizeEvent(QResizeEvent *e) override
	{
		QSplitter::resizeEvent(e);
		if (onResized) {
			onResized();
		}
	}
};
