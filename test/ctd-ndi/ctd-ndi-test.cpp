/* CTD OBS: unit tests for the NDI send module's logic (plugins/ctd-ndi/src/ndi-logic.cpp, ndi-allowlist.cpp) and the
 * memory watchdog (frontend/ctd/ctd-memory-watchdog-logic.cpp). docs/ctd/ndi.md */

#include "ndi-logic.hpp"
#include "ctd-memory-watchdog-logic.hpp"

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <memory>
#include <string>
#include <thread>
#include <vector>

using namespace ctd_ndi;

static int failures = 0;
static int checks = 0;

#define CHECK(cond)                                                                \
	do {                                                                       \
		checks++;                                                          \
		if (!(cond)) {                                                     \
			failures++;                                                \
			std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
		}                                                                  \
	} while (0)

/* ------------------------------------------------------------------ mode */

static void TestMode()
{
	CHECK(ParseMode(nullptr) == Mode::Off);
	CHECK(ParseMode("") == Mode::Off);
	CHECK(ParseMode("off") == Mode::Off);
	CHECK(ParseMode("send") == Mode::Send);
	CHECK(ParseMode("Send") == Mode::Off); /* exact only: anything unknown is Off */
	CHECK(ParseMode("send ") == Mode::Off);
	CHECK(ParseMode("receive") == Mode::Off);      /* receive is gone */
	CHECK(ParseMode("receive_send") == Mode::Off); /* an old #52 test build's value: Off, not Send */
	CHECK(std::strcmp(ModeName(Mode::Send), "send") == 0);
	CHECK(ParseMode(ModeName(Mode::Send)) == Mode::Send);
	CHECK(ParseMode(ModeName(Mode::Off)) == Mode::Off);

	CHECK(EffectiveMode(Mode::Send, false, false) == Mode::Send);
	CHECK(EffectiveMode(Mode::Send, true, false) == Mode::Off); /* --ctd-no-ndi */
	CHECK(EffectiveMode(Mode::Send, false, true) == Mode::Off); /* --safe-mode */
	CHECK(EffectiveMode(Mode::Off, false, false) == Mode::Off);

	CHECK(!ModeSends(Mode::Off) && ModeSends(Mode::Send));
}

/* ------------------------------------------------------------- allow-list */

static void TestAllowList()
{
	const auto &list = AllowList();
	CHECK(!list.empty());
	for (const AllowEntry &entry : list) {
		CHECK(entry.platform != Platform::Other);
		CHECK(entry.sha256 && std::strlen(entry.sha256) == 64);
		for (const char *c = entry.sha256; *c; c++) {
			CHECK((*c >= '0' && *c <= '9') || (*c >= 'a' && *c <= 'f')); /* lowercase hex */
		}
		CHECK(entry.version && CompareVersions(entry.version, "6.0") >= 0);
	}

	const std::string mac = "b10315f9435c59a5db76dd44d27ea809432468151aea458359129f279ca6f09c";
	const std::string win = "adca7e9c98ddddb01a1b684f90c97d0bd764990ee2839524fde51ab37f21028a";

	const AllowEntry *e = FindAllowed(list, Platform::MacOS, mac);
	CHECK(e && std::strcmp(e->version, "6.4.0.2") == 0);
	e = FindAllowed(list, Platform::Windows, win);
	CHECK(e && std::strcmp(e->version, "6.4.0.2") == 0);

	std::string upper = mac;
	for (char &c : upper) {
		c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
	}
	CHECK(FindAllowed(list, Platform::MacOS, upper) != nullptr); /* case-insensitive */
	CHECK(FindAllowed(list, Platform::Windows, mac) == nullptr); /* other platform's hash */
	CHECK(FindAllowed(list, Platform::MacOS, win) == nullptr);
	CHECK(FindAllowed(list, Platform::Other, mac) == nullptr);
	CHECK(FindAllowed(list, Platform::MacOS, "") == nullptr); /* unreadable file */
	CHECK(FindAllowed(list, Platform::MacOS, mac.substr(0, 63)) == nullptr);
	CHECK(FindAllowed(list, Platform::MacOS, mac + "0") == nullptr);
	std::string flipped = mac;
	flipped[10] = flipped[10] == '0' ? '1' : '0';
	CHECK(FindAllowed(list, Platform::MacOS, flipped) == nullptr); /* one digit off: unknown */
	CHECK(FindAllowed(list, Platform::MacOS, std::string(64, 'g')) == nullptr);

	/* NDIlib_version() texts */
	CHECK(VersionStringMatches("NDI SDK APPLE 16:21:34 Nov 17 2026 6.4.0.2", "6.4.0.2"));
	CHECK(VersionStringMatches("NDI SDK WIN64 16:09:44 Nov 17 2026 6.4.0.2", "6.4.0.2"));
	CHECK(VersionStringMatches("6.4.0.2", "6.4.0.2"));
	CHECK(!VersionStringMatches("NDI SDK APPLE 6.4.0.20", "6.4.0.2"));
	CHECK(!VersionStringMatches("NDI SDK APPLE 16.4.0.2", "6.4.0.2"));
	CHECK(!VersionStringMatches("NDI SDK APPLE 6.4.0.2.1", "6.4.0.2"));
	CHECK(!VersionStringMatches("NDI SDK APPLE 6.4.1.0", "6.4.0.2"));
	CHECK(!VersionStringMatches(nullptr, "6.4.0.2"));
	CHECK(!VersionStringMatches("6.4.0.2", ""));

	CHECK(CompareVersions("6.4.0.2", "6.4.0.2") == 0);
	CHECK(CompareVersions("6.10", "6.9") > 0);
	CHECK(CompareVersions("6.4", "6.4.0.1") < 0);
	CHECK(CompareVersions("6.4.0.2", "6.3.0.3") > 0);
}

/* ----------------------------------------------------------- path policy */

static const std::vector<std::string> kMacSystem = {
	"/usr/local/lib/libndi.dylib",
	"/usr/lib/libndi.dylib",
	"/usr/local/Cellar/libndi/6.4/lib/libndi.dylib",
	"/opt/homebrew/lib/libndi.dylib",
	"/opt/homebrew/Cellar/libndi/6.4.0/lib/libndi.dylib",
	"/Library/NDI SDK for Apple/lib/macOS/libndi.dylib",
	"/Library/NDI/libndi.dylib",
	"/Library/CoreMediaIO/Plug-Ins/DAL/NDIVideoOut.plugin/Contents/Frameworks/libndi.dylib",
	"/Library/Audio/Plug-Ins/HAL/NDIAudio.driver/Contents/MacOS/libndi.dylib",
	"/Library/Frameworks/libndi.dylib",
	"/System/Library/Frameworks/libndi.dylib",
};

static const std::vector<std::string> kWinSystem = {
	"C:\\Program Files\\NDI\\NDI 6 Runtime\\v6\\Processing.NDI.Lib.x64.dll",
	"C:\\Program Files\\NDI\\NDI 6 Tools\\Runtime\\Processing.NDI.Lib.x64.dll",
	"c:/program files/ndi/ndi 6 runtime/v6/processing.ndi.lib.x64.dll",
	"C:\\PROGRAM FILES\\NDI\\Processing.NDI.Lib.x64.dll",
	"C:\\Program Files (x86)\\NDI\\Processing.NDI.Lib.x64.dll",
	"C:\\Windows\\System32\\Processing.NDI.Lib.x64.dll",
	"D:\\Apps\\NDI\\NDI 6 Runtime\\v6\\Processing.NDI.Lib.x64.dll", /* given as the real Program Files */
	"E:\\custom\\ndi\\Processing.NDI.Lib.x64.dll",                  /* NDI_RUNTIME_DIR_V6 */
};
static const std::vector<std::string> kWinExtraForbidden = {"D:\\Apps\\NDI", "E:\\custom\\ndi"};

static void TestPathPolicy()
{
	const std::string macRoot = "/Users/juan/Library/Application Support/ctd-obs/plugin_config/ctd-ndi/runtime";
	const std::string winRoot = "C:\\Users\\Juan\\AppData\\Roaming\\ctd-obs\\plugin_config\\ctd-ndi\\runtime";

	/* every system location is forbidden, also through tricks */
	for (const std::string &path : kMacSystem) {
		CHECK(PathIsForbidden(path, Platform::MacOS, {}));
		CHECK(!LoadPathAllowed(path, {macRoot}, Platform::MacOS, {}));
	}
	for (const std::string &path : kWinSystem) {
		CHECK(PathIsForbidden(path, Platform::Windows, kWinExtraForbidden));
		CHECK(!LoadPathAllowed(path, {winRoot}, Platform::Windows, kWinExtraForbidden));
	}
	CHECK(PathIsForbidden(macRoot + "/../../../../../../../../usr/local/lib/libndi.dylib", Platform::MacOS, {}));
	CHECK(!LoadPathAllowed(macRoot + "/6.4.0.2/../../../../../../../../../usr/local/lib/libndi.dylib", {macRoot},
			       Platform::MacOS, {}));
	CHECK(PathIsForbidden("//usr/local/lib/libndi.dylib", Platform::MacOS, {}));
	CHECK(PathIsForbidden("/usr/./local/lib/libndi.dylib", Platform::MacOS, {}));
	CHECK(PathIsForbidden("libndi.dylib", Platform::MacOS, {})); /* relative: a search */
	CHECK(PathIsForbidden("Processing.NDI.Lib.x64.dll", Platform::Windows, {}));
	CHECK(PathIsForbidden("/../usr/lib/libndi.dylib", Platform::MacOS, {})); /* climbs above the root */

	/* CTD OBS's own folders aren't */
	CHECK(!PathIsForbidden(macRoot + "/6.4.0.2/libndi.dylib", Platform::MacOS, {}));
	CHECK(!PathIsForbidden("/Applications/CTD OBS.app/Contents/Frameworks/libndi.dylib", Platform::MacOS, {}));
	CHECK(!PathIsForbidden(winRoot + "\\6.4.0.2\\Processing.NDI.Lib.x64.dll", Platform::Windows,
			       kWinExtraForbidden));
	CHECK(!PathIsForbidden("C:\\Program Files\\CTD OBS\\obs-plugins\\64bit\\Processing.NDI.Lib.x64.dll",
			       Platform::Windows, kWinExtraForbidden));
	/* a user's ~/Library is not /Library */
	CHECK(!PathIsForbidden("/Users/juan/Library/x/libndi.dylib", Platform::MacOS, {}));

	CHECK(PathIsInside("/a/b/c", "/a/b", Platform::MacOS));
	CHECK(!PathIsInside("/a/bc", "/a/b", Platform::MacOS));
	CHECK(!PathIsInside("/a/b", "/a/b", Platform::MacOS));
	CHECK(PathIsInside("C:\\A\\B\\c.dll", "c:/a/b", Platform::Windows));
	CHECK(!PathIsInside("/A/B/c", "/a/b", Platform::MacOS)); /* case-sensitive compare on macOS paths */
}

static void TestLoaderPaths()
{
	const auto &list = AllowList();
	const std::string macRoot = "/Users/juan/Library/Application Support/ctd-obs/plugin_config/ctd-ndi/runtime";
	const std::string winRoot = "C:\\Users\\Juan\\AppData\\Roaming\\ctd-obs\\plugin_config\\ctd-ndi\\runtime";

	/* not bundled: only CTD OBS's own copies of allow-listed versions */
	LoaderInputs mac;
	mac.platform = Platform::MacOS;
	mac.runtimeRoot = macRoot;
	mac.presentVersions = {"6.4.0.2", "..", "9.9.9.9", "6.4.0.2", "tmp", ""};
	auto paths = LoadCandidates(mac, list);
	CHECK(paths.size() == 1);
	CHECK(!paths.empty() && paths[0] == macRoot + "/6.4.0.2/libndi.dylib");
	for (const std::string &path : paths) {
		CHECK(LoadPathAllowed(path, AllowedLoadRoots(mac), Platform::MacOS, {}));
		for (const std::string &system : kMacSystem) {
			CHECK(path != system);
		}
	}
	mac.presentVersions = {};
	CHECK(LoadCandidates(mac, list).empty()); /* not set up: nothing to load, never a fallback */
	mac.runtimeRoot = "";
	mac.presentVersions = {"6.4.0.2"};
	CHECK(LoadCandidates(mac, list).empty());
	CHECK(AllowedLoadRoots(mac).empty());

	LoaderInputs win;
	win.platform = Platform::Windows;
	win.runtimeRoot = winRoot;
	win.presentVersions = {"6.4.0.2"};
	paths = LoadCandidates(win, list);
	CHECK(paths.size() == 1);
	CHECK(!paths.empty() && paths[0] == winRoot + "\\6.4.0.2\\Processing.NDI.Lib.x64.dll");
	for (const std::string &path : paths) {
		CHECK(LoadPathAllowed(path, AllowedLoadRoots(win), Platform::Windows, kWinExtraForbidden));
	}

	/* newest first when several approved versions are present */
	std::vector<AllowEntry> two = {{Platform::MacOS, "6.4.0.2", list[0].sha256},
				       {Platform::MacOS, "6.10.0.1", list[0].sha256}};
	mac.runtimeRoot = macRoot;
	mac.presentVersions = {"6.4.0.2", "6.10.0.1"};
	paths = LoadCandidates(mac, two);
	CHECK(paths.size() == 2 && paths[0] == macRoot + "/6.10.0.1/libndi.dylib");

	/* bundled build: only the bundle */
	LoaderInputs bundled;
	bundled.platform = Platform::MacOS;
	bundled.bundled = true;
	bundled.bundleOrModuleDir = "/Applications/CTD OBS.app";
	bundled.runtimeRoot = macRoot;
	bundled.presentVersions = {"6.4.0.2"};
	paths = LoadCandidates(bundled, list);
	CHECK(paths.size() == 1 && paths[0] == "/Applications/CTD OBS.app/Contents/Frameworks/libndi.dylib");
	CHECK(LoadPathAllowed(paths[0], AllowedLoadRoots(bundled), Platform::MacOS, {}));
	CHECK(!LoadPathAllowed(macRoot + "/6.4.0.2/libndi.dylib", AllowedLoadRoots(bundled), Platform::MacOS, {}));

	/* the Runtime's own files are where Set up reads from, and never a load path */
	for (const std::string &path : RuntimeLibraryCandidates(Platform::MacOS, "", "")) {
		CHECK(!LoadPathAllowed(path, {macRoot}, Platform::MacOS, {}));
		CHECK(PathIsForbidden(path, Platform::MacOS, {}));
	}
	CHECK(RuntimeLibraryCandidates(Platform::MacOS, "", "").at(0) == "/usr/local/lib/libndi.dylib");
	const auto winRuntime = RuntimeLibraryCandidates(Platform::Windows, "C:\\Program Files",
							 "C:\\Program Files\\NDI\\NDI 6 Runtime\\v6\\");
	CHECK(winRuntime.size() == 3);
	CHECK(winRuntime.at(1) == "C:\\Program Files\\NDI\\NDI 6 Runtime\\v6\\Processing.NDI.Lib.x64.dll");
	for (const std::string &path : winRuntime) {
		CHECK(PathIsForbidden(path, Platform::Windows, {}));
		CHECK(!LoadPathAllowed(path, {winRoot}, Platform::Windows, {}));
	}
	CHECK(LicensePathBeside("/usr/local/lib/libndi.dylib", Platform::MacOS) ==
	      "/usr/local/lib/libndi_licenses.txt");

	/* the gate also checks the file name */
	CHECK(!LoadPathAllowed(macRoot + "/6.4.0.2/evil.dylib", {macRoot}, Platform::MacOS, {}));
	CHECK(LoadPathAllowed(winRoot + "\\6.4.0.2\\processing.ndi.lib.x64.dll", {winRoot}, Platform::Windows, {}));
	CHECK(!LoadPathAllowed(macRoot + "/6.4.0.2/libndi.dylib", {}, Platform::MacOS, {}));
	CHECK(!LoadPathAllowed(macRoot + "/6.4.0.2/libndi.dylib", {macRoot}, Platform::Other, {}));

	CHECK(SystemNdiPiecePaths(Platform::MacOS, "").size() >= 3);
}

/* ---------------------------------------------------------------- SHA-256 */

static void TestSha256()
{
	CHECK(Sha256Hex("", 0) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
	CHECK(Sha256Hex("abc", 3) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	const char *two = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
	CHECK(Sha256Hex(two, std::strlen(two)) == "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");

	/* a million 'a', fed in odd chunks */
	Sha256 sha;
	std::string chunk(997, 'a');
	size_t left = 1000000;
	while (left) {
		const size_t take = std::min(left, chunk.size());
		sha.Update(chunk.data(), take);
		left -= take;
	}
	CHECK(sha.FinalHex() == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");

	/* exactly 55, 56 and 64 bytes: the padding edges */
	CHECK(Sha256Hex(std::string(55, 'a').data(), 55) ==
	      "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318");
	CHECK(Sha256Hex(std::string(56, 'a').data(), 56) ==
	      "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a");
	CHECK(Sha256Hex(std::string(64, 'a').data(), 64) ==
	      "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb");

	/* a file, and a missing one */
	const auto file = std::filesystem::temp_directory_path() / "ctd-ndi-test-sha.bin";
	{
		std::ofstream out(file, std::ios::binary);
		out << "abc";
	}
	CHECK(Sha256File(file.string()) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	std::filesystem::remove(file);
	CHECK(Sha256File(file.string()).empty());
}

/* ---------------------------------------------------------- bounded queue */

static void TestBoundedQueue()
{
	BoundedQueue<int> q(2);
	CHECK(q.Capacity() == 2);
	CHECK(!q.Push(1).has_value());
	CHECK(!q.Push(2).has_value());
	auto evicted = q.Push(3); /* full: drops the oldest */
	CHECK(evicted.has_value() && *evicted == 1);
	CHECK(q.Size() == 2);
	CHECK(q.Dropped() == 1);
	for (int i = 4; i < 1000; i++) {
		q.Push(i);
		CHECK(q.Size() <= 2); /* never accumulates */
	}
	CHECK(q.Dropped() == 997);
	auto a = q.TryPop();
	auto b = q.TryPop();
	CHECK(a && *a == 998 && b && *b == 999); /* the newest survive, in order */
	CHECK(!q.TryPop().has_value());

	BoundedQueue<int> zero(0); /* capacity 0 means 1 */
	CHECK(zero.Capacity() == 1);

	/* buffers come back: a pool of 3 owned buffers, pushed far faster than popped */
	struct Buf {
		std::vector<uint8_t> data;
	};
	BoundedQueue<std::unique_ptr<Buf>> frames(2);
	std::vector<std::unique_ptr<Buf>> pool;
	for (int i = 0; i < 3; i++) {
		pool.push_back(std::make_unique<Buf>());
	}
	for (int i = 0; i < 500; i++) {
		CHECK(!pool.empty());
		auto buf = std::move(pool.back());
		pool.pop_back();
		if (auto old = frames.Push(std::move(buf))) {
			pool.push_back(std::move(*old));
		}
		if (i % 7 == 0) {
			if (auto got = frames.TryPop()) {
				pool.push_back(std::move(*got));
			}
		}
		CHECK(pool.size() + frames.Size() == 3); /* no buffer lost, none made */
	}

	/* threads: a producer much faster than the consumer */
	BoundedQueue<int> mt(4);
	std::atomic<bool> done{false};
	size_t maxSeen = 0;
	std::thread consumer([&]() {
		while (!done.load() || mt.Size() > 0) {
			if (mt.PopWait(std::chrono::milliseconds(5))) {
				std::this_thread::sleep_for(std::chrono::microseconds(200));
			}
		}
	});
	for (int i = 0; i < 20000; i++) {
		mt.Push(i);
		maxSeen = std::max(maxSeen, mt.Size());
	}
	done = true;
	mt.Close();
	consumer.join();
	CHECK(maxSeen <= 4);
	CHECK(mt.Dropped() > 0);

	/* Close wakes a waiting consumer */
	BoundedQueue<int> closing(1);
	std::thread waiter([&]() { CHECK(!closing.PopWait(std::chrono::seconds(10)).has_value()); });
	std::this_thread::sleep_for(std::chrono::milliseconds(20));
	const auto start = std::chrono::steady_clock::now();
	closing.Close();
	waiter.join();
	CHECK(std::chrono::steady_clock::now() - start < std::chrono::seconds(5));
}

/* ----------------------------------------------------------- sender slots */

static void TestSenderSlots()
{
	SenderSlots slots(kMaxSenders);
	CHECK(slots.Max() == 8);
	std::vector<SlotGuard> held;
	for (int i = 0; i < 8; i++) {
		held.emplace_back(&slots);
		CHECK(held.back().Held());
	}
	SlotGuard ninth(&slots);
	CHECK(!ninth.Held()); /* the cap */
	CHECK(slots.InUse() == 8);
	held.pop_back(); /* a sender stopped */
	CHECK(slots.InUse() == 7);
	SlotGuard again(&slots);
	CHECK(again.Held());
	SlotGuard moved(std::move(again));
	CHECK(moved.Held() && !again.Held() && slots.InUse() == 8);
	moved.Reset();
	moved.Reset(); /* twice is harmless */
	CHECK(slots.InUse() == 7);
	held.clear();
	CHECK(slots.InUse() == 0);
	slots.Release(); /* never below zero */
	CHECK(slots.InUse() == 0);

	/* many threads competing: never above the cap */
	SenderSlots shared(8);
	std::atomic<int> peak{0};
	std::vector<std::thread> threads;
	for (int t = 0; t < 16; t++) {
		threads.emplace_back([&]() {
			for (int i = 0; i < 2000; i++) {
				SlotGuard guard(&shared);
				if (guard.Held()) {
					int now = shared.InUse();
					int prev = peak.load();
					while (now > prev && !peak.compare_exchange_weak(prev, now)) {
					}
				}
			}
		});
	}
	for (auto &thread : threads) {
		thread.join();
	}
	CHECK(peak.load() <= 8);
	CHECK(shared.InUse() == 0);
}

/* ----------------------------------------------------------- sender rules */

static void TestSenderRules()
{
	CHECK(CleanSenderName("CTD OBS Program") == "CTD OBS Program");
	CHECK(CleanSenderName("  Camera 1  ") == "Camera 1");
	CHECK(CleanSenderName("Cam\n1\t") == "Cam1");
	CHECK(CleanSenderName("   ").empty());
	CHECK(CleanSenderName("").empty());
	CHECK(CleanSenderName(std::string(100, 'a')).size() == kMaxSenderNameBytes);
	/* never cuts a UTF-8 character in half: 62 ASCII + "é" (2 bytes) is 64 bytes -> the é goes */
	const std::string accent = std::string(62, 'a') + "\xc3\xa9";
	CHECK(CleanSenderName(accent) == std::string(62, 'a'));
	CHECK(CleanSenderName("Sc\xc3\xa8ne") == "Sc\xc3\xa8ne");

	SenderInputs in;
	in.ndiOn = true;
	in.filterEnabled = true;
	in.sourceActive = true;
	in.width = 1920;
	in.height = 1080;
	in.nameUsable = true;
	in.slotFree = true;
	CHECK(DecideSender(in) == SenderState::Run);

	/* each condition alone stops it, and the first reason wins */
	SenderInputs t = in;
	t.ndiOn = false;
	CHECK(DecideSender(t) == SenderState::Off);
	t = in;
	t.paused = true;
	CHECK(DecideSender(t) == SenderState::Paused);
	t = in;
	t.filterEnabled = false;
	CHECK(DecideSender(t) == SenderState::Disabled);
	t = in;
	t.sourceActive = false; /* not on air: nothing is rendered or sent */
	CHECK(DecideSender(t) == SenderState::Inactive);
	t = in;
	t.width = 0;
	CHECK(DecideSender(t) == SenderState::NoSize);
	t.audioOnly = true; /* a microphone: no picture needed */
	CHECK(DecideSender(t) == SenderState::Run);
	t = in;
	t.nameUsable = false;
	CHECK(DecideSender(t) == SenderState::BadName);
	t = in;
	t.nameTaken = true;
	CHECK(DecideSender(t) == SenderState::NameTaken);
	t = in;
	t.slotFree = false;
	CHECK(DecideSender(t) == SenderState::Limit);
	t = in;
	t.ndiOn = false;
	t.slotFree = false;
	t.sourceActive = false;
	CHECK(DecideSender(t) == SenderState::Off);
	CHECK(std::strcmp(SenderStateText(SenderState::Run), "Sending") == 0);
	CHECK(std::strlen(SenderStateText(SenderState::Limit)) > 0);

	uint32_t w = 1, h = 1;
	SenderCanvasSize(1920, 1080, w, h);
	CHECK(w == 1920 && h == 1080);
	SenderCanvasSize(1281, 721, w, h);
	CHECK(w == 1280 && h == 720); /* even */
	SenderCanvasSize(1, 1, w, h);
	CHECK(w == 2 && h == 2);
	SenderCanvasSize(0, 1080, w, h);
	CHECK(w == 0 && h == 0);
	SenderCanvasSize(8192, 4096, w, h);
	CHECK(w == 4096 && h == 2048); /* shrunk, aspect kept */
	SenderCanvasSize(1000, 20000, w, h);
	CHECK(h == 4096 && w == 204);
	for (uint32_t a = 1; a < 9000; a += 397) {
		for (uint32_t b = 1; b < 9000; b += 613) {
			SenderCanvasSize(a, b, w, h);
			CHECK(w >= 2 && h >= 2 && w <= 4096 && h <= 4096 && w % 2 == 0 && h % 2 == 0);
		}
	}
}

/* ------------------------------------------------- a renamed source's sender */

static void TestSenderFollowsRename()
{
	/* the sender's own name wins; a blank one (or one that cleans to nothing) means the source's name */
	CHECK(SenderNameFor("Stage left", "Camera 1") == "Stage left");
	CHECK(SenderNameFor("", "Camera 1") == "Camera 1");
	CHECK(SenderNameFor("   ", "  Camera 1 ") == "Camera 1");
	CHECK(SenderNameFor("\x01\x02", "Camera 1") == "Camera 1");
	CHECK(SenderNameFor("", "").empty());
	CHECK(SenderNameFor("", "\t").empty());

	SenderSignatureInputs in;
	in.ndiOn = true;
	in.filterEnabled = true;
	in.sourceId = 0x1000;
	in.sourceActive = true;
	in.width = 1920;
	in.height = 1080;
	in.hasVideo = true;
	const uint64_t before = SenderSignature(in);
	CHECK(before != 0);
	CHECK(SenderSignature(in) == before); /* nothing changed: video_tick queues nothing */

	/* the bug: a rename changed nothing video_tick looked at, so a blank-named sender kept the old name. Each
	 * rename of the source (its "rename" signal) now counts, and the count is part of the signature. */
	SenderSignatureInputs renamed = in;
	renamed.sourceNameGeneration++;
	CHECK(SenderSignature(renamed) != before);
	SenderSignatureInputs renamedAgain = renamed;
	renamedAgain.sourceNameGeneration++;
	CHECK(SenderSignature(renamedAgain) != SenderSignature(renamed));

	/* what it already followed still counts, each alone */
	auto differs = [&](void (*change)(SenderSignatureInputs &)) {
		SenderSignatureInputs other = in;
		change(other);
		return SenderSignature(other) != before;
	};
	CHECK(differs([](SenderSignatureInputs &o) { o.ndiOn = false; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.paused = true; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.runGeneration++; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.settingsGeneration++; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.filterEnabled = false; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.sourceId = 0x2000; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.sourceActive = false; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.width = 1280; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.height = 720; }));
	CHECK(differs([](SenderSignatureInputs &o) { o.hasVideo = false; }));

	/* never 0, the "nothing decided yet" value */
	CHECK(SenderSignature(SenderSignatureInputs()) != 0);
}

/* ------------------------------------------- profile / collection switches */

static void TestSwitchGate()
{
	using E = SwitchGate::Event;

	/* launch: nothing starts until OBS has finished loading */
	{
		SwitchGate g;
		CHECK(g.Switching() && !g.Loaded());
		CHECK(!g.On(E::SwitchOver)); /* the first collection's own switch code returning opens nothing */
		CHECK(g.Switching() && !g.Loaded());
		CHECK(g.On(E::FinishedLoading));
		CHECK(!g.Switching() && g.Loaded());
	}

	/* a switch that works */
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		CHECK(!g.On(E::Changing));
		CHECK(g.Switching());
		CHECK(g.On(E::Changed));
		CHECK(!g.Switching());
		CHECK(!g.On(E::SwitchOver)); /* the switch code returning after it worked: nothing more to do */
		CHECK(!g.Switching());
	}

	/* the bug: a switch that fails partway gets no CHANGED. The senders stayed off until the next switch that
	 * worked. Now the app says when its switch code has returned, and that opens the gate. */
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		g.On(E::Changing);
		CHECK(g.Switching());
		CHECK(g.On(E::SwitchOver)); /* check the senders now */
		CHECK(!g.Switching() && g.Loaded());
		CHECK(!g.On(E::SwitchOver)); /* only once */
	}

	/* a show profile: the profile is applied, then the collection fails to load */
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		g.On(E::Changing);
		CHECK(g.On(E::Changed)); /* the profile */
		g.On(E::Changing);       /* the collection */
		CHECK(g.Switching());
		CHECK(g.On(E::SwitchOver));
		CHECK(!g.Switching());
	}

	/* while a switch is still running nothing opens the gate but its own end */
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		g.On(E::Changing);
		g.On(E::Changing); /* a second CHANGING inside it (profile, then collection, without a CHANGED between) */
		CHECK(g.Switching());
		CHECK(g.On(E::Changed));
		CHECK(!g.Switching());
	}

	/* from exit on nothing starts, whatever comes after */
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		g.On(E::Changing);
		CHECK(!g.On(E::Exit));
		CHECK(g.Exited() && g.Switching() && !g.Loaded());
		CHECK(!g.On(E::SwitchOver));
		CHECK(!g.On(E::Changed));
		CHECK(!g.On(E::FinishedLoading));
		CHECK(!g.On(E::Exit));
		CHECK(g.Exited() && g.Switching() && !g.Loaded());
	}
	{
		SwitchGate g;
		g.On(E::FinishedLoading);
		g.On(E::Exit); /* no switch under way */
		CHECK(!g.On(E::SwitchOver));
		CHECK(g.Switching() && !g.Loaded());
	}
}

/* ----------------------------------------------- program / vertical sender */

static void TestCanvasSend()
{
	using A = CanvasSendAction;
	/* DecideCanvasSend(wanted, active, sameVideo, videoExists) */

	/* not wanted (NDI off, paused, unticked, a switch under way) */
	CHECK(DecideCanvasSend(false, true, true, true) == A::Stop);
	CHECK(DecideCanvasSend(false, true, false, true) == A::Stop);
	CHECK(DecideCanvasSend(false, true, false, false) == A::Stop);
	CHECK(DecideCanvasSend(false, false, false, true) == A::None);
	CHECK(DecideCanvasSend(false, false, false, false) == A::None);

	/* wanted and not running: start (also after the vertical canvas's size was changed, which stopped it) */
	CHECK(DecideCanvasSend(true, false, false, true) == A::Start);
	CHECK(DecideCanvasSend(true, false, false, false) == A::Start); /* the start says "nothing to send yet" */

	/* wanted and running on its canvas's video: left alone */
	CHECK(DecideCanvasSend(true, true, true, true) == A::None);

	/* the bug's crash risk: running, but its canvas has another video now (remade at a new size) or none. An
	 * output on the old one is never left running. */
	CHECK(DecideCanvasSend(true, true, false, true) == A::Restart);
	CHECK(DecideCanvasSend(true, true, false, false) == A::Stop);
}

/* -------------------------------------------------------------- watchdog */

static void TestWatchdog()
{
	const uint64_t MB = kCtdMiB;

	/* flat: no warning, ever */
	{
		CtdWatchdogLogic w;
		for (int t = 0; t <= 1800; t += 10) {
			w.AddSample(t, 1500 * MB);
			CHECK(w.Evaluate() == CtdWatchdogWarning::None);
		}
		CHECK(w.GrowthMbPerMin(180) == 0.0);
	}

	/* the incident: ~1 GB/min. Warns once 3 full minutes are there, not before */
	{
		CtdWatchdogLogic w;
		bool warned = false;
		double warnedAt = -1;
		for (int t = 0; t <= 600; t += 10) {
			w.AddSample(t, (1500 + static_cast<uint64_t>(t) * 1000 / 60) * MB);
			if (w.Evaluate() == CtdWatchdogWarning::Growth && !warned) {
				warned = true;
				warnedAt = t;
			}
		}
		CHECK(warned);
		CHECK(warnedAt == 180.0);
		CHECK(w.GrowthMbPerMin(180) > 990 && w.GrowthMbPerMin(180) < 1010);
	}

	/* 250 MB/min steady: warns after 3 min; then not again for 10 min */
	{
		CtdWatchdogLogic w;
		int warnings = 0;
		for (int t = 0; t <= 1200; t += 10) {
			w.AddSample(t, (1000 + static_cast<uint64_t>(t) * 250 / 60) * MB);
			if (w.Evaluate() != CtdWatchdogWarning::None) {
				warnings++;
			}
		}
		/* t=180 and t=780 (600 s later); not at every sample. Footprint passes 6144 MB at ~1235 s, later */
		CHECK(warnings == 2);
	}

	/* 150 MB/min: under the rate, no warning (until the limit) */
	{
		CtdWatchdogLogic w;
		for (int t = 0; t <= 900; t += 10) {
			w.AddSample(t, (1000 + static_cast<uint64_t>(t) * 150 / 60) * MB);
			CHECK(w.Evaluate() == CtdWatchdogWarning::None);
		}
	}

	/* one big spike (a scene load: +900 MB at once), then flat: not sustained */
	{
		CtdWatchdogLogic w;
		for (int t = 0; t <= 900; t += 10) {
			w.AddSample(t, (t < 300 ? 1000 : 1900) * MB);
			CHECK(w.Evaluate() == CtdWatchdogWarning::None);
		}
	}

	/* two fast minutes then one slow: not 3 sustained minutes */
	{
		CtdWatchdogLogic w;
		uint64_t bytes = 1000 * MB;
		bool warned = false;
		for (int t = 0; t <= 360; t += 10) {
			const int minute = t / 60;
			bytes += (minute % 3 == 2 ? 5 : 50) * MB; /* 300/min, 300/min, 30/min, … */
			w.AddSample(t, bytes);
			warned = warned || w.Evaluate() != CtdWatchdogWarning::None;
		}
		CHECK(!warned);
	}

	/* the limit */
	{
		CtdWatchdogConfig config;
		config.limitMb = 4000;
		CtdWatchdogLogic w(config);
		w.AddSample(0, 3999 * MB);
		CHECK(w.Evaluate() == CtdWatchdogWarning::None);
		w.AddSample(10, 4001 * MB);
		CHECK(w.OverLimit());
		CHECK(w.Evaluate() == CtdWatchdogWarning::Limit);
		w.AddSample(20, 4002 * MB);
		CHECK(w.Evaluate() == CtdWatchdogWarning::None); /* rate-limited */
		w.AddSample(620, 4002 * MB);
		CHECK(w.Evaluate() == CtdWatchdogWarning::Limit); /* 10 min later, still over */
	}

	/* samples out of order are ignored; old ones are dropped */
	{
		CtdWatchdogLogic w;
		w.AddSample(100, 10 * MB);
		w.AddSample(90, 999 * MB);
		w.AddSample(100, 999 * MB);
		CHECK(w.LatestBytes() && *w.LatestBytes() == 10 * MB);
		for (int t = 110; t < 5000; t += 10) {
			w.AddSample(t, 10 * MB);
		}
		CHECK(!w.BytesAt(1000).has_value()); /* history beyond the window is gone */
		CHECK(w.BytesAt(4990).has_value());
	}

	/* a log line every 60 s, with samples every 10 s */
	{
		CtdWatchdogLogic w;
		int lines = 0;
		for (int t = 0; t < 600; t += 10) {
			w.AddSample(t, 1 * MB);
			if (w.LogDue()) {
				lines++;
			}
		}
		CHECK(lines == 10);
	}

	/* the line itself (the soak script parses it) */
	CtdWatchdogNdiStatus ndi;
	ndi.mode = "send";
	ndi.senders = 4;
	CHECK(CtdWatchdogLogLine(1834 * MB, 12.4, 3, ndi) ==
	      "[ctd-watchdog] footprint 1834 MB (+12 MB/min over 3 min), NDI send: 4 senders, 0 dropped");
	CHECK(ndi.Active());
	ndi.senders = 1;
	ndi.droppedFrames = 7;
	CHECK(CtdWatchdogLogLine(1834 * MB, 0, 3, ndi) ==
	      "[ctd-watchdog] footprint 1834 MB (+0 MB/min over 3 min), NDI send: 1 sender, 7 dropped");
	ndi.paused = true;
	CHECK(!ndi.Active());
	CHECK(CtdWatchdogLogLine(1834 * MB, -3, 3, ndi) ==
	      "[ctd-watchdog] footprint 1834 MB (-3 MB/min over 3 min), NDI send (paused): 1 sender, 7 dropped");
	CtdWatchdogNdiStatus on;
	on.mode = "send";
	CHECK(!on.Active()); /* on, but nothing sending */
	CtdWatchdogNdiStatus off;
	CHECK(!off.Active());
	CHECK(CtdWatchdogLogLine(700 * MB, 0, 3, off) ==
	      "[ctd-watchdog] footprint 700 MB (+0 MB/min over 3 min), NDI off");
}

static void TestLinux()
{
	const std::string lin = "802ed10b68ef73068e197009c31f9a5bfc5f54d8f9046fbc1c3d101a68e405e4";

	const auto &list = AllowList();
	const AllowEntry *e = FindAllowed(list, Platform::Linux, lin);
	CHECK(e != nullptr);
	CHECK(e && std::strcmp(e->version, "6.4.0.2") == 0);
	CHECK(FindAllowed(list, Platform::MacOS, lin) == nullptr);
	CHECK(FindAllowed(list, Platform::Linux,
			  "b10315f9435c59a5db76dd44d27ea809432468151aea458359129f279ca6f09c") == nullptr);

	CHECK(std::string(LibraryFileName(Platform::Linux)) == "libndi.so.6");

	const std::vector<std::string> expectedSys = {"/usr/local/lib/libndi.so.6",
						      "/usr/lib/x86_64-linux-gnu/libndi.so.6",
						      "/usr/lib/libndi.so.6"};
	const auto sysCandidates = RuntimeLibraryCandidates(Platform::Linux, "", "");
	CHECK(sysCandidates == expectedSys);

	const std::string sdkDir = "/home/u/NDI SDK for Linux/lib/x86_64-linux-gnu";
	const auto sdkCandidates = RuntimeLibraryCandidates(Platform::Linux, "", sdkDir);
	CHECK(sdkCandidates.size() == 4);
	CHECK(!sdkCandidates.empty() && sdkCandidates[0] == sdkDir + "/libndi.so.6");

	CHECK(SdkLicensePath("/home/u/NDI SDK for Linux/lib/x86_64-linux-gnu/libndi.so.6", Platform::Linux) ==
	      "/home/u/NDI SDK for Linux/licenses/libndi_licenses.txt");
	CHECK(SdkLicensePath("/home/u/NDI SDK for Linux/lib/x86_64-linux-gnu/libndi.so.6", Platform::MacOS) == "");

	for (const std::string path :
	     {"/usr/local/lib/libndi.so.6", "/usr/lib/x86_64-linux-gnu/libndi.so.6", "/opt/ndi/libndi.so.6",
	      "/lib/libndi.so.6", "/home/u/../../usr/lib/libndi.so.6", "libndi.so.6"}) {
		CHECK(PathIsForbidden(path, Platform::Linux, {}));
	}
	CHECK(!PathIsForbidden("/home/u/.config/ctd-obs/plugin_config/ctd-ndi/runtime/6.4.0.2/libndi.so.6",
			       Platform::Linux, {}));

	const std::string root = "/home/u/.config/ctd-obs/plugin_config/ctd-ndi/runtime";
	CHECK(PrivateLibraryPath(root, "6.4.0.2", Platform::Linux) == root + "/6.4.0.2/libndi.so.6");
	CHECK(LoadPathAllowed(root + "/6.4.0.2/libndi.so.6", {root}, Platform::Linux, {}));
	CHECK(!LoadPathAllowed(root + "/6.4.0.2/libndi.dylib", {root}, Platform::Linux, {})); /* wrong name */
	CHECK(!LoadPathAllowed("/usr/lib/libndi.so.6", {root}, Platform::Linux, {}));
	CHECK(!LoadPathAllowed(root + "/6.4.0.2/libndi.so.6", {root}, Platform::Other, {}));

	LoaderInputs in;
	in.platform = Platform::Linux;
	in.runtimeRoot = root;
	in.presentVersions = {"6.4.0.2", "9.9.9.9", ".."};
	const auto loadPaths = LoadCandidates(in, list);
	CHECK(loadPaths.size() == 1);
	CHECK(!loadPaths.empty() && loadPaths[0] == root + "/6.4.0.2/libndi.so.6");

	CHECK(SystemNdiPiecePaths(Platform::Linux, "").empty());
}

int main()
{
	TestMode();
	TestAllowList();
	TestPathPolicy();
	TestLoaderPaths();
	TestLinux();
	TestSha256();
	TestBoundedQueue();
	TestSenderSlots();
	TestSenderRules();
	TestSenderFollowsRename();
	TestSwitchGate();
	TestCanvasSend();
	TestWatchdog();
	std::printf("%d checks, %d failed\n", checks, failures);
	return failures == 0 ? 0 : 1;
}
