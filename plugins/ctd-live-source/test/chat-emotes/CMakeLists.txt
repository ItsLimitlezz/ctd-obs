# The emotes in the docks' chat (src/ui/chat-emotes.cpp): loading, drawing, copying. Needs Qt 6 and libobs's headers and
# library, no OBS and no screen:
#   cmake -S test/chat-emotes -B build-chat-emotes && cmake --build build-chat-emotes
#   QT_QPA_PLATFORM=offscreen ctest --test-dir build-chat-emotes --output-on-failure
cmake_minimum_required(VERSION 3.28...3.30)
project(ctd-chat-emotes-tests LANGUAGES C CXX)
enable_testing()
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_AUTOMOC ON)
find_package(Qt6 REQUIRED COMPONENTS Core Gui Widgets)
find_package(libobs REQUIRED)
set(_src "${CMAKE_CURRENT_SOURCE_DIR}/../../src")
add_executable(
  ctd-chat-emotes-tests
  chat-emotes-test.cpp
  "${_src}/ui/chat-emotes.cpp"
  "${_src}/ui/chat-emotes.hpp"
  "${_src}/ui/producer-core.c"
)
target_include_directories(ctd-chat-emotes-tests PRIVATE "${_src}/ui")
target_link_libraries(ctd-chat-emotes-tests PRIVATE OBS::libobs Qt6::Widgets m)
target_compile_options(ctd-chat-emotes-tests PRIVATE -Wall -Wextra -Werror)
add_test(NAME ctd-chat-emotes-tests COMMAND ctd-chat-emotes-tests)
set_tests_properties(ctd-chat-emotes-tests PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
