# TODO — live checklist

Legend: `[x]` done and tested · `[~]` partly done (see note) · `[ ]` not started.
Only tick a box when the feature works and has a test.

## Phase 0 — Foundation
- [x] Next.js + TypeScript + Tailwind scaffold
- [x] Lint, typecheck, Vitest, Playwright scripts
- [ ] Module folders with public `index.ts`
- [x] README with setup instructions

## Phase 1 — Interface & library
- [ ] Dark design system (colours, typography, slider, panel, buttons, icons)
- [ ] Desktop shell: top bar, left panel, centre view, right panel, filmstrip, collapsible panels
- [ ] Mobile shell: full-screen preview, bottom nav, slide-up panels, swipe, pinch-zoom
- [~] Catalog in IndexedDB (photos, albums, folders, collections, smart collections) — data layer + tests done, UI pending
- [~] Ratings, colour labels, pick/reject, favourites, stacks — data layer + tests done, UI pending
- [ ] Grid, list, loupe, compare, full-screen views
- [~] Search/sort/filter on filename, date, camera, lens, ISO, aperture, shutter, focal length, type, rating, album — query logic + tests done, UI pending

## Phase 2 — Import & RAW
- [ ] Import via file picker, drag-and-drop, folders, multiple files
- [x] File type validation (magic bytes)
- [~] Duplicate detection (content hash) — hashing tested; import-level test comes with the end-to-end tests
- [~] Metadata extraction (EXIF) for JPEG/PNG/TIFF/WebP/RAW — tested on real CR2, CR3, NEF, ARW
- [~] RAW decoding in a Web Worker (LibRaw WASM) — wrapper written, browser test pending
- [~] Preview + thumbnail generation, progress, recoverable errors — written, browser test pending
- [~] Import presets (auto rename, auto album, metadata, develop preset) — naming templates tested
- [~] Real-file tests: CR2, NEF, CR3, ARW — metadata done (needs `npm run fixtures`, files are not committed), decoding through the UI pending

## Phase 3 — Develop engine
- [x] Settings schema with Lightroom PV2012 ranges
- [x] CPU reference pipeline (test oracle)
- [~] WebGL2 pipeline, preview + full-resolution render — preview done; full-resolution 1:1 region render pending
- [x] Light: exposure, contrast, highlights, shadows, whites, blacks
- [x] Tone curve: parametric + point curve (RGB, R, G, B)
- [x] Colour: white balance (temp/tint), vibrance, saturation
- [~] Auto white balance, auto tone, auto lateral CA — algorithms + tests done; used at import (Auto Tone presets) and in the develop view (UI pending)
- [~] Colour mixer (HSL, 8 bands), B&W mix, point colour — point colour pending
- [x] Colour grading (shadows/midtones/highlights/global, blending, balance)
- [x] Effects: texture, clarity, dehaze, vignette, grain
- [x] Detail: sharpening (amount, radius, detail, masking), luminance & colour NR
- [x] Optics: distortion, vignetting, chromatic aberration
- [x] Geometry: vertical, horizontal, rotate, scale, aspect, offset
- [~] Crop with aspect presets, straighten — rendering done, crop tool UI pending
- [ ] Histogram (RGB + luminance, clipping indicators)
- [x] GL vs CPU consistency test

## Phase 4 — Lightroom preset compatibility
- [x] XMP parser (attribute + element forms, rdf:Seq curves, rdf:Alt names)
- [x] Lightroom → internal converter
- [x] Compatibility report (full / partial / unsupported / needs profile)
- [x] DNG preset import (TIFF XMP packet)
- [x] LRTemplate (Lua table) import
- [x] ZIP import (nested folders, multiple presets)
- [ ] Preset library UI: categories, favourites, search, sort, amount slider, folders, duplicate, rename, delete, export
- [ ] Hover/preview before apply
- [~] Originals retained — stored with the preset in the catalog; UI pending

## Phase 5 — Workspaces & workflows
- [ ] 10 default workspaces
- [ ] Custom workspaces: add/remove/move/collapse/pin panels, widths, save/duplicate/rename/delete
- [ ] Configurable keyboard shortcuts
- [ ] Workflow builder (visual step list, drag to reorder)
- [ ] Workflow runner with automatic/manual steps
- [ ] Workflow library: import/export/duplicate/reset

## Phase 6 — Professional tools
- [ ] Masks: brush, linear, radial, colour range, luminance range; add/subtract/intersect/invert, feather, density, opacity
- [ ] Healing: spot heal, clone, content-aware removal, red-eye
- [ ] Batch: copy/paste/sync settings with selectable groups, batch rename/metadata/rating
- [ ] History, snapshots, virtual copies, before/after, split view, reset
- [ ] HDR merge (alignment, exposure fusion, deghosting)
- [ ] Panorama (feature matching, homography, projection, blending, auto-crop)

## Phase 7 — AI & creative
- [ ] On-device segmentation: subject, person, background, hair, skin, face
- [ ] Sky selection
- [ ] AI-based auto enhance & editing suggestions
- [ ] Background removal / replacement
- [ ] Object detection labels for AI photo search
- [ ] Cloud AI providers (opt-in, consent dialog, disabled without key)
- [ ] Creative Studio: light leaks, flares, bloom, halation, film burn, soft focus, blur, overlays, duotone

## Phase 8 — Export, cloud, billing
- [ ] Export JPEG/PNG/WebP/TIFF (8/16-bit)
- [ ] ICC profiles: sRGB, Display P3, Adobe RGB (1998)-compatible
- [ ] Resize, quality, sharpen for output, metadata, watermark, filename templates
- [ ] Batch export queue + export presets
- [ ] Supabase schema + RLS (verified in PGlite)
- [ ] Auth, storage, sync engine with conflict resolution
- [ ] Plans & entitlements, Stripe checkout & webhook

## Phase 9 — Hardening
- [ ] Performance pass (workers, tiling, caching)
- [ ] Security review (upload validation, rate limiting, headers)
- [ ] Colour consistency checks
- [ ] Full test suite green; acceptance criteria re-verified
