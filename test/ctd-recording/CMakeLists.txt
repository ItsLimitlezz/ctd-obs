# CTD OBS: tests for a recording whose disk fails, fills up, stops answering or is just slow
# (libobs/util/buffered-file-serializer.c, the file writer of the Hybrid MP4 output). The "disk" is a FILE made with
# fopencookie that fails, blocks or sleeps on request, so nothing here needs a real faulty disk.
# A standalone project, so it builds without OBS's dependencies (Linux with glibc only: fopencookie):
#   cmake -S test/ctd-recording -B build_ctd_recording_test && cmake --build build_ctd_recording_test && ctest --test-dir build_ctd_recording_test
# The tests of the stop watchdog in libobs/obs-output.c and of the audio thread's turn at the graphics thread's lock
# need a built libobs: see output-stop-test.c and audio-keeps-up-test.c.
cmake_minimum_required(VERSION 3.16)
project(ctd-recording-test LANGUAGES C)

if(NOT CMAKE_SYSTEM_NAME STREQUAL "Linux")
  message(FATAL_ERROR "ctd-recording-test uses fopencookie (glibc): build it on Linux")
endif()

find_package(Threads REQUIRED)

set(libobs_util ../../libobs/util)
# file-writer-test.c includes buffered-file-serializer.c itself (to shorten its stall time)
add_executable(
  ctd-file-writer-test
  file-writer-test.c
  ${libobs_util}/threading-posix.c
  ${libobs_util}/bmem.c
  ${libobs_util}/dstr.c
  ${libobs_util}/base.c
  ${libobs_util}/utf8.c
)
target_include_directories(ctd-file-writer-test PRIVATE ../../libobs ${libobs_util})
target_compile_definitions(ctd-file-writer-test PRIVATE _GNU_SOURCE)
target_link_libraries(ctd-file-writer-test PRIVATE Threads::Threads)
set_target_properties(ctd-file-writer-test PROPERTIES C_STANDARD 17 C_EXTENSIONS ON)

enable_testing()
add_test(NAME ctd-file-writer-test COMMAND ctd-file-writer-test)
set_tests_properties(ctd-file-writer-test PROPERTIES TIMEOUT 120)
