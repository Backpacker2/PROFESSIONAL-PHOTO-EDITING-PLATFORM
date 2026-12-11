# PHOTO EDITING PLATFORM

> Internal working name — the final product name and branding are not decided yet.

A professional, non-destructive photo editor with RAW development, Lightroom preset
compatibility and customisable workflows. One codebase serves desktop (Windows, macOS, Linux)
and mobile (iPhone, Android, tablets) as an installable web app; all image processing runs on
the user's device (WebGL2 + WebAssembly).

- Plan & architecture: [docs/PLAN.md](docs/PLAN.md)
- Live checklist: [docs/TODO.md](docs/TODO.md)
- Third-party licences: [docs/LICENSES.md](docs/LICENSES.md)

## Getting started

```bash
npm install
npm run dev          # http://localhost:3000
```

## Quality checks

```bash
npm run check        # lint + typecheck + unit tests
npm run test:browser # WebGL/WASM engine tests in headless Chromium
npm run fixtures     # downloads real RAW sample files (CR2, CR3, ARW, NEF) for RAW tests
npm run test:e2e     # end-to-end tests against a production build
```

## Project layout

| Path | Contents |
| ---- | -------- |
| `src/app` | Next.js pages and API routes |
| `src/components` | Shared UI components (dark design system) |
| `src/modules/develop` | Edit settings, colour science, CPU reference pipeline, WebGL renderer |
| `src/modules/presets` | Lightroom XMP / DNG / LRTemplate / ZIP import, conversion, compatibility report |
| `src/modules/*` | Other engines (catalog, import, RAW, workflows, masking, AI, export, sync, billing) |
| `supabase/migrations` | Database schema with Row Level Security |
| `tests/` | Fixtures, browser engine tests and end-to-end tests |
