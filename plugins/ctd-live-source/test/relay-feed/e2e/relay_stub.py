#!/usr/bin/env python3
"""A stand-in for CTD Relay's live feed routes (docs/API.md §10, §18 in ctd-relay), for hls-e2e.sh.

Serves the HLS that ffmpeg writes into DIR the way Relay does: live.m3u8 opens a "viewer" and answers a multivariant
playlist whose URIs are relative (live/<file>?v=<viewer>); every request needs "Authorization: Bearer <TOKEN>", and
?access_token= is refused. Refusals are problem+json with Relay's codes. It counts requests that came without the
header (there must be none) and writes them to STATS on exit.

  relay_stub.py PORT DIR TOKEN STATS
Feeds: /api/v1/profiles/default/guest-feeds/q7m2x9k4tb (plays), .../guest-feeds/c4n8w1p6zd (offline),
/api/v1/profiles/default/feeds/landscape (HEVC: feed_codec), /api/v1/profiles/default/feeds/vertical (full).

Supervised mode (supervised-e2e.sh, docs/supervised.md): with STUB_ACCEPT_FILE set, it also answers the API calls
CTD OBS makes over Relay Pro's internal link, as Relay Pro Max answers its built-in token (relay-pro, branch max,
docs/relay-pro/MAX-INTEGRATION.md, "For Lucia: the built-in connection as built"):
  GET /api/v1/ (whoami: the built-in token's ten scopes), /profiles (show-a, show-b);
  GET /status: the profile's own landscape and vertical, online, WITHOUT rtspReadUrl (they are this OBS's outputs);
  GET /profiles/{id}/guest-feeds: q7m2x9k4tb with rtspReadUrl = STUB_RTSP_READ, c4n8w1p6zd with the key absent (not
    null), as when the RTSP listener is off;
  GET /profiles/{id}/ingest: serverUrl, streamKey and fullUrl EMPTY STRINGS, srtla null; feeds[].srtUrl =
    STUB_SRT_PUBLISH_<FEED>, or null with srtUrlReason (Relay's sentence) when empty;
  PUT /apps/ctd-obs-server: 200; any other app id: 409 app_owned; POST /apps/ctd-obs-server/events: 200;
    PUT /apps/{id}/obs-websocket (OBS's WebSocket share): counted in "obs_websocket", there must be none;
  GET /events: Server-Sent Events, pings, and one guest.feeds.changed (no address in it, as Relay's events) a second
    after the first stream opens, then a guest.feed.status that says c4n8w1p6zd came online; GET /events/poll: an empty page;
  GET /video/overlays (the Overlay source's list; only with STUB_OVERLAY_KEY_A and _B set, else 404 like a Relay
    without the route): the list with key A on port 41001 until the first stream has sent video.overlays.changed
    (2 s after it opens, and only to a stream that named it in ?types=, as Relay sends it), then twice 503
    overlays_unavailable, then the list with key B on port 41777 (the overlay server restarted). The second overlay's
    address is on another machine: the engine must refuse it;
  any WebSocket upgrade: 404 (counted in "upgrades": there must be none);
  any other route: 404.
Only the token in STUB_ACCEPT_FILE (read at every request, as Relay Pro holds a re-issued one) is accepted; any other
gets 401, counted in "unauthorized".
"""
import json
import os
import re
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT, DIR, TOKEN, STATS = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
stats = {"requests": 0, "no_auth": 0, "wrong_token": 0, "segments": 0, "viewers": 0, "query_token": 0,
         "unauthorized": 0, "api_ok": 0, "ingest": 0, "guest_feeds": 0, "status": 0, "registered": 0,
         "app_owned": 0, "upgrades": 0, "sse_opens": 0, "events_sent": 0, "hub_events": 0,
         "obs_websocket": 0, "video_overlays": 0, "overlays_unavailable": 0, "overlay_event_named": 0,
         "overlay_event_sent": 0}
OVERLAY_KEYS = (os.environ.get("STUB_OVERLAY_KEY_A", ""), os.environ.get("STUB_OVERLAY_KEY_B", ""))
ACCEPT_FILE = os.environ.get("STUB_ACCEPT_FILE")
RTSP_READ = os.environ.get("STUB_RTSP_READ", "")
SRT_PUBLISH = {"landscape": os.environ.get("STUB_SRT_PUBLISH_LANDSCAPE", ""),
               "vertical": os.environ.get("STUB_SRT_PUBLISH_VERTICAL", "")}
API = re.compile(r"/api/v1/(|profiles|status|events|events/poll|video/overlays|"
                 r"profiles/([A-Za-z0-9_-]+)/(guest-feeds|ingest))")
APPS = re.compile(r"/api/v1/apps/([A-Za-z0-9_.-]+)(/events)?")
NOT_MARKED = ("This input is not marked as fed by CTD OBS (server). An admin marks it in Relay (Settings, or "
              "PUT /api/v1/profiles/{id}/obs/local).")
SCOPES = ["status:read", "chat:read", "ingest:read", "apps:read", "apps:write", "obs:write", "show:read",
          "show:write", "show:secrets", "feeds:watch"]
lock = threading.Lock()
PLAYING = "/api/v1/profiles/default/guest-feeds/q7m2x9k4tb/"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def problem(self, status, code, detail, retry_after=None):
        body = json.dumps({"type": "about:blank", "title": code, "status": status, "detail": detail,
                           "code": code}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/problem+json")
        self.send_header("Content-Length", str(len(body)))
        if retry_after:
            self.send_header("Retry-After", str(retry_after))
        self.end_headers()
        self.wfile.write(body)

    def accepted(self):
        try:
            with open(ACCEPT_FILE) as f:
                return f.read().strip()
        except OSError:
            return None

    def authorized(self):
        want = self.accepted()
        if not want or self.headers.get("Authorization") != "Bearer " + want:
            with lock:
                stats["unauthorized"] += 1
            self.problem(401, "unauthenticated", "Unknown token")
            return False
        with lock:
            stats["api_ok"] += 1
        return True

    def upgrade(self):
        """The internal link refuses every WebSocket upgrade with a bare 404, as Relay Pro's does."""
        if "upgrade" not in self.headers.get("Connection", "").lower() and not self.headers.get("Upgrade"):
            return False
        with lock:
            stats["upgrades"] += 1
        self.wfile.write(b"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
        self.close_connection = True
        return True

    def overlays(self):
        """GET /video/overlays: see the top of this file."""
        if not all(OVERLAY_KEYS):
            return self.problem(404, "not_found", "Not in this stub")
        with lock:
            stats["video_overlays"] += 1
            changed = stats["overlay_event_sent"] > 0
            unavailable = changed and stats["overlays_unavailable"] < 2
            if unavailable:
                stats["overlays_unavailable"] += 1
        if unavailable:
            return self.problem(503, "overlays_unavailable", "The overlay server is restarting")
        port, key = (41777, OVERLAY_KEYS[1]) if changed else (41001, OVERLAY_KEYS[0])
        body = {"overlays": [
            {"id": "scoreboard", "name": "Scoreboard", "problem": None, "canvases": [
                {"id": "main", "width": 1920, "height": 1080,
                 "url": "http://127.0.0.1:%d/o/scoreboard?key=%s" % (port, key)}]},
            {"id": "elsewhere", "name": "Elsewhere", "problem": None, "canvases": [
                {"id": "main", "width": None, "height": None, "url": "http://192.0.2.7/o/elsewhere?key=%s" % key}]}]}
        return self.send(json.dumps(body).encode(), "application/json")

    def events(self, profile, types=""):
        """GET /events: Server-Sent Events. A second after the first stream opens, one guest.feeds.changed (with no
        address in it, as Relay's events); a second later video.overlays.changed, to a stream that named it; pings
        every second until the client goes."""
        named = "video.overlays.changed" in types.split(",")
        with lock:
            stats["sse_opens"] += 1
            first = stats["sse_opens"] == 1
            stats["overlay_event_named"] += 1 if named else 0
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(b": hello\n\n")
            self.wfile.flush()
            for tick in range(600):
                time.sleep(0.5)
                if first and tick == 2:
                    event = {"id": "e1", "type": "guest.feeds.changed", "src": {"profile": profile},
                             "data": {"profileId": profile, "guestFeeds": [
                                 {"slot": "q7m2x9k4tb", "name": "Remote cam 1", "online": True},
                                 {"slot": "c4n8w1p6zd", "name": "Remote cam 2", "online": False}]}}
                    self.wfile.write(("id: e1\nevent: guest.feeds.changed\ndata: %s\n\n" % json.dumps(event)).encode())
                    with lock:
                        stats["events_sent"] += 1
                elif first and tick == 3:
                    event = {"id": "e1b", "type": "guest.feed.status", "src": {"profile": profile},
                             "data": {"slot": "c4n8w1p6zd", "name": "Remote cam 2", "online": True}}
                    self.wfile.write(("id: e1b\nevent: guest.feed.status\ndata: %s\n\n" % json.dumps(event)).encode())
                elif first and tick == 4 and named and all(OVERLAY_KEYS):
                    # no content, and about no single profile
                    event = {"id": "e2", "type": "video.overlays.changed"}
                    with lock:
                        stats["overlay_event_sent"] += 1
                    self.wfile.write(("id: e2\nevent: video.overlays.changed\ndata: %s\n\n" % json.dumps(event)).encode())
                elif tick % 2:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except OSError:
            pass
        self.close_connection = True

    def api(self, url):
        """The internal link's API routes (supervised mode); False when the path isn't one of them."""
        if not ACCEPT_FILE or not url.path.startswith("/api/v1/"):
            return False
        if self.upgrade():
            return True
        if not self.authorized():
            return True
        m = API.fullmatch(url.path)
        if not m:
            self.problem(404, "not_found", "Not in this stub")
            return True
        route = m.group(1)
        profile = parse_qs(url.query).get("profile", ["default"])[0]
        if route == "":
            body = {"token": {"name": "Relay Pro Max OBS (built in)", "scopes": SCOPES}, "apiRevision": "1.23"}
        elif route == "profiles":
            body = {"items": [{"id": "show-a", "name": "Show A"}, {"id": "show-b", "name": "Show B"}]}
        elif route == "events":
            return self.events(profile, parse_qs(url.query).get("types", [""])[0]) or True
        elif route == "video/overlays":
            self.overlays()
            return True
        elif route == "events/poll":
            body = {"items": [], "cursor": None}
        elif route == "status":
            with lock:
                stats["status"] += 1
            # the profile's own inputs: listed, online, never with rtspReadUrl (they are this OBS's outputs)
            body = {"profileId": profile,
                    "feeds": [{"feed": "landscape", "online": True}, {"feed": "vertical", "online": True}]}
        elif m.group(3) == "guest-feeds":
            with lock:
                stats["guest_feeds"] += 1
            cam1 = {"slot": "q7m2x9k4tb", "name": "Remote cam 1", "online": True}
            if RTSP_READ:
                cam1["rtspReadUrl"] = RTSP_READ
            body = {"maxSlots": 4, "maxViewers": 2,
                    "guestFeeds": [cam1, {"slot": "c4n8w1p6zd", "name": "Remote cam 2", "online": False}]}
        else:
            with lock:
                stats["ingest"] += 1
            body = {"profileId": m.group(2), "serverUrl": "",
                    "feeds": [{"feed": f, "streamKey": "", "fullUrl": "", "srtUrl": SRT_PUBLISH[f] or None,
                               "srtla": None, "srtUrlReason": None if SRT_PUBLISH[f] else NOT_MARKED}
                              for f in ("landscape", "vertical")],
                    "srt": {"enabled": True, "port": 8890}, "srtlaStatus": {"enabled": False}}
        self.send(json.dumps(body).encode(), "application/json")
        return True

    def apps(self, method):
        """PUT /apps/{id} (registration) and POST /apps/{id}/events: only ctd-obs-server, as for the built-in token."""
        url = urlparse(self.path)
        m = APPS.fullmatch(url.path)
        if not ACCEPT_FILE or not m:
            return False
        if self.upgrade():
            return True
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        if not self.authorized():
            return True
        if m.group(1) != "ctd-obs-server":
            with lock:
                stats["app_owned"] += 1
            self.problem(409, "app_owned", "The built-in token registers ctd-obs-server only")
            return True
        if method == "PUT" and not m.group(2):
            with lock:
                stats["registered"] += 1
            body = {"id": "ctd-obs-server", "kind": "ctd-obs-plugin"}
        elif method == "POST" and m.group(2):
            with lock:
                stats["hub_events"] += 1
            body = {"accepted": 0}
        else:
            self.problem(404, "not_found", "Not in this stub")
            return True
        self.send(json.dumps(body).encode(), "application/json")
        return True

    def do_PUT(self):
        if self.path.split("?")[0].endswith("/obs-websocket"):
            with lock:
                stats["obs_websocket"] += 1  # Relay answers the built-in token 400 here: never sent supervised
        if not self.apps("PUT"):
            self.problem(404, "not_found", "Not in this stub")

    def do_POST(self):
        if not self.apps("POST"):
            self.problem(404, "not_found", "Not in this stub")

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        with lock:
            stats["requests"] += 1
            if "access_token" in query:
                stats["query_token"] += 1
        if "access_token" in query:
            return self.problem(400, "invalid", "?access_token= is refused here")
        if self.api(url):
            return
        if self.headers.get("Authorization") != "Bearer " + TOKEN:
            wrong = self.headers.get("Authorization", "").startswith("Bearer ")
            with lock:
                stats["wrong_token" if wrong else "no_auth"] += 1
            if wrong:  # this stub's stand-in for a token without feeds:watch
                return self.problem(403, "missing_scope", "This token needs the feeds:watch scope.")
            return self.problem(401, "unauthenticated", "No token")
        path = url.path
        if path.endswith("/guest-feeds/c4n8w1p6zd/live.m3u8"):
            return self.problem(404, "feed_offline", "The guest isn't sending")
        if path.endswith("/feeds/landscape/live.m3u8"):
            return self.problem(409, "feed_codec", "Feed \"landscape\" is HEVC. Send H.264.")
        if path.endswith("/feeds/vertical/live.m3u8"):
            return self.problem(429, "viewer_cap", "This feed has 4 players", retry_after=7)
        if not path.startswith(PLAYING):
            return self.problem(404, "unknown_guest_feed", "No such slot")
        rest = path[len(PLAYING):]
        if rest == "live.m3u8":
            with lock:
                stats["viewers"] += 1
                viewer = "v%d" % stats["viewers"]
            body = ("#EXTM3U\n#EXT-X-VERSION:7\n"
                    "#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS=\"avc1.64001f,mp4a.40.2\"\n"
                    "live/stream.m3u8?v=%s\n" % viewer).encode()
            return self.send(body, "application/vnd.apple.mpegurl")
        m = re.fullmatch(r"live/([A-Za-z0-9_-]{1,128}\.(m3u8|mp4|m4s))", rest)
        if not m or not query.get("v"):
            return self.problem(404, "not_found", "No such file")
        file = os.path.join(DIR, m.group(1))
        try:
            with open(file, "rb") as f:
                data = f.read()
        except OSError:
            return self.problem(404, "not_found", "No such part")
        if m.group(2) == "m3u8":
            # media playlist URIs relative, carrying the viewer like Relay's
            v = query["v"][0]
            lines = []
            for line in data.decode().splitlines():
                if line and not line.startswith("#"):
                    line = "%s?v=%s" % (line, v)
                line = re.sub(r'URI="([^"?]+)"', lambda mm: 'URI="%s?v=%s"' % (mm.group(1), v), line)
                lines.append(line)
            return self.send(("\n".join(lines) + "\n").encode(), "application/vnd.apple.mpegurl")
        with lock:
            stats["segments"] += 1
        return self.send(data, "video/mp4")

    def send(self, body, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def finish(*_):
    with open(STATS, "w") as f:
        json.dump(stats, f)
    os._exit(0)


signal.signal(signal.SIGTERM, finish)
signal.signal(signal.SIGINT, finish)
ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
