cmake_minimum_required(VERSION 3.28...3.30)

# The CTD plugin: a core module of CTD OBS, using OBS's own targets and dependencies. The tests build on their own
# (test/*/CMakeLists.txt; CI: .github/workflows/ctd-plugin-tests.yaml), and so does tools/ctd-live-probe.
find_package(Qt6 REQUIRED Core Widgets)
find_package(
  FFmpeg
  REQUIRED
  COMPONENTS avcodec avformat avutil swresample swscale
)
# Show Profiles file transfers (S2): the libcurl OBS itself builds against
find_package(CURL REQUIRED)

# the page tabs and the brand's colours and fonts, shared with the vertical canvas (shared/ctd-ui)
if(NOT TARGET OBS::ctd-ui)
  add_subdirectory("${CMAKE_SOURCE_DIR}/shared/ctd-ui" "${CMAKE_BINARY_DIR}/shared/ctd-ui")
endif()

add_library(ctd-engine STATIC)
target_sources(
  ctd-engine
  PRIVATE
    src/engine/audio-norm.c
    src/engine/delay-queue.c
    src/engine/engine.c
    src/engine/hw-decode.c
    src/engine/ltc.c
    src/engine/sync-group.c
    src/engine/tc-text.c
)
target_include_directories(ctd-engine PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/src/engine")
target_link_libraries(ctd-engine PUBLIC FFmpeg::avcodec FFmpeg::avformat FFmpeg::avutil FFmpeg::swresample)
set_property(TARGET ctd-engine PROPERTY FOLDER plugins/ctd-live-source)

# the version CTD Relay and the log show for the plugin
set(_ctd_version 0.1.0)
file(READ src/plugin-support.c.in _ctd_support)
string(REPLACE "@CMAKE_PROJECT_NAME@" "ctd-live-source" _ctd_support "${_ctd_support}")
string(REPLACE "@CMAKE_PROJECT_VERSION@" "${_ctd_version}" _ctd_support "${_ctd_support}")
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/plugin-support.c" "${_ctd_support}")

add_library(ctd-live-source MODULE)
add_library(OBS::ctd-live-source ALIAS ctd-live-source)
target_sources(
  ctd-live-source
  PRIVATE
    "${CMAKE_CURRENT_BINARY_DIR}/plugin-support.c"
    src/api/mediamtx-api.c
    src/api/poller.c
    src/http-client.c
    src/multistream.c
    src/obs/ctd-live-source.c
    src/obs/ctd-settings.c
    src/obs/discovery-core.c
    src/obs/discovery.c
    src/obs/issues.c
    src/obs/failover-core.c
    src/obs/failure-picture.c
    src/obs/failure-probe.c
    src/obs/failover-settings.c
    src/obs/failover.c
    src/obs/keep-live-core.c
    src/obs/keep-live.c
    src/obs/loss-card.c
    src/obs/picture-format.c
    src/obs/loss-video.c
    src/obs/obs-watch.c
    src/obs/servers.c
    src/obs/supervised.c
    src/obs/sync-groups.c
    src/supervised-core.c
    src/sync/relay-timing.c
    src/sync/sync-plan.c
    src/obs/webhook.c
    src/obs/ws-vendor.c
    src/obs/ws-failover.c
    src/obs/ws-parity.c
    src/obs/ws-relay.c
    src/obs/ws-props.c
    src/obs/ws-profiles.c
    src/obs/props-json.c
    src/obsws-config.c
    src/overlay-address.c
    src/overlay-scenes.c
    src/overlays-core.c
    src/plugin-main.c
    src/obs/overlay-source-core.c
    src/obs/overlay-source.c
    src/obs/relay-feed-core.c
    src/obs/relay-feed-source.c
    src/relay-encoder.c
    src/show/apply.c
    src/show/assets.c
    src/show/bundle.c
    src/show/card.c
    src/show/device-map.c
    src/show/devices-identity.c
    src/show/devices.c
    src/show/export.c
    src/show/ini.c
    src/show/json.c
    src/show/library-mirror.c
    src/show/library-plan.c
    src/show/manifest.c
    src/show/scrub.c
    src/show/sha256.c
    src/show/show-fs.c
    src/show/show.c
    src/show/store.c
    src/show/sync-core.c
    src/show/sync-flow.c
    src/show/sync.c
    src/show/tar.c
    src/ui/chat-emotes.cpp
    src/ui/device-map-dialog.cpp
    src/ui/failover-dialog.cpp
    src/ui/feeds-dock.cpp
    src/ui/multistream-dock.cpp
    src/ui/overlay-sources.cpp
    src/ui/overlays-dock.cpp
    src/ui/producer-core.c
    src/ui/producer-dock.cpp
    src/ui/relay-pages.c
    src/ui/servers-dialog.cpp
    src/ui/settings-section.cpp
    src/ui/show-section.cpp
    src/nextcloud/nc-client.c
    src/nextcloud/nc-core.c
    src/nextcloud/nc-keychain.c
    src/nextcloud/nextcloud.c
    src/ui/nextcloud-section.cpp
    src/uplink/uplink-core.c
    src/uplink/uplink-engine.c
    src/uplink/uplink.c
    src/uplink/ws-core.c
)
target_include_directories(ctd-live-source PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
target_link_libraries(
  ctd-live-source
  PRIVATE
    ctd-engine
    CURL::libcurl
    FFmpeg::avcodec
    FFmpeg::avformat
    FFmpeg::avutil
    FFmpeg::swresample
    FFmpeg::swscale
    OBS::ctd-ui
    OBS::frontend-api
    OBS::libobs
    Qt::Core
    Qt::Widgets
    $<$<PLATFORM_ID:Windows>:ws2_32>
    $<$<PLATFORM_ID:Windows>:bcrypt>
    $<$<PLATFORM_ID:Windows>:advapi32>
)
# Nextcloud uploads keep their app password in the login keychain (src/nextcloud/nc-keychain.c)
if(APPLE)
  target_link_libraries(ctd-live-source PRIVATE "-framework Security" "-framework CoreFoundation")
endif()
set_target_properties_obs(
  ctd-live-source
  PROPERTIES FOLDER plugins/ctd-live-source PREFIX "" AUTOMOC ON AUTOUIC ON AUTORCC ON
)
