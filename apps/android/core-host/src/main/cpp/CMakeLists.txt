# For Android, by the app's build. The library for the tests on a computer is hermes.ts's.
cmake_minimum_required(VERSION 3.22)
project(lydiehermes CXX)
set(CMAKE_CXX_STANDARD 20)

find_package(hermes-engine REQUIRED CONFIG)
# Hermes for Android looks for it by this name and does not bring it.
# Paths in the libraries start at the repository, not at the folders of the machine that built them.
get_filename_component(REPOSITORY "${CMAKE_CURRENT_LIST_DIR}/../../../../../.." ABSOLUTE)
add_compile_options("-ffile-prefix-map=${REPOSITORY}=.")
add_library(jsi SHARED ${HERMES}/include/jsi/jsi.cpp)
target_include_directories(jsi PUBLIC ${HERMES}/include)
add_library(lydiehermes SHARED hermes.cpp)
target_link_libraries(lydiehermes hermes-engine::hermesvm jsi)
