# Vertical canvas

The vertical (9:16) canvas of CTD OBS, shown to users as **Vertical** (docks: **CTD Vertical …**). It is a modified
version of [Aitum Vertical](https://github.com/Aitum/obs-vertical-canvas) ("Vertical Canvas for OBS Studio") by
[Aitum](https://aitum.tv) and Exeldro, under the GPL-2.0 ([LICENSE](LICENSE)). [CTD-CHANGES.md](CTD-CHANGES.md) lists
every CTD change. CTD OBS users should not contact Aitum for help with it.

CTD OBS builds it as the core module `vertical-canvas` (`plugins/CMakeLists.txt`); it has no build of its own. Until
December 2026 it was a repository of its own, `ItsLimitlezz/ctd-vertical-canvas`; its history came along.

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
