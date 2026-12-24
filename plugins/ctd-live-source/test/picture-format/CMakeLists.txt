# The picture formats OBS is given (src/obs/picture-format.c), against FFmpeg's software decoder; libobs's headers only.
# Run by picture-format-test.sh, which makes the clips.
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-picture-format-tests LANGUAGES C)

find_package(PkgConfig REQUIRED)
pkg_check_modules(FFMPEG REQUIRED IMPORTED_TARGET libavformat libavcodec libavutil)

set(_ctd_src "${CMAKE_CURRENT_SOURCE_DIR}/../../src")
add_executable(ctd-picture-format-tests picture-format-test.c "${_ctd_src}/obs/picture-format.c")
target_include_directories(ctd-picture-format-tests PRIVATE "${_ctd_src}/obs" "${CMAKE_CURRENT_SOURCE_DIR}/../../../../libobs")
target_link_libraries(ctd-picture-format-tests PRIVATE PkgConfig::FFMPEG)
target_compile_options(ctd-picture-format-tests PRIVATE -Wall -Wextra -Werror)
