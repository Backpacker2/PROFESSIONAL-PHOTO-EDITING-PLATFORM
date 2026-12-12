# TODO — live checklist

Legend: `[x]` done and tested · `[~]` partly done (see note) · `[ ]` not started.
Only tick a box when the feature works and has a test.

## Phase 0 — Foundation
- [x] Next.js + TypeScript + Tailwind scaffold
- [x] Lint, typecheck, Vitest, Playwright scripts
- [ ] Module folders with public `index.ts`
- [x] README with setup instructions

## Phase 1 — Interface & library
- [x] Dark design system (colours, typography, slider, panel, buttons, icons)
- [x] Desktop shell: top bar, left panel, centre view, right panel, filmstrip, collapsible + resizable panels (e2e)
- [~] Mobile shell: full-screen preview, bottom nav, slide-up panels, swipe — e2e tested on Pixel 7; pinch-zoom implemented but not covered by a test
- [~] Catalog in IndexedDB (photos, albums, folders, collections, smart collections) — data layer tested; folders/trash UI e2e tested; album and smart-collection UI built but not covered by e2e
- [~] Ratings, colour labels, pick/reject, favourites, stacks — all in the UI; ratings/flags/labels e2e tested, stacks (context menu) not yet
- [~] Grid, list, loupe, compare views (e2e); browser full-screen (F) built but not covered by a test
- [~] Search/sort/filter — text search (name, camera, lens, keywords), rating, flag, label and type filters in the filter bar (search + rating e2e tested); camera, lens, ISO, aperture and focal length through smart collections (unit tested, not e2e); capture date and shutter filters not in the UI yet

## Phase 2 — Import & RAW
- [~] Import via file picker, drag-and-drop, folders, multiple files — picker e2e tested; drag-and-drop and folder walk built but not covered by e2e
- [x] File type validation (magic bytes)
- [x] Duplicate detection (content hash) — unit + e2e tested
- [x] Metadata extraction (EXIF) for JPEG/PNG/TIFF/WebP/RAW — every value is type-checked; tested on real CR2, CR3, NEF, ARW and a JPEG with non-standard rationals
- [x] RAW decoding in a Web Worker (LibRaw WASM, served from /vendor/libraw) — CR2 imported and developed in the e2e suite (needs `npm run fixtures`)
- [~] Preview + thumbnail generation, progress, recoverable errors — thumbnails generated at import and re-rendered after edits (e2e); progress display and the failed-file path have no tests yet
- [~] Import presets (auto rename, auto album, metadata, develop preset) — naming templates tested
- [~] Real-file tests: CR2, NEF, CR3, ARW — metadata for all four; decoding through the UI tested for CR2 only (needs `npm run fixtures`, files are not committed)

## Phase 3 — Develop engine
- [x] Settings schema with Lightroom PV2012 ranges
- [x] CPU reference pipeline (test oracle)
- [~] WebGL2 pipeline, preview + full-resolution render — preview done; full-resolution 1:1 region render pending
- [x] Light: exposure, contrast, highlights, shadows, whites, blacks
- [x] Tone curve: parametric + point curve (RGB, R, G, B)
- [x] Colour: white balance (temp/tint), vibrance, saturation
- [~] Auto white balance, auto tone, auto lateral CA — algorithms unit tested; Auto tone button e2e tested; Auto WB mode and auto CA toggle in the panel but not covered by e2e
- [~] Colour mixer (HSL, 8 bands), B&W mix, point colour — point colour pending
- [x] Colour grading (shadows/midtones/highlights/global, blending, balance)
- [x] Effects: texture, clarity, dehaze, vignette, grain
- [x] Detail: sharpening (amount, radius, detail, masking), luminance & colour NR
- [x] Optics: distortion, vignetting, chromatic aberration
- [x] Geometry: vertical, horizontal, rotate, scale, aspect, offset
- [~] Crop with aspect presets, straighten — rendering + panel controls done; on-canvas crop handles pending
- [x] Histogram (RGB + luminance, clipping indicators) — computation unit tested
- [x] GL vs CPU consistency test

## Phase 4 — Lightroom preset compatibility
- [x] XMP parser (attribute + element forms, rdf:Seq curves, rdf:Alt names)
- [x] Lightroom → internal converter
- [x] Compatibility report (full / partial / unsupported / needs profile)
- [x] DNG preset import (TIFF XMP packet)
- [x] LRTemplate (Lua table) import
- [x] ZIP import (nested folders, multiple presets)
- [~] Preset library UI: categories, favourites, search, sort, amount slider, duplicate, rename, delete, export, create from current settings — import/apply/amount e2e tested; presets are grouped by their source group, user-made folders pending
- [x] Hover/preview before apply (e2e)
- [~] Originals retained — stored with the preset; "Download original file" action built, not covered by e2e

## Phase 5 — Workspaces & workflows
- [x] 10 default workspaces (desktop) — layout model unit tested; switching e2e tested
- [~] Custom workspaces: add/remove/move/collapse/pin panels, widths, save/duplicate/rename/delete — e2e tested (pin, hide, move, rename, reload incl. layout, delete); pinning a panel pins all its sections; panel order is changed with buttons, not drag-and-drop; workspaces apply to the desktop layout only (mobile sections keep their own state and are never pinned)
- [x] Configurable keyboard shortcuts — keymap unit tested (incl. reset taking keys back without conflicts); reassign, persistence and reset e2e tested; the workspace select hands the keyboard back after a choice (e2e tested)
- [~] Workflow builder: step list with per-step options, reorder with arrows (e2e tested) or drag-and-drop (HTML5, not e2e tested), "ask before running" per automatic step — desktop only (no entry point in the mobile layout yet)
- [x] Workflow runner: manual steps (import, cull, develop) hand control to the user with Continue/Skip and narrow the library/filmstrip to the run's photos; automatic steps (filter, preset, rating, flag, label, keywords, album, export) run on the photo set, skipping photos moved to the trash; log and errors — runner unit tested against an in-memory catalog (automatic steps incl. preset, trashed photos, cull view, confirm, Skip, Cancel, failures, a cancelled run's late error); import, cull, develop, confirm and export steps e2e tested. A run lives while the app is open; it is not resumed after a reload
- [x] Workflow library: four built-ins, new/edit/duplicate/delete, reset an edited built-in, import/export `.peworkflow` files — file format unit tested; all of these e2e tested

## Phase 6 — Professional tools
- [x] Masks: brush (size, feather, flow, density, erase), linear, radial, colour range, luminance range; add/subtract/intersect per part, invert per part and per mask, feather, amount (opacity); 10 local sliders (temperature, tint, exposure, contrast, highlights, shadows, whites, blacks, clarity, saturation); on-photo handles and red mask overlay — weights, combining, brush rasterisation and pipeline unit tested; WebGL matches the CPU reference (browser test incl. crop/rotation/lens geometry); radial and brush masks (adjust, move, paint, undo, reload) and the colour picker (samples the photo, not the red overlay) e2e tested on desktop. Limits: the brush plane is 1024 px on the long side; brush work per photo is capped (painting stops with a message at the limit; at the limit, redrawing all strokes when the photo is opened or exported takes about 2–3 s); the colour picker samples the displayed (edited) image; no local texture/dehaze/sharpness/noise sliders; masks in Lightroom presets are still reported as unsupported; AI selections: see Phase 7
- [~] Healing: heal, clone, remove (content-aware) and red-eye spots (circles) with feather and opacity; heal/clone get an automatically chosen source that can be dragged elsewhere ("New source" picks again); spots are applied to the linear source before every other stage, on the CPU and in WebGL (GPU matches CPU, browser test incl. moving spots on a reused renderer) — unit tested (heal matches the surrounding tone, clone, opacity, red-eye, incremental updates, source finder, validation); heal, move, undo, red-eye, Delete and reload e2e tested. The summed spot area per photo is capped at 1.5× the photo (a spot past it is refused with a message that clears once a spot fits again — unit tested; an edit over the cap keeps the first spots that fit). GPU updates upload only the changed spot areas. Remove spots fill the circle without a source area: multi-scale patch-based inpainting (PatchMatch search with patch voting, after Wexler et al.) over a window of three radii around the spot, solved on a grid of at most 40 px across the radius and at most 1/1024 of the long side per cell (aligned on the spot), then on photos larger than that carried up to finer grids (up to full resolution), refilled there from the spot's border inwards near the carried matches and refined, so texture finer than 1/1024 lines up with the surroundings while the copied regions stay those the preview shows (measured on 2400–4000 px photos: a 6 px checkerboard and 3–5 px and diagonal stripes line up in every tested spot); applied as full-resolution texture copies; deterministic per spot, computed once per spot and kept while only other spots or its opacity/feather change; a remove spot takes at least 1/40 of the spot budget (at most 40 per photo; on a 24 MP photo computing all of them takes about 1 s for tiny spots, 6–7 s at 50–200 px radius and 14 s for 40 spots of 500 px radius). Fills are computed in a web worker from a window cut out around each spot (same result as from the whole photo — unit tested): Develop draws the photo at once and adds each remove spot when its fill is ready ("Filling removed areas…"; while a spot is dragged only its latest position is computed; thumbnails are captured only from frames with every fill), and export computes them before rendering. Remove spots are unit tested (regular texture rebuilt, gradient tone continued, fine stripes, a fine checkerboard and 3 px stripes on a 4000 px photo, large spots, the largest spot, tiles equal one piece, fill kept across updates, preview and full size pick the same texture, budget, validation; a window gives the whole photo's fill, a render after preparing computes nothing, background fills: order while dragging, another image, dispose) and e2e tested (striped photo: the blemish is replaced by the continuing stripes, no source circle; the fill is computed in a worker, the export is filled too, and the catalog thumbnail shows the fill). Limits: previews under 1024 px (the CPU fallback preview) solve on a finer grid than the export and can show different texture; texture is only taken from within three radii; previews and exports of large photos match in the copied regions but not pixel for pixel (fine texture is realigned at full size); spots over 40 px radius are matched on a grid coarser than full resolution (radius/40 px per cell), so texture finer than that can stay partly misaligned (measured: 2–18 % of the spot for oblique 3 px stripes at 48 px radius on a 4000 px photo); a spot with nothing around it to copy from leaves the photo unchanged without a message; while a remove spot is dragged it shows no fill until the worker has caught up with its latest position; the window sent to the worker is copied (RGB, 12 bytes a pixel), so a large spot on a large photo briefly needs that much more memory (up to about 290 MB for the largest spot on a 24 MP photo). Pending: brush-shaped heal/clone/remove strokes; the rest of an export (decode, render, encode) still runs on the main thread
- [x] Batch: copy/paste settings with selectable groups (e2e), rating/flag/label/keywords on the selection; batch rename with a token template, start number and live preview (F2 or the context menu; numbered in library order, extensions kept, duplicates get -2…; catalog names only, originals untouched) — rename planning unit tested, rename e2e tested; a photo that received pasted settings gets a new thumbnail when it is next opened in Develop (e2e)
- [x] History, snapshots, virtual copies, reset — e2e tested. Before/after (\\) and a split view (Y) with a draggable, keyboard-operable divider; the before state keeps the photo's crop and geometry so both sides line up — e2e tested on screen pixels
- [x] HDR merge: 2–9 exposures (context menu "Merge to HDR…" or Shift+H), translation alignment with median threshold bitmaps, exposures measured from the pixels (no metadata needed), weighted radiance merge, deghosting (off/low/medium/high), cancellable. Runs in a Web Worker; the result is a new 16-bit float TIFF (linear Rec.2020) in the catalog; a merge of RAW files is marked scene-referred and develops like a RAW file (RAW defaults and profile). Import and Develop read it (export uses the same decoder) — unit tested (alignment, exposure gains, range recovery, deghosting, TIFF round trip and limits, half floats, memory budget) and e2e tested (merge of a shifted PNG bracket with highlight recovery in Develop; RAW merge via Shift+H that develops like its RAW). Limits: at most 4096 px on the long side and 36 MP for all exposures together (browser memory); rotation is not aligned; JPEG tone curves are not undone (less accurate highlights); deghosting cannot see movement where the middle exposure is clipped or black; no merge preview yet
- [x] Panorama merge: 2–12 photos in any order (context menu "Merge to panorama…" or Shift+M). Harris corners with BRIEF descriptors, mutual ratio-test matching, RANSAC homographies, a maximum spanning tree from the centre frame, focal length estimated from the homographies, cylindrical or perspective projection, per-frame brightness matching, feathered blending, optional auto crop to the largest filled rectangle; frames that overlap nothing are left out and named. Runs in a Web Worker and is cancellable; the result is a new 16-bit float TIFF (scene-referred when all frames are RAW) — unit tested (homography fit, RANSAC with outliers, focal estimate, cylindrical geometry against the true scene incl. frames up to ±120° from the centre, brightness gains, auto crop, perspective, left-out frame, errors) and e2e tested (three turned frames plus an unrelated one: wide cropped panorama in Develop, left-out notice). Limits: frames are used at up to 3000 px and 30 MP together, the output at up to 20 MP; sets covering more than a full circle are refused (no 360° wrap-around); matching is not scale- or rotation-invariant (one camera and zoom, camera held level); no spherical projection, lens-distortion correction, bundle adjustment or seam finding (moving subjects can ghost in overlaps); no merge preview yet

## Phase 7 — AI & creative
- [~] On-device AI selections as a mask part ("AI selection": subject, background, people, hair, skin, face skin, clothes, sky). MediaPipe Tasks Vision (WebAssembly, CPU) in a web worker: the selfie multiclass model for people, hair, skin, face skin and clothes; DeepLab v3 (PASCAL VOC classes) for subject and background; sky is a heuristic (blue or bright grey, smooth, connected to the top edge), labelled "estimated". Computed on the Develop decode reduced to at most 1024 px (RAW brightened first), edges aligned to the photo with a guided filter (radius 2% of the long side) and a contrast curve. Develop leaves the mask out and shows "Finding …" until it is ready; export computes the same masks from the same decode and waits for them, and fails with a message rather than export without them. Planes are cached in memory for the last 3 photos — unit tested (refinement moves a misplaced edge onto the photo's edge, category combination, sky incl. a blue object below the horizon and a rough bright wall, cache: one computation per photo and source, failures, eviction, input conversion, masks left out until ready, validation) and e2e tested with the real models on a portrait (people, face skin, background on screen; after a reload the export computes the same background mask) and without the models (the reason is shown, the photo is unchanged). Limits: the people model was trained on portraits and selfies (small figures in a wide shot are found poorly); subject only covers DeepLab's 20 object classes; the sky heuristic misses sunset and night skies and sky that does not reach the top edge, and can take a smooth blue wall touching the top for sky; masks are computed at most 1024 px, so fine hair detail is soft; nothing is stored, so the masks are computed again (about 1 s per model on a laptop) after a reload; a running computation is not cancelled when an export is cancelled; models are downloaded at build time (`npm run models`) and AI selections show an error when they are missing
- [ ] AI-based auto enhance & editing suggestions
- [ ] Background removal / replacement
- [ ] Object detection labels for AI photo search
- [ ] Cloud AI providers (opt-in, consent dialog, disabled without key)
- [~] Creative Studio: glow (bloom), halation, soft focus, light leak, lens flare and duotone in a "Creative" develop panel (also in the Essentials, Portrait and Colour grading workspaces); applied after local adjustments and before sharpening, vignette and grain, in linear light, with sizes relative to the photo; CPU reference and WebGL match (browser test: max 1 code value) — unit tested (each look, threshold, direction, luma kept by duotone, preview vs full size, settings validation, old edit documents) and e2e tested (light leak direction, duotone, reload). Pending: film burn, lens/tilt-shift blur, texture overlays; flare is a simple core, halo and ring (no lens-specific ghosts)

## Phase 8 — Export, cloud, billing
- [~] Export JPEG/PNG/WebP/TIFF (8/16-bit) and original files — PNG (within a few code values of the exact expected sRGB/P3 values), JPEG (ZIP batch) and 16-bit TIFF e2e tested; all four containers unit tested; WebP export and "original files" not covered by e2e
- [x] ICC profiles: sRGB, Display P3, Adobe RGB (1998)-compatible — generated v2 profiles, unit tested and read back with exifr in e2e
- [~] Resize (Lanczos in linear light), quality, output sharpening, metadata modes, text watermark, file name templates — unit tested; resize, metadata modes, naming and watermark placement e2e tested; quality and sharpening are only unit tested
- [~] Batch export queue (cancel, per-photo errors, ZIP or folder via File System Access) + built-in and user export presets — queue, ZIP and built-in presets e2e tested; saving user presets, cancel and the folder destination are not covered by e2e
- [ ] Tiled full-resolution export rendering (renders are one piece now: very large images can exceed GPU limits and then use the slower CPU renderer)
- [ ] Supabase schema + RLS (verified in PGlite)
- [ ] Auth, storage, sync engine with conflict resolution
- [ ] Plans & entitlements, Stripe checkout & webhook

## Phase 9 — Hardening
- [ ] Performance pass (workers, tiling, caching)
- [ ] Security review (upload validation, rate limiting, headers). Note for the CSP: the AI worker evaluates the vendored MediaPipe loader (/vendor/mediapipe/vision_wasm_internal.js) with indirect eval, so its script-src needs 'unsafe-eval' (and WebAssembly needs 'wasm-unsafe-eval'); replace with a module build of the loader if one becomes available
- [ ] Confirm the licences of the downloaded AI models (selfie multiclass, DeepLab v3) from their model cards before a commercial release
- [ ] Colour consistency checks
- [ ] Full test suite green; acceptance criteria re-verified
