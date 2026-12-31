# Failover on dead feeds

When a feed that is on program goes down, CTD OBS cuts to another scene by itself. **CTD ▸ Failover…** sets it up
(**Tools ▸ CTD failover** in stock OBS, or in a CTD OBS whose CTD menu doesn't have it yet). In the browser it is
**Camera failover** in the left-hand bar, on Relay Max's OBS page and in CTD OBS Web alike. Both change the same
settings. It is off until you turn it on, and its settings belong to the scene collection (they name its scenes and
feeds).

A backup is a scene. To fall back to another camera, choose the scene that shows it.

It protects two canvases, each on its own: the **main** canvas and the **vertical** canvas. **Main / Vertical** at
the top of the window chooses which one the upper part of the window is about. Each has its own switch, its own
fallback scenes and, per feed, its own **Go to**. What counts as a dead feed and the waits are set once, for both.

## What counts as a dead feed

A feed is a **CTD Live Source** with video, a **CTD Relay Feed** (a camera from CTD Relay, which is what every camera in
Relay Max is), or a **capture card or other camera device** on this computer: OBS's Video Capture Device on Windows,
macOS and Linux, Blackmagic, AJA and PipeWire cameras, and DistroAV's NDI source. Per feed, any of:

| Trigger | Means | Default |
| --- | --- | --- |
| No signal | The source has no picture: no signal, reconnecting, or never connected. A source you disconnected on purpose is not watched. | on |
| Colour bars | The encoder still sends, but it sends bars (SMPTE, EBU, or the HD pattern with grey pillars). | on |
| A failure picture | The feed shows one of the pictures you saved as what it looks like when it fails, such as a capture card's "no signal" screen. OBS cuts away at once: see below. | off until you save one |
| Frozen | Frames keep arriving but the picture has not changed for the time you set (10 s). | off |

The feed must stay dead for the **wait** (2 s) before anything happens, so a one-second drop is not a switch. A failure
picture is the exception: it never waits.

### Failure pictures

Every capture card fails in its own way: one goes blue, one black, one shows a "no signal" screen. So you show OBS what
yours looks like:

1. Unplug the camera from the card (or switch it off) and wait for the screen it shows then.
2. **Choose…** in the feeds table (in the browser: **What does it look like when it fails?** under the camera), then
   save what it shows now. A picture file works too, for example a screenshot.
3. If it goes black for a moment first and shows its screen later, save both. Each feed can have four.

From then on OBS compares that feed with them on **every video frame** while it is shown. When one is on program, OBS
knows it one frame later and makes a **hard cut**: no wait, and no fade, which would keep the failed picture on air for
as long as it runs. Measured in a real libobs at 60 frames a second, viewers see the failed picture for about two or
three frames.

- Nearly the whole picture has to look the same (96 in 100 of its 64 x 36 dots, in colour). Compression and a small
  clock don't matter; a big logo that moves around is not recognised.
- One plain colour also matches a live shot that looks exactly like it. Black is compared more strictly than the rest,
  so a dark room is not black, but a lens with its cap on is. The window says so for a plain picture.
- Because there is no wait to start one in, the backup camera is kept playing all the time while a feed with a failure
  picture is on program: for a CTD Relay camera that is one more player on Relay.
- Pictures are taken after the source's own filters. If you add a colour filter to it later, save them again.
- A camera that nothing shows is looked at about twice a second, so OBS doesn't cut to a backup that shows its own.
- A picture saved by an older CTD OBS keeps working as it did, with the wait. Save it again to have it count at once.

### What viewers see until the backup is on

Without a failure picture a lost camera takes the wait (**Wait before switching**). In that time a CTD camera keeps its
last picture on program; the "signal lost" card would only draw attention to a gap of a few seconds. The card still
comes when the failover won't leave the camera: it is off, no backup works, you put the camera back on yourself, or the
wait is longer than 10 seconds. It also comes when the backup is not on about 3 seconds after the wait. A source set to
go see-through does that as always.

### Capture cards and other devices

There is no CTD engine behind them, so their picture is all there is to go by. **No signal** means the source has no
picture at all, which is what an unplugged USB card gives; a card whose HDMI cable is out usually keeps sending, so save
a failure picture for it, or turn on **Frozen**. A card that is set to switch off while it isn't shown is taken to be
fine then, and is started before OBS needs it.

### Cameras from CTD Relay

A CTD Relay Feed plays only while something shows it, so a backup camera is normally not playing. The rules allow for
that:

- **Hidden:** CTD Relay's own list says whether the camera is sending. Offline there, its scene is no backup and the
  next one is tried. Online, or not known (Relay isn't connected, or the feed is the profile's own Landscape or
  Vertical), it is taken to be fine.
- **Just shown:** it gets 10 s to bring up its picture before it counts as dead. If none comes, program moves on.
- **On program or shown elsewhere:** only its picture counts, whatever Relay says.
- **As soon as a feed on program is dead**, before the wait is over, the cameras of the scene program would go to start
  to play, so there is normally a picture when the cut comes. A camera that program left keeps playing too, so that its
  return can be seen: with "go back" on, program returns only when its pictures have been there for the time you set,
  not because Relay says it is online. Both stop a few seconds after they are no longer needed. Each is one more player
  on Relay while it lasts.

## Where program goes

1. The feed's own scene (**Go to**), if it has one and that scene shows no dead feed.
2. Otherwise the first **fallback scene**, from the top, that exists, is not the scene on program, and shows no dead
   feed. Put a scene with no feed at all (a logo, "be right back") last and there is always somewhere to go.
3. If nothing qualifies, program stays where it is, and the plugin looks again half a second later.

A feed counts for a scene when it is visible in it, also through a group or a nested scene. The switch is an ordinary
cut through OBS: it uses the current transition, and in Studio Mode it moves program and leaves preview alone.

## The vertical canvas

The vertical canvas is judged by what **its** current scene shows, with the same rules:

- A dead feed that only the vertical canvas shows moves only the vertical canvas. One that both show moves both, each
  to its own backup. One that only main shows moves only main.
- Its fallback scenes and its **Go to** are scenes of the vertical canvas. A scene of the vertical canvas can have the
  same name as one of main's; they are still two scenes, and each canvas only ever goes to its own.
- The switch is the vertical canvas's own, the one its Scenes list makes, so it uses the vertical canvas's transition.
- Everything under "The operator always wins" holds for each canvas by itself: cutting the vertical canvas back by
  hand stands that canvas down and leaves main protected, and the reverse. Going back when the feed is healthy, the
  3 s between switches and the 15 s after loading are counted per canvas too.
- It does nothing while the vertical canvas is switched off, while there is none, or while it has no scenes. The
  window says so in a line under the switch. Switching the vertical canvas off in the middle of a failover ends that
  failover: when it is back on, nothing is "returned", and a feed that is still dead moves it again.
- It is off until you turn it on, also when main's failover is on already.

### Linked scenes

The vertical canvas can link a main scene to one of its own: when main goes to that scene, the vertical canvas
follows. With failover on for the vertical canvas the rule is **the link wins**:

- When main fails over to a scene that has a link, the vertical canvas goes where the link says, in one move. It makes
  no switch of its own at that moment, unless its own choice is that very scene.
- When main leaves a failure picture with a hard cut, the vertical canvas goes to the linked scene with a hard cut too.
- While main is on its way to a linked scene (the plugin's switch or yours, during main's transition and for a second
  after), the vertical canvas waits. The link moves it when the transition starts and again when it ends; a switch in
  between would be undone.
- After that the vertical canvas is judged again where the link put it. If that scene shows a dead feed, it fails
  over from there.
- A move the link makes because of the plugin's own main switch is not counted as yours: it stands nothing down. A
  move the link makes because **you** cut main is yours, like any cut you make.
- The vertical canvas never moves main, so the two cannot push each other around in a loop.

The plugin reads the links about twice a second, so one you set, change or take away is known half a second later
at most. Just before it switches main itself it looks at that scene's link once more: if the link changed in that
half second, the switch waits for the next check (half a second; twice in a row at most) and is decided again with
the link as it is now.

The log line of a main failover names the linked scene when there is one, and the log says when a switch waited for
a link that had just changed.

## The operator always wins

- Cut back to the scene the plugin just left while its feed is still dead, and the plugin leaves that scene alone
  until the feed has recovered.
- Move anywhere else after a failover and nothing is "returned" later.
- **Go back when the feed has been healthy** (off by default) returns to the original scene once the feed that went
  down has been healthy for the time you set (5 s) and nothing else in that scene is dead.
- If you cut somewhere else in the moment between the plugin deciding and the switch landing, your cut stands: the
  switch is dropped (and logged), not made on top of yours.
- For 15 s after OBS starts or the scene collection changes, nothing is switched: feeds need a moment to connect.
- After a switch, the next one is at least 3 s away.
- While failover is off, no feed is read. Turning it on starts every feed's timer from zero, so nothing switches
  before a feed has been dead for the full wait.

## Who hears about it

Every switch is written to the OBS log, sent to obs-websocket as the vendor event `FailoverTriggered`, to the webhook,
and to CTD Relay as `obs.failover` (Relay API 1.12), which is how CTD Live tells the operator. The issues the plugin
reports carry `onProgram` and `scene`, so a dead feed that viewers can see is told apart from one they can't.

Each of these says which canvas moved: `canvas` is `landscape` for main and `vertical` for the vertical canvas, and
the title of a vertical switch starts with "Vertical canvas:". A feed that only the vertical canvas's program shows
is on program too: its issue has `onProgram` true, `canvas` `vertical` and the vertical scene
([api.md](api.md#events)).

## Limits in this version

- Two canvases: main and the one vertical canvas. Other canvases are not watched.
- The wait, "frozen means", the triggers per feed and "go back when healthy" are shared by both canvases; only the
  switch, the fallback scenes and **Go to** are per canvas.
- Linked scenes are only looked at while the vertical canvas's failover is on. A link to a vertical scene that no
  longer exists counts as no link.
- A link you set or take away less than half a second before **you** cut main to that scene may not be known yet for
  that one cut. If a feed on the vertical canvas is dead at that very moment, the vertical canvas can make a switch
  of its own that the link undoes when main's transition ends, and it is then left where the link put it, as after a
  cut of yours.
- A CTD OBS from before the vertical canvas had a failover opens these settings and runs main's part as set. It does
  not know the vertical canvas's part, and if you save the scene collection from it, that part is gone.
- Cameras only: CTD Live Sources, CTD Relay Feeds, and the capture devices named above. Media files (also a stream
  opened in a Media Source), browser sources and screen captures are not watched.
- After a switch the next one is at least 3 s away, also when the backup shows a failure picture in that time.
- In Studio Mode a cut away from a failure picture waits for a transition that is still running.
- With a wait shorter than a CTD Relay camera takes to start (a few seconds over HLS), the backup can come up black or
  with its waiting text for a moment.
- Bars, a failure picture and a frozen picture can only be seen while a CTD Relay camera plays. A hidden one that sends
  bars looks fine until it is on program; then it counts as dead like any other.
- Relay's list can be up to a minute old for the cameras of a profile other than the one this OBS sends to.

## For developers

The rules are `src/obs/failover-core.c`, pure C: one set of rules, run once per canvas, plus the little that ties
the two together (linked scenes). The OBS side is `src/obs/failover.c`: one thread reads every feed once and both
canvases' scenes, and each switch is made on the UI thread, main's through the frontend and the vertical canvas's
through the vertical canvas plugin's proc `ctd_vertical_failover_switch` (its Scenes list's own switch; apps still
can't switch that canvas). The vertical canvas is the libobs canvas named `Vertical`; its scenes are only ever
looked up in it, and main's only in the main canvas. The window is `src/ui/failover-dialog.cpp`. The browser's panel is
`server/web/js/panels/failover.js`, over the vendor requests `GetFailover` and `SetFailover` (`src/obs/ws-failover.c`,
[api.md](api.md#failover)).

Failure pictures are matched and kept by `src/obs/failure-picture.c` (pure C) and looked for by `src/obs/failure-probe.c` on
OBS's graphics thread: each frame it draws the camera at 256 × 144 on the graphics card and reads that back one frame
later, so nothing waits for the card. A match wakes the failover thread, which decides as always; the decision says
`cut`, and main's switch then goes through CTD OBS's proc `ctd_program_cut` (`obs_frontend_set_current_scene` where that
doesn't exist) and the vertical canvas's through `cut` of `ctd_vertical_failover_switch`.

What Relay says about a hidden camera is turned into a sample by `fo_sample_relay`, and one that is only taken to be fine
is marked `assumed`: good enough to go to, never to go back to. `fo_keep_playing` names the cameras the rules are about
to need, and `failover.c` holds a show reference on each.

Linked scenes live in the main scene's settings (`"canvas": [{ "width", "height", "scene" }]`), in an array the
vertical canvas plugin edits in place on the UI thread, and libobs has no lock for that. So they are only ever read
on the UI thread: each check queues a task there that reads every main scene's link (never waited for) and uses the
list the task before it left, and the list is dropped when the vertical canvas's failover is off, when the scene
collection changes and when the plugin stops. The switch of main looks at the one link it depends on again, on the
UI thread, and hands the decision back to the rules (`fo_held`) when it has changed.

Settings are saved in the scene collection under `ctd-failover` (`src/obs/failover-settings.c`). The vertical
canvas's keys were added to the ones main had; they are only written once they are set:

```json
{ "enabled": true, "delayMs": 2000, "frozenMs": 10000, "tolerance": 6,
  "returnWhenBack": false, "returnAfterMs": 5000, "watchAll": true,
  "scenes": [{ "name": "Wide" }, { "name": "BRB" }],
  "vertical": { "enabled": true, "scenes": [{ "name": "Tall BRB" }] },
  "sources": [{ "source": "Club cam", "watch": true, "signalLost": true, "bars": true, "frozen": false,
                "target": "DJ", "verticalTarget": "Tall DJ" }],
  "pictures": [{ "source": "Club cam", "picture": "<64 x 36 RGB, base64>" }] }
```

`pictures` holds the failure pictures and is only written when there are any. A source's own `picture` (512 hex digits,
brightness only) is from an older CTD OBS; it is kept until you remove it.

`enabled`, `scenes` and `target` are main's; `vertical.enabled`, `vertical.scenes` and `verticalTarget` are the
vertical canvas's.

Tests, all under `test/failover`:

| What | Needs | Run |
| --- | --- | --- |
| The rules (`ctd-failover-tests`): every rule per canvas, both canvases at once, scenes with the same name, linked scenes | a C compiler | `test/run-unit-tests.sh build-tests failover` (CI, every platform) |
| Failure pictures (`ctd-failure-picture-tests`): slates through a bad encoder, live shots, black and nearly black | a C compiler | with the rules |
| The settings (`ctd-failover-settings-tests`): old settings load and save unchanged, an older CTD OBS still reads main's part | any libobs (dev) | see `test/failover/CMakeLists.txt` (CI, Ubuntu) |
| The OBS side (`ctd-failover-obs-test`): `failover.c` in a real libobs with a real `Vertical` canvas, real transitions and linked scenes, links edited on the UI thread while the checks run, CTD Relay cameras that play only while shown; the feeds, the frontend and the vertical canvas plugin are stand-ins | this repository's libobs, built | `test/failover/obs/failover-obs-test.sh <libobs build folder>` (by hand, about three minutes); with `SANITIZE=thread` and a libobs built with the same sanitizer it also sees what the plugin's thread does inside libobs |
| Failure pictures in OBS (`ctd-failure-picture-obs-test`): capture cards (stand-ins) that show their "no signal" screen on program, and how many frames of it go on air | this repository's libobs, built | `TEST=failure-picture test/failover/obs/failover-obs-test.sh <libobs build folder>` (by hand, about a minute and a half) |
