# CTD OBS Server: licences and source offer

This applies to every image that carries CTD OBS: the standalone CTD OBS Server image (`server/Dockerfile`) and the
**Relay Pro Max** product image, where CTD OBS runs as a separate program supervised by Relay Pro. Lucia, 2026-12-16.
Not legal advice; Juan decides how CTD sells it.

## The programs and their licences

| Program | Licence | Where its source is |
|---|---|---|
| **CTD OBS** (fork of OBS Studio 33.0.1) | GPL-2.0-or-later | github.com/ItsLimitlezz/ctd-obs, at the commit the image names |
| **CTD OBS plugin** (built in, `plugins/ctd-live-source`) | GPL-2.0-or-later | github.com/ItsLimitlezz/ctd-obs-plugin, at the submodule commit |
| **Vertical canvas** (fork of Aitum Vertical, built in) | GPL-2.0 | github.com/ItsLimitlezz/ctd-vertical-canvas, at the submodule commit |
| obs-websocket and OBS's other bundled plugins | GPL-2.0-or-later (each its own notice) | the ctd-obs commit (submodules pinned) |
| **CTD OBS Web** (page and its server, `server/web`, `server/web-server`) | GPL-2.0-or-later (part of ctd-obs) | the ctd-obs commit |
| Chakra Petch font (bundled in CTD OBS Web, `server/web/assets/fonts`) | SIL Open Font License 1.1 (`OFL.txt` next to it) | github.com/m4rc1e/Chakra-Petch |
| **Relay Pro** (Relay + Overlay) | AGPL-3.0 | its own repository; a **separate program** |
| FFmpeg, x264, Qt 6, Mesa, Xvfb, CEF (browser source), Node.js, `ws`, Caddy (standalone image only), and the rest of the Ubuntu packages | each its own (GPL, LGPL, MIT, BSD, Apache-2.0, MPL-2.0) | Ubuntu's source archive at the exact package versions listed in the image; CEF from the CEF build named in `buildspec.json` |

## Why one image is fine

- **CTD OBS and Relay Pro stay separate programs.** They run as separate processes and talk only over loopback
  network protocols: obs-websocket, HTTP, SRT, and the signed identity header. Neither links the other.
- That makes the image an **aggregate**. Each program keeps its own licence: CTD OBS is GPL, Relay Pro is AGPL.
  Neither licence reaches into the other program.
- **Keep it that way.** Never load Relay Pro code into CTD OBS's process, or the reverse, without a licence review.
- Qt and FFmpeg's LGPL parts are linked dynamically from Ubuntu's packages, so they can be replaced. x264 and FFmpeg
  as Ubuntu builds them are GPL, which fits CTD OBS's GPL.

## What every published image must do (the source offer)

1. **Name the exact sources.** OCI labels on the image:
   - `org.opencontainers.image.source`: the product repository;
   - `org.opencontainers.image.revision`: its commit;
   - `com.cinetechdigital.ctd-obs.revision`, `.plugin.revision`, `.vertical-canvas.revision`: the CTD OBS, plugin and
     vertical canvas commits.

   The same commits are listed in `/usr/share/doc/ctd-obs/SOURCES.txt`.
2. **Carry the notices.** `/usr/share/doc/ctd-obs/` holds:
   - these terms;
   - the licence texts of CTD OBS, the plugin and the vertical canvas (`COPYING` files);
   - `packages.txt` (every Ubuntu package and version, from `dpkg-query`).

   `server/write-notices.sh` writes all of it at image build time.
3. **Offer the source.** It's public at those commits. For three years after an image is published, CTD keeps those
   commits (tags `ctd-obs-server-<version>`, never deleted) and, on request, provides the Ubuntu package sources
   named in `packages.txt` (Ubuntu's archive keeps them; `apt-get source <package>=<version>`). The written offer is
   in `SOURCES.txt` and in the product's documentation.
4. **AGPL (Relay Pro):** people who use Relay Pro over the network must be able to get its source. Relay Pro's own
   repository and its UI's source link cover that. CTD OBS Web links to CTD OBS's source in its About text.
5. **No secrets in images.** Passwords, tokens and keys are written at runtime into the data volume, never baked in.

## Where it's shown to people

- **CTD OBS Web:** a "Licences and source" line at the bottom of the page. It links to the CTD OBS repository and
  says CTD OBS is free software under the GPL.
- **Relay Pro Max docs** (`docs/relay-pro/MAX.md` in the product repository) carry the same table.
