#!/usr/bin/env bash
# Builds the Rust core as a static library, generates the Swift bindings and packs both into
# build/PeFfi.xcframework for Package.swift. Run on a Mac with Xcode and Rust installed.
set -euo pipefail
cd "$(dirname "$0")"
export MACOSX_DEPLOYMENT_TARGET=13.0

(cd .. && cargo build --release -p pe-ffi --features cli)
LIB_DIR=../target/release

rm -rf build && mkdir -p build/headers build/generated
"$LIB_DIR/uniffi-bindgen" generate --library "$LIB_DIR/libpe_ffi.dylib" --language swift --no-format --out-dir build/generated
cp build/generated/pe_ffi.swift Sources/PeFfi/pe_ffi.swift
cp build/generated/pe_ffiFFI.h build/headers/
cp build/generated/pe_ffiFFI.modulemap build/headers/module.modulemap

xcodebuild -create-xcframework -library "$LIB_DIR/libpe_ffi.a" -headers build/headers -output build/PeFfi.xcframework
echo "Done. Now: swift run -c release PhotoPoc"
