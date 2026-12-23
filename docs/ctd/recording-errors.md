# Recording: errors, and a Stop that always ends

What CTD OBS does when a recording can't be written or can't be ended, what a person and a client (CTD Relay, an
obs-websocket client) see, and how it is tested. The changes to OBS's own code are listed in `CTD-CHANGES.md`
("Recording never hangs" and "Audio keeps up with slow rendering").

## What went wrong

On a loaded server without a graphics card, **Record** made a 0-byte file, the recording's timecode stayed at
`00:00:00.000`, and **Stop** never finished: the recording stayed "active" until CTD OBS was restarted. It was seen
twice, the second time as "the first recording of the session stopped normally, the second one never did". The disk
was not the cause (a local disk the second time, and the same folder recorded fine before and after). Three things in
OBS 33.0.1 added up:

1. **Audio fell behind.** The graphics thread holds one lock (`mixes_mutex`) for the whole time it draws a frame, and
   the audio thread needs that lock for a moment about 47 times a second. When drawing takes longer than a frame
   (software rendering, a busy machine) the graphics thread takes the lock again the moment it lets go, and the audio
   thread hardly ever gets it. Audio then runs slower than real time, without limit: minutes behind after a few
   minutes.
2. **Outputs wait for audio.** OBS sends video to an output only once audio has passed it, so a stream runs in slow
   motion and its packets pile up in memory. A recording that starts then first waits for audio that reaches its first
   video frame. That audio is minutes away, so the recording gets no data at all: nothing is written. The later in
   a session a recording starts, the longer it waits, which is why a first recording can work (slowly) and a second
   one not.
3. **Stop waits for data.** A file output doesn't stop when told to. It notes the time, and stops when a packet from
   that time or later arrives. With no packets arriving, Stop never ended.

Separately, the file writer of the Hybrid MP4 output (`libobs/util/buffered-file-serializer.c`) could wait for ever on
a disk: when a write failed while the encoder waited for room in the writer's buffer, and when a write never returned
(a network share that went away, a dying drive), both while recording and when closing the file. That wait is in the
encoder's thread, so it also froze a live stream that shares the encoder. These were not what happened on the server,
but they are real: the tests below make each of them happen.

## What CTD OBS does now

| What happens | What CTD OBS does | Stop code and text (`last_error`) |
|---|---|---|
| The file can't be created (no such folder, no permission, read-only disk) | The recording doesn't start | start fails; "The recording file '…' can't be created: *reason*" |
| A write fails while recording (disk full, disk error, share gone) | The recording stops by itself at once | `OBS_OUTPUT_NO_SPACE` for a full disk or quota, else `OBS_OUTPUT_ERROR`; "Writing the recording file '…' failed: *reason*" |
| A recording that is split can't open its next file (folder gone, no permission) | The recording ends with an error; the parts before it are whole. OBS 33.0.1 went on with memory it had freed and could crash | `OBS_OUTPUT_ERROR`; "The recording file '…' can't be created: *reason*" |
| The last part can't be written when the file is closed | The recording ends with an error instead of looking fine | the same |
| The disk stops answering while recording (a write never returns) | Nothing changes until the writer's buffer (256 MB) is full: a short hang costs nothing. Once it is full and nothing at all was written for 10 s, the recording stops with an error | `OBS_OUTPUT_ERROR`; "Writing the recording file '…' failed: the disk stopped answering (what is left is written if it answers again)" |
| The disk stops answering when the file is closed | Closing waits as long as the disk still writes, and 30 s after it last wrote anything; then the recording ends with an error | the same |
| The disk is slow but still writes | As before: the recording goes on, and Stop waits until all of it is written | success |
| The encoders don't deliver the data that ends a Stop | 30 s after Stop (5 s after a forced stop, which OBS uses when it quits) the recording is ended anyway: the file is closed with what it has | `OBS_OUTPUT_ENCODE_ERROR`; "The encoders didn't deliver the end of the recording in time after Stop, so the file was closed without its last part. This computer may be overloaded." |

- A disk that never answers keeps the thread that was writing to it, with its buffer and the open file, for as long as
  the write stays stuck (nothing it uses is freed under it). If the disk answers again, that thread writes what it has,
  closes the file and frees everything by itself.
- Closing waits longer than writing (30 s against 10 s) because its last step can't be watched: closing the file makes
  a network disk send everything the system still holds, up to about 30 s of recording, and a disk that only just
  keeps up needs about that long. A slow disk that is given up on at close still gets its file finished by the thread
  above; only the message is wrong then.
- The 30 s after Stop is not a limit on a healthy Stop, which ends within a second or two, nor on one that is busy
  writing the end of its file to a slow disk (the rule waits for that). It ends a Stop whose data doesn't come: none
  at all, as on the server, or so slowly that the recording's clock is still short of the moment of Stop after 30 s.
  It applies to every output with video and audio that writes a file (Hybrid MP4, MKV and the other FFmpeg muxer
  formats, FLV, the replay buffer), not to streams.
- The audio thread now goes first for the lock: before each frame the graphics thread lets it in, and lets it catch
  up when it is behind, for as long as the last frame held the lock (a second at most).
  Audio then keeps up with real time on a machine that draws slowly, and a recording started there gets its data.
  When drawing holds the lock for less than half of a frame's time nothing changes and nothing waits, also not when
  audio is behind for a reason of its own.
- The byte count of the Hybrid MP4 output (`outputBytes` in obs-websocket) now starts at 0 for each recording. In OBS
  33.0.1 a second recording started at the first one's total, so it couldn't show that no data arrived.

### The vertical canvas's own recording

The vertical canvas (`plugins/ctd-vertical-canvas`) records with the same outputs of OBS (`mp4_output` for Hybrid MP4,
else `ffmpeg_muxer`; its Backtrack is a `replay_buffer`), so all of the above holds for it too: the 30 s rule, the
audio lock, and for Hybrid MP4 the file writer's errors. Its stop reaches clients as its own vendor event
(`aitum-vertical-canvas`, `recording_stopped` with `code` and `last_error`) and the log line
`[CTD] vertical: record stop error …`. It was not run by itself in the tests below.

## What a person and a client see

- **In the app:** OBS's own message box, now with the reason.
- **In the log** (always, also on a server): a warning from the output with the same text, and in headless mode the
  message box as `[CTD] headless: answered "<title>": <text>`.
- **obs-websocket:** `RecordStateChanged` with `OBS_WEBSOCKET_OUTPUT_STOPPED`, and `GetRecordStatus` says
  `outputActive: false`. obs-websocket itself carries no error text.
- **The CTD plugin** (vendor `ctd`, `plugins/ctd-live-source/docs/api.md`): the event `OutputStateChanged` with
  `output: "record"`, `state: "stopped"` and `error` = the text above; the same goes to CTD Relay as `obs.output`. That
  is where a client gets the reason for a recording that stopped by itself or was ended by the 30 s rule.
- **A recording that doesn't start** never becomes active, so there is no `OutputStateChanged` for it: `StartRecord`
  answers OK, `RecordStateChanged` says `OBS_WEBSOCKET_OUTPUT_STARTING` and then nothing, and `GetRecordStatus` stays
  inactive. The reason is in the log only. A client should treat "not active a few seconds after Start" as a failed
  start. (With less than 50 MB free OBS's own check refuses the start before any file is made: "Insufficient disk
  space" in the log, the same silence for clients.)
- **CTD OBS Web's server** (`/healthz` and `POST <base>/api/record`, `server/README.md`): `record.active` goes false;
  `record.bytes` shows whether data reaches the recording at all.

Nothing is needed on CTD Relay's side for a recording to end. To show the reason, Relay reads `error` from
`obs.output`; to notice a recording that gets no data while it runs, it can watch `record.bytes` (or the timecode)
standing still.

## Tests

- `test/ctd-recording/file-writer-test.c` (CI: Unit tests job, also under AddressSanitizer/UBSan and ThreadSanitizer):
  the file writer on a made-up disk that can't be opened, fails part of the way (I/O error, no space), fails while the
  encoder waits for room, never answers (while writing, and only at close), is slow but works, and fails at close. On
  OBS 33.0.1's writer three of them never return.
- `test/ctd-recording/output-stop-test.c` (not in CI: it needs a built libobs and a display): a made-up output that
  stops the way the Hybrid MP4 output does, fed by made-up encoders whose audio can be switched off. A healthy Stop
  ends at once; with no audio the Stop ends after 30 s (5 s when forced, and when the output is destroyed) with the
  error; a recording started again right after a Stop is left alone when that Stop's 30 s run out. On OBS 33.0.1's
  libobs the Stop without audio never ends. To run it, build libobs and libobs-opengl in a folder `$B` (any Linux
  build of this repository: `cmake --preset ubuntu -B $B`, then
  `cmake --build $B --target libobs libobs-opengl`) and follow the comment at the top of the file.
- `test/ctd-recording/audio-keeps-up-test.c` (not in CI, for the same reason; built and run the same way): a made-up
  source that takes 150 ms to draw, and audio ticks that can be made to take 5 ms each, as on a machine with no CPU
  time to spare. It measures how much audio comes out per second of real time: 0.05 on OBS 33.0.1's libobs, 0.62 with
  a turn of a fixed 20 ms per frame (the first version of this change, which was not enough on the loaded server),
  1.0 now. It also checks that the graphics thread keeps its frame rate when drawing is fast, and that an audio
  thread that never comes back costs it a bounded wait.
- The whole chain was run by hand in the server image, held to 2 CPUs on an overloaded machine without a graphics
  card (`CTD-CHANGES.md` has the numbers): sessions of "record 10 s, Stop, wait a minute, record again" with OBS
  33.0.1's libobs (the first recording took 54 s to stop, the second never did), with the 30 s rule alone (every Stop
  ended after 30 s with the error), and with everything (ten recordings in two sessions, all with their data, each
  stopped within 3 s). Thread stacks taken while a recording had no data showed the audio thread waiting for the lock
  and the graphics thread holding it.
