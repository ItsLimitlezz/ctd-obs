#!/bin/sh
# CTD OBS Server image (server/Dockerfile), build stage: lists the Ubuntu packages that hold the shared libraries the
# installed CTD OBS links against, so the runtime stage installs exactly those (and no -dev packages).
#   runtime-packages.sh <install root> > packages.txt
set -eu
root=$1
find "$root" -type f \( -name '*.so' -o -name '*.so.*' -o -perm -u+x \) -print0 |
	xargs -0 -r ldd 2>/dev/null |
	awk '$2 == "=>" && $3 ~ /^\// { print $3 }' |
	sort -u |
	while read -r lib; do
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
