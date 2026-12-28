#!/bin/bash
# Compiles libheif.js and libheif.wasm: libheif with libde265 as its only codec, no encoder, one thread, no eval. Runs in the
# stage `decoder` of the web image's Dockerfile, which pins the sources and the compiler, and without a network.
#   build.sh <folder for the two files>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$1
# Not every core: the host may have other work.
jobs=4
mkdir -p "$out" /tmp/heic
cd /tmp/heic
tar xzf "$here"/libheif-*.tar.gz
tar xzf "$here"/libde265-*.tar.gz
# No path of this build in the result.
export CFLAGS="-O3 -ffile-prefix-map=$PWD=." CXXFLAGS="-O3 -ffile-prefix-map=$PWD=."

emcmake cmake -S libde265-* -B de265 -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$PWD/installed" -DBUILD_SHARED_LIBS=OFF \
  -DENABLE_SDL=OFF -DENABLE_SIMD=OFF -DENABLE_DECODER=OFF -DENABLE_ENCODER=OFF
cmake --build de265 -j "$jobs" --target install

off=()
for part in X265 KVAZAAR UVG266 VVDEC VVENC X264 OpenH264_DECODER DAV1D AOM_DECODER AOM_ENCODER SvtEnc RAV1E JPEG_DECODER JPEG_ENCODER \
  OpenJPEG_ENCODER OpenJPEG_DECODER FFMPEG_DECODER OPENJPH_ENCODER UNCOMPRESSED_CODEC WEBCODECS LIBSHARPYUV HEADER_COMPRESSION EXAMPLES GDK_PIXBUF; do
  off+=("-DWITH_$part=OFF")
done
# The define leaves out libheif's own JavaScript binding: the worker calls the C functions.
CXXFLAGS="$CXXFLAGS -D__EMSCRIPTEN_STANDALONE_WASM__" emcmake cmake -S libheif-* -B heif -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DENABLE_PLUGIN_LOADING=OFF -DBUILD_TESTING=OFF -DBUILD_DOCUMENTATION=OFF -DENABLE_MULTITHREADING_SUPPORT=OFF -DWITH_LIBDE265=ON "${off[@]}" \
  -DLIBDE265_INCLUDE_DIR="$PWD/installed/include" -DLIBDE265_LIBRARY="$PWD/installed/lib/libde265.a"
cmake --build heif -j "$jobs" --target heif

# What src/workers/heic.worker.ts calls, and nothing else: the linker leaves the rest out.
calls=(
  malloc free
  heif_context_alloc heif_context_set_maximum_image_size_limit heif_context_read_from_memory_without_copy heif_context_get_primary_image_handle
  heif_image_handle_get_width heif_image_handle_get_height heif_image_handle_get_ispe_width heif_image_handle_get_ispe_height
  heif_image_handle_has_alpha_channel heif_image_handle_get_raw_color_profile_size heif_image_handle_get_raw_color_profile
  heif_image_handle_get_image_tiling heif_image_handle_decode_image_tile heif_decode_image
  heif_image_get_width heif_image_get_height heif_image_get_plane_readonly2 heif_image_release
)
em++ -O3 heif/libheif/libheif.a installed/lib/libde265.a -o "$out/libheif.js" \
  -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=libheif -sENVIRONMENT=worker -sDYNAMIC_EXECUTION=0 -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=512MB -sINCOMING_MODULE_JS_API=wasmBinary \
  -sEXPORTED_FUNCTIONS="$(printf '_%s,' "${calls[@]}" | sed 's/,$//')" -sEXPORTED_RUNTIME_METHODS=HEAPU8
chmod a+r "$out"/libheif.*
