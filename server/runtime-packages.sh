#!/bin/sh
# CTD OBS's runtime packages on Ubuntu 26.04: the one list of what an image needs to run the CTD OBS tree in
# /opt/ctd-obs (server/Dockerfile's runtime stage, and product images that copy /opt/ctd-obs in; server/README.md).
#
#   runtime-packages.sh list            print the packages, one per line
#   runtime-packages.sh install         apt-get install them (as root; cleans the apt lists afterwards)
#   runtime-packages.sh check <root>    build check: every shared library the files under <root> link against
#                                       must come from a listed package (run where the -dev packages are installed)
#
# The libraries come first (what `check` derives from the built tree with ldd and dpkg -S), then what CTD OBS uses
# without linking to it: the screen in memory, Mesa's OpenGL, Qt's platform and image plugins, fonts, certificates,
# and Node.js (20 or later) for CTD OBS Web's server in supervised mode.
set -eu

LIBRARIES='
  libaom3 libapparmor1 libasound2t64 libass9 libasyncns0 libatomic1 libavc1394-0 libavcodec62 libavdevice62
  libavfilter11 libavformat62 libavutil60 libb2-1 libblkid1 libbluray3 libbrotli1 libbs2b0 libbsd0 libbz2-1.0 libc6
  libcairo-gobject2 libcairo2 libcdio-cdda2t64 libcdio-paranoia2t64 libcdio19t64 libchromaprint1 libcjson1
  libcodec2-1.2 libcom-err2 libcurl3t64-gnutls libcurl4t64 libdatrie1 libdav1d7 libdb5.3t64 libdbus-1-3 libdc1394-25
  libdouble-conversion3 libdrm2 libduktape207 libdvdnav4 libdvdread8t64 libegl1 libexpat1 libffi8 libfftw3-double3
  libflac14 libflite1 libfontconfig1 libfreetype6 libfribidi0 libgcc-s1 libgdk-pixbuf-2.0-0 libglib2.0-0t64 libglvnd0
  libglx0 libglycin-2-0 libgme0 libgmp10 libgnutls30t64 libgomp1 libgraphite2-3 libgsm1 libgssapi-krb5-2
  libharfbuzz0b libhogweed6t64 libhwy1t64 libicu78 libidn2-0 libiec61883-0 libjack-jackd2-0 libjansson4
  libjpeg-turbo8 libjxl0.11 libk5crypto3 libkeyutils1 libkrb5-3 libkrb5support0 liblcms2-2 libldap2 liblilv-0-0
  liblzma5 libmbedcrypto16 libmbedtls21 libmbedx509-7 libmd0 libmd4c0 libmount1 libmp3lame0 libmpg123-0t64 libmysofa1
  libnettle8t64 libnghttp2-14 libnorm1t64 libnuma1 libogg0 libopenal1 libopengl0 libopenjp2-7 libopenmpt0t64 libopus0
  libp11-kit0 libpango-1.0-0 libpangocairo-1.0-0 libpangoft2-1.0-0 libpci3 libpcre2-16-0 libpcre2-8-0 libpgm-5.3-0t64
  libpixman-1-0 libplacebo360 libpng16-16t64 libproxy1v5 libpsl5t64 libpulse0 libqrcodegencpp1 libqt6core6t64
  libqt6dbus6 libqt6gui6 libqt6network6 libqt6svg6 libqt6widgets6 libqt6xml6 librabbitmq4 librav1e0.8 libraw1394-11
  librist4 librsvg2-2 librtmp1 librubberband3 libsamplerate0 libsasl2-2 libseccomp2 libselinux1 libserd-0-0
  libsharpyuv0 libshine3 libsnappy1v5 libsndfile1 libsodium23 libsord-0-0 libsoxr0 libspeex1 libspeexdsp1
  libsratom-0-0 libsrt1.5-gnutls libsrt1.5-openssl libssh-4 libssh2-1t64 libssl3t64 libstdc++6 libsvtav1enc2
  libswresample6 libswscale9 libsystemd0 libtasn1-6 libthai0 libtheoradec2 libtheoraenc2 libtwolame0 libudev1
  libudfread3 libunibreak6 libunistring5 libusb-1.0-0 libuuid1 libv4l-0t64 libv4lconvert0t64 libva-drm2 libva-x11-2
  libva2 libvdpau1 libvidstab1.1 libvorbis0a libvorbisenc2 libvorbisfile3 libvpl2 libvpx12 libvulkan1 libwebp7
  libwebpmux3 libx11-6 libx11-xcb1 libx264-165 libx265-215 libxau6 libxcb-composite0 libxcb-dri3-0 libxcb-randr0
  libxcb-render0 libxcb-shape0 libxcb-shm0 libxcb-xfixes0 libxcb-xinerama0 libxcb1 libxdmcp6 libxext6 libxfixes3
  libxkbcommon0 libxml2-16 libxrender1 libxv1 libxvidcore4 libzimg2 libzix-0-0 libzmq5 libzstd1 libzvbi0t64
  ocl-icd-libopencl1 zlib1g
  libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libavahi-client3 libavahi-common3 libcups2t64 libgbm1
  libnspr4 libnss3 libxcomposite1 libxdamage1 libxi6 libxrandr2 libxres1
'

RUNTIME='
  xvfb xauth libgl1 libegl1 libgl1-mesa-dri libglx-mesa0 libegl-mesa0 mesa-va-drivers
  qt6-qpa-plugins qt6-image-formats-plugins fonts-dejavu-core fonts-noto-core intel-media-va-driver
  ca-certificates openssl
  nodejs
'

list() {
	printf '%s\n' $LIBRARIES $RUNTIME | sort -u
}

linked_packages() {
	root=$1
	find "$root" -type f \( -name '*.so' -o -name '*.so.*' -o -perm -u+x \) -print0 |
		xargs -0 -r ldd 2>/dev/null |
		awk '$2 == "=>" && $3 ~ /^\// { print $3 }' |
		sort -u |
		while read -r lib; do
			case "$lib" in "$root"/*) continue ;; esac
			real=$(realpath "$lib")
			# usr-merged paths: dpkg may know the file under /lib or /usr/lib
			for path in "$real" "$lib" "${real#/usr}" "/usr${lib}"; do
				if pkg=$(dpkg -S "$path" 2>/dev/null); then
					echo "$pkg" | head -n1 | cut -d: -f1
					break
				fi
			done
		done |
		sort -u
}

case "${1:-}" in
list)
	list
	;;
install)
	export DEBIAN_FRONTEND=noninteractive
	# Ubuntu's mirrors answer "File has unexpected size … Mirror sync in progress?" at times: try again
	for try in 1 2 3 4 5; do
		apt-get update && break
		[ "$try" = 5 ] && exit 1
		echo "apt-get update failed (try $try of 5): retrying in 30 s" >&2
		sleep 30
	done
	# shellcheck disable=SC2046 # one argument per package
	apt-get install -y --no-install-recommends $(list)
	rm -rf /var/lib/apt/lists/*
	;;
check)
	root=${2:?usage: runtime-packages.sh check <root>}
	missing=$(linked_packages "$root" | while read -r pkg; do
		list | grep -qx "$pkg" || echo "$pkg"
	done)
	if [ -n "$missing" ]; then
		echo "runtime-packages.sh: CTD OBS links against libraries from packages that aren't listed:" >&2
		printf '  %s\n' $missing >&2
		echo "Add them to LIBRARIES in server/runtime-packages.sh." >&2
		exit 1
	fi
	echo "runtime-packages.sh: every library CTD OBS links against is listed ($(list | wc -l) packages)"
	;;
*)
	echo "usage: runtime-packages.sh list | install | check <root>" >&2
	exit 2
	;;
esac
