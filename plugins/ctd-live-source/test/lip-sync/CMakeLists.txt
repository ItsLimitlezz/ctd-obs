# Lip sync: when a picture is shown (libobs/obs-async-timed.h), and how much later sound and picture play so that it is
# ready by then (src/engine/av-lead.h); no FFmpeg, no libobs.
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-lip-sync-tests LANGUAGES C)

add_executable(ctd-lip-sync-tests lip-sync-test.c)
target_include_directories(ctd-lip-sync-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../src/engine"
                                                      "${CMAKE_CURRENT_SOURCE_DIR}/../../../../libobs")
if(MSVC)
  target_compile_options(ctd-lip-sync-tests PRIVATE /W4 /WX)
else()
  target_compile_options(ctd-lip-sync-tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME lip-sync COMMAND ctd-lip-sync-tests)
