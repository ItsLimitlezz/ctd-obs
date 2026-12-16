# UI-W0 report: CTD OBS Web shell, design system, module split (2026-12-16)

**Status:** PR #71 (`ui/w0-shell` → `ctd/f7-web`) is open and waiting for Lucia's review. Playwright: 114 passed, 0 failed (was 64).

## Delivered
- `server/web/js/app.js` (a 28 KB monolith) is split into `js/core` (connection, auth, store, obs-state, i18n),
  `js/ui` (components), `js/shell` and `js/panels/<panel>.js`, with `js/panels/index.js` as the registry
  (one line per panel). There is no build step.
- **Behaviour:** unchanged, except that Go live now confirms (Stop streaming and Stop recording already confirmed, and still do).
  The confirms use our own focus-trapped dialog with Cancel focused.
- **The CTD Night Stage design system:**
  - `css/tokens.css`, `base.css` and `components.css`, plus `js/ui/*`;
  - the full component list from the brief, with status pills shown as colour + icon + word;
  - the hub's real Night Stage values (void, grid, cyan/ink/magenta stripe) and the OBS gradient.
- **Brand assets:**
  - Wordmark copied from CTD-Software-Suite `Logo/White.svg` → `server/web/assets/ctd-wordmark.svg`. Its inline style became fill attributes, for the CSP.
  - Chakra Petch is bundled (OFL), with a line added to `server/NOTICES.md`.
- **Shell:**
  - top bar: connection, CPU/FPS, LIVE/REC pills, Start streaming/recording;
  - centre: Preview | Transition | Program;
  - docks: Scenes, Sources, Audio Mixer, Scene Transitions, Controls;
  - a rail of drawers: Settings, CTD Relay, Feeds, Vertical;
  - desktop: a resizable dock grid that is remembered; phone: a bottom tab bar;
  - `?` opens the shortcuts overlay.
- **Base-path aware:** the supervised test runs under `/obs/` with the real web-server CSP and fails on any CSP violation.
- `docs/ctd/web-ui.md` covers the design system and how to add a panel.

## For other lanes
- To add a panel: one file in `js/panels/`, one export line in `js/panels/index.js`, and styles in `css/panels/<id>.css` linked in `index.html`.
  `area: 'nav'` gives a rail item and a drawer; `area: 'dock'` gives a dock.
- Use `ctx.obs.onConnect` / `every` / `on`, and the `ctx.store` keys (`program`, `preview`, `studio`, `scenes`, `stream`, `record`, `stats`).
- PRs written against the old `app.js` / `index.html` (e.g. W2 #69, W10 #68) will conflict. Each needs porting into a
  panel file; the old IDs are kept, so most test selectors carry over.

## Open, not done
- Hub tokens: only the icon values exist in the hub. Any Live/Ingest CSS token file wasn't found to align names with.
- Clicking a scene outside Studio Mode still switches Program, as in OBS. A "lock Program" option is a question for Lucia.
- Settings shows only the Stream tab (W4 adds Output, Audio, Video and Advanced).

## Update (after W8's review and Lucia's notes)
- **Merged and green:** ctd/f7-web is merged in; "CTD OBS Web" CI is green on `ad1958e`. The first run failed while setting up the runner (a 403 from packages.microsoft.com's apt repo) and passed on one re-run.
- **Tokens:** the public names and values are now Relay Pro Max's (W8 Part 3). Text on red fills is void.
- **Accessibility:** W8's axe audit reports 0 serious or critical violations at 390×844 and 1440×900, with no overflow.
- **Added:**
  - Lucia's Scenes hint while live outside Studio Mode (dismissible, remembered);
  - a connection-lost banner, with controls inert until reconnected;
  - "← CTD Relay" in supervised mode;
  - the favicon from the hub's `Icons/OBS/OBS Dark.svg`;
  - `ctx.openPanel`, and a `ui.propertiesForm` placeholder for W6.
- **Tests:** 122 passed, 0 failed. Web-server tests: 16 passed, 0 failed.
- All lanes have the one-pass rebase message (token names, ctx.ui calls).

## Later on 2026-12-16
| PR | What it did | State |
|---|---|---|
| #76, #79 | On air magenta, REC red; PROGRAM neutral until on air; "LIVE ?" / "REC ?" while disconnected; `beforeLeave`, `when`, `drawerSize` for panels | merged |
| #80 | Per-lane files: `js/panels/lanes/wN.js`, `css/lanes/wN.css`, `js/ui/lanes/wN.js`, auto-loaded `test/fake/*.mjs` and `test/suites/*.mjs`. Ended the shared-file conflicts | merged |
| #83 | Escape closes a context menu before the dialog under it; `--color-danger` | merged |
| #86, #90 | Fake plugins add to GetCapabilities; README rule "answer only for what you own, `next(d)` for the rest" | merged |
| #87 | Destructive buttons as outlines (W8) | merged |
| #96 | Supervised mode wears Relay Pro's header and look | merged |
| #98 | Stop-sending confirm warns while Relay is live | merged |
| #99 | Per-output states from GetSupervisedState, in Relay's words | W8 OK; waiting for green |

**#96 details:**
- **Header:** `GET /api/pro/shell` draws Relay's header and menu (CTD OBS current); the live side comes from `/api/pro/status`.
- **Look:** Night/Paper tokens and Space Mono. It is CTD OBS's own implementation of the contract, because of the AGPL vs GPL-2.0 licences.
- **Fixes:** fits at 1280; AA in both themes, with axe in the tests.
- **Wording under `/obs/`:** "Send to Relay" / "Stop sending" / "SENDING".

**Reviews:** W2, W3, W4, W6, W7, W9 and W10 PRs, checked for the shell contract and shared-file edits. Comments are on #66 (W7: the shell must not import from a panel file; the hold copy needs `t()`; reduced motion; W7-only fake data out of core).

**Base branch:** `ctd/f7-web` has been merged into `ctd/main`; UI PRs now target `ctd/main`, and the lanes have been told.
