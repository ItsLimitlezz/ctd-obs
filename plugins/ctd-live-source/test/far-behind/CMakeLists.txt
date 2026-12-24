# A network so slow that OBS drops the sound (src/engine/far-behind.h); no FFmpeg, no libobs.
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-far-behind-tests LANGUAGES C)

add_executable(ctd-far-behind-tests far-behind-test.c)
target_include_directories(ctd-far-behind-tests PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/../../src/engine")
if(MSVC)
  target_compile_options(ctd-far-behind-tests PRIVATE /W4 /WX)
else()
  target_compile_options(ctd-far-behind-tests PRIVATE -Wall -Wextra -Werror)
endif()

enable_testing()
add_test(NAME far-behind COMMAND ctd-far-behind-tests)
