import { build } from "vite";
import path from "node:path";

/** Bundles a browser test entry (with the @/ alias) into a single IIFE script string. */
export async function bundleEntry(entry: string): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    resolve: { alias: { "@": path.resolve(__dirname, "../../src") } },
    build: {
      write: false,
      minify: false,
      lib: { entry, formats: ["iife"], name: "BrowserTest", fileName: "bundle" },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const out of outputs) {
    if ("output" in out) {
      const chunk = out.output.find((o) => o.type === "chunk");
      if (chunk && chunk.type === "chunk") return chunk.code;
    }
  }
  throw new Error("Bundling produced no output");
}
