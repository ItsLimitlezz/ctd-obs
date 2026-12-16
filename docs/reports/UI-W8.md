# UI-W8 report: CTD OBS Web and Relay Pro Max screens (UX and brand)

Lane W8 (UX and brand quality), 2026-12-16. Final at 08:45 UTC. For the CTO, Lucia (merges ctd-obs) and Lester (merges relay-pro `max`).

Juan's bar: *"make sure the UI is clean, makes sense and is easy to use. It must have all the funtionality of obs too.
Also must be on brand".* The checklist is `docs/ctd/web-ui-review.md` (#64).

## Verdict for Juan: ready to show

**CTD OBS Web is ready for Juan.** Every lane is merged into `ctd/f7-web` (6400034).

**Gallery:** `report/ui-gallery-2026-12-16`, `docs/reports/gallery/index.md`. It has 41 screens (69 images) at desktop 1440×900 and phone 390×844, plus 10 images of the Relay Pro Max cards.

| Juan's ask | Verdict | Evidence |
|---|---|---|
| **Clean, makes sense, easy to use** | **Yes** | OBS's layout and words: monitors on top; Scenes · Sources · Audio Mixer · Scene Transitions · Controls docks; CTD panels in a rail. Phone: one column, bottom tab bar, no sideways scroll. axe (WCAG 2.2 AA): 0 serious or critical on every panel and dialog at both sizes. |
| **Live-safe** | **Yes** | Going live confirms with the service name only. Stopping takes a hold or typed STOP. The stream key is masked. Settings, profiles and collections are locked while live. "Edit live" guards the program picture. A lost connection pauses controls and shows "LIVE ?". |
| **On brand** | **Yes** | Night Stage ground and grid, the CTD wordmark, Chakra Petch display type, the stripe once. **Magenta = on air**, red = REC/danger, green = Preview/OK, cyan = focus/selection. Primary buttons on the OBS gradient pass AA (≥ 4.96:1). Destructive buttons are outlines. |
| **All of OBS** | **Nearly** | Every dock, Settings page, Filters, Properties, Transform (on the preview and in the dialog), groups, Studio Mode, Stats, Logs, Outputs, Profiles and Collections, and the right-click menus are in. A few items wait on the CTD OBS plugin or are follow-ups (below). The UI shows each missing item disabled, with the reason. |

### Still behind the plugin (CTD OBS #75 merged; the web side turns on when plugin #81/#82 ship, macOS queued)

- Scene reorder by drag and menu (needs the `SetSceneIndex` hook)
- Scene Transitions: add, remove, rename
- Scene Collections: rename, remove
- Reset outputs

### Not started or follow-ups (none of these block showing Juan)

- **Remux recordings** and the **auto-config bandwidth test**: not started.
- **Audio (W3 follow-up):** lock volume, Hide all, a dB/% switch in Advanced Audio and 24px checkboxes are **built in ctd-obs #102 (W8 OK at 8e3fe1c, waiting to merge)**. Still open: the Advanced Audio rail item has no icon and repeats the mixer button.
- **Rail tidy (W0/W3):** the "Advanced Audio Properties" rail item has a missing icon and a three-line label. It also duplicates the mixer's button; drop one.
- **Relay Pro Max #6** (Lester): when the profile name is unknown, two sentences lose their object ("sends ’s landscape…"). Should-fix.
- **W8 tooling:** `npm run ux` (axe + screenshots) exists but isn't a CI step yet.

### One product with Relay Pro Max (decided by Lester, 08:41)

Under Relay's `/obs/`, CTD OBS Web **follows Relay Pro**:
- Relay's tokens and fonts: Space Mono body text, Chakra Petch headings.
- **Relay Pro's header and menu**, read from `GET /api/pro/shell` (the Studio's `pro-shell.js` pattern; the answer is treated as untrusted, and the page falls back to its own header).

Standalone CTD OBS Web keeps its own look. **Built in ctd-obs #96 (W8 OK at e47383e)**: Relay header and menu, the right LIVE pill in Night and Paper, a fit at 1280 (asserted in tests), and under `/obs/` the copy "Send to Relay" / "Stop sending" with a **SENDING** chip. It's in the gallery under "CTD OBS inside Relay Pro Max". **ctd-obs #98 (merged, W8 OK at 159c6a1)** adds a warning before "Stop sending" while Relay is live. **ctd-obs #99 (open, against ctd/main, W8 OK at ef73836)** shows the plugin's supervised state in the Outputs to Relay card: Sending (magenta), Starting/Reconnecting (amber), Error (red), Stopped/Not set up (neutral), each with a word and a reason line.

W8 acceptance for that PR:
- one header only;
- LIVE/REC and Stream/Record stay visible under the Relay header;
- the "CTD OBS" menu item marked current;
- relative URLs only;
- no horizontal scroll at 390;
- 0 serious axe issues.

Relay #6's missing-name sentences now fall back to "this profile" (Lester, on `max`).

### What W8 did

- Wrote the checklist (#64) and the axe/screenshot audit (#65).
- Reviewed every lane PR, about 35 reviews in total, each with its own test run, axe at every screenshot, and phone and desktop captures.
- Reviewed relay-pro #6, #7, #9 and #10.
- Pushed five gallery rounds.
- Settled on one token set (W0's `tokens.css`, with Relay's names as aliases). Brand calls were confirmed by Lucia.
- Found and got fixed:
  - live shown in red instead of magenta, and PROGRAM magenta while off air;
  - phone overflow while live;
  - text contrast failures on gradients and dim labels;
  - nested-interactive rows and broken listbox ARIA;
  - a duplicate transform editor (W1 versus W9);
  - duplicate Stream/Record/Studio Mode controls;
  - test-fake conflicts between lanes (W3 overriding `SetInputName`);
  - flaky axe checks that audited mid-animation.

---

## History (timestamped updates, newest first)

## Update, 08:00 UTC

**Merged since 07:10:**
- W1 Scenes/Sources (#74) and its follow-up (#89)
- W7 Controls/Transitions/Stats/Logs (#66)
- W9 group editing and lane move (#85, #91)
- W0 capabilities (#86), outline danger button (#87) and fake README (#90)
- W2 follow-up (#88)
- W4 test fix (#92)
- Lucia's proxy as-built (#93)

**Every lane PR is merged except W3 Audio (#67).** It still has a red test (`audio: section loads`, a clash over who owns Settings › Audio with W4), it edits shared files, and it hasn't been pushed since 06:38.

**Gallery round 4** is on `report/ui-gallery-2026-12-16`: 39 screens and 66 images of CTD OBS Web, plus 10 images of the Relay Pro Max R6 cards. New since round 3:
- Stats, Logs, Outputs and Studio settings
- the aligned Studio Mode and the compact Controls dock
- the full source and scene right-click menus
- Properties and Filters opened from those menus
- Relay's "CTD OBS on this server" cards, including the turn-off confirmation

**Relay Pro Max:**
- #6 and #10 have W8 OK. Both are Lester's to merge.
- One new copy bug on #6: when the profile name is unknown, two sentences lose their object ("sends ’s landscape…", "the landscape output feeding and…"). It's posted on the PR as a should-fix.

**Verdict: ready for Juan's first look, with three caveats stated up front.**
1. **Audio Mixer details** (W3) aren't in yet. The base mixer dock works.
2. **Parity gaps that need CTD OBS frontend hooks:** scene reorder by drag, transitions add/remove/rename, and scene collection rename/remove. The UI shows these disabled, with the reason.
3. **Not started:** remux and the auto-config bandwidth test.

Clean and easy to use: **yes**. Every panel follows OBS's layout and wording, works on a phone, passes axe with 0 serious findings, and has the live-safety confirmations.

On brand: **yes**. The page uses the Night Stage ground, wordmark, Chakra Petch, magenta for on air, red for REC, green for Preview, and primary buttons that pass AA.

## Update, 07:10 UTC

**Merged since 06:35:** W2 Filters (#69), W6 Properties (#72), W9 live chip (#81) and groups (#85), W10 Outputs to Relay (#84), W4 lane move (#82), W0 Esc/danger alias (#83). All of them had W8 OK.

**Gallery round 3** is on `report/ui-gallery-2026-12-16`: 33 screens and 56 images, including the Filters window with live preview and the properties form.

| Open PR | Lane | W8 |
|---|---|---|
| #74 | W1 Scenes/Sources | **OK** at f6665e9: one transform editor (W9's), 0 serious, drill-down menus on phone. Should-fix: names truncate in the 1440 Sources dock; the PROGRAM and PREVIEW pills stack. |
| #66 | W7 Controls/Transitions/Stats/Logs | **Blocked**: edits shared files (components, overlay, topbar, obs-state, fake-obs, run.mjs) and W4's fake. Studio Mode: Program 60px below Preview, Controls dock clipped at the top, duplicate Stream/Record/Studio Mode controls. |
| #67 | W3 Audio | **Blocked**: red test `audio: section loads` (Settings › Audio ownership with W4); shared files. No new push since 06:38. |

**Brand decisions settled:** Preview stays **green** (Lucia, per Juan's brief and the tally convention). The colour set is green Preview/OK, magenta on air, red REC/danger, cyan focus/selection. The shell's primary button (white on `#087a96 → #c2008c`) passes AA at ≥ 4.96:1.

**One nit to raise with W0:** the shell's `btn-danger` is now a filled red button (the Filters window's Remove). Checklist U-5 asks for destructive actions as danger-coloured text or outline, never a filled red button next to a primary. This is low priority.

**Verdict for Juan:** close. W1 is approved, so what remains is W7 and W3, plus the frontend-hook parity rows (scene reorder, transitions add/remove/rename, collection rename/remove), remux and the bandwidth test.

## Update, 06:35 UTC (supersedes the 05:50 status below where they differ)

**Verdict: still "not yet", but much closer.** On brand is now **yes** for everything merged:
- on air is magenta, REC is red, PROGRAM is neutral off air;
- Night tokens, the wordmark, Chakra Petch, the grid and the stripe;
- primaries pass AA on the darker gradient.

The remaining gaps are the open panels (W1, W3, W7) and the parity rows that need CTD OBS frontend hooks.

**Gallery for Juan:** branch `report/ui-gallery-2026-12-16`, `docs/reports/gallery/index.md`. Round 2 has 30 screens (51 images) after W0, W4, W9 and W10. Round 3 follows the remaining merges.

| PR | Lane | State | W8 |
|---|---|---|---|
| #71 #76 #79 #80 #83 | W0 shell, follow-ups, lane split, Esc fix | merged | OK |
| #70 #82 | W4 Settings, Profiles, Collections | merged | OK |
| #73 | W9 transforms | merged | OK |
| #68 #77 | W10 CTD panels | merged | OK |
| #72 | W6 Properties | open | **OK** (0 serious; picker ARIA fixed) |
| #69 | W2 Filters | open | **OK** (0 serious; ~16 lines in shared files: merge order with #80/#74) |
| #81 | W9 live chip + dialog axe | open | **OK** |
| #74 | W1 Scenes/Sources | open | axe clean; **blocking: shared files after #80**; source names truncate; PROGRAM pill wraps |
| #66 | W7 Controls/Transitions/Stats/Logs | open | axe clean; **blocking: shared files**; Preview/Program misaligned, docks clipped at the top, duplicate Stream/Record/Studio Mode controls |
| #67 | W3 Audio | open | axe clean; **blocking: red test `audio: section loads`** (Settings › Audio ownership with W4); shared files |
| relay-pro #6 | R6 cards | open | **OK**: confirms before turning off/restarting while sending; nav "CTD OBS"; auto go-live off by default |
| relay-pro #10 | R2 /obs/ proxy | open | **OK**: branded answer pages |
| relay-pro #7 #8 | R1, R5 | merged | n/a (no UI) |

**Parity changes since 05:50:**
- Now ☑ through W4 and W5:
  - Settings: all 7 pages, with named services.
  - Profile: duplicate, rename, import and export.
  - Scene Collection: duplicate, import and export.
  - Groups: CreateGroup and Ungroup.
  - Source options: item show/hide transitions, scale filter, blending method, colour tags, deinterlace.
  - Missing files, the redacted current log, and the recordings list.
- Still ☐, needing CTD OBS frontend hooks: scene reorder, transitions add/remove/rename, scene collection rename/remove. The plugin requests exist but answer an error until the hooks land.
- Not started: remux, the auto-config bandwidth test.

**Open brand question (W0):** `--color-preview` is green. I've proposed cyan, so the set reads cyan = next, magenta = on air, red = recording.

**Audit hardening:** my axe preload now waits for animations to settle. Several earlier contrast hits (about 1:1 modal titles) were modals caught mid-fade, not real defects.

## Ready for Juan? (05:50)

**Not yet. It's close on clean and easy, and one round of CSS away from on brand. Full OBS parity is not there yet.**

- **Clean / makes sense / easy:** **yes, per panel.** Every lane PR reads like OBS, uses OBS words, works on a phone
  without sideways scroll (except the W0 top bar while live), and does the live-safety basics right: confirm before
  going live, hold to stop, stream key hidden, settings locked while live.
- **On brand:** **partly.** W0's shell puts the real wordmark, Chakra Petch, the void grid and the stripe on the page.
  Two things are still wrong:
  - On air is shown in **red, not magenta**, in W0 and W7, and in green in W10.
  - Each panel lane still uses its own colour variables instead of W0's tokens.

  Both are CSS-only fixes, listed below.
- **All of OBS:** **no, about 60% of the parity rows are covered by open PRs.** Not yet:
  - **W1** (scenes and sources editing, transforms on the preview, the whole Sources context menu) has no PR yet.
  - **The W5 vendor requests** are missing, so these rows can't be done: groups, scene reorder, transitions
    add/remove, colour tags, deinterlace/scale filtering, profile/collection rename/duplicate/import/export, named
    stream services, and the recordings list/remux.

Once W1 lands, the W5 requests land, and the blocking items below are fixed, I'd put it in front of Juan.

## What W8 delivered

| Item | Where | State |
|---|---|---|
| Parity + UX/brand acceptance checklist | `docs/ctd/web-ui-review.md` (#64) | merged; sent to W0–W7 and Lucia |
| axe-core + screenshot audit (390×844, 1440×900; `npm run ux`, `--strict`) | `server/web/test/ux-audit.mjs` (#65) | merged |
| Reviews with screenshots + axe on every lane PR | ctd-obs #66 #67 #68 #69 #70 #71 #72 | posted |
| Relay Pro Max reviews | relay-pro #6 #7 #9 #10 | posted |
| Shared-token proposal (CTD OBS Web ↔ Relay) | checklist Part 3, plus W0 review item 8 | proposed |

Method for every review: check out the branch, run its own Playwright tests against `fake-obs.mjs`, and run axe-core
(WCAG 2.2 A/AA) at every screenshot the lane's test takes (injected with a preload, so nothing was added to the lane's
code). Also checked: horizontal scroll, targets under 24px, and the fonts actually rendered. Relay was run locally with
throwaway data and a mocked `/api/obs/server`. Nothing was streamed anywhere.

## Review results (ctd-obs, base `ctd/f7-web`, merged into `ctd/main` on 2026-12-16; new UI PRs target `ctd/main`)

| PR | Lane | Tests | axe serious/critical | Blocking from W8 | Main should-fix |
|---|---|---|---|---|---|
| #71 | W0 shell + design system | 102 ok | 1 critical (splitters missing `aria-valuenow`), 1 serious (PROGRAM pill 3.8:1) | live = red not magenta; phone top bar scrolls sideways while live; the two axe items | name the service in "Go live?"; white text on the OBS gradient; align token values with Relay |
| #66 | W7 controls/transitions/stats/logs | 129 ok | 0 | none | program/preview red/green all the time (magenta = on air only); own token names |
| #67 | W3 audio | 119 ok | 0 | none | `#0b8fb0` used as the interactive accent; native checkbox/range render light |
| #68 | W10 CTD panels | 77 ok | 0 | none | "On air" in green; white text on gradient; stripe on every card; toast overlap on phone |
| #69 | W2 filters | 130 ok | 2 serious (`nested-interactive` on filter rows; Remove 4.3:1) | the two axe items | duplicate Remove affordance; no preview on phone |
| #70 | W4 settings/profiles/collections | 110 ok | 0 | none | move `--w4-*` onto W0 tokens; 22px checkboxes |
| #72 | W6 properties form | 262 ok | 1 serious (dim labels 2.76:1) | the contrast item | white text on gradient OK button; 20px checkboxes |

**Cross-cutting (sent to W0 and all lanes):**

1. **One meaning per colour:**
   - magenta = on air (LIVE, the program frame while streaming);
   - `--color-rec` = REC;
   - a separate danger red for destructive actions;
   - cyan = focus, selection and primary.

   Today red means live, program and danger at once.
2. **Text on the OBS gradient fails AA** at the cyan end (3.6:1). Several primaries use it (W0 "Go live", W10 "Pair",
   W6 OK). axe can't see gradient contrast, so this needs eyes. Use the gradient as a border or underline, or put void
   text on cyan.
3. **Tokens:** use W0's `css/tokens.css` names and no raw hex or `font-family` in panel CSS. I corrected my own earlier
   advice to match: W0's `--color-*` names win for CTD OBS Web.
4. Checkboxes at 20–22px across W3, W4, W6, W7 (WCAG 2.5.8 wants 24).

## Relay Pro Max (relay-pro, base `max`)

| PR | What | W8 result |
|---|---|---|
| #6 R6 dashboard + settings card | On-brand (Night tokens, Chakra Petch, status shown three ways), 0 new axe violations | should-fix: confirm before switching CTD OBS **off** or **restarting** while it's sending; phone card header crowded; nav label "OBS" → "CTD OBS" |
| #10 R2 /obs/ proxy | The error pages ("CTD OBS is turned off" …) are unbranded system-ui pages | should-fix: inline Night CSS given in the review (contrast checked) |
| #7 R1, #9 R3 | No screens; the user-facing strings are clear | ✓ |

**One product:** Relay's `styles.css` and W0's `tokens.css` use the same Night palette under different names, and a
few values differ (surface `#08111a` vs `#0a1018`, ink `#f2fbff` vs `#e9f2fa`). Proposal:
- align W0's values to Relay's/the hub's;
- add an alias block so shared CSS works in both;
- use the same header pattern: wordmark left, status chips, then actions, plus a "← CTD Relay" link in CTD OBS Web
  when it runs under `/obs/`.

One open decision for Lester: Relay's body font is Space Mono, while this brief says mono for numbers only. CTD OBS Web
uses system sans, mono for numbers only.

## Parity checklist status (Part 1 of the review doc)

☑ done in an open PR · ◐ partial · ☐ not started · — not on a server (explained in the UI)

| Area | ☑ | ◐ | ☐ | — | Notes |
|---|---|---|---|---|---|
| Docks (D-1..D-12) | D-5, D-7, D-8, D-11 | D-6, D-12, D-1/D-3 (W0 read-only lists) | D-2, D-4, D-9 | D-10 | Scenes/Sources editing waits on W1; media controls (D-9) not seen yet |
| Preview/program (P-1..P-7) | P-1, P-2, P-3 | — | P-4, P-5, P-6, P-7 | — | on-preview transform editing (P-4) is W1, the biggest gap |
| File / Edit / View menus | M-E3, M-E8, M-F6, M-V5 | M-V2 | M-E1, M-E2, M-E4..E7, M-F1, M-F2, M-V1, M-V4 | M-F4, M-F5 | Undo/redo, copy/paste sources: W1 |
| Profile / Scene Collection | M-P1, M-P2, M-C1, M-C2 | — | M-P3, M-P4, M-C3, M-C4, M-C5 | — | the ☐ rows need W5 vendor requests |
| Tools / Help | M-H2 | M-T6, M-H5 | M-T1, M-T2, M-H1 | M-T3, M-T4, M-T5, M-H3, M-H4 | |
| Windows (W-1..W-21) | W-3, W-5, W-9, W-10, W-12, W-21 | W-1, W-2, W-6, W-8 | W-4, W-7, W-11, W-15..W-20 | W-13, W-14 | W-2 custom server only (no named services yet) |
| Context menus | C-S2, C-S15, C-A1, C-A3..A5 | C-SC3, C-A2 | C-SC1/2/5..8, C-S1, C-S3..S11, C-S13, C-S16..S19, C-T1, C-T2 | C-SC4, C-S12, C-S14, C-A6 | almost all Scenes/Sources menu rows are W1 |

## Remaining gaps (in priority order)

1. **W1 has no PR yet**: scenes/sources editing, transforms on the preview, Edit Transform, the Sources and Scenes
   context menus, copy/paste, groups, multi-select. This is the largest block of "all of OBS".
2. **W5 vendor requests** needed for the ☐ rows above (list in the review doc and in my message to W5).
3. **Brand fixes before Juan sees it:** magenta for on air (W0, W7, W10); all panels on W0 tokens; no white text on
   the gradient.
4. **Blocking a11y:** W0's splitter ARIA and PROGRAM pill contrast; W2's nested-interactive filter rows and Remove
   contrast; W6's dim label contrast.
5. **Phone while live:** the W0 top bar overflows (555px at 390).
6. Not seen yet: media controls (D-9), multiview (P-7), output timer (M-T2), the recordings list (M-F1).
7. Relay #6: confirmations before CTD OBS off/restart while sending. Relay #10: branded error pages.

## Before / after

| | Before (`ctd/f7-web` at the start of the day) | After (W0 #71 + lane PRs) |
|---|---|---|
| Brand | Space Mono everywhere, `#0b0d12`/`#22d3ee`/`#e879f9`, typed "CTD OBS Web" | the real CTD wordmark, Chakra Petch display, Night void + 64px grid, the stripe once, OBS gradient on the primary action |
| Layout | one long column of cards; docks in no OBS order | OBS layout: monitors on top, Scenes · Sources · Audio Mixer · Scene Transitions · Controls docks; a rail for CTD panels; phone tab bar |
| Phone | page 408px wide at 390 (Feeds table) | no sideways scroll except the live top bar (555px, flagged) |
| axe | Stop streaming 3.8:1, Stop recording 2.8:1, no h1 | lanes at 0 serious except the listed items |
| Live safety | Start had no confirmation; Stop used a native `confirm()` | "Go live?" dialog; hold-to-stop (W7); settings and profile switching locked while live (W4) |
| Status | colour only (red/orange buttons, green "LIVE" text) | dot/diamond/triangle + words + colour on every chip (W7, W10, Relay) |

Screenshots (fake data only, deviceScaleFactor 1):
- before: [desktop live](ui-w8/before-desktop-live.png), [phone](ui-w8/before-phone-main.png)
- after W0: [desktop live](ui-w8/after-w0-desktop-live.png), [phone live](ui-w8/after-w0-phone-live.png) (shows the
  red LIVE and the overflow still to fix), [phone "Go live?"](ui-w8/after-w0-phone-confirm.png)

No addresses, keys, tokens, pairing codes or emails appear in this report or its screenshots (the fake uses
`example.invalid` names; the stream key is masked; W10 masks the pairing code).
