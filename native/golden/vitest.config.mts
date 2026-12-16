import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Runs only the golden-data generator (not part of `npm test`).
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) },
  },
  test: {
    include: ["native/golden/**/*.golden.ts"],
    root: fileURLToPath(new URL("../..", import.meta.url)),
    environment: "node",
  },
});
