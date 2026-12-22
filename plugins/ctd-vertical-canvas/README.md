# Vertical canvas

The vertical (9:16) canvas of CTD OBS, shown to users as **Vertical** (its dock: **CTD Vertical**). It is a modified
version of [Aitum Vertical](https://github.com/Aitum/obs-vertical-canvas) ("Vertical Canvas for OBS Studio") by
[Aitum](https://aitum.tv) and Exeldro, under the GPL-2.0 ([LICENSE](LICENSE)). [CTD-CHANGES.md](CTD-CHANGES.md) lists
every CTD change. CTD OBS users should not contact Aitum for help with it.

CTD OBS builds it as the core module `vertical-canvas` (`plugins/CMakeLists.txt`); it has no build of its own. Until
December 2026 it was a repository of its own, `ItsLimitlezz/ctd-vertical-canvas`; its history came along.

## The dock

There is one dock, **CTD Vertical** (id `VerticalCanvasDock`):

- On top, always in view: the preview and the row of buttons under it (On, stream, record, Backtrack, virtual camera,
  settings).
- Under them, three pages, picked with the words above them: **Scenes** (the first one), **Sources** and **Scene
  Transitions**. They are what the CTD Vertical Scenes, CTD Vertical Sources and CTD Vertical Transitions docks were
  until December 2026, with the same controls.
- The bar between the preview and the pages can be dragged. The pages keep the height they were given and the preview
  takes the rest of the dock. In a dock too short for both, the pages give way first (down to the tabs and two rows of
  a list), then the preview (down to 120 px); the dock is never smaller than 280 x 322.
- When the preview is hidden or the vertical canvas is off, the upper half is only as tall as its buttons.

A window layout saved with the three old docks still loads; they are just not there any more. The page tabs are the CTD
Relay dock's (`shared/ctd-ui/page-tabs.hpp`, shared by both modules through the CMake target `OBS::ctd-ui`); the pages
and the bar are in `dock-pages.hpp`.

## Changing it

- Keep CTD changes small and apart from upstream's code, don't reformat, and add a row to `CTD-CHANGES.md`: that keeps
  updates from Aitum manageable.
- To take an update from Aitum, fetch upstream into this clone and apply its changes since the last one here, then solve
  what conflicts (the last one taken is Aitum's `0d63170`, version 1.6.7):

  ```sh
  git fetch --no-tags https://github.com/Aitum/obs-vertical-canvas HEAD
  git diff <last one>..FETCH_HEAD -- '*.c' '*.cpp' '*.h' '*.hpp' data | git apply --3way --directory=plugins/ctd-vertical-canvas
  ```

- "Aitum" and "Backtrack" are not translated ([TRANSLATIONS.md](TRANSLATIONS.md)).

## Tests

`.github/workflows/ctd-vertical-tests.yaml` runs these on Ubuntu:

| Test | What it checks |
|---|---|
| `tests/ctd-regression-guards/check.sh` | in the source, that two fixed crashes can't come back |
| `tests/ctd-config-save/run.sh` | saving and loading `config.json` |
| `tests/ctd-keyint/run.sh` | the vertical stream's keyframe rule |

`tests/ctd-encoder-refs/run.sh` (who owns an encoder) needs libobs 31 or newer and is run by hand; its header says how.
