cmake_minimum_required(VERSION 3.16)
project(ballistic_explosions VERSION 1.0.0 LANGUAGES CXX)

option(BALLISTIC_EXPLOSIONS_BUILD_TESTS "Build ballistic_explosions unit tests" OFF)
option(BALLISTIC_EXPLOSIONS_BUILD_EXAMPLES "Build ballistic_explosions examples" OFF)

add_library(ballistic_explosions INTERFACE)
add_library(ballistic_explosions::explosions ALIAS ballistic_explosions)

target_compile_features(ballistic_explosions INTERFACE cxx_std_20)
target_include_directories(ballistic_explosions INTERFACE
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:include>
)

if(BALLISTIC_EXPLOSIONS_BUILD_EXAMPLES)
    add_executable(ballistic_explosions_quickstart examples/quickstart.cpp)
    target_link_libraries(ballistic_explosions_quickstart PRIVATE ballistic_explosions::explosions)
endif()

if(BALLISTIC_EXPLOSIONS_BUILD_TESTS)
    enable_testing()
    add_executable(ballistic_explosions_tests tests/test_explosions.cpp)
    target_link_libraries(ballistic_explosions_tests PRIVATE ballistic_explosions::explosions)
    add_test(NAME ballistic_explosions_tests COMMAND ballistic_explosions_tests)
endif()
