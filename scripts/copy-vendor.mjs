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
const { version } = JSON.parse(readFileSync(path.join(root, "node_modules/libraw-wasm/package.json"), "utf8"));
console.log(`copied libraw-wasm ${version} to public/vendor/libraw`);
