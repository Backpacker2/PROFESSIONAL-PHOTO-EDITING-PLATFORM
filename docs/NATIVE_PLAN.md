# Native versie in Rust + Swift — onderzoek en plan

> Status: voorstel (december 2026). Nog niets gebouwd. Dit document onderzoekt of het
> huidige product (Next.js/TypeScript, WebGL2 + WASM) als native app in **Rust** (kern) en
> **Swift** (Apple-interface) gemaakt kan worden, **volledig lokaal**, zonder betaalde cloud.

---

## 1. Conclusie in het kort

**Ja, dit is realistisch**, om drie redenen:

1. **Het zware werk gebeurt nu al op het apparaat.** De beeldbewerking (WebGL2-shaders +
   CPU-referentie), RAW (LibRaw), HDR, panorama, maskers, healing en export zijn eigen code
   die alleen lokaal rekent. Dat is algoritmewerk dat zich goed laat overzetten naar Rust; er
   hoeft niets nieuw uitgevonden te worden.
2. **Het Rust-ecosysteem heeft de bouwstenen**: LibRaw-bindings (`rsraw`) of het pure-Rust
   `rawler`, `wgpu` (één GPU-code voor Metal, Vulkan en DirectX 12), `ort` (ONNX Runtime met
   CoreML op Apple en DirectML op Windows), `lcms2` (kleurbeheer), SQLite (`rusqlite`).
3. **Er bestaat al een vergelijkbaar product**: [RapidRAW](https://github.com/pitbaden/rapidraw)
   is een open-source RAW-editor met een Rust/wgpu-pipeline (WGSL-shaders, 32-bit), rawler/dnglab
   voor RAW, maskers, HDR en panorama. Het concept werkt dus aantoonbaar.

**Wat níet vanzelf gaat:**

- **Swift draait alleen op Apple** (macOS, iPadOS, iOS). Voor Windows, Linux en Android heb je
  een tweede interface nodig (zie §4). Dit is de grootste keuze in het plan.
- **De interface moet opnieuw gebouwd worden.** Ongeveer de helft van de huidige code is
  React-interface en state (zustand); die kan niet hergebruikt worden in SwiftUI.
- **AI-modellen**: de MediaPipe-modellen moeten naar ONNX/Core ML, en van twee modellen is de
  licentie nog onduidelijk (staat al open in TODO.md, fase 9).

**Grove inschatting** (één ervaren ontwikkelaar, voltijds, met AI-hulp): een bruikbare
macOS/iPad-versie met de huidige functies in **6–9 maanden**, Windows/Linux daarna
**+3–4 maanden**. Dit is een schatting met veel onzekerheid; de proof of concept (fase A) maakt
hem scherper.

---

## 2. "Lokaal, geen betaalde cloud": wat verandert er?

Huidige onderdelen die van betaalde/externe diensten afhangen, en de lokale vervanging:

| Nu | Afhankelijk van | Native vervanging (gratis, lokaal) |
| -- | --------------- | ---------------------------------- |
| Catalogus in IndexedDB, originelen als blobs gekopieerd | browser | **SQLite** (`rusqlite`, met FTS5 voor zoeken). Originelen blijven **op hun eigen plek op schijf**; de catalogus verwijst ernaar. Scheelt dubbele opslag. |
| Cloud-sync (`src/modules/sync`) | Supabase (betaald boven gratis tier) | **Sidecar-bestanden** (`.pepedit` JSON en optioneel XMP) naast elk origineel. Synchroniseren tussen apparaten met wat de gebruiker zelf al heeft: een map op een NAS/USB-schijf, of het gratis peer-to-peer **Syncthing**. De bestaande three-way-merge (`merge.ts`) kan blijven voor het samenvoegen van catalogi. iCloud Drive kan optioneel, maar is nooit vereist. |
| Abonnementen (`src/server/billing.ts`) | Stripe | Vervalt. Wil je toch verkopen: eenmalige licentiesleutel die **offline** wordt gecontroleerd (ed25519-handtekening in de app), of verkoop via de App Store / Microsoft Store. Of open source. |
| Cloud-AI: titel/trefwoorden voorstellen | Anthropic API (betaald per gebruik) | Lokaal model: **CLIP/SigLIP** voor trefwoorden en zoeken op tekst ("strand bij zonsondergang"), en optioneel een klein lokaal beeld-taalmodel via `llama.cpp` voor titels. |
| On-device AI | MediaPipe (stuurt gebruiksstatistieken naar Google, zie TODO fase 9) | `ort` + ONNX-modellen, of **Apple Vision** op Apple-apparaten. Geen telemetrie. |
| Generatief vullen | (stond gepland, vereist betaalde provider) | **LaMa**-inpainting lokaal via ONNX (verwijderen van objecten). Echte generatieve fill (Stable Diffusion-achtig) kan lokaal maar is zwaar (GPU met ≥ 8 GB, modellen van GB's): als optionele download, niet in de eerste versie. |
| Modellen downloaden bij `npm run models` | Google-servers | Modellen meeleveren in de installer, of één keer downloaden van een server die jij beheert (GitHub Releases is gratis). |

Hiermee werkt de app **volledig offline** en kost hij niets aan lopende kosten.

---

## 3. Architectuur

```
┌───────────────────────────────────────────────────────────────┐
│  Interface (per platform)                                     │
│   macOS / iPadOS / iOS : SwiftUI (+ AppKit/UIKit waar nodig)  │
│   Windows / Linux      : zie §4 (Slint/egui of Tauri)         │
└───────────────┬───────────────────────────────────────────────┘
                │  UniFFI (gegenereerde Swift/Kotlin-bindings)
                │  + rauwe venster-handle (CAMetalLayer / HWND)
┌───────────────▼───────────────────────────────────────────────┐
│  Rust-kern  (Cargo workspace, één codebasis voor alles)       │
│   pe-catalog   SQLite, zoeken, slimme collecties, sidecars    │
│   pe-import    bestandstype, EXIF/XMP, hashing, previews      │
│   pe-raw       LibRaw (of rawler) → lineair scene-referred    │
│   pe-develop   instellingen, CPU-referentie, wgpu/WGSL-render │
│   pe-masks     penseel, lineair, radiaal, kleur/lum., AI      │
│   pe-retouch   heal, clone, remove (LaMa), rode ogen          │
│   pe-merge     HDR, panorama                                  │
│   pe-presets   XMP / DNG / LRTemplate / ZIP, conversie        │
│   pe-workflow  workflows, runner, .peworkflow                 │
│   pe-ai        ort (ONNX), modelbeheer                        │
│   pe-export    JPEG/PNG/WebP/TIFF, ICC (lcms2), metadata      │
│   pe-core      gedeelde types, jobs/threads (rayon), fouten   │
└───────────────────────────────────────────────────────────────┘
```

**Belangrijke ontwerpkeuzes**

- **De GPU-render gebeurt in Rust, niet in Swift.** `wgpu` maakt een surface rechtstreeks op de
  `CAMetalLayer` die SwiftUI aanlevert (via een `NSView`/`UIView`-wrapper). Zo gaan er geen
  grote pixelbuffers over de FFI-grens, en is de beeldberekening op elk platform identiek. Swift
  stuurt alleen instellingen ("exposure = +0.7") en invoer (zoom, pan, penseelstreken).
- **Eén pipeline voor alle platformen.** Niet Apple's `CIRAWFilter`/Core Image op Mac en iets
  anders op Windows: dan ziet dezelfde foto met dezelfde preset er per apparaat anders uit. Apple
  Vision gebruiken we wel voor **maskers** (subject/persoon), omdat dat alleen een selectie
  oplevert, geen kleur.
- **De CPU-referentie blijft het test-orakel** (zoals nu, regel 1 uit PLAN.md "geen nep-functies").
  De huidige Vitest-verwachtingen worden *golden data*: dezelfde invoer moet in Rust dezelfde
  uitvoer geven als de TypeScript-versie, binnen een tolerantie.
- **Bewerkingsformaat blijft `.pepedit` versie 1** (JSON). Bestaande bewerkingen, presets
  (`.pepreset`) en workflows (`.peworkflow`) blijven bruikbaar; een export uit de webversie is
  direct in de native app te openen.
- **Kleurbeheer op het scherm**: op macOS/iOS de `CAMetalLayer` een kleurruimte (Display P3 /
  extended linear voor EDR) geven; op Windows het monitorprofiel met `lcms2` toepassen. Dat is
  beter dan wat een browser nu toestaat.

---

## 4. De grote keuze: interface buiten Apple

Swift dekt alleen Apple. Drie opties voor Windows/Linux (en later Android):

| Optie | Voordelen | Nadelen |
| ----- | --------- | ------- |
| **A. SwiftUI (Apple) + Rust-UI met Slint of egui (Windows/Linux)** | Alles native, alles Rust/Swift zoals gevraagd; egui is MIT en draait op wgpu | Twee interfaces bouwen en onderhouden. egui ziet er minder "product" uit en breekt soms bij updates; Slint is GPL of commercieel/royalty-free (licentie checken) |
| **B. SwiftUI (Apple) + Tauri met de bestaande React-interface (Windows/Linux)** | Huidige React-UI (workspaces, panelen, dialogen) grotendeels hergebruikt; RapidRAW doet precies dit | Windows/Linux-versie is "web-interface in een native schil"; niet puur Rust/Swift |
| **C. Alleen Apple** | Snelste route, kleinste team | Geen Windows/Linux-gebruikers |

**Advies: begin met Apple (SwiftUI) en houd optie A of B open.** De Rust-kern is in alle drie
opties hetzelfde, dus de keuze hoeft pas na fase C gemaakt te worden. Als Windows belangrijk is
voor de doelgroep (veel fotografen werken op Windows), is optie B de goedkoopste en snelste.

Android: via UniFFI kunnen Kotlin-bindings gegenereerd worden en wgpu draait op Vulkan. Haalbaar,
maar pas na desktop.

---

## 5. Huidige modules → Rust: haalbaarheid per onderdeel

| Module (nu) | Omvang/risico | Aanpak in Rust | Bibliotheken |
| ----------- | ------------- | -------------- | ------------ |
| `develop` (instellingen, kleur, curves, HSL, grading, effecten, detail, optiek, geometrie, crop) | Groot, laag risico | GLSL-shaders (`gl/shaders.ts`, ~900 regels) herschrijven naar WGSL; CPU-pipeline 1-op-1 porten | `wgpu`, `glam`, `rayon` |
| `raw` | Middel | Zelfde LibRaw als nu, nu native en sneller dan WASM | `rsraw` (LibRaw-bindings) of `rawler` |
| `import` (EXIF, CR3, duplicaten, previews) | Klein | Port; CR3-metadata via LibRaw/rawler | `kamadak-exif` of `nom-exif`, `blake3` |
| `catalog` | Middel | Nieuw schema in SQLite i.p.v. IndexedDB; zoeken/slimme collecties als SQL | `rusqlite` (FTS5) |
| `presets` (XMP/DNG/LRTemplate/ZIP) | Klein, puur logica | Directe port; bestaande fixtures hergebruiken | `quick-xml`, `zip` |
| `masks`, `retouch`, `inpaint` | Middel | Port; content-aware remove optioneel via LaMa | `ort` |
| `hdr`, `panorama` | Middel | Port van eigen algoritmes (geen OpenCV nodig); veel sneller met threads/SIMD | `rayon` |
| `ai` (selecties, labels) | Middel, licentierisico | Modellen naar ONNX; op Apple Vision voor subject/persoon | `ort`, Apple Vision |
| `export` | Middel | Port; encoders en ICC via bibliotheken | `jpeg-encoder`/`mozjpeg`, `png`, `tiff`, `libwebp-sys`, `lcms2` |
| `workflow`, `workspace`, `shortcuts` | Klein | Model in Rust; weergave per platform | `serde` |
| `sync` | Vervalt deels | Supabase-deel weg; merge-logica blijft voor map-sync | — |
| `src/server`, `supabase/` | Vervalt | — | — |
| `components/`, `state/` (React) | Groot | Opnieuw in SwiftUI | — |

---

## 6. Licenties en risico's

| Risico | Uitleg | Maatregel |
| ------ | ------ | --------- |
| **LGPL in de App Store** | `rawler` en LibRaw zijn LGPL-2.1. Op iOS is statisch linken onder LGPL lastig. | LibRaw is óók onder **CDDL-1.0** beschikbaar; kies die licentie voor iOS. Of LibRaw als dynamisch framework. Laten toetsen voor publicatie. |
| **AI-modellen** | EfficientDet-Lite0 en DeepLab v3 hebben geen duidelijke licentie (TODO fase 9). LaMa-exports zijn meestal Apache-2.0, maar getraind op Places2 (CC-BY 4.0, naamsvermelding). | Alleen modellen met een gecontroleerde licentie meeleveren; op Apple waar mogelijk Vision gebruiken (onderdeel van het OS). |
| **Camera-dekking** | Nieuwe camera's vragen een recente LibRaw/rawler. | LibRaw als afhankelijkheid regelmatig bijwerken; test met de bestaande fixtures (CR2, CR3, NEF, ARW). |
| **Twee interfaces** | Dubbel werk als je optie A kiest. | Zo veel mogelijk logica (ook UI-state zoals geschiedenis, selectie, workflow-runner) in Rust houden. |
| **Gelijke resultaten** | Native moet er hetzelfde uitzien als de webversie. | Golden-image-tests: dezelfde foto + instellingen in TS en in Rust renderen en vergelijken. |
| **Apple-ontwikkelaarsaccount** | Voor distributie op macOS (notarisatie) en iOS is een Apple Developer-account nodig (€99/jaar). | Dit is geen cloud, maar wel een vaste kost. Linux/Windows hebben dit niet nodig (code signing op Windows is optioneel maar aan te raden). |

---

## 7. Plan in fasen

Elke fase heeft een "klaar als", in de stijl van PLAN.md: een functie is pas klaar als hij werkt
en een test heeft.

### Fase A — Proof of concept (2–4 weken) — *ga/niet-ga-beslissing*
- Cargo-workspace + Xcode-project in de repo (`native/core`, `native/apple`).
- Rust: CR2 openen met LibRaw → lineair beeld → WGSL-shader voor exposure/contrast/white balance.
- SwiftUI: venster met de foto (wgpu op `CAMetalLayer`) en drie sliders via UniFFI.
- Meten: tijd om een 24 MP RAW te openen, frames per seconde bij het slepen van een slider.
- **Klaar als:** slider-wijziging zichtbaar in < 16 ms bij 2560 px preview op een M1; CPU- en
  GPU-uitvoer gelijk binnen tolerantie; zelfde pixels als de huidige TypeScript-pipeline.

### Fase B — Rust-kern zonder interface (2–3 maanden)
- Port van `develop` (alle panelen), `presets`, `import`, `raw`, `export`.
- Testharnas: de bestaande fixtures en Vitest-verwachtingen als golden data.
- CLI-tool `pe-cli` (bijv. `pe-cli develop foto.cr2 --preset x.xmp -o uit.jpg`) om de kern zonder
  interface te testen en voor batchwerk.
- **Klaar als:** elke huidige develop-, preset- en export-test heeft een Rust-tegenhanger die slaagt.

### Fase C — Catalogus en Mac-app (2–3 maanden)
- `pe-catalog` in SQLite, met import uit de webversie (export van IndexedDB naar een map).
- SwiftUI-app voor macOS: bibliotheek (raster, loupe, vergelijken), develop met alle panelen,
  histogram, geschiedenis/snapshots, presetbibliotheek, export, sneltoetsen.
- Sidecar-bestanden naast originelen.
- **Klaar als:** een volledige workflow import → cull → develop → export werkt, met UI-tests (XCUITest).

### Fase D — Professionele tools en lokale AI (2–3 maanden)
- Maskers, healing/remove (LaMa), HDR, panorama, workflows, workspaces.
- AI-selecties (Apple Vision + ONNX), labels en tekstzoeken (CLIP/SigLIP), Creative Studio.
- **Klaar als:** alle functies uit TODO fase 6–7 werken in de native app, zonder netwerkverkeer
  (te controleren met een test die de app zonder netwerk draait).

### Fase E — iPad en iPhone (1–2 maanden)
- Zelfde SwiftUI-code met aangepaste layouts (de mobiele layout bestaat al als ontwerp: bottom
  nav, sheets, gebaren). Apple Pencil voor penseelmaskers.
- Geheugenlimieten op iOS: tegels bij grote exports (bestaat al als algoritme in de webversie).

### Fase F — Windows/Linux (3–4 maanden, afhankelijk van keuze in §4)
- Optie A (Slint/egui) of B (Tauri met de React-UI op de Rust-kern).
- Installers: MSI (Windows), AppImage/Flatpak (Linux), notarized DMG (macOS).

### Fase G — Optioneel
- Android (Kotlin + UniFFI).
- **De Rust-kern compileren naar WebAssembly** en in de huidige webversie de TypeScript-engine
  vervangen. Dan draait overal precies dezelfde engine, ook in de browser (wgpu ondersteunt WebGPU).

---

## 8. Voorgestelde repo-indeling

```
native/
  core/                Cargo workspace
    crates/pe-core, pe-raw, pe-develop, pe-catalog, ...
    crates/pe-ffi      UniFFI-laag (de enige crate die de interface ziet)
    crates/pe-cli      opdrachtregeltool
    tests/golden/      verwachte uitvoer, gedeeld met de TS-tests
  apple/               Xcode-project (SwiftUI), Swift Package dat het Rust-xcframework inlaadt
  desktop/             (later) Windows/Linux-interface
```

De huidige webversie blijft ondertussen gewoon werken; de native versie groeit ernaast.

---

## 9. Openstaande beslissingen voor de eigenaar

1. **Windows/Linux:** optie A (puur Rust-UI), B (Tauri + bestaande React-UI) of C (alleen Apple)?
2. **Webversie:** behouden (en later de Rust-kern via WASM erin) of stoppen na de native versie?
3. **Verdienmodel:** open source, eenmalige licentie, of via de App Store? (Bepaalt o.a. de
   licentiekeuze voor LibRaw en Slint.)
4. **Generatieve AI:** alleen "object verwijderen" (LaMa, licht) of ook echte generatieve fill als
   optionele zware download?

---

## Bronnen

- RAW in Rust: [rawler](https://lib.rs/crates/rawler), [rawloader](https://docs.rs/crate/rawloader/latest),
  [rsraw (LibRaw-bindings)](https://docs.rs/crate/rsraw/latest), [zenraw — overzicht Rust-ecosysteem](https://docs.rs/crate/zenraw/0.1.2/source/docs/rust-ecosystem.md)
- Bestaand Rust-voorbeeld: [RapidRAW](https://github.com/pitbaden/rapidraw),
  [LinuxLinks-beschrijving](https://www.linuxlinks.com/rapidraw-non-destructive-gpu-accelerated-raw-image-editor/)
- Interface: [egui](https://docs.rs/crate/egui/0.34.2/source/README.md),
  [vergelijking egui/iced/Slint](https://www.pistack.xyz/posts/2026-12-10-rust-gui-frameworks-egui-iced-slint-comparison/),
  [LogRocket: state of Rust GUI](https://blog.logrocket.com/state-rust-gui-libraries)
- AI: [ort execution providers (CoreML/DirectML)](https://docs.rs/crate/ort/latest/source/src/ep/mod.rs),
  [LaMa-ONNX (Apache-2.0)](https://huggingface.co/Carve/LaMa-ONNX),
  [LaMa-ONNX, Places2-vermelding](https://huggingface.co/sapienkit/LaMa-ONNX),
  [Apple Vision person segmentation](https://developer.apple.com/documentation/vision/vngeneratepersonsegmentationrequest.md)
- Swift ↔ Rust: [UniFFI-opzet (jffi)](https://docs.rs/crate/jffi/0.4.25),
  [voorbeeld gedeelde Rust-kern voor SwiftUI/Compose](https://docs.rs/crate/kymostudio-core/0.4.10/source/src/ffi.rs)
- Kleurbeheer: [lcms2](https://docs.rs/crate/lcms2/latest)

---

## 10. Update december 2026: platformkeuze en hergebruik

**Eindeis van de eigenaar:** werkend op MacBook, iPhone, Android en Windows, volledig lokaal,
niets kost geld. Werkwijze: [WORKING_METHOD.md](WORKING_METHOD.md); doelen: [GOALS.md](GOALS.md).

**Besluit: Tauri 2 als schil voor alle vier de platformen, met de bestaande React-interface, op de
gedeelde Rust-kern.**

- Tauri 2 bouwt voor Windows, macOS, Linux, Android en iOS vanuit één project; de huidige
  interface (workspaces, panelen, bibliotheek, ~50 % van de code) wordt hergebruikt in plaats van
  vier keer opnieuw gebouwd. RapidRAW bewijst dat Rust + Tauri + React werkt voor een RAW-editor,
  inclusief Android.
- Zwaar werk (RAW, render, export, catalogus, AI) verhuist stap voor stap van TypeScript/WASM naar
  de Rust-kern (`native/crates`), elke stap bewezen gelijk met golden tests.
- Risico: groot binair verkeer tussen Rust en de webview is traag op Windows (~200 ms per 10 MB
  gemeld). Aanpak: pixels blijven in Rust; het scherm krijgt een kleine preview, en later rendert
  wgpu direct in het venster onder de webview (RapidRAW deed dit ook).
- De SwiftUI-app (`native/apple`) blijft als experiment voor een volledig native Apple-versie,
  maar is niet meer het hoofdspoor.
- Wat geen geld kost voor de gebruiker: alle software. Kanttekening voor de eigenaar: voor de App
  Store is een Apple Developer-account nodig (€99/jaar); op je eigen iPhone kan het gratis via
  Xcode (7 dagen geldig per installatie). Android en Windows: gratis te verspreiden.

**Hergebruik (eerste onderzoek):**

| Project | Licentie | Gebruik |
|---------|----------|---------|
| RapidRAW (Rust, Tauri, React) | AGPL-3.0 | Alleen ideeën/architectuur; code overnemen maakt ons product AGPL |
| LightCraft (pure Rust) | Apache-2.0 | Onderdelen mogelijk herbruikbaar: te onderzoeken |
| RAWmakase (Rust) | MIT | Onderdelen mogelijk herbruikbaar: te onderzoeken |
| LibRaw | LGPL-2.1 / CDDL-1.0 | In gebruik (rsraw-sys) |
| wgpu, UniFFI, image, lcms2/moxcms, ort | MIT/Apache | In gebruik of gepland |

**Nieuwe mijlpalen** (de takenlijst staat in [../native/PROGRESS.md](../native/PROGRESS.md)):

1. **M1 Overal bruikbaar:** Tauri-schil met de bestaande interface, lokale build zonder
   Supabase/Stripe/cloud-AI, builds voor alle vier de platformen.
2. **M2 Rust-motor erin:** RAW-decodering, render en export via de Rust-kern in de Tauri-app.
3. **M3 Volledige develop-pipeline in Rust:** alle panelen, maskers, healing; golden tests.
4. **M4 Catalogus:** SQLite + sidecar-bestanden, originelen blijven op hun plek.
5. **M5 Lokale AI:** maskers, objecten verwijderen, zoeken op tekst (ONNX via `ort`).
6. **M6 Eigen apparaten als cloud:** peer-to-peer sync, versleuteld, zonder server.
