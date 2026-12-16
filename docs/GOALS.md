# Goals

Written per [WORKING_METHOD.md](WORKING_METHOD.md): first dream big without judging feasibility,
then work towards it. A goal is only declared infeasible with evidence (a measurement, a failed
experiment, a hard platform limit) recorded in the "Evidence" column.

## The owner's end goal (fixed)

A working product on **MacBook, iPhone, Android phone and Windows laptop**, running **fully
locally**, with **nothing in the product that costs money**.

## The big, "delusional" goals

The North Star: **the best photo editor in the world is free, runs on every device you own, and
never needs the internet.**

| # | Goal | Measurable target | Status | Evidence |
|---|------|-------------------|--------|----------|
| G1 | Every device, one product | Same app, same edits, same pixels on macOS, iOS, Android, Windows (and Linux, the web) | in progress | Rust core matches the TS pipeline to 6e-8 (native/PROGRESS.md) |
| G2 | Instant | Any RAW shows a usable preview in < 300 ms; every slider at ≥ 60 fps on a 5-year-old phone, 120 fps on a laptop | open | |
| G3 | No limits | 100+ MP photos, 1,000,000-photo catalogues, full-resolution editing without tiles the user notices | open | |
| G4 | Every camera | Every RAW format LibRaw supports (1,000+ cameras) on every platform, day one for new cameras via updates | in progress | CR2, CR3, NEF, ARW decode natively |
| G5 | Lightroom without Lightroom | Every Lightroom preset and XMP sidecar imports with a pixel result a photographer cannot tell apart; nothing silently dropped | in progress (web) | presets module in the web app |
| G6 | AI that never phones home | Subject/sky/person masks, object removal, denoise, upscaling, auto-tagging and natural-language search, all on device, all free models | open | |
| G7 | Your devices are your cloud | Edits and photos sync phone ↔ laptop directly (LAN / peer-to-peer), end-to-end encrypted, no server, no account | open | |
| G8 | Never lose anything | Non-destructive forever: originals untouched, full history, crash-safe catalogue, open file formats (`.pepedit`, XMP) | in progress (web) | |
| G9 | Colour you can trust | Colour-managed on every screen (Display P3/EDR on Apple, ICC on Windows), soft-proofing, print profiles | open | |
| G10 | Pro tools, all of them | Masks, healing, HDR, panorama, focus stacking, tethering, batch workflows, export presets: at least what Lightroom Classic offers | in progress (web) | |
| G11 | For everyone | Accessible (screen readers, keyboard-only), localised (20+ languages), runs on low-end hardware | open | |
| G12 | Free in every sense | No ads, no tracking, no account; installable from the stores and as a direct download; costs the user nothing | open | |
| G13 | Small and secure | App < 50 MB without AI models; sandboxed; no network access unless the user syncs; reproducible builds | open | |

## How we get there (order)

1. One shared Rust core for all heavy work (decode, develop, export, catalogue, AI) — started.
2. One shell that reaches all four platforms quickly, so the product is usable early (see
   NATIVE_PLAN.md, "Platform decision").
3. Move features from the TypeScript engine into the Rust core one by one, each proven equal by
   golden tests, then raise speed until G2 is met.
4. Local AI, peer-to-peer sync, colour management: the goals no competitor offers for free.
