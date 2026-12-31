#!/bin/sh
# Writes CTD OBS's licence notices and source list into an image (server/NOTICES.md): run at image build time, in the
# runtime stage, after the packages are installed.
#   write-notices.sh <ctd-obs source dir> [<doc dir>]
# The source dir is the ctd-obs checkout (with its submodules) the image was built from; the commit is read from git when
# it is a checkout, else from CTD_OBS_REVISION.
set -eu

src="${1:?usage: write-notices.sh <ctd-obs source dir> [<doc dir>]}"
doc="${2:-/usr/share/doc/ctd-obs}"
mkdir -p "$doc"

obs_rev="$(git -C "$src" rev-parse HEAD 2> /dev/null || printf '%s\n' "${CTD_OBS_REVISION:-unknown}")"

cp "$src/server/NOTICES.md" "$doc/NOTICES.md"
[ -f "$src/COPYING" ] && cp "$src/COPYING" "$doc/COPYING.ctd-obs"
for f in COPYING LICENSE LICENSE.md; do
  [ -f "$src/plugins/ctd-live-source/$f" ] && cp "$src/plugins/ctd-live-source/$f" "$doc/COPYING.ctd-obs-plugin" && break
done
for f in LICENSE COPYING LICENSE.md; do
  [ -f "$src/plugins/ctd-vertical-canvas/$f" ] && cp "$src/plugins/ctd-vertical-canvas/$f" "$doc/COPYING.vertical-canvas" && break
done
# CEF (the browser source): its licence asks for its notice next to the binary; the credits are Chromium's parts (20 MB,
# so packed)
if [ -f "$src/cef/LICENSE.txt" ]; then
  cp "$src/cef/LICENSE.txt" "$doc/LICENSE.cef"
  cp "$src/cef/CREDITS.html.gz" "$doc/CREDITS.cef.html.gz"
fi

cat > "$doc/SOURCES.txt" << EOF
CTD OBS in this image is free software under the GNU General Public License, version 2 or (at your option) later.
Its complete corresponding source is public:

  CTD OBS          https://github.com/ItsLimitlezz/ctd-obs             $obs_rev
                   (with the CTD plugin, plugins/ctd-live-source, and the vertical canvas, a modified Aitum Vertical,
                   plugins/ctd-vertical-canvas)

The Ubuntu packages in this image, with their exact versions, are in packages.txt; their sources are in Ubuntu's
archive ("apt-get source <package>=<version>"). For three years after this image was published, CineTech Digital
also provides those sources on request, through the CTD OBS repository's issue tracker. Relay Pro, when present in
the same image, is a separate program under the GNU Affero General Public License version 3; its source is in its
own repository.
EOF

if command -v dpkg-query > /dev/null 2>&1; then
  dpkg-query -W -f '${Package}\t${Version}\t${Architecture}\n' | sort > "$doc/packages.txt"
fi
echo "notices written to $doc (ctd-obs $obs_rev)"
