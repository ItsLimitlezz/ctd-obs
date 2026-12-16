#!/bin/bash
# Makes /opt/ctd-obs self-contained (server/Dockerfile, stage "bundle"): CTD OBS, the screen in memory (Xvfb and
# xkbcomp), Mesa's software OpenGL (llvmpipe), Qt's platform plugins, CEF and every shared library they need, glibc
# and its loader included, so the tree runs on another distribution (Relay Pro Max's runtime is Debian 12,
# node:24-bookworm-slim) with nothing from its /usr but a POSIX shell, coreutils and Node.js.
#
#   bundle.sh <tree>          e.g. /out/opt/ctd-obs (a copy of the installed /opt/ctd-obs; it must end up at
#                             /opt/ctd-obs, the path the ELF files are patched to)
#
# Every ELF file gets the bundled loader as its interpreter (executables, so exec'd children such as
# obs-browser-page and xkbcomp work too) and an RPATH into the bundle (DT_RPATH, which also covers dlopen and
# indirect dependencies). Data the libraries look for in /usr (X keyboard maps, X locale, fonts, the EGL vendor file,
# Qt plugins) is copied into the tree; ctd-obs-supervised.sh points the libraries at it.
# Runs on Ubuntu 26.04 with server/runtime-packages.sh's packages, xkb-data, x11-xkb-utils and patchelf installed.
set -euo pipefail

tree="${1:?usage: bundle.sh <tree>}"
final=/opt/ctd-obs
arch=x86_64-linux-gnu
syslib="/usr/lib/${arch}"
lib="${tree}/lib"
mkdir -p "$lib" "${tree}/bin" "${tree}/share" "${tree}/etc/fonts"

is_elf() { [ -f "$1" ] && [ "$(head -c4 "$1" 2>/dev/null | od -An -c | tr -d ' ')" = '177ELF' ]; }

# --- what is bundled besides CTD OBS itself ---------------------------------------------------------------------------
install -m 0755 /usr/bin/Xvfb /usr/bin/xkbcomp "${tree}/bin/"
# Xvfb runs "<XkbBinDirectory>/xkbcomp" through /bin/sh, with XkbBinDirectory compiled in as "/usr/bin" (no option to
# change it). Emptied, the command is plain "xkbcomp", found on PATH: the bundle's bin/ first (ctd-obs-supervised.sh).
python3 - "${tree}/bin/Xvfb" <<'EOF'
import sys
path = sys.argv[1]
data = open(path, 'rb').read()
needle = b'\x00/usr/bin\x00'
assert data.count(needle) == 1, f'expected one "/usr/bin" string in Xvfb, found {data.count(needle)}'
open(path, 'wb').write(data.replace(needle, b'\x00\x00usr/bin\x00'))
EOF

# Mesa: the DRI/gallium drivers (llvmpipe), GLX and EGL vendor libraries; Qt's plugins; NSS's dlopened modules (CEF);
# glibc's NSS modules (user and host lookups)
mkdir -p "${lib}/dri" "${lib}/qt6"
cp -a "${syslib}/dri/." "${lib}/dri/"
cp -a "${syslib}/qt6/plugins" "${lib}/qt6/"
for pattern in 'libEGL_mesa.so*' 'libGLX_mesa.so*' 'libgallium*.so*' 'libgbm.so*' 'libglapi.so*' \
	'libsoftokn3.so' 'libfreeblpriv3.so' 'libfreebl3.so' 'libnssckbi.so' 'libnssdbm3.so' \
	'libnss_files.so*' 'libnss_dns.so*' 'libxcb-glx.so*' 'libxcb-dri2.so*' 'libxcb-dri3.so*' 'libxcb-present.so*' \
	'libxshmfence.so*' 'libX11-xcb.so*'; do
	find "$syslib" "${syslib}/nss" -maxdepth 1 -name "$pattern" -exec cp -a {} "$lib/" \; 2>/dev/null || true
done

# --- the shared library closure --------------------------------------------------------------------------------------
# ldd every ELF file in the tree (the bundled ones included, again until nothing new comes in) and copy each library
# from outside the tree into lib/
for _round in 1 2 3 4 5; do
	added=0
	while IFS= read -r -d '' file; do
		is_elf "$file" || continue
		ldd "$file" 2>/dev/null | awk '$2 == "=>" && $3 ~ /^\// { print $3 } $1 ~ /^\// { print $1 }'
	done < <(find "$tree" -type f -print0) | sort -u >/tmp/bundle-libs.txt
	while read -r dep; do
		case "$dep" in "$tree"/*) continue ;; esac
		name="$(basename "$dep")"
		if [ ! -e "${lib}/${name}" ] && ! find "$tree" -name "$name" -print -quit | grep -q .; then
			cp -L "$dep" "${lib}/${name}"
			added=$((added + 1))
		fi
	done </tmp/bundle-libs.txt
	echo "bundle: round ${_round}: ${added} libraries added"
	[ "$added" = 0 ] && break
done
# the loader itself
cp -L "/lib64/ld-linux-x86-64.so.2" "${lib}/ld-linux-x86-64.so.2"

# --- data the libraries look for in /usr ------------------------------------------------------------------------------
mkdir -p "${tree}/share/X11" "${tree}/share/glvnd/egl_vendor.d" "${tree}/share/fonts"
cp -aL /usr/share/X11/xkb "${tree}/share/X11/xkb"
cp -aL /usr/share/X11/locale "${tree}/share/X11/locale"
cp -aL /usr/share/fonts/truetype/dejavu "${tree}/share/fonts/"
cat >"${tree}/share/glvnd/egl_vendor.d/50_mesa.json" <<EOF
{
    "file_format_version" : "1.0.0",
    "ICD" : {
        "library_path" : "${final}/lib/libEGL_mesa.so.0"
    }
}
EOF
cat >"${tree}/etc/fonts/fonts.conf" <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>${final}/share/fonts</dir>
  <dir>${final}/share/obs</dir>
  <cachedir prefix="xdg">fontconfig</cachedir>
  <config><rescan><int>0</int></rescan></config>
</fontconfig>
EOF

# --- patch every ELF file --------------------------------------------------------------------------------------------
rpath="${final}/lib:${final}/lib/${arch}:${final}/lib/${arch}/obs-modules/core"
patched=0
while IFS= read -r -d '' file; do
	is_elf "$file" || continue
	case "$(basename "$file")" in ld-linux-x86-64.so.2 | libc.so.6) continue ;; esac
	chmod u+w "$file"
	if patchelf --print-interpreter "$file" >/dev/null 2>&1; then
		patchelf --set-interpreter "${final}/lib/ld-linux-x86-64.so.2" "$file"
	fi
	old="$(patchelf --print-rpath "$file" 2>/dev/null || true)"
	patchelf --force-rpath --set-rpath "${rpath}${old:+:${old}}" "$file"
	patched=$((patched + 1))
done < <(find "$tree" -type f -print0)
echo "bundle: ${patched} ELF files patched; $(du -sh "$tree" | cut -f1) in all"
