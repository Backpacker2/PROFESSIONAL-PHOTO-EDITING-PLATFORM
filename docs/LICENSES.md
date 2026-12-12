# Third-party licences

| Component | Licence | Use |
| --------- | ------- | --- |
| Next.js, React | MIT | Application framework |
| Tailwind CSS | MIT | Styling |
| LibRaw (via `libraw-wasm`) | LibRaw: LGPL-2.1 or CDDL-1.0; wrapper: ISC | RAW decoding. Loaded as a separate WebAssembly module so it can be replaced, which satisfies LGPL relinking requirements. Commercial use is allowed under either licence. |
| fast-xml-parser | MIT | XMP parsing |
| fflate | MIT | ZIP reading/writing |
| exifr | MIT | EXIF/XMP metadata |
| idb | ISC | IndexedDB wrapper |
| MediaPipe Tasks Vision | Apache-2.0 | On-device AI runtime (WebAssembly, served from /vendor/mediapipe) |
| MediaPipe selfie multiclass, DeepLab v3, EfficientDet-Lite0 and EfficientNet-Lite0 models | Published by Google in MediaPipe's model storage; licence per their model cards (to be confirmed, see TODO) | AI selections and content labels for search. Downloaded at build time by `scripts/fetch-models.mjs` (checked by SHA-256), not committed. |
| Supabase JS | MIT | Cloud backend client |
| Stripe Node | MIT | Payments |

## Test fixtures

RAW sample files are downloaded by `npm run fixtures` and are not committed:

- Canon EOS 5D Mark II CR2, Nikon NEF — from the `rawpy` project test folder (MIT).
- Sony ARW — from the `LibRaw-Wasm` project (ISC).
- Canon EOS M50 CR3 (RAW and C-RAW) — from the `canon_cr3` format documentation project.
- `tests/fixtures/ai/portrait.jpg` — a MediaPipe test image from its asset storage: an official US government portrait (public domain).

Lightroom preset fixtures in `tests/fixtures/presets` were written for this project following the
published XMP / Camera Raw Settings structure; they contain no third-party preset content.

## Trademarks

Adobe, Lightroom and Camera Raw are trademarks of Adobe. This project reads Lightroom preset files
for interoperability only and contains no Adobe code, icons or designs.
