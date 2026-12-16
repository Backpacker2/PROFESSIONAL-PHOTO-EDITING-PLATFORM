#!/usr/bin/env bash
# Builds pe-ffi, generates Python bindings from the library and runs scripts/ffi_smoke.py.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --release -p pe-ffi --features cli
OUT=target/ffi-python
rm -rf "$OUT" && mkdir -p "$OUT"
LIB=target/release/libpe_ffi.so
[[ "$(uname)" == "Darwin" ]] && LIB=target/release/libpe_ffi.dylib
./target/release/uniffi-bindgen generate --library "$LIB" --language python --no-format --out-dir "$OUT"
cp "$LIB" "$OUT/"
python3 scripts/ffi_smoke.py "$OUT" "${1:-../tests/fixtures/raw/canon-eos-m50.cr3}"
