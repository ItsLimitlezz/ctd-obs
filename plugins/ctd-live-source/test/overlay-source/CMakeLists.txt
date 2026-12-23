# The Overlay source's rules tests: C only, no libobs. Built from the plugin's CMakeLists (target
# ctd-overlay-source-tests, not part of "all") or on its own:
#   cmake -S test/overlay-source -B build-overlay-source-tests && cmake --build build-overlay-source-tests && ctest
#   --test-dir build-overlay-source-tests
cmake_minimum_required(VERSION 3.28...3.30)

if(CMAKE_CURRENT_SOURCE_DIR STREQUAL CMAKE_SOURCE_DIR)
  project(ctd-overlay-source-tests LANGUAGES C)
  enable_testing()
  set(_ctd_ovs_exclude "")
else()
  set(_ctd_ovs_exclude EXCLUDE_FROM_ALL)
endif()

set(_ctd_ovs_src "${CMAKE_CURRENT_SOURCE_DIR}/../../src")

add_executable(ctd-overlay-source-tests ${_ctd_ovs_exclude})
target_sources(
  ctd-overlay-source-tests
  PRIVATE
    overlay-source-test.c
    "${_ctd_ovs_src}/obs/overlay-source-core.c"
    "${_ctd_ovs_src}/show/json.c"
    "${_ctd_ovs_src}/show/show-fs.c"
)
target_include_directories(ctd-overlay-source-tests PRIVATE "${_ctd_ovs_src}/obs")
if(WIN32)
  # show-fs.c (json.c's file helpers) names its temporary files with BCryptGenRandom
  target_link_libraries(ctd-overlay-source-tests PRIVATE bcrypt)
  target_compile_definitions(ctd-overlay-source-tests PRIVATE _CRT_SECURE_NO_WARNINGS)
else()
  target_link_libraries(ctd-overlay-source-tests PRIVATE m)
endif()
if(MSVC)
  target_compile_options(ctd-overlay-source-tests PRIVATE /W3 /WX /utf-8)
else()
  target_compile_options(ctd-overlay-source-tests PRIVATE -Wall -Wextra -Werror -Wno-unused-function)
endif()
add_test(NAME ctd-overlay-source-tests COMMAND ctd-overlay-source-tests)
