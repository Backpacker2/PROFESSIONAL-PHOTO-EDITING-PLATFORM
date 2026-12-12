#!/usr/bin/env bash
# Downloads real, openly published RAW sample files used by the RAW decoding tests.
# They are too large to keep in git. Sources:
#   - Canon EOS 5D Mark II CR2 and Nikon NEF: https://github.com/letmaik/rawpy (test/ folder, MIT)
#   - Sony ARW: https://github.com/ybouane/LibRaw-Wasm (example-sony.ARW, ISC)
#   - Canon CR3 (RAW and C-RAW): https://github.com/lclevy/canon_cr3 (samples/ folder)
# AI segmentation tests use MediaPipe's own test photos (mediapipe-assets, published with the
# Apache-2.0 MediaPipe repository): an official US government portrait (public domain).
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)/tests/fixtures/raw"
mkdir -p "$DIR"

fetch() {
  local url="$1" out="$DIR/$2"
  if [[ -s "$out" ]]; then echo "ok      $2"; return; fi
  echo "fetch   $2"
  curl -fsSL --retry 3 -o "$out.part" "$url" && mv "$out.part" "$out"
}

fetch "https://raw.githubusercontent.com/letmaik/rawpy/main/test/RAW_CANON_5DMARK2_PREPROD.CR2" "canon-5d-mark-ii.cr2"
fetch "https://raw.githubusercontent.com/letmaik/rawpy/main/test/iss030e122639.NEF" "nikon-iss030.nef"
fetch "https://raw.githubusercontent.com/ybouane/LibRaw-Wasm/main/example-sony.ARW" "sony.arw"
fetch "https://raw.githubusercontent.com/lclevy/canon_cr3/master/samples/IMG_0482_raw.CR3" "canon-eos-m50.cr3"
fetch "https://raw.githubusercontent.com/lclevy/canon_cr3/master/samples/IMG_0483_craw.CR3" "canon-eos-m50-craw.cr3"

AI_DIR="$(cd "$(dirname "$0")/.." && pwd)/tests/fixtures/ai"
mkdir -p "$AI_DIR"
for name in portrait.jpg; do
  if [[ -s "$AI_DIR/$name" ]]; then echo "ok      $name"; continue; fi
  echo "fetch   $name"
  curl -fsSL --retry 3 -o "$AI_DIR/$name.part" "https://storage.googleapis.com/mediapipe-assets/$name" && mv "$AI_DIR/$name.part" "$AI_DIR/$name"
done
