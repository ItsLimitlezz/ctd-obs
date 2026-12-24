# CTD OBS Web: UI architecture and design system

How the CTD OBS Web page (`server/web/`) is built, and how to add a panel. Every UI lane reads this first.
The page is plain HTML, CSS and ES modules, with **no build step**. It speaks obs-websocket 5 over `ws`, which sits
next to the page (`/ws`, or `/obs/ws` in supervised mode), plus the CTD plugin's vendor requests (`vendorName: "ctd"`).

## Files

```
server/web/
  index.html            the shell's static frame (top bar, sign-in, #app, #toast, #layers)
  assets/               ctd-wordmark.svg (from the hub's Logo/White.svg), fonts/ (Chakra Petch, OFL)
  css/tokens.css        design tokens: the only place for raw colours, sizes and durations
  css/base.css          reset, the Night Stage ground (void, grid, stripe), type, focus
  css/components.css    styles for js/ui/*
  css/shell.css         top bar, rail, dock grid, phone tab bar
  css/panels/<x>.css    panel styles (tokens only); link new files in index.html
  js/app.js             wiring only
  js/core/              obsws.js (protocol), connection.js (ctx.obs), auth.js (sign-in), store.js,
                        obs-state.js (shared OBS state), i18n.js (t), format.js
  js/ui/                the component library (ctx.ui), exported from js/ui/index.js
  js/shell/             shell.js (places panels), topbar.js, layout.js (splitters), context.js (ctx)
  js/panels/<x>.js      one file per panel
  js/panels/index.js    the registry: one line per panel
  test/run.mjs          Playwright end to end against test/fake-obs.mjs (and a real server with --url)
```

**URLs are always relative** (`css/…`, `assets/…`, `config.json`, `new URL('ws', location.href)`), so the page works at
`/` and under `/obs/` (supervised mode). Never write a leading `/`.

**The CSP is strict** (`default-src 'self'`, `style-src 'self'`): there are no inline `<style>` or `style="…"`
attributes, and no external fonts or CDNs. Setting `el.style.x = …` from JS is fine. The supervised test fails on any
CSP violation.

## Adding a panel

1. Create `js/panels/<id>.js`:

   ```js
   export const panel = {
     id: 'filters',          // unique; also its export name in index.js
     title: 'Filters',       // OBS vocabulary
     shortTitle: 'Filters',  // optional: phone tab label
     icon: 'filters',        // a name from js/ui/icons.js (add one there if needed)
     area: 'nav',            // 'center' | 'dock' | 'nav' (see below)
     order: 20,              // position in its area
     grow: 1,                // dock only: its starting share of the dock row
     mount(el, { obs, store, ui, t, open }) { /* build into el */ },
     unmount() {},           // optional; ctx subscriptions are cleaned up for you
     beforeLeave() {},       // nav only, optional: resolve false to keep the drawer open (unapplied changes)
     drawerSize: 'wide',     // nav only, optional: a wide drawer (min(1040px, 100vw)), e.g. Settings
     when(store) {},         // nav only, optional: false hides the panel's rail/More entry (re-checked on
                             // supervised/connection changes), e.g. store => store.get('supervised')
   };
   ```

2. **Register it in your lane's own file**, `js/panels/lanes/w<N>.js`, with one line:
   `export { panel as filters } from '../filters.js';`. Never edit `js/panels/index.js`, which just collects the lane files.
3. **Styles** go in `css/lanes/w<N>.css`, which is already linked in `index.html`. Write the rules there, or
   `@import url('../panels/<id>.css');` from it. Tokens only. Don't add `<link>` tags to `index.html`.
4. **New `ctx.ui` helpers** go in `js/ui/lanes/w<N>.js` (`export { thing } from '../thing.js';`); `js/ui/index.js` re-exports
   every lane file.
5. **Mock requests** go in your own `test/fake/w<N>-<topic>.mjs`, which is auto-loaded (see `test/fake/README.md`). Don't edit
   `fake-obs.mjs`.
6. **Tests** go in your own `test/suites/w<N>-<topic>.mjs`, which is auto-run with a fresh signed-in page (see
   `test/suites/README.md`). Don't edit `run.mjs`. Cover desktop (1440×900) and `phone()` (390×844).

**Rule: a lane edits only its own files plus its lane files. Shared files (`index.html`, `app.js`, `js/panels/index.js`,
`js/ui/index.js`, `fake-obs.mjs`, `run.mjs`, tokens and components) change only through W0.** If you need a shared change, ask W0.

### Areas

| area | desktop | phone | lifetime |
|---|---|---|---|
| `center` | the monitor area (Program/Preview) | top of the column, always visible | always mounted |
| `dock` | the bottom dock row, resizable, with the layout remembered | Scenes, Sources, Mixer and Controls are tabs; any other dock goes under **More** | always mounted |
| `nav` | an item in the side rail that opens a **drawer** | listed under **More**; the drawer is full screen | mounted on open, unmounted on close |

Advanced settings belong in `nav` drawers. What a broadcaster needs at a glance mid-show (Program/Preview, Scenes,
Sources, Mixer, Go Live/Record) stays on the main screen.

### ctx

- **`ctx.obs`** survives reconnects:
  - `call(type, data)` sends a request and resolves with `responseData`.
  - `vendor(type, data)` sends a CTD plugin request.
  - `batch([{ requestType, requestData }], { haltOnFailure })` sends one RequestBatch and resolves with `[{ requestType, ok, data, error }]`.
  - `on(event, fn)` subscribes to an obs-websocket event or to `'ctd:<Event>'`, plus `'@connected'` / `'@disconnected'`.
  - `onConnect(fn)` runs fn now if connected, and again after every reconnect. Load your data here.
  - `every(ms, fn)` polls, but only while connected and while the tab is visible.
  - `connected` is a boolean.
- **`ctx.store`**: `get(key)`, `set(key, v)`, `patch(key, partial)`, `on(key, fn)` (fn runs now and on every change).
  `js/core/obs-state.js` keeps these shared keys current, so read them instead of asking OBS again:
  - `studio`, `program`, `preview`, `scenes` (top scene first);
  - `stream` `{active, reconnecting, timecode, kbps, skipped, total}`, `record` `{active, paused, timecode, bytes}`, `replay` `{active}`;
  - `stats` (GetStats), `connection` (`connecting|connected|reconnecting|offline`), `supervised`.
- **`ctx.ui`** is the component library (below).
- **`ctx.t(text, vars)`**: every visible string goes through it. The key is the English text, and `{name}` placeholders are filled from `vars`.
- **`ctx.open(panelId)`** (alias `ctx.openPanel`) opens another panel: a nav panel opens its drawer, a dock gets focus (or its tab on phones).

Everything subscribed through ctx is undone when the panel unmounts, so a panel normally needs no `unmount`.

### Properties forms

Source, filter and transition property forms all render from one shared `js/ui/properties-form.js` (lane W6), driven
by the plugin vendor request `GetPropertiesSchema` (lane W5). It is exported as `ctx.ui.propertiesForm`; until W6 lands it is a placeholder that shows an empty state. Don't hand-build property forms in a panel.

### Settings tabs

`js/panels/settings.js` holds a `ui.tabs` with **Stream** today. Output, Audio, Video and Advanced are added there as
tabs. A tab appears only once it fully works: never show a broken control.

## Components (`ctx.ui`)

| function | what it is |
|---|---|
| `h(tag, attrs, ...children)` | builds DOM; text always goes in as text, never as HTML. `on<event>` attrs become listeners |
| `icon(name, { size, label })` | inline SVG icon (`iconNames()` lists them) |
| `button({ label, variant, size, icon, onclick, id, tip })` | variant: `primary` (OBS gradient), `secondary`, `ghost`, `danger` |
| `iconButton({ icon, label, onclick, pressed })` | icon only; `label` becomes the aria-label and the tooltip |
| `toggle({ id, label, checked, onchange })` | a switch backed by a real checkbox (`role=switch`) |
| `slider({ label, min, max, step, value, oninput })` | `<input type=range>` |
| `select({ id, label, options, value, onchange })`, `setOptions(el, options, value)` | native select |
| `textInput({...})`, `numberInput({ ..., unit })` | inputs (numbers use the mono face) |
| `secretInput({ id, label, value })` → `{ el, input }` | masked, with Show/Hide. For stream keys and passwords |
| `field({ label, hint, control })` | label + control + hint, wired for assistive tech |
| `tabs({ tabs: [{ id, label, render(el) }] })` → `{ el, show }` | ARIA tabs, arrow keys; a tab renders when first shown |
| `list({ id, key, render, rowAttrs, onActivate, onReorder, menu, empty })` → `{ el, update(items) }` | dock list: drag handle (mouse/pen/touch) and Alt+↑/↓ reorder, context menu, arrow-key focus |
| `contextMenu(el, () => items)`, `openMenu(items, {x,y})` | right-click, long press (500 ms), ContextMenu key or Shift+F10. Items: `{ label, icon, onselect, danger, disabled, checked }` or `'-'` |
| `modal({ title, body, actions, size })` | focus-trapped; Escape closes it |
| `confirm({ title, text, confirmLabel, danger })` → `Promise<boolean>` | **Cancel has the focus**, so Enter can't confirm by accident |
| `drawer({ title, mount })` | side sheet (the shell uses it for nav panels) |
| `toast(text, 'info'\|'ok'\|'error')`, `attempt(fn, what)` | `attempt` turns a failed request into an error toast |
| `statusPill(kind, text)` | **colour + icon + word**: `live`, `rec`, `paused`, `preview`, `program`, `ok`, `warn`, `error`, `idle`, `info` |
| `badge(text, tone)` | counts and tags |
| `meter({ label })` → `{ el, set(inputLevelsMul) }` | -60…0 dB with OBS's zones |
| `empty({ icon, title, text, action })`, `skeleton({ lines })` | empty states and loading |
| tooltips | any `data-tip="…"` attribute (hover and keyboard focus) |
| `shortcuts.add({ key, label, run, when, group, display })` | listed in the `?` overlay |

## Design system: CTD Night Stage

All of it lives in `css/tokens.css`.

### Token names for panel CSS

**Panel CSS uses these names only, with no hex values and no `font-family`.** They are the same names and values as Relay
Pro Max (W8's `docs/ctd/web-ui-review.md` Part 3), so `/obs/` inside Relay looks like one product.

| group | tokens |
|---|---|
| ground | `--bg` (void #04070c) · `--bg-elev` (docks) · `--bg-elev-2` (rows, inputs, grid lines) · `--bg-hover` |
| lines | `--border` (decorative only) · `--border-strong` · `--border-control` (input and button outlines, ≥ 3:1) |
| text | `--text` (ink) · `--text-muted` · `--text-faint` (the floor for any text) |
| accents | `--accent` (cyan: focus, selection) · `--accent-fg` (void: text on any bright fill) · `--accent-soft` · `--magenta` |
| status | `--on-air` (= `--magenta`: LIVE, PROGRAM) · `--rec` (REC: red) · `--success` (PREVIEW, OK) · `--warn` · `--danger`, `--danger-soft` (destructive, errors, muted) |
| brand | `--brand-from` · `--brand-to` · `--brand-gradient` (OBS #0B8FB0 → #C2008C: the "OBS" in the wordmark, accents) · `--brand-gradient-strong` (button fills under white text: the start darkened to #087a96 for AA) |
| type | `--font-display` (Chakra Petch, bundled) · `--font-body` · `--font-num` (numbers, timecode and stats only) |
| shape | `--radius`, `--radius-2`, `--radius-3`, `--radius-pill` · space `--space-1…8` (4 px steps) · `--touch` (44 px) |
| depth | `--shadow-1…3` · `--glow-accent` · `--glow-live` · `--focus-ring` |
| motion | `--dur-fast/med/slow` · `--ease` (all 0 under `prefers-reduced-motion`) |
| type scale | `--text-xs/sm/md/lg/xl/2xl` · `--weight-regular/medium/bold` |

`tokens.css` also defines `--color-*` aliases, which the component CSS uses internally. Prefer the names above in
new code.

### Rules

- **Ground:**
  - void, with a faint grid in `--bg-elev-2` every 64 px;
  - the skewed **cyan / ink / magenta** stripe, drawn once at the top right of the page.
- **Text on bright fills** (red, green, cyan) is `--accent-fg` (void). Ink on red is only 3.4:1.
- **Status** is always shown three ways, as colour + icon + word (`ui.statusPill`):
  - LIVE: solid **magenta** with void text and a pulsing icon. On air is magenta (hub CONVENTIONS: "live scene in magenta"; Lucia, 2026-12-16).
  - PROGRAM: neutral (ink on void) while not streaming, magenta while on air (the shell sets `body.on-air`;
    style on-air variants as `.on-air <selector>`). The Program monitor frame and Program scene row follow it.
  - Connection lost: LIVE/REC turn into dashed "LIVE ?" / "REC ?" pills (`statusPill('unknown', …)`), never a stale count.
  - REC: red (the OBS mark's record dot).
  - Errors and destructive actions: `--danger` red, never magenta.
  - PREVIEW: green.
  - Warnings: amber.
- **Type:**
  - display: **Chakra Petch** (headings, pills, output buttons, tabs);
  - body: `--font-body`;
  - `--font-num` only for numbers, timecode and stats (`.num`, `code`).
- **Touch targets:** 44 px. Compact buttons grow to 44 px on coarse pointers, and the phone test checks every visible control.
- **Focus:** a visible cyan ring (`--focus-ring`) on `:focus-visible`.
- **Checks:** `node test/ux-audit.mjs` (W8's axe-core audit) must report 0 serious or critical violations.

## UX rules

- Use OBS vocabulary (Scenes, Sources, Audio Mixer, Scene Transitions, Controls, Studio Mode, Start streaming…).
- **Nothing can cut the show by accident:**
  - Start streaming and Stop streaming always confirm, as does Stop recording.
  - Destructive actions use `confirm({ danger: true })`.
  - While an output is live and Studio Mode is off, the Scenes dock shows a dismissible hint that a click goes straight to Program.
  - When the connection drops, a banner appears and every control is paused (`inert`) until the page reconnects by itself.
  - Single-key shortcuts never change Program or stop an output. The 1–9 keys put a scene on **Preview**, and only in Studio Mode.
- Context menus mirror OBS's, and lists reorder by drag and drop.
- Never show a broken control: hide a feature that is missing (no plugin, an unsupported request) and say why in an `empty` state.
- Secrets: stream keys are always masked (`secretInput`). Never put keys, passwords, pairing codes, server addresses or emails in logs, toasts, URLs, screenshots or tests that stream to a real audience.

## Layout

- **Desktop:** top bar, side rail (nav panels), the centre (Program, or Preview | Transition | Program in Studio Mode) and the dock row. The dock row's height and each dock's width are draggable. Splitters are keyboard accessible, double-click resets them, and the layout is saved in `localStorage` (`ctd-obs-web.layout`).
- **Phone (≤ 720 px):**
  - one column: top bar, Program, then the active dock;
  - a bottom tab bar: Scenes · Sources · Mixer · Controls · More;
  - drawers open full screen.
- **`?`** opens the keyboard shortcuts overlay, which also carries the GPL notice and source link.

## Testing

`cd server/web/test && npm ci && node run.mjs` runs:

- the page against the fake obs-websocket at 1440×900 and 390×844;
- supervised mode under `/obs/` behind a signing proxy, with the real `server/web-server` and its CSP.

It writes `out-desktop.png` and `out-phone.png` (gitignored). `node run.mjs --url … --password …` runs against a real
server. Every panel needs checks there. Tests never stream to a real audience.

## Supervised mode: Relay Pro's header and look

Under Relay Max (`config.json` → `supervised: true`, served at `/obs/`), CTD OBS Web wears Relay Pro's header,
menu and look, so `/obs/` and Relay's pages read as one product. Standalone CTD OBS Web (its own port) is unchanged.

- **Opening:** the server marks `index.html` with `<html data-by-relay>` and hides `[data-standalone]` (header, sign-in
  form, footer) in the HTML itself. Until `config.json` has answered, the page only says "Opening video…": no sign-in
  form and no "CTD OBS", also when a stylesheet is lost. `html.supervised` is set by the page's scripts once
  `config.json` said so, and `body.signed-in` once OBS is there; Relay's Studio waits for those two, so their meaning
  stays. Only a 404 on `config.json` means standalone (on a marked page not even that); any other failure is asked
  again every 2 s. `js/boot.js` loads the page again when one of its scripts or stylesheets can't be loaded, once that
  file answers again.
- **Shell:** `js/shell/relay-shell.js` asks `GET /api/pro/shell`, at the origin's root and with Relay's session cookie
  (CTD OBS Web's server never sees it). The contract is Relay-Pro `docs/relay-pro/STUDIO.md` → "One interface".
- **Header:** with an answer, the page draws Relay's header: brand, the menu (`obs` marked current), the account menu
  with Log out, and the live side (profile switcher, live pills, pairing banner) from `GET /api/pro/status`. The live
  side is polled every `live.everyMs` while the tab is visible. Our own bar stays under it, with Start
  streaming/recording, stats and connection, and without our wordmark.
- **Same words and sizes as Relay's pages:** the pills are in Relay's order (live summary, TEST MODE, VIDEO, stream
  status, account) and heights (pills 32 px, profile button 34, account button 36), and follow Relay's rules for
  narrow screens (≤ 480 px: "TEST", no brand text; ≤ 380 px: no timer).
  - **TEST MODE** is Relay's orange pill with its flask and explanation.
  - **VIDEO** is Relay's Video chip, from `video` in the status answer: `{ label, tone, pulse, quiet }`, `label` one
    of Running, Starting, Restarting, Stopped, Problem. Anything else, or no `video`, shows no chip. A `quiet` chip
    steps back at ≤ 900 px, where the others show only the word VIDEO. It is a link only when Relay sends `href`.
  - **Tab:** the title is "<page> · <product>" ("OBS · Relay Max") once the shell answered, and the icon is
    Relay's `/favicon.svg`.
  - **Footer:** Relay's version line ("Relay Max v… · build … · API …", the build linked to its commit), then the
    engine's licence line with the link to licences and source. It is under the page; on a phone it ends above the
    tab bar.
- **Overlays** (`js/core/relay-overlays.js`, `js/panels/overlay-sources.js`): when the shell answer has
  `videoOverlays: { path }`, Add source starts with **Overlay ▸**, the overlays made in the same app by name.
  - `GET <path>` → `{ overlays: [{ id, name, width, height, updatedAt }] }`. One click sends
    `POST <path>/<id>/add` with `{ scene }` and Relay's CSRF token (`csrfToken` from `GET /api/auth/me`, in
    `x-csrf-token`); Relay answers `{ result: "added" | "already", scene, source }`.
  - Relay makes the browser source, marks it with `relay_overlay_id` and keeps its address right. The page never
    creates it and never sees or writes an address. A refusal (`{ error, code }`) is shown in Relay's words, as text.
  - Properties of a source with `relay_overlay_id` name the overlay, leave the address fields out, and Defaults
    leaves the mark and the address alone.
  - `/obs/#add-overlay=<id>` (Relay's Overlays page links here) asks which scene, the one being edited first, then
    adds it. The hash is cleared as soon as it is read.
  - **The engine's Overlay source** (kind `ctd_overlay_source`, supervised mode; the plugin's `docs/supervised.md`,
    section 9). When the engine has the kind, Relay's `add` makes one of those instead of a browser source; the page
    still adds through Relay and still creates nothing itself. The kind is that same **Overlay ▸** entry: it is never
    listed a second time, never under Browser or More. Only when the engine has the kind and Relay announces no
    `videoOverlays` does **Overlay** stand at the top of Add source by itself (its Properties list the overlays).
  - A row of that kind reads "Overlay", and "Overlay · <the overlay's name>" when the source's own name doesn't have it (vendor `GetOverlayState`; an engine that can't say:
    `overlay_name` from the settings). A pill says what a person has to see to, with the engine's sentence as its
    tooltip: **Deleted**, **Problem**, **No overlay chosen**. Waiting for Relay or opening the page shows no pill.
    The row follows the event `OverlayStateChanged` and `InputSettingsChanged`.
  - Its Properties are the engine's own (the overlays by name, the canvases when there are several, a status line):
    no note, no address fields; Defaults leaves `overlay_id`, `canvas` and `overlay_name` alone.
  - With an engine from before the kind, or a Relay that still makes browser sources, everything above this point is
    as it was; nothing converts a marked browser source.
  - Without `videoOverlays` (or with a path that isn't same-origin) none of this shows.
  - "Make or edit overlays…" goes to the item with id `overlays` in the shell answer's `files` (the tabs of Relay Max's
    Library), or in `nav` (a Relay from before the Library). With neither, the entry isn't there.
- **Embedded** (`/obs/?embed=1`, `js/core/embed.js`): the page as one part of a page of Relay's, in a frame of the same
  origin. It draws no header, banners or footer of Relay's and fills its window; everything else is the same, the
  confirms included. A link that leaves the page leaves in the window around the frame. The page around it shows the
  footer's licence line, which is also in the page's keyboard help. Only supervised mode: Relay Max's server for the
  page sends `frame-ancestors 'self'`, while the standalone server forbids frames and the page ignores the parameter.
- **Room for the picture** (`css/panels/supervised.css`, supervised only): the page is one part of a page of Relay's, so
  its window is low. At 1440×900 the Program picture is at least 760×428 (`test/suites/x-roomy.mjs` measures it).
  - One row over the picture: the pill, the scene, and Snap, Edit live and Edit transform. Why a scene on Program is
    read-only is Edit live's tooltip (and still read out). On a narrow monitor Edit transform is only in the menu at the
    left. Phones keep the controls under the picture.
  - The docks are 236 to 300 px high, by the window's height; a height someone dragged stays.
  - Sources is wider than Scenes. In a narrow list PROGRAM is its sign beside the name (the word is still read out), and
    a hidden source has no "Hidden" pill: its name and eye are crossed out. The lists' buttons stay in one row.
  - The mixer's buttons (layout, Hide all, Show all, Advanced Audio Properties) are in the "…" menu in its title row, and
    a strip has its name, level and Mute in one row when the dock is wide enough.
  - The Scenes dock's "a click goes straight to Program" note is never shown (the engine always sends), and Quick
    Transitions appear with Studio Mode.
  - The Program pill says PROGRAM, not SENDING: neutral until Relay says the show is live, then magenta, as is the
    picture's frame. It warns with RECONNECTING, or NOT SENDING when Relay gets no picture.
  - A CTD Relay Feed source is a "Camera", and the lists leave out the "(Relay)" the engine puts after its name, unless
    two sources would then read the same (`sourceLabels` in `js/core/words.js`). Tooltips, renaming and every request
    have the real name.
- **Untrusted input:** both answers are treated as untrusted.
  - A link is used only if its href starts with exactly one `/` and has no backslash or control characters.
  - Labels are set as text.
  - A profile colour is used only if it is six hex digits, set through the CSSOM.
- **Fallback:** if the fetch fails, or the answer is unusable, the page keeps its own header.
- **Look:** `css/relay-shell.css` applies only under `html.relay-shell`.
  - It uses Relay's token values: Night by default, Paper under `prefers-color-scheme: light`.
  - The body font is Relay's Space Mono, from `/fonts/` on the same origin.
  - Programme semantics are kept: PROGRAM is neutral until on air, on air is magenta, REC is red, Preview is green.
  - The class goes on `<html>`, not `<body>`, because our token aliases resolve at `:root`.
- **Log out** follows the shell's `logout`: the CSRF token from `csrf.from`, sent in `csrf.header`, then
  `POST logout.path`. The page then goes to `logout.next?next=/obs/`.
- **Licence:** Relay Pro is AGPL-3.0 and CTD OBS is GPL-2.0-or-later, so this is CTD OBS's own implementation of the
  contract, not a copy of Relay's `pro-shell.js` or its CSS. It uses the same `pro-*` structure and token values.
- **Tests** (`run.mjs` → `supervisedTests`, against a stand-in for Relay's routes):
  - the fallback, the header, the current item, hostile hrefs dropped, labels as text;
  - the live pill and pairing banner;
  - Log out with CSRF;
  - Night/Paper, phone width, and no CSP violations.
- **Tests for one app** (`test/suites/x-one-app.mjs`, its own fake Relay that follows the contract, and
  `test/fake/x-one-app.mjs`): the header's words, order, heights and narrow-screen rules, the Video chip's states, the
  footer, overlays (list, add, already, refusals, Properties, `#add-overlay`), relay feeds in Feeds, Choose camera,
  and where capture devices go; standalone gets none of Relay's.
- **Tests for the Overlay source** (`test/suites/x-overlay-source.mjs`, `test/fake/x-overlay-source.mjs`, with
  x-one-app's fake Relay): Add source with the kind (one entry, the add through Relay, nothing created by the page),
  the row's kind, name and pills as the overlay is deleted, renamed, back, with a problem or not chosen, Properties
  and Defaults, an engine from before the kind (a marked browser source, as before), the kind without
  `videoOverlays`, and standalone (nothing of it).
