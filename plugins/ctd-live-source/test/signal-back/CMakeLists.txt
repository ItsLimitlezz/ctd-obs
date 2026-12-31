# Is a camera that was gone really back (src/engine/signal-back.h), and what it shows until the failover has left it
# (src/obs/loss-hold.h); no FFmpeg, no libobs.
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-signal-back-tests LANGUAGES C)

add_executable(ctd-signal-back-tests signal-back-test.c)
target_include_directories(ctd-signal-back-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../src/engine"
                                                         "${CMAKE_CURRENT_SOURCE_DIR}/../../src/obs")
if(MSVC)
  target_compile_options(ctd-signal-back-tests PRIVATE /W4 /WX)
else()
  target_compile_options(ctd-signal-back-tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME signal-back COMMAND ctd-signal-back-tests)
