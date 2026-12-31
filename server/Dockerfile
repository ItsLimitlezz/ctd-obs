# syntax=docker/dockerfile:1.10
#
# CTD OBS Server: CTD OBS for Linux, headless, with CTD OBS Web (docs/ctd/headless.md, server/README.md).
#
#   git submodule update --init --recursive
#   docker build -f server/Dockerfile -t ctd-obs-server .
#
# The build context is the repository root, with its submodules (obs-websocket, obs-browser). Ubuntu 26.04: OBS Studio 33 needs FFmpeg 8 (libobs/CMakeLists.txt), which Ubuntu ships from 26.04 on;
# upstream OBS builds its Ubuntu packages on 26.04 too.
#
# Stages:
#   build       compiles CTD OBS (browser source on, CEF from OBS's own build spec) into the relocatable /opt/ctd-obs
#   web-deps    CTD OBS Web's server's Node dependencies (server/web-server, npm ci --omit=dev)
#   assemble    /opt/ctd-obs with the supervised-mode launcher, CTD OBS Web and its server, the runtime package list
#               and the licence notice sources (needs Ubuntu 26.04's runtime packages: the standalone image uses it)
#   bundle      the same tree made self-contained (server/bundle.sh): every library down to glibc, Xvfb, Mesa, Qt
#               plugins, CEF; patched to load only from /opt/ctd-obs
#   ctd-obs     FROM scratch: /out/opt/ctd-obs (the bundle) and /out/usr/share/doc/ctd-obs (notices); what another
#               image copies in with COPY --from=ctd-obs /out/ / ("Using CTD OBS in another image", server/README.md):
#               docker build --target ctd-obs -f ctd-obs/server/Dockerfile ctd-obs
#   runtime     the CTD OBS Server image (the default target): Xvfb, Caddy, tini
#
# Build args: CTD_OBS_COMMIT (short commit, for the version string), CTD_OBS_REVISION (full commit for the licence
# notices and labels; the context has no .git).
# A proxy that intercepts TLS: pass its CA as a secret, --secret id=extra_ca,src=<ca.pem> (npm uses it).

ARG UBUNTU_IMAGE=ubuntu:26.04

# Caddy, the web server: the official image, pinned by version and digest; only its static binary is used.
FROM caddy:2.11.4@sha256:0c994536bddb66445885237f1a5dcc1916bccea922661c76b4e9fc24061f9b52 AS caddy

# ---------------------------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS build
ARG DEBIAN_FRONTEND=noninteractive

# OBS's Linux build dependencies (.github/scripts/utils.zsh/setup_ubuntu), without Wayland, PipeWire, VLC and
# scripting, which a server doesn't use
RUN (for try in 1 2 3 4 5; do apt-get update && exit 0; echo "apt-get update failed (try $try of 5): retrying in 30 s" >&2; sleep 30; done; exit 1) && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config git ccache file ca-certificates xz-utils \
      libglib2.0-dev extra-cmake-modules libcurl4-openssl-dev \
      libavcodec-dev libavdevice-dev libavfilter-dev libavformat-dev libavutil-dev libswresample-dev libswscale-dev \
      libjansson-dev libx11-xcb-dev libgles2-mesa-dev libgl1-mesa-dev libglvnd-dev libegl-dev \
      libpulse-dev libx264-dev libmbedtls-dev uthash-dev libsimde-dev \
      libx11-dev libxcb-randr0-dev libxcb-shm0-dev libxcb-xinerama0-dev libxcb-composite0-dev libxinerama-dev \
      libxcb1-dev libxcb-xfixes0-dev libxss-dev libxkbcommon-dev libxcomposite-dev libxdamage-dev \
      libatk1.0-dev libatk-bridge2.0-dev libnss3-dev libgbm-dev libxrandr-dev libcups2-dev \
      libasound2-dev libfdk-aac-dev libfontconfig-dev libfreetype6-dev libjack-jackd2-dev libsndio-dev \
      libspeexdsp-dev libudev-dev libv4l-dev libva-dev libpci-dev libdrm-dev \
      nlohmann-json3-dev libwebsocketpp-dev libasio-dev libqrcodegencpp-dev \
      libffmpeg-nvenc-dev librist-dev libsrt-gnutls-dev \
      qt6-base-dev libqt6svg6-dev qt6-base-private-dev libvpl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*

# The Chromium Embedded Framework for the browser source: the version and checksum OBS's build spec names for
# ubuntu-x86_64 (CMakePresets.json, "dependencies" > "cef"); keep them in step when OBS moves on
ARG CEF_VERSION=7871
ADD --checksum=sha256:8ffc64d06ea74da613eeda7f2aa5d4e98661af6fa3ed8c68724c9a6e4e89ea8e \
    https://cdn-fastly.obsproject.com/downloads/cef_binary_${CEF_VERSION}_linux_x86_64.tar.xz /tmp/cef.tar.xz
RUN mkdir -p /deps/cef && tar -xJf /tmp/cef.tar.xz -C /deps/cef --strip-components 1 && rm /tmp/cef.tar.xz

WORKDIR /src
# What the build uses, and not server/, so changing the server's own files (scripts, web page, tests) doesn't
# rebuild CTD OBS
COPY CMakeLists.txt CMakePresets.json CTD-VERSION AUTHORS COPYING ./
COPY cmake/ cmake/
COPY deps/ deps/
COPY libobs/ libobs/
COPY libobs-opengl/ libobs-opengl/
COPY shared/ shared/
COPY test/ test/
COPY plugins/ plugins/
COPY frontend/ frontend/
# CTD's patches to submodules the server build needs (CTD-CHANGES.md): obs-websocket listens on CTD_OBS_WS_BIND only;
# a page in a browser source is held back until it has painted by itself (never a white flash); CEF starts on the
# main thread (changes macOS only, here so that every build has the same browser source)
COPY server/patches/ /tmp/patches/
RUN patch -p1 -d plugins/obs-websocket < /tmp/patches/obs-websocket-bind.patch \
    && patch -p1 -d plugins/obs-browser < /tmp/patches/obs-browser-first-paint.patch \
    && patch -p1 -d plugins/obs-browser < /tmp/patches/obs-browser-main-thread.patch

# ... and tells the frontend what was changed through it, to be saved soon after (frontend/ctd/ctd-headless.cpp)
RUN patch -p1 -d plugins/obs-websocket < /tmp/patches/obs-websocket-changes.patch

# OBS's version normally comes from `git describe`; the build context has no .git, so CI passes the commit
ARG OBS_BASE_VERSION=33.0.1
ARG CTD_OBS_COMMIT=
ENV CCACHE_DIR=/ccache
RUN --mount=type=cache,target=/ccache \
    test -f plugins/obs-websocket/CMakeLists.txt -a -f plugins/ctd-live-source/CMakeLists.txt \
         -a -f plugins/ctd-vertical-canvas/CMakeLists.txt -a -f plugins/obs-browser/CMakeLists.txt \
      || { echo "Submodules missing: run 'git submodule update --init --recursive' first" >&2; exit 1; } \
    && cmake --preset ubuntu -B /build \
         -DCMAKE_BUILD_TYPE=RelWithDebInfo \
         -DCMAKE_INSTALL_PREFIX=/opt/ctd-obs \
         -DENABLE_RELOCATABLE=ON \
         -DOBS_VERSION_OVERRIDE="${OBS_BASE_VERSION}${CTD_OBS_COMMIT:+-g${CTD_OBS_COMMIT}}" \
         -DENABLE_BROWSER=ON \
         -DCEF_ROOT_DIR=/deps/cef \
         -DENABLE_WAYLAND=OFF \
         -DENABLE_PIPEWIRE=OFF \
         -DENABLE_VLC=OFF \
         -DENABLE_SCRIPTING=OFF \
         -DENABLE_AJA=OFF \
         -DENABLE_WEBRTC=OFF \
         -DENABLE_CCACHE=ON \
    && cmake --build /build \
    && cmake --install /build --strip \
    && ccache --show-stats | head -n 5

# Run-time tree only: CEF ships libcef.so with its debug symbols (2 GB); headers and CMake/pkg-config files are for
# building plugins, not for running
RUN find /opt/ctd-obs -name 'libcef.so' -exec strip --strip-unneeded {} + \
    && rm -rf /opt/ctd-obs/include /opt/ctd-obs/lib/*/cmake /opt/ctd-obs/lib/*/pkgconfig

# Every library the tree links against must be in server/runtime-packages.sh, the one runtime package list
COPY server/runtime-packages.sh /tmp/runtime-packages.sh
RUN sh /tmp/runtime-packages.sh check /opt/ctd-obs
# One libsrt only: FFmpeg links libsrt-gnutls, so OBS's own SRT code must too. Two copies (the OpenSSL libsrt.so.1.5
# beside libsrt-gnutls.so.1.5) run each other's static destructors on the same objects and abort at every exit.
RUN if find /opt/ctd-obs -type f -name '*.so*' -exec readelf -d {} + 2>/dev/null | grep -q 'NEEDED.*\[libsrt\.so'; then \
      echo "a module links the OpenSSL libsrt (libsrt.so); FFmpeg uses libsrt-gnutls: two libsrt crash at exit" >&2; \
      exit 1; fi

# ---------------------------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS web-deps
ARG DEBIAN_FRONTEND=noninteractive
RUN (for try in 1 2 3 4 5; do apt-get update && exit 0; echo "apt-get update failed (try $try of 5): retrying in 30 s" >&2; sleep 30; done; exit 1) && apt-get install -y --no-install-recommends nodejs npm ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /web-server
COPY server/web-server/package.json server/web-server/package-lock.json ./
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------------------------------------------------
# /opt/ctd-obs with the server's files:
#   bin/ctd-obs-server                supervised mode (Relay Pro's child); ctd-obs-supervised.sh links to it
#   bin/ctd-obs-standalone            the CTD OBS Server image's entrypoint (Xvfb, CTD OBS, Caddy)
#   share/ctd-obs-server/             web/, web-server/ (with node_modules), runtime-packages.sh, write-notices.sh,
#                                     Caddyfile, notices/ (what write-notices.sh needs, with the pinned commits)
FROM build AS assemble
ARG CTD_OBS_REVISION=unknown
COPY server/ /tmp/server/
COPY --from=web-deps /web-server/node_modules /tmp/web-server-node_modules
RUN set -e; dest=/opt/ctd-obs/share/ctd-obs-server; mkdir -p "$dest"; \
    install -m 0755 /tmp/server/ctd-obs-supervised.sh /opt/ctd-obs/bin/ctd-obs-server; \
    ln -sf bin/ctd-obs-server /opt/ctd-obs/ctd-obs-supervised.sh; \
    install -m 0755 /tmp/server/entrypoint.sh /opt/ctd-obs/bin/ctd-obs-standalone; \
    install -m 0755 /tmp/server/runtime-packages.sh "$dest/runtime-packages.sh"; \
    install -m 0755 /tmp/server/write-notices.sh "$dest/write-notices.sh"; \
    install -m 0644 /tmp/server/Caddyfile "$dest/Caddyfile"; \
    n="$dest/notices"; mkdir -p "$n/server" "$n/plugins/ctd-live-source" "$n/plugins/ctd-vertical-canvas"; \
    cp /tmp/server/NOTICES.md "$n/server/"; cp /src/COPYING "$n/"; \
    mkdir -p "$n/cef"; cp /deps/cef/LICENSE.txt "$n/cef/"; gzip -9nc /deps/cef/CREDITS.html > "$n/cef/CREDITS.html.gz"; \
    for f in COPYING LICENSE LICENSE.md; do \
      [ -f "/src/plugins/ctd-live-source/$f" ] && cp "/src/plugins/ctd-live-source/$f" "$n/plugins/ctd-live-source/" || true; \
      [ -f "/src/plugins/ctd-vertical-canvas/$f" ] && cp "/src/plugins/ctd-vertical-canvas/$f" "$n/plugins/ctd-vertical-canvas/" || true; \
    done; \
    printf 'CTD_OBS_REVISION=%s\n' "$CTD_OBS_REVISION" > "$n/revisions.env"; \
    cp -a /tmp/server/web-server "$dest/web-server"; rm -rf "$dest/web-server/test" "$dest/web-server/node_modules"; \
    cp -a /tmp/web-server-node_modules "$dest/web-server/node_modules"; \
    mkdir -p "$dest/web"; \
    if [ -f /tmp/server/web/index.html ]; then \
      cp -a /tmp/server/web/. "$dest/web/" && rm -rf "$dest/web/test" "$dest/web/node_modules"; \
    else \
      printf '%s\n' '<!doctype html><meta charset="utf-8"><title>CTD OBS Server</title>' \
        '<p>CTD OBS Server is running. CTD OBS Web is not in this build (server/web/).</p>' > "$dest/web/index.html"; \
    fi; \
    chmod -R a+rX,go-w /opt/ctd-obs

# ---------------------------------------------------------------------------------------------------------------------
# The self-contained bundle (server/bundle.sh): /opt/ctd-obs with Xvfb, Mesa, Qt's plugins, CEF and every library down
# to glibc and its loader, patched to load only from /opt/ctd-obs, so it runs on another distribution as it is
# (Relay Max's runtime: node:24-bookworm-slim). Plus the licence notices in /usr/share/doc/ctd-obs.
FROM ${UBUNTU_IMAGE} AS bundle
ARG DEBIAN_FRONTEND=noninteractive
COPY server/runtime-packages.sh /tmp/runtime-packages.sh
RUN sh /tmp/runtime-packages.sh install \
    && (for try in 1 2 3 4 5; do apt-get update && exit 0; echo "apt-get update failed (try $try of 5): retrying in 30 s" >&2; sleep 30; done; exit 1) && apt-get install -y --no-install-recommends patchelf xkb-data x11-xkb-utils python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=assemble /opt/ctd-obs /out/opt/ctd-obs
COPY server/bundle.sh /tmp/bundle.sh
RUN bash /tmp/bundle.sh /out/opt/ctd-obs \
    && set -a && . /out/opt/ctd-obs/share/ctd-obs-server/notices/revisions.env && set +a \
    && sh /out/opt/ctd-obs/share/ctd-obs-server/write-notices.sh /out/opt/ctd-obs/share/ctd-obs-server/notices \
         /out/usr/share/doc/ctd-obs

# What another image copies in:  COPY --from=ctd-obs /out/ /
FROM scratch AS ctd-obs
COPY --from=bundle /out/ /out/

# CI only (.github/workflows/ctd-server.yaml): the bundle on Relay Max's runtime base, exactly as it runs there
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS bookworm-test
COPY --from=ctd-obs /out/ /

# ---------------------------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS runtime
ARG DEBIAN_FRONTEND=noninteractive

# CTD OBS's runtime packages (server/runtime-packages.sh), plus tini (PID 1) for this image
COPY server/runtime-packages.sh /tmp/runtime-packages.sh
RUN sh /tmp/runtime-packages.sh install \
    && (for try in 1 2 3 4 5; do apt-get update && exit 0; echo "apt-get update failed (try $try of 5): retrying in 30 s" >&2; sleep 30; done; exit 1) && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/* /tmp/runtime-packages.sh \
    && (userdel --remove ubuntu 2>/dev/null || true) \
    && useradd --uid 1000 --create-home --home-dir /home/ctd --shell /usr/sbin/nologin ctd \
    && mkdir -p /config /recordings /srv /etc/caddy \
    && chown ctd:ctd /config /recordings

COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=assemble /opt/ctd-obs /opt/ctd-obs
# The licence notices and source list (server/NOTICES.md) in /usr/share/doc/ctd-obs
RUN ln -s /opt/ctd-obs/share/ctd-obs-server/web /srv/web \
    && ln -s /opt/ctd-obs/bin/ctd-obs-standalone /usr/local/bin/ctd-obs-server \
    && ln -s /opt/ctd-obs/bin/ctd-obs-server /usr/local/bin/ctd-obs-supervised \
    && ln -s /opt/ctd-obs/share/ctd-obs-server/Caddyfile /etc/caddy/Caddyfile \
    && set -a && . /opt/ctd-obs/share/ctd-obs-server/notices/revisions.env && set +a \
    && sh /opt/ctd-obs/share/ctd-obs-server/write-notices.sh /opt/ctd-obs/share/ctd-obs-server/notices \
    && /opt/ctd-obs/bin/obs --version

ARG CTD_OBS_REVISION=unknown
LABEL org.opencontainers.image.title="CTD OBS Server" \
      org.opencontainers.image.source="https://github.com/ItsLimitlezz/ctd-obs" \
      org.opencontainers.image.revision="${CTD_OBS_REVISION}" \
      org.opencontainers.image.licenses="GPL-2.0-or-later" \
      com.cinetechdigital.ctd-obs.revision="${CTD_OBS_REVISION}"

ENV PATH=/opt/ctd-obs/bin:$PATH \
    CTD_OBS_WEB_PORT=8080 \
    LANG=C.UTF-8
VOLUME ["/config", "/recordings"]
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 CMD ["/usr/local/bin/ctd-obs-server", "health"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/ctd-obs-server"]
