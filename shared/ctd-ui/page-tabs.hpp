/*
 * The page tabs of a CTD dock (the CTD Relay dock's Stream / Show profile / Overlays / Feeds / Chat, the CTD Vertical
 * dock's Scenes / Sources / Transitions): short words in a row, the page in view underlined in cyan. They go on a
 * second row when the dock is too narrow for one, so a dock with five pages still fits a side dock area. A tab can carry
 * a small dot: something on that page wants a look.
 *
 * Painted here in the brand's colours (palette.hpp), like the CTD plugin's stripe and the Producer dock's chips, so it
 * needs no rule in the theme. The colours are the Night theme's, made for a dark dock: a dock that follows OBS's theme
 * (the vertical canvas) puts a ctd::PageTabsBand behind them.
 *
 * Header only, shared by the CTD plugin and the vertical canvas: link OBS::ctd-ui, include "ctd-ui/page-tabs.hpp".
 */

#pragma once

#include "palette.hpp"

#include <QAbstractButton>
#include <QFontMetrics>
#include <QHBoxLayout>
#include <QPainter>
#include <QResizeEvent>
#include <QVector>
#include <QWidget>

#include <functional>

namespace ctd {

class PageTab : public QAbstractButton {
public:
	PageTab(const QString &text, QWidget *parent) : QAbstractButton(parent)
	{
		setText(text);
		setCheckable(true);
		setCursor(Qt::PointingHandCursor);
		setFont(ctd::font(Face::Mono, 11, QFont::Bold, true, 1.0));
		setFocusPolicy(Qt::TabFocus);
		setAttribute(Qt::WA_Hover, true);
	}

	void setAttention(bool on)
	{
		if (attention_ == on) {
			return;
		}
		attention_ = on;
		update();
	}

	QSize sizeHint() const override
	{
		const QFontMetrics metrics(font());
		return QSize(metrics.horizontalAdvance(text()) + 2 * kPadX, metrics.height() + 2 * kPadY + kUnderline);
	}
	QSize minimumSizeHint() const override { return sizeHint(); }

protected:
	void paintEvent(QPaintEvent *) override
	{
		QPainter p(this);
		p.setRenderHint(QPainter::Antialiasing);
		const bool on = isChecked();
		p.setFont(font());
		p.setPen(on ? ink() : underMouse() ? cyan() : inkMuted());
		const QRect area = rect().adjusted(0, 0, 0, -kUnderline);
		p.drawText(area, Qt::AlignCenter, text());
		if (on) {
			p.fillRect(QRect(0, height() - kUnderline, width(), kUnderline), cyan());
		}
		if (attention_) {
			p.setPen(Qt::NoPen);
			p.setBrush(magenta());
			p.drawEllipse(QRectF(width() - kPadX + 1.0, kPadY - 1.0, 5.0, 5.0));
		}
		if (hasFocus()) { /* reached with the keyboard */
			p.setBrush(Qt::NoBrush);
			p.setPen(QPen(cyan(), 1, Qt::DotLine));
			p.drawRect(QRectF(rect()).adjusted(0.5, 0.5, -0.5, -kUnderline - 1.5));
		}
	}

private:
	static constexpr int kPadX = 7;
	static constexpr int kPadY = 6;
	static constexpr int kUnderline = 2;
	bool attention_ = false;
};

class PageTabs : public QWidget {
public:
	explicit PageTabs(QWidget *parent) : QWidget(parent)
	{
		/* transparent in the theme and in the CTD plugin's brand.hpp: the dock shows through */
		setObjectName("ctdBody");
		setSizePolicy(QSizePolicy::Preferred, QSizePolicy::Fixed);
	}

	/* called when the user (or select) changes the page */
	std::function<void(int)> onSelected;

	int add(const QString &text)
	{
		auto *tab = new PageTab(text, this);
		const int index = static_cast<int>(tabs_.size());
		tabs_.push_back(tab);
		QObject::connect(tab, &QAbstractButton::clicked, this, [this, index] { select(index); });
		place(width());
		return index;
	}

	int current() const { return current_; }

	void select(int index)
	{
		if (index < 0 || index >= tabs_.size() || tabs_[index]->isHidden()) {
			return;
		}
		for (int i = 0; i < tabs_.size(); i++) {
			tabs_[i]->setChecked(i == index);
		}
		if (index == current_) {
			return;
		}
		current_ = index;
		if (onSelected) {
			onSelected(index);
		}
	}

	/* A page that isn't there (Show profile on stock OBS). When it was the one in view, the first one is. */
	void setTabVisible(int index, bool visible)
	{
		if (index < 0 || index >= tabs_.size() || tabs_[index]->isHidden() == !visible) {
			return;
		}
		tabs_[index]->setVisible(visible);
		place(width());
		if (!visible && index == current_) {
			for (int i = 0; i < tabs_.size(); i++) {
				if (!tabs_[i]->isHidden()) {
					select(i);
					break;
				}
			}
		}
	}

	void setAttention(int index, bool on)
	{
		if (index >= 0 && index < tabs_.size()) {
			tabs_[index]->setAttention(on);
		}
	}

	QSize sizeHint() const override { return QSize(rowWidth(), rowsHeight(1)); }
	QSize minimumSizeHint() const override
	{
		int widest = 0;
		for (const PageTab *tab : tabs_) {
			if (!tab->isHidden()) {
				widest = qMax(widest, tab->sizeHint().width());
			}
		}
		return QSize(widest, rowsHeight(1));
	}

protected:
	void resizeEvent(QResizeEvent *event) override
	{
		QWidget::resizeEvent(event);
		place(event->size().width());
	}

	void paintEvent(QPaintEvent *) override
	{
		/* a hairline under each row, which the page in view's underline sits on */
		QPainter p(this);
		for (int row = 1; row <= rows_; row++) {
			p.fillRect(QRect(0, rowsHeight(row) - 1, width(), 1), line());
		}
	}

private:
	int tabHeight() const { return tabs_.isEmpty() ? 0 : tabs_.first()->sizeHint().height(); }
	int rowsHeight(int rows) const { return rows * tabHeight() + (rows - 1) * kRowGap; }
	int rowWidth() const
	{
		int width = 0;
		for (const PageTab *tab : tabs_) {
			if (!tab->isHidden()) {
				width += tab->sizeHint().width() + kGap;
			}
		}
		return width > 0 ? width - kGap : 0;
	}

	/* Left to right, on to the next row when the width runs out; the height follows the rows. */
	void place(int width)
	{
		int x = 0, row = 1;
		for (PageTab *tab : tabs_) {
			if (tab->isHidden()) {
				continue;
			}
			const QSize size = tab->sizeHint();
			if (x > 0 && x + size.width() > width) {
				x = 0;
				row++;
			}
			tab->setGeometry(x, rowsHeight(row) - size.height(), size.width(), size.height());
			x += size.width() + kGap;
		}
		rows_ = row;
		const int height = rowsHeight(row);
		if (minimumHeight() != height || maximumHeight() != height) {
			setFixedHeight(height);
		}
		update();
	}

	static constexpr int kGap = 0;
	static constexpr int kRowGap = 2;
	QVector<PageTab *> tabs_;
	int current_ = -1;
	int rows_ = 1;
};

/* The tabs on the brand's own dark background, edge to edge, for a dock that takes its colours from OBS's theme: on
 * a light theme the tabs' light words would not show. In the CTD Relay dock the whole dock is that colour already. */
class PageTabsBand : public QWidget {
public:
	explicit PageTabsBand(QWidget *parent) : QWidget(parent)
	{
		setSizePolicy(QSizePolicy::Preferred, QSizePolicy::Fixed);
		auto *layout = new QHBoxLayout(this);
		layout->setContentsMargins(kPadX, kPadTop, kPadX, 0);
		layout->setSpacing(0);
		tabs_ = new PageTabs(this);
		layout->addWidget(tabs_);
	}

	PageTabs *tabs() const { return tabs_; }

protected:
	void paintEvent(QPaintEvent *) override
	{
		QPainter p(this);
		p.fillRect(rect(), voidColor());
		/* the tabs' hairline, carried on to both edges */
		p.fillRect(QRect(0, height() - 1, width(), 1), line());
	}

private:
	static constexpr int kPadX = 6;
	static constexpr int kPadTop = 2;
	PageTabs *tabs_;
};

} // namespace ctd
