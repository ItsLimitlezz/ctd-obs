# Network discovery rules tests: C only, no libobs. Built from the plugin's CMakeLists (target ctd-discovery-tests,
# not part of "all") or on its own:
#   cmake -S test/discovery -B build-discovery-tests && cmake --build build-discovery-tests && ctest --test-dir
#   build-discovery-tests
# ctd-discovery-e2e (only with -DCTD_DISCOVERY_E2E=ON; e2e/discovery-e2e.sh builds and runs it) is the real announcer
# (src/obs/discovery.c, its Bonjour half) against Avahi's dns_sd library on Linux. Needs libobs and
# libavahi-compat-libdnssd-dev.
cmake_minimum_required(VERSION 3.28...3.30)

if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR)
  project(ctd-discovery-tests LANGUAGES C)
  enable_testing()
  set(_ctd_disc_exclude "")
else()
  set(_ctd_disc_exclude EXCLUDE_FROM_ALL)
endif()

set(_ctd_disc_src "${CMAKE_CURRENT_SOURCE_DIR}/../../src")

add_executable(ctd-discovery-tests ${_ctd_disc_exclude})
target_sources(ctd-discovery-tests PRIVATE discovery-test.c "${_ctd_disc_src}/obs/discovery-core.c")
target_include_directories(ctd-discovery-tests PRIVATE "${_ctd_disc_src}/obs")
if(MSVC)
  target_compile_definitions(ctd-discovery-tests PRIVATE _CRT_SECURE_NO_WARNINGS)
  target_compile_options(ctd-discovery-tests PRIVATE /W3 /WX /utf-8)
else()
  target_compile_options(ctd-discovery-tests PRIVATE -Wall -Wextra -Werror)
endif()
add_test(NAME ctd-discovery-tests COMMAND ctd-discovery-tests)

option(CTD_DISCOVERY_E2E "Build ctd-discovery-e2e (Linux, Avahi's dns_sd library)" OFF)
if(CTD_DISCOVERY_E2E)
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(CTD_DISC_E2E REQUIRED IMPORTED_TARGET libobs avahi-compat-libdns_sd)
  add_executable(ctd-discovery-e2e EXCLUDE_FROM_ALL)
  target_sources(
    ctd-discovery-e2e
    PRIVATE e2e/discovery-e2e.c "${_ctd_disc_src}/obs/discovery.c" "${_ctd_disc_src}/obs/discovery-core.c"
  )
  target_include_directories(ctd-discovery-e2e PRIVATE "${_ctd_disc_src}" "${_ctd_disc_src}/obs")
  target_compile_definitions(ctd-discovery-e2e PRIVATE CTD_DISCOVERY_DNS_SD)
  target_compile_options(
    ctd-discovery-e2e
    PRIVATE -Wall -Wextra -Werror -include "${CMAKE_CURRENT_SOURCE_DIR}/e2e/frontend-compat.h"
  )
  target_link_libraries(ctd-discovery-e2e PRIVATE PkgConfig::CTD_DISC_E2E)
endif()
