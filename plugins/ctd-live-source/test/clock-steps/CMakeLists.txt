# RTSP timestamps corrected in the middle of the stream (src/engine/clock-steps.h); no FFmpeg, no libobs.
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-clock-steps-tests LANGUAGES C)

add_executable(ctd-clock-steps-tests clock-steps-test.c)
target_include_directories(ctd-clock-steps-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../src/engine")
if(MSVC)
  target_compile_options(ctd-clock-steps-tests PRIVATE /W4 /WX)
else()
  target_compile_options(ctd-clock-steps-tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME clock-steps COMMAND ctd-clock-steps-tests)
