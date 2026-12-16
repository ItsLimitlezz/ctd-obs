# syntax=docker/dockerfile:1.10
#
# CTD OBS Server: CTD OBS for Linux, headless, with CTD OBS Web (docs/ctd/headless.md, server/README.md).
#
#   git submodule update --init --recursive
#   docker build -f server/Dockerfile -t ctd-obs-server .
#
# The build context is the repository root, with its submodules (the CTD plugin, the vertical canvas, obs-websocket).
# Ubuntu 26.04: OBS Studio 33 needs FFmpeg 8 (libobs/CMakeLists.txt), which Ubuntu ships from 26.04 on; upstream OBS
# builds its Ubuntu packages on 26.04 too.

ARG UBUNTU_IMAGE=ubuntu:26.04

# Caddy, the web server: the official image, pinned by version and digest; only its static binary is used.
FROM caddy:2.11.4@sha256:0c994536bddb66445885237f1a5dcc1916bccea922661c76b4e9fc24061f9b52 AS caddy

# ---------------------------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS build
ARG DEBIAN_FRONTEND=noninteractive

# OBS's Linux build dependencies (.github/scripts/utils.zsh/setup_ubuntu), without CEF, Wayland, PipeWire, VLC and
# scripting, which a server doesn't use
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config git ccache file ca-certificates \
      libglib2.0-dev extra-cmake-modules libcurl4-openssl-dev \
      libavcodec-dev libavdevice-dev libavfilter-dev libavformat-dev libavutil-dev libswresample-dev libswscale-dev \
      libjansson-dev libx11-xcb-dev libgles2-mesa-dev libgl1-mesa-dev libglvnd-dev libegl-dev \
      libpulse-dev libx264-dev libmbedtls-dev uthash-dev libsimde-dev \
      libx11-dev libxcb-randr0-dev libxcb-shm0-dev libxcb-xinerama0-dev libxcb-composite0-dev libxinerama-dev \
      libxcb1-dev libxcb-xfixes0-dev libxss-dev libxkbcommon-dev libxcomposite-dev libxdamage-dev \
      libasound2-dev libfdk-aac-dev libfontconfig-dev libfreetype6-dev libjack-jackd2-dev libsndio-dev \
      libspeexdsp-dev libudev-dev libv4l-dev libva-dev libpci-dev libdrm-dev \
      nlohmann-json3-dev libwebsocketpp-dev libasio-dev libqrcodegencpp-dev \
      libffmpeg-nvenc-dev librist-dev libsrt-openssl-dev \
      qt6-base-dev libqt6svg6-dev qt6-base-private-dev libvpl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
# What the build uses, and not server/, so changing the server's own files (entrypoint, web page, tests) doesn't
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
COPY server/runtime-packages.sh server/

# OBS's version normally comes from `git describe`; the build context has no .git, so CI passes the commit
ARG OBS_BASE_VERSION=33.0.1
ARG CTD_OBS_COMMIT=
ENV CCACHE_DIR=/ccache
RUN --mount=type=cache,target=/ccache \
    test -f plugins/obs-websocket/CMakeLists.txt -a -f plugins/ctd-live-source/CMakeLists.txt \
         -a -f plugins/ctd-vertical-canvas/CMakeLists.txt \
      || { echo "Submodules missing: run 'git submodule update --init --recursive' first" >&2; exit 1; } \
    && cmake --preset ubuntu -B /build \
         -DCMAKE_BUILD_TYPE=RelWithDebInfo \
         -DCMAKE_INSTALL_PREFIX=/usr \
         -DOBS_VERSION_OVERRIDE="${OBS_BASE_VERSION}${CTD_OBS_COMMIT:+-g${CTD_OBS_COMMIT}}" \
         -DENABLE_BROWSER=OFF \
         -DENABLE_WAYLAND=OFF \
         -DENABLE_PIPEWIRE=OFF \
         -DENABLE_VLC=OFF \
         -DENABLE_SCRIPTING=OFF \
         -DENABLE_AJA=OFF \
         -DENABLE_WEBRTC=OFF \
         -DENABLE_CCACHE=ON \
    && cmake --build /build \
    && DESTDIR=/out cmake --install /build --strip \
    && ccache --show-stats | head -n 5

RUN sh server/runtime-packages.sh /out > /out/runtime-packages.txt && cat /out/runtime-packages.txt

# ---------------------------------------------------------------------------------------------------------------------
FROM ${UBUNTU_IMAGE} AS runtime
ARG DEBIAN_FRONTEND=noninteractive

# What CTD OBS links against (listed by the build stage), plus: Xvfb (a screen in memory), Mesa (OpenGL on the CPU;
# a GPU when one is passed in), Qt's X11 platform and image plugins, fonts, tini (PID 1), openssl (the password)
COPY --from=build /out/runtime-packages.txt /tmp/runtime-packages.txt
RUN apt-get update && apt-get install -y --no-install-recommends \
      $(cat /tmp/runtime-packages.txt) \
      xvfb xauth libgl1 libegl1 libgl1-mesa-dri libglx-mesa0 libegl-mesa0 mesa-va-drivers \
      qt6-qpa-plugins libqt6svg6 qt6-image-formats-plugins \
      fonts-dejavu-core fonts-noto-core \
      tini openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* /tmp/runtime-packages.txt \
    && (userdel --remove ubuntu 2>/dev/null || true) \
    && useradd --uid 1000 --create-home --home-dir /home/ctd --shell /usr/sbin/nologin ctd \
    && mkdir -p /config /recordings /srv/web \
    && chown ctd:ctd /config /recordings

COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=build /out/usr/ /usr/

# The server's files; CTD OBS Web (server/web/, its own branch until merged) when it is in the build context
COPY server/ /tmp/server/
RUN install -m 0755 /tmp/server/entrypoint.sh /usr/local/bin/ctd-obs-server \
    && install -D -m 0644 /tmp/server/Caddyfile /etc/caddy/Caddyfile \
    && if [ -f /tmp/server/web/index.html ]; then \
         cp -a /tmp/server/web/. /srv/web/ && rm -rf /srv/web/test /srv/web/node_modules; \
       else \
         printf '%s\n' '<!doctype html><meta charset="utf-8"><title>CTD OBS Server</title>' \
           '<p>CTD OBS Server is running. CTD OBS Web is not in this build (server/web/).</p>' > /srv/web/index.html; \
       fi \
    && rm -rf /tmp/server \
    && obs --version

ENV CTD_OBS_WEB_PORT=8080 \
    LANG=C.UTF-8
VOLUME ["/config", "/recordings"]
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 CMD ["/usr/local/bin/ctd-obs-server", "health"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/ctd-obs-server"]
