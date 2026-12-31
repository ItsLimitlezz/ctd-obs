# Auto-failover rules tests: C only, no libobs. Built from the plugin's CMakeLists (target ctd-failover-tests, not part
# of "all") or on its own:
#   cmake -S test/failover -B build-failover-tests && cmake --build build-failover-tests && ctest --test-dir
#   build-failover-tests
# On its own and where pkg-config finds libobs there is one more target, not part of "all": ctd-failover-settings-tests,
# the settings as the scene collection holds them (libobs's obs_data; any libobs will do, CI uses Ubuntu's):
#   cmake --build build-failover-tests --target ctd-failover-settings-tests && build-failover-tests/ctd-failover-settings-tests
# The OBS side against a real libobs with a real vertical canvas is obs/failover-obs-test.sh.
cmake_minimum_required(VERSION 3.28...3.30)

if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR)
  project(ctd-failover-tests LANGUAGES C)
  enable_testing()
  set(_ctd_fo_exclude "")
else()
  set(_ctd_fo_exclude EXCLUDE_FROM_ALL)
endif()

set(_ctd_fo_src "${CMAKE_CURRENT_SOURCE_DIR}/../../src/obs")

add_executable(ctd-failover-tests ${_ctd_fo_exclude})
target_sources(ctd-failover-tests PRIVATE failover-test.c "${_ctd_fo_src}/failover-core.c")
target_include_directories(ctd-failover-tests PRIVATE "${_ctd_fo_src}")
if(MSVC)
  target_compile_definitions(ctd-failover-tests PRIVATE _CRT_SECURE_NO_WARNINGS)
  target_compile_options(ctd-failover-tests PRIVATE /W3 /WX /utf-8)
else()
  target_compile_options(ctd-failover-tests PRIVATE -Wall -Wextra -Werror)
endif()
add_test(NAME ctd-failover-tests COMMAND ctd-failover-tests)

add_executable(ctd-failure-picture-tests ${_ctd_fo_exclude})
target_sources(ctd-failure-picture-tests PRIVATE failure-picture-test.c "${_ctd_fo_src}/failure-picture.c")
target_include_directories(ctd-failure-picture-tests PRIVATE "${_ctd_fo_src}")
if(MSVC)
  target_compile_definitions(ctd-failure-picture-tests PRIVATE _CRT_SECURE_NO_WARNINGS)
  target_compile_options(ctd-failure-picture-tests PRIVATE /W3 /WX /utf-8)
else()
  target_compile_options(ctd-failure-picture-tests PRIVATE -Wall -Wextra -Werror)
endif()
add_test(NAME ctd-failure-picture-tests COMMAND ctd-failure-picture-tests)

# The settings in libobs's obs_data (settings-test.c): Linux and macOS, on its own, with libobs (dev) from pkg-config.
if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR AND NOT WIN32)
  find_package(PkgConfig QUIET)
  if(PkgConfig_FOUND)
    pkg_check_modules(CTD_FO_LIBOBS QUIET IMPORTED_TARGET libobs)
  endif()
  if(CTD_FO_LIBOBS_FOUND)
    add_executable(ctd-failover-settings-tests EXCLUDE_FROM_ALL)
    target_sources(
      ctd-failover-settings-tests
      PRIVATE
        settings-test.c
        "${_ctd_fo_src}/failover-core.c"
        "${_ctd_fo_src}/failover-settings.c"
        "${_ctd_fo_src}/failure-picture.c"
    )
    target_include_directories(ctd-failover-settings-tests PRIVATE "${_ctd_fo_src}")
    target_link_libraries(ctd-failover-settings-tests PRIVATE PkgConfig::CTD_FO_LIBOBS)
    target_compile_options(ctd-failover-settings-tests PRIVATE -Wall -Wextra -Werror)
  endif()
endif()
