# Installable app (Tauri 2)

The photo editor as an app for **Windows, macOS, Linux, Android and iPhone/iPad**, built with
[Tauri 2](https://v2.tauri.app) (MIT/Apache-2.0). It shows the same interface as the web app,
from a static export of the Next.js app that is packed inside the app: everything runs on the
device, there is no server and nothing in it costs money.

| Path | Contents |
| ---- | -------- |
| `tauri.conf.json` | App name, window, Content Security Policy, bundle settings |
| `src/lib.rs` | The app: opens the window, gives workers their Content Security Policy |
| `icons/` | App icons, generated from `public/icon-512.png` with `npm run tauri -- icon public/icon-512.png` |
| `gen/` | Created by `tauri android init` / `tauri ios init` (Android Studio and Xcode projects) |

## How it differs from the web app

**Local only.** The Tauri CLI runs `npm run build` with `TAURI_ENV_PLATFORM` set, which makes
`next.config.ts` build the `local` target (`BUILD_TARGET=local` does the same by hand):

- a static export to `out/` (`output: "export"`);
- the server-only routes are left out: files named `*.web.ts` in `src/app` (the Stripe billing
  routes) are only pages in the web build (`pageExtensions`);
- `NEXT_PUBLIC_BUILD_TARGET=local` reaches the browser code (`src/lib/buildTarget.ts`): cloud sync,
  account, plans and the cloud AI button are off, whatever `.env.local` says.

**Content Security Policy.** A static export cannot send headers, so the policy is in
`tauri.conf.json` (`app.security.csp`). It matches the web app's policy in `next.config.ts`, but
allows no other host at all (no Anthropic API, no Supabase), and needs no `'unsafe-inline'` for
scripts: Tauri adds the hashes of the export's inline scripts when it builds.

Tauri sends that policy with HTML pages only. A Web Worker runs under the policy its own script
was served with, so `src/lib.rs` gives every other response the page's policy, plus
`'unsafe-eval'` for LibRaw's worker (`/vendor/libraw/worker.js`) alone: its WebAssembly bindings
are generated with `new Function`. Without that exception RAW files cannot be opened (tested:
LibRaw then fails with "Refused to evaluate a string as JavaScript because 'unsafe-eval' ... is
not an allowed source"). The page itself never may use eval.

`npm run tauri:dev` loads the Next.js dev server directly, so none of this policy applies there;
check policy-related changes with a build (`npm run tauri:build -- --no-bundle` and
`npm run test:tauri`).

**Permissions.** The app exposes no commands and grants no capabilities (there is no
`capabilities/` directory), so the page cannot call into the app or the system beyond what a
browser allows. Add a capability only together with a feature that needs it.

## Every platform: what you need

- [Node.js](https://nodejs.org) 22 and npm, then `npm ci` in the repository.
- [Rust](https://rustup.rs) (stable, 1.92 or newer) via rustup.

| Command | What it does |
| ------- | ------------ |
| `npm run tauri:dev` | Runs `next dev` and opens the app on it (hot reload) |
| `npm run tauri:build` | Builds the installers for the platform you are on |
| `npm run tauri -- <command>` | Any other Tauri CLI command, e.g. `npm run tauri -- android dev` |
| `npm run test:tauri` | Smoke test of the built app (Linux/Windows, see `tests/tauri/smoke.mjs`) |

The first Rust build takes a few minutes; later builds are fast.

## Linux

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev
npm run tauri:build
```

Output in `src-tauri/target/release/bundle/`: `deb/`, `rpm/`, `appimage/` (and `pacman/`).

## Windows (laptop)

1. Install the free [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
   with the workload **Desktop development with C++**.
2. WebView2 is part of Windows 10 (version 1803 and later) and Windows 11; nothing to install.
3. Install Rust with `rustup-init.exe` (default MSVC toolchain) and Node.js 22.
4. In the repository: `npm ci`, then `npm run tauri:build`.

Output in `src-tauri\target\release\bundle\`: `msi\*.msi` and `nsis\*-setup.exe` (the Tauri CLI
downloads the free WiX and NSIS tools on the first build). Without a code-signing certificate,
SmartScreen warns on first start: **More info → Run anyway**.

## macOS (MacBook)

1. `xcode-select --install` (Command Line Tools, free).
2. Install Rust and Node.js 22, then `npm ci` and `npm run tauri:build`.

Output in `src-tauri/target/release/bundle/`: `macos/Photo Editing Platform.app` and `dmg/*.dmg`.
For one app that runs on both Apple silicon and Intel Macs:
`rustup target add aarch64-apple-darwin x86_64-apple-darwin` and
`npm run tauri:build -- --target universal-apple-darwin`.

The app is not signed (signing and notarising need the paid Apple Developer Program). The first
time, open it with right-click → **Open**, or allow it in **System Settings → Privacy & Security →
Open Anyway**.

## iPhone / iPad (needs a Mac)

1. Install **Xcode** from the App Store (free) and open it once to install its components.
2. `brew install cocoapods` ([Homebrew](https://brew.sh)), and
   `rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios`.
3. In the repository: `npm run tauri -- ios init` (creates `src-tauri/gen/apple`; commit it).
4. Simulator: `npm run tauri -- ios dev` and pick a simulator.

On your own iPhone, for free (*free provisioning*):

1. Xcode → **Settings → Accounts**: add your Apple ID. This creates a free *Personal Team*.
2. `npm run tauri -- ios build --open` opens the project in Xcode. Select the app target →
   **Signing & Capabilities** → Team: your Personal Team. If Xcode says the bundle identifier is
   taken, change `identifier` in `tauri.conf.json` to something unique and run `ios init` again.
3. Connect the iPhone with a cable, select it as run destination and press **Run**.
4. On the iPhone: turn on **Settings → Privacy & Security → Developer Mode** (restarts the phone),
   and trust the certificate under **Settings → General → VPN & Device Management**.

A free-provisioned app works for **7 days**; then run it from Xcode again. At most 3 such apps per
device. Distribution through the App Store or TestFlight needs the Apple Developer Program
(paid, yearly); that is the only part that costs money, and it is not needed to use the app
yourself.

## Android

1. Install [Android Studio](https://developer.android.com/studio) (free). In **SDK Manager**
   install: Android SDK Platform (latest), Android SDK Platform-Tools, Android SDK Build-Tools,
   Android SDK Command-line Tools and **NDK (Side by side)**.
2. Set the environment (adjust the paths to your installation):
   - `JAVA_HOME`: Android Studio's bundled JDK (macOS: `/Applications/Android Studio.app/Contents/jbr/Contents/Home`,
     Windows: `C:\Program Files\Android\Android Studio\jbr`)
   - `ANDROID_HOME`: the SDK (macOS: `~/Library/Android/sdk`, Windows: `%LOCALAPPDATA%\Android\Sdk`)
   - `NDK_HOME`: `$ANDROID_HOME/ndk/<version>`
3. `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`
4. `npm run tauri -- android init` (creates `src-tauri/gen/android`; commit it).
5. Emulator or phone (USB debugging on): `npm run tauri -- android dev`.
6. An installable APK: `npm run tauri -- android build --apk --debug` (debug-signed), then
   `adb install` the APK from `src-tauri/gen/android/app/build/outputs/apk/`. A release build must
   be signed with your own key (free, made with `keytool`; see
   [Tauri: Android code signing](https://v2.tauri.app/distribute/sign/android/)).

## Not done yet

- The heavy image work still runs in the web view (WebGL2 + WebAssembly); it moves to the Rust
  core in `native/crates` step by step (docs/NATIVE_PLAN.md §10).
- The cloud libraries (Supabase, Anthropic SDK) are still in the local bundle as unreachable code;
  the policy blocks every other host regardless.
- Android: not built yet (the build machine could not download the Android SDK).
