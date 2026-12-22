cmake_minimum_required(VERSION 3.28...3.30)

# CTD OBS: what the Qt UI of more than one CTD module draws the same way (the brand's colours and fonts, the page tabs
# of a dock). Headers only: a module links OBS::ctd-ui and includes "ctd-ui/<name>.hpp".
find_package(Qt6 REQUIRED Core Widgets)

add_library(ctd-ui INTERFACE)
add_library(OBS::ctd-ui ALIAS ctd-ui)

target_sources(ctd-ui INTERFACE page-tabs.hpp palette.hpp)
# the folder above, so an include names the folder: "ctd-ui/page-tabs.hpp"
target_include_directories(ctd-ui INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/..")

target_link_libraries(ctd-ui INTERFACE Qt::Core Qt::Widgets OBS::libobs)
