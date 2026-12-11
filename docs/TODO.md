# TODO — live checklist

Legend: `[x]` done and tested · `[~]` partly done (see note) · `[ ]` not started.
Only tick a box when the feature works and has a test.

## Phase 0 — Foundation
- [ ] Next.js + TypeScript + Tailwind scaffold
- [ ] Lint, typecheck, Vitest, Playwright scripts
- [ ] Module folders with public `index.ts`
- [ ] README with setup instructions

## Phase 1 — Interface & library
- [ ] Dark design system (colours, typography, slider, panel, buttons, icons)
- [ ] Desktop shell: top bar, left panel, centre view, right panel, filmstrip, collapsible panels
- [ ] Mobile shell: full-screen preview, bottom nav, slide-up panels, swipe, pinch-zoom
- [ ] Catalog in IndexedDB (photos, albums, folders, collections, smart collections)
- [ ] Ratings, colour labels, pick/reject, favourites, stacks
- [ ] Grid, list, loupe, compare, full-screen views
- [ ] Search/sort/filter on filename, date, camera, lens, ISO, aperture, shutter, focal length, type, rating, album

## Phase 2 — Import & RAW
- [ ] Import via file picker, drag-and-drop, folders, multiple files
- [ ] File type validation (magic bytes), duplicate detection (content hash)
- [ ] Metadata extraction (EXIF) for JPEG/PNG/TIFF/WebP/RAW
- [ ] RAW decoding in a Web Worker (LibRaw WASM)
- [ ] Preview + thumbnail generation, progress, recoverable errors
- [ ] Import presets (auto rename, auto album, metadata, develop preset)
- [ ] Real-file tests: CR2, NEF, CR3, ARW

## Phase 3 — Develop engine
- [ ] Settings schema with Lightroom PV2012 ranges
- [ ] CPU reference pipeline (test oracle)
- [ ] WebGL2 pipeline, preview + full-resolution render
- [ ] Light: exposure, contrast, highlights, shadows, whites, blacks
- [ ] Tone curve: parametric + point curve (RGB, R, G, B)
- [ ] Colour: white balance (temp/tint), vibrance, saturation
- [ ] Colour mixer (HSL, 8 bands), B&W mix, point colour
- [ ] Colour grading (shadows/midtones/highlights/global, blending, balance)
- [ ] Effects: texture, clarity, dehaze, vignette, grain
- [ ] Detail: sharpening (amount, radius, detail, masking), luminance & colour NR
- [ ] Optics: distortion, vignetting, chromatic aberration
- [ ] Geometry: vertical, horizontal, rotate, scale, aspect, offset
- [ ] Crop with aspect presets, straighten
- [ ] Histogram (RGB + luminance, clipping indicators)
- [ ] GL vs CPU consistency test

## Phase 4 — Lightroom preset compatibility
- [ ] XMP parser (attribute + element forms, rdf:Seq curves, rdf:Alt names)
- [ ] Lightroom → internal converter
- [ ] Compatibility report (full / partial / unsupported / needs profile)
- [ ] DNG preset import (TIFF XMP packet)
- [ ] LRTemplate (Lua table) import
- [ ] ZIP import (nested folders, multiple presets)
- [ ] Preset library UI: categories, favourites, search, sort, amount slider, folders, duplicate, rename, delete, export
- [ ] Hover/preview before apply
- [ ] Originals retained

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
