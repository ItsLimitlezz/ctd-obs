/* ctd-chat-emotes-tests: emotes in the docks' chat (src/ui/chat-emotes.cpp), without OBS or a network: the downloads are
 * replaced by a function that writes pictures. */
#include "chat-emotes.hpp"

#include <QApplication>
#include <QClipboard>
#include <QFile>
#include <QScrollBar>
#include <QTemporaryDir>
#include <QThread>

#include <atomic>
#include <chrono>
#include <cstdio>

extern "C" {
#include <obs-module.h>

#include "../../src/http-client.h"
}
#include "ui-workers.hpp"

/* what the plugin gets from OBS and its HTTP client */
extern "C" obs_module_t *obs_current_module(void)
{
	return nullptr;
}
extern "C" char *obs_module_get_config_path(obs_module_t *, const char *)
{
	return nullptr;
}
extern "C" enum http_status http_get_file(const char *, const char *, const char *, char *, int (*)(void *),
					  http_progress_cb, void *)
{
	return HTTP_UNREACHABLE;
}

using namespace ctd::emotes;

static int failures;
#define CHECK(cond)                                                                   \
	do {                                                                          \
		if (!(cond)) {                                                        \
			std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);   \
			failures++;                                                   \
		}                                                                     \
	} while (0)

static std::atomic<int> fetches;

/* https://test/<colour>/<width>x<height>; "missing" can't be had, "junk" isn't a picture */
static bool fakeFetch(const QString &url, const QString &file)
{
	fetches++;
	if (QThread::currentThread() == qApp->thread())
		std::printf("FAIL fetched on the UI thread\n"), failures++;
	const QStringList bits = url.split('/');
	if (bits[3] == "missing")
		return false;
	if (bits[3] == "junk") {
		QFile f(file);
		return f.open(QIODevice::WriteOnly) && f.write("<svg xmlns='http://www.w3.org/2000/svg'/>") > 0;
	}
	const QStringList size = bits[4].split('x');
	QImage image(size[0].toInt(), size[1].toInt(), QImage::Format_ARGB32);
	image.fill(QColor(bits[3]));
	return image.save(file, "PNG");
}

/* until the workers have nothing left */
static void settle()
{
	Store &store = Store::get();
	ctd::workers::Pool &pool = ctd::workers::pool();
	{
		std::unique_lock<std::mutex> lock(pool.mutex);
		CHECK(pool.idle.wait_for(lock, std::chrono::seconds(30), [&] { return pool.running == 0; }));
	}
	store.poll();
}

static int pixels(QWidget &view, const QColor &color)
{
	const QImage shot = view.grab().toImage();
	int n = 0;
	for (int y = 0; y < shot.height(); y++)
		for (int x = 0; x < shot.width(); x++)
			n += shot.pixelColor(x, y).rgb() == color.rgb();
	return n;
}

static void testStore(const QString &folder)
{
	Store &store = Store::get();
	const QString red = "https://test/red/56x56";
	CHECK(store.image(red).isNull()); /* not there yet; the UI doesn't wait */
	CHECK(store.image(red).isNull());
	settle();
	CHECK(fetches == 1); /* asked for twice, loaded once */
	CHECK(store.image(red).size() == QSize(56, 56));

	/* made smaller when it is bigger than it is ever drawn; what isn't an emote's picture isn't one */
	const QString big = "https://test/blue/600x300", huge = "https://test/blue/2000x2000",
		      flat = "https://test/blue/900x10", junk = "https://test/junk", missing = "https://test/missing";
	for (const QString &url : {big, huge, flat, junk, missing})
		store.image(url);
	settle();
	CHECK(store.image(big).size() == QSize(120, 60));
	for (const QString &url : {huge, flat, junk, missing})
		CHECK(store.image(url).isNull());
	/* one that failed isn't asked for again and again */
	const int before = fetches;
	for (int i = 0; i < 50; i++)
		store.image(missing);
	settle();
	CHECK(fetches == before);
	/* and only pictures stay on disk */
	CHECK(QDir(folder).entryList(QDir::Files).size() == 2);
}

static void testPlain()
{
	PlainView view(nullptr);
	view.setReadOnly(true);
	view.setFont(QFont("DejaVu Sans Mono", 9));
	view.setStyleSheet("QPlainTextEdit { background: #000000; color: #ffffff; }");
	view.resize(300, 200);
	view.show();
	QTextCursor cursor(view.document());
	QTextCharFormat white;
	white.setForeground(Qt::white);
	cursor.insertText("hi ", white);
	view.insertEmote(cursor, "https://test/lime/56x56", "Lime", white);
	cursor.insertText(" and ", white);
	view.insertEmote(cursor, "https://test/missing/2", "Gone", white);
	cursor.insertText("!", white);
	cursor.insertBlock();
	cursor.insertText("second", white);
	QApplication::processEvents();
	CHECK(pixels(view, QColor("lime")) == 0); /* its name, for now */
	const int before = view.blockCount();
	settle();
	view.redrawEmotes();
	QApplication::processEvents();
	const int green = pixels(view, QColor("lime"));
	CHECK(green >= 18 * 18 && green <= 20 * 20);
	CHECK(view.blockCount() == before);
	/* copied text says what was written */
	view.selectAll();
	view.copy();
	CHECK(QApplication::clipboard()->text() == "hi Lime and Gone!\nsecond");
	view.close();
}

static void testHtml()
{
	/* a picture that would be there if the view read files */
	QTemporaryDir dir;
	QImage local(20, 20, QImage::Format_ARGB32);
	local.fill(QColor("magenta"));
	const QString path = dir.filePath("local.png");
	local.save(path);

	HtmlView view(nullptr);
	view.setStyleSheet("QTextBrowser { background: #000000; color: #ffffff; }");
	view.resize(300, 200);
	view.show();
	const QString url = "https://test/cyan/56x56";
	CHECK(view.html(url, "Cy<an>") == "Cy&lt;an&gt;");
	settle();
	const auto page = [&] {
		view.forget();
		return "<div>a " + view.html(url, "Cy<an>") + " b <img src='" + path + "'><img src='file://" + path +
		       "'><img src='" + url + "'><img src='emote:9999'></div>";
	};
	for (int i = 0; i < 3; i++) { /* as the dock does on every message */
		view.setHtml(page());
		QApplication::processEvents();
		const int cyan = pixels(view, QColor("cyan"));
		CHECK(cyan >= 18 * 18 && cyan <= 20 * 20); /* one emote, not two */
		CHECK(pixels(view, QColor("magenta")) == 0);
	}
	view.selectAll();
	view.copy();
	CHECK(QApplication::clipboard()->text().startsWith("a Cy<an> b "));
	view.close();
}

static void testMany()
{
	/* more emotes than are kept in memory: old ones go, and come back from disk */
	Store &store = Store::get();
	const auto url = [](int i) {
		return QString("https://test/#%1/8x8").arg(i, 6, 16, QChar('0'));
	};
	for (int i = 0; i < 1100; i++)
		store.image(url(i));
	settle();
	const int before = fetches;
	CHECK(store.image(url(0)).isNull());
	CHECK(!store.image(url(1099)).isNull());
	settle();
	CHECK(!store.image(url(0)).isNull());
	CHECK(fetches == before);
}

static void testDisk(const QString &folder)
{
	/* the folder stays within its limit while OBS runs, and a download under way is left alone */
	Store &store = Store::get();
	store.setFetch(fakeFetch, folder, 100);
	const auto url = [](int i) {
		return QString("https://test/#%1/9x9").arg(i, 6, 16, QChar('0'));
	};
	store.image(url(0));
	settle();
	QFile part(folder + "/other.part");
	CHECK(part.open(QIODevice::WriteOnly));
	part.close();
	for (int i = 1; i < 350; i++)
		store.image(url(i));
	settle();
	const qsizetype kept = QDir(folder).entryList(QDir::Files).size() - 1;
	CHECK(kept >= 100 && kept <= 110);
	CHECK(part.exists());
	/* what a crash left goes at the next start */
	store.setFetch(fakeFetch, folder, 50);
	store.image(url(350));
	settle();
	CHECK(!part.exists());
	CHECK(QDir(folder).entryList(QDir::Files).size() == 51);
}

static void testQuit()
{
	/* the module unloads: nothing new starts, and what runs ends */
	ctd::workers::Pool &pool = ctd::workers::pool();
	pool.stopping = true;
	const int before = fetches;
	CHECK(Store::get().image("https://test/red/9x9").isNull());
	std::unique_lock<std::mutex> lock(pool.mutex);
	CHECK(pool.idle.wait_for(lock, std::chrono::seconds(5), [&] { return pool.running == 0; }));
	CHECK(fetches == before);
}

int main(int argc, char **argv)
{
	QApplication app(argc, argv);
	QTemporaryDir folder;
	Store::get().setFetch(fakeFetch, folder.filePath("emotes"));
	testStore(folder.filePath("emotes"));
	testPlain();
	testHtml();
	testMany();
	testDisk(folder.filePath("small"));
	testQuit();
	if (failures) {
		std::printf("%d check(s) failed\n", failures);
		return 1;
	}
	std::printf("ctd-chat-emotes-tests: all checks passed\n");
	return 0;
}
