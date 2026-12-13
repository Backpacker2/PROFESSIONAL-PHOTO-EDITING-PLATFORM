// Copies runtime files that must be served as-is (not bundled) into public/vendor.
//
// LibRaw (WebAssembly): its Emscripten worker starts workers of itself, a cyclic worker
// graph that the production bundler cannot chunk. The browser loads it directly from
// /vendor/libraw/ instead (see src/modules/raw/rawDecoder.ts).
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = path.join(root, "node_modules/libraw-wasm/dist");
const target = path.join(root, "public/vendor/libraw");
mkdirSync(target, { recursive: true });
for (const file of ["index.js", "worker.js", "libraw.js", "libraw.wasm"]) {
  cpSync(path.join(source, file), path.join(target, file));
}
// LibRaw's licences travel with it (third_party/README.md).
for (const file of ["COPYRIGHT", "LICENSE.LGPL", "LICENSE.CDDL"]) {
  cpSync(path.join(root, "third_party/LibRaw", file), path.join(target, file));
}
const { version } = JSON.parse(readFileSync(path.join(root, "node_modules/libraw-wasm/package.json"), "utf8"));
console.log(`copied libraw-wasm ${version} to public/vendor/libraw`);

// MediaPipe Tasks Vision (WebAssembly): loaded at run time by the AI worker from
// /vendor/mediapipe/ (see src/modules/ai/segment.worker.ts).
const mpSource = path.join(root, "node_modules/@mediapipe/tasks-vision/wasm");
const mpTarget = path.join(root, "public/vendor/mediapipe");
mkdirSync(mpTarget, { recursive: true });
for (const file of ["vision_wasm_internal.js", "vision_wasm_internal.wasm"]) {
  cpSync(path.join(mpSource, file), path.join(mpTarget, file));
}
for (const file of ["LICENSE", "NOTICE"]) {
  cpSync(path.join(root, "node_modules/@mediapipe/tasks-vision", file), path.join(mpTarget, file));
}
const mp = JSON.parse(readFileSync(path.join(root, "node_modules/@mediapipe/tasks-vision/package.json"), "utf8"));
console.log(`copied @mediapipe/tasks-vision ${mp.version} to public/vendor/mediapipe`);
