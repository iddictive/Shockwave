cmake_minimum_required(VERSION 3.16)
project(shockwave VERSION 1.0.0 LANGUAGES CXX)

option(SHOCKWAVE_BUILD_TESTS "Build shockwave unit tests" OFF)
option(SHOCKWAVE_BUILD_EXAMPLES "Build shockwave examples" OFF)

add_library(shockwave INTERFACE)
add_library(shockwave::shockwave ALIAS shockwave)

target_compile_features(shockwave INTERFACE cxx_std_20)
target_include_directories(shockwave INTERFACE
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>
)

if(SHOCKWAVE_BUILD_EXAMPLES)
    add_executable(shockwave_quickstart examples/quickstart.cpp)
    target_link_libraries(shockwave_quickstart PRIVATE shockwave::shockwave)
endif()

if(SHOCKWAVE_BUILD_TESTS)
    enable_testing()
    add_executable(shockwave_tests tests/test_explosions.cpp)
    target_link_libraries(shockwave_tests PRIVATE shockwave::shockwave)
    add_test(NAME shockwave_tests COMMAND shockwave_tests)
endif()
