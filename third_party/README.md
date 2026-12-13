# Third-party licence texts

Licence texts of code that the app serves as-is (see `scripts/copy-vendor.mjs`), copied next to
those files at build time so that every copy carries its licence:

- `LibRaw/`: LibRaw's `COPYRIGHT`, `LICENSE.LGPL` and `LICENSE.CDDL`, from the LibRaw repository
  (github.com/LibRaw/LibRaw). They go to `/vendor/libraw/` with the `libraw-wasm` build of
  LibRaw. The `libraw-wasm` wrapper itself states the ISC licence in its package.json but publishes
  no licence file.

MediaPipe's `LICENSE` and `NOTICE` (Apache-2.0) are copied from the npm package itself, to
`/vendor/mediapipe/` and, for the models, `/models/`.
