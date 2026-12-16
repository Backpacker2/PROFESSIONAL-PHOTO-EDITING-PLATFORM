# Native proof of concept (Rust + Swift): progress

Branch: `claude/rust-poc`. Plan and background: [../docs/NATIVE_PLAN.md](../docs/NATIVE_PLAN.md) (phase A).
This file is the hand-over between sessions/agents: update it with every commit.

## Goal of phase A (go/no-go)

Open a RAW file in Rust (LibRaw), develop it with the same maths as the web app (CPU reference +
wgpu/WGSL on the GPU), and show it in a SwiftUI window on a Mac with sliders, fast enough to drag.

## Status

| # | Task | State | Evidence |
|---|------|-------|----------|
| 1 | Cargo workspace `native/` (pe-develop, pe-raw, pe-ffi, pe-cli) | done | `cargo build` |
| 2 | Golden data from the TypeScript CPU renderer | done | `native/golden/develop.golden.ts` → `crates/pe-develop/tests/golden/` |
| 3 | pe-develop: colour science, curves, tone LUT, settings (JSON-compatible with `.pepedit`), CPU renderer | done | `cpu_matches_typescript` test: 17 cases, max diff 6e-8 |
| 4 | pe-develop: wgpu compute shader (develop.wgsl) | done | `gpu_matches_cpu` test on llvmpipe (Vulkan): max diff 2.5e-6 |
| 5 | pe-raw: LibRaw (rsraw-sys) decode to linear Rec.2020, same LibRaw settings as the web app; JPEG/PNG/TIFF via `image` | done | `real_raw_files` test: CR2, NEF, ARW, CR3, C-RAW CR3 decode (needs `npm run fixtures`) |
| 6 | pe-cli: render/bench a RAW or JPEG to PNG, timings | done | `pe-cli render/bench`; GPU vs CPU PNG: max 1 code value apart on 0.005 % of pixels |
| 7 | pe-ffi: UniFFI API (`Editor.open/render`), Swift bindings generated | done | `scripts/ffi_smoke.sh`: same scaffolding exercised through generated Python bindings (open, errors, 5 renders) |
| 8 | apple/: SwiftUI app (Swift package, `PhotoPoc`), Swift CLI check (`PhotoPocCheck`), `build.sh` (xcframework) | written, not yet compiled | needs a Mac: see CI (task 9) |
| 9 | CI on a macOS runner (`.github/workflows/native-macos.yml`): cargo test, FFI smoke, bench, xcframework, swift build, PhotoPocCheck | blocked | run 49867876121, 2 attempts: both cancelled with "job was not acquired by Runner of type hosted"; no code ran. Likely the account's Actions limits for macOS on a private repo (spending limit / minutes), possibly capacity. Owner: check GitHub Settings → Billing → Actions, then re-run, or test on a Mac (below) |
| 10 | Run on a real Mac, measure (owner) | todo | |

## Supported settings (so far)

White balance (temperature, tint; mode "asShot"), exposure, contrast, highlights, shadows, whites,
blacks, parametric tone curve, point curves (master/R/G/B), vibrance, saturation; profile
"Standard" incl. its RAW base contrast. Any other setting that differs from the web app's
defaults is listed by `pe_develop::settings::unsupported_settings` (never silently ignored).

## How to run

```bash
cd native
cargo test                      # all tests (GPU tests need a GPU or a software Vulkan driver)
PE_ALLOW_NO_GPU=1 cargo test    # without any GPU: GPU tests print "NOT RUN" instead of failing
./scripts/ffi_smoke.sh          # FFI end-to-end via Python bindings (needs `npm run fixtures`)
cargo run --release -p pe-cli -- bench ../tests/fixtures/raw/canon-eos-m50.cr3
cargo run --release -p pe-cli -- render photo.cr3 -o out.png --exposure 0.5 --shadows 30
# Regenerate golden data after changing the TypeScript pipeline (from the repo root):
npx vitest run --config native/golden/vitest.config.mts
```

On Linux without a GPU: `apt-get install mesa-vulkan-drivers` gives the llvmpipe software driver.

## Measurements

| Where | What | Result |
|-------|------|--------|
| Linux container, llvmpipe (software GPU, 4 cores) | 2560 × 1707 GPU render + read-back | 92 ms + 8 ms (a real GPU is far faster) |
| same | CR3 (6024 × 4020) LibRaw decode, full demosaic | 2.2 s |
| same | 2560 × 1708 slider step (bench, GPU) | avg 49 ms; CPU renderer (4 threads) 212 ms |
| same | 1600 × 1068 render through the FFI incl. copy to the caller | 26 ms |

## On a Mac (owner)

```bash
# Once: Xcode (App Store) and Rust (https://rustup.rs)
git checkout claude/rust-poc
bash scripts/fetch-fixtures.sh            # optional: sample RAW files
cd native/apple && ./build.sh             # Rust core → xcframework + Swift bindings
swift run -c release PhotoPoc             # opens the window; Open… a RAW/JPEG and drag the sliders
swift run -c release PhotoPocCheck ../../tests/fixtures/raw/canon-eos-m50.cr3   # numbers without UI
```

## Next steps / notes for the next agent

- **Blocker for task 8/9/10:** nothing Swift has been compiled yet. First thing on a Mac: `cd native/apple && ./build.sh && swift run -c release PhotoPocCheck <photo>`; fix compile errors there (most likely spots: Swift concurrency warnings in EditorModel.swift, linker flags in Package.swift).
- After that works, phase A's remaining question is speed on real hardware: note the PhotoPocCheck numbers and the frames/s shown in the app here.
- Possible next step after phase A: render straight into a CAMetalLayer (wgpu surface) instead of reading pixels back, see docs/NATIVE_PLAN.md §3.
- Keep cpu.rs, develop.wgsl and the TypeScript pixelOps.ts in step; the tests above catch drift.
- The Swift part cannot be compiled in a Linux container: verify it on the macOS CI runner.
