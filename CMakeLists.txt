cmake_minimum_required(VERSION 3.16)
project(shockwave VERSION 1.0.0 LANGUAGES CXX)

include(CMakeDependentOption)
include(CMakePackageConfigHelpers)
include(GNUInstallDirs)

set(_shockwave_is_top_level OFF)
if(CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
    set(_shockwave_is_top_level ON)
endif()

option(SHOCKWAVE_BUILD_TESTS "Build shockwave unit tests" OFF)
option(SHOCKWAVE_BUILD_EXAMPLES "Build shockwave examples" OFF)
option(SHOCKWAVE_WITH_APOGEE "Build optional Apogee C++20 cross-repo bridge example" OFF)
option(SHOCKWAVE_ENABLE_WARNINGS "Enable strict compiler warnings on shockwave targets" ${_shockwave_is_top_level})
option(SHOCKWAVE_INSTALL "Generate install and export targets for shockwave" ${_shockwave_is_top_level})
cmake_dependent_option(SHOCKWAVE_BUILD_METAL_TESTS
    "Build Apple Metal GPU shader tests" ON
    "APPLE;SHOCKWAVE_BUILD_TESTS" OFF)

add_library(shockwave INTERFACE)
add_library(shockwave::shockwave ALIAS shockwave)

target_compile_features(shockwave INTERFACE cxx_std_20)
target_include_directories(shockwave INTERFACE
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
    $<INSTALL_INTERFACE:${CMAKE_INSTALL_INCLUDEDIR}>
)

function(shockwave_apply_warnings target_name)
    if(SHOCKWAVE_ENABLE_WARNINGS)
        if(MSVC)
            target_compile_options(${target_name} PRIVATE /W4)
        else()
            target_compile_options(${target_name} PRIVATE -Wall -Wextra -Wpedantic)
        endif()
    endif()
endfunction()

if(SHOCKWAVE_BUILD_EXAMPLES)
    add_executable(shockwave_quickstart examples/quickstart.cpp)
    target_link_libraries(shockwave_quickstart PRIVATE shockwave::shockwave)
    set_target_properties(shockwave_quickstart PROPERTIES CXX_EXTENSIONS OFF)
    shockwave_apply_warnings(shockwave_quickstart)
endif()

if(SHOCKWAVE_WITH_APOGEE)
    if(NOT TARGET apogee::apogee)
        get_filename_component(_shockwave_apogee_sibling "${CMAKE_CURRENT_SOURCE_DIR}/../Apogee" ABSOLUTE)
        if(EXISTS "${_shockwave_apogee_sibling}/include/apogee/missiles.hpp")
            message(STATUS "Shockwave: linking optional Apogee C++20 bridge against sibling ${_shockwave_apogee_sibling}/include")
            add_library(shockwave_apogee_sibling INTERFACE)
            add_library(apogee::apogee ALIAS shockwave_apogee_sibling)
            target_compile_features(shockwave_apogee_sibling INTERFACE cxx_std_20)
            target_include_directories(shockwave_apogee_sibling INTERFACE "${_shockwave_apogee_sibling}/include")
        else()
            find_package(apogee CONFIG QUIET)
            if(NOT TARGET apogee::apogee)
                include(FetchContent)
                set(APOGEE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
                set(APOGEE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
                set(APOGEE_BUILD_METAL_TESTS OFF CACHE BOOL "" FORCE)
                set(APOGEE_INSTALL OFF CACHE BOOL "" FORCE)
                FetchContent_Declare(
                    apogee
                    GIT_REPOSITORY https://github.com/iddictive/Apogee.git
                    GIT_TAG main
                )
                FetchContent_MakeAvailable(apogee)
            endif()
        endif()
    endif()

    enable_testing()
    add_executable(shockwave_apogee_strike examples/apogee_strike.cpp)
    target_link_libraries(shockwave_apogee_strike PRIVATE shockwave::shockwave apogee::apogee)
    set_target_properties(shockwave_apogee_strike PROPERTIES CXX_EXTENSIONS OFF)
    shockwave_apply_warnings(shockwave_apogee_strike)
    add_test(NAME shockwave_apogee_strike COMMAND shockwave_apogee_strike)
endif()

if(SHOCKWAVE_BUILD_TESTS)
    enable_testing()
    add_executable(shockwave_tests tests/test_explosions.cpp)
    target_link_libraries(shockwave_tests PRIVATE shockwave::shockwave)
    set_target_properties(shockwave_tests PROPERTIES CXX_EXTENSIONS OFF)
    shockwave_apply_warnings(shockwave_tests)
    add_test(NAME shockwave_tests COMMAND shockwave_tests)

    if(SHOCKWAVE_BUILD_METAL_TESTS AND APPLE)
        enable_language(OBJCXX)
        add_executable(shockwave_metal_tests tests/test_metal_shaders.mm)
        target_link_libraries(shockwave_metal_tests PRIVATE
            shockwave::shockwave
            "-framework Metal"
            "-framework Foundation"
        )
        target_compile_options(shockwave_metal_tests PRIVATE -fobjc-arc)
        set_target_properties(shockwave_metal_tests PROPERTIES
            OBJCXX_STANDARD 20
            OBJCXX_STANDARD_REQUIRED ON
            OBJCXX_EXTENSIONS OFF
        )
        shockwave_apply_warnings(shockwave_metal_tests)
        add_test(NAME shockwave_metal_tests COMMAND shockwave_metal_tests)
    endif()
endif()

if(SHOCKWAVE_INSTALL)
    install(TARGETS shockwave EXPORT shockwaveTargets)
    install(DIRECTORY include/shockwave
        DESTINATION "${CMAKE_INSTALL_INCLUDEDIR}"
        PATTERN ".DS_Store" EXCLUDE
    )
    install(EXPORT shockwaveTargets
        FILE shockwaveTargets.cmake
        NAMESPACE shockwave::
        DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/shockwave"
    )
    file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfig.cmake.in"
        "@PACKAGE_INIT@\n\ninclude(\"\${CMAKE_CURRENT_LIST_DIR}/shockwaveTargets.cmake\")\ncheck_required_components(shockwave)\n"
    )
    configure_package_config_file(
        "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfig.cmake.in"
        "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfig.cmake"
        INSTALL_DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/shockwave"
    )
    write_basic_package_version_file(
        "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfigVersion.cmake"
        VERSION "${PROJECT_VERSION}"
        COMPATIBILITY SameMajorVersion
        ARCH_INDEPENDENT
    )
    install(FILES
        "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfig.cmake"
        "${CMAKE_CURRENT_BINARY_DIR}/shockwaveConfigVersion.cmake"
        DESTINATION "${CMAKE_INSTALL_LIBDIR}/cmake/shockwave"
    )
endif()
