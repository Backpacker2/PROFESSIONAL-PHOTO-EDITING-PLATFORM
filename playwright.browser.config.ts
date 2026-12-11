import { defineConfig } from "@playwright/test";

/** Engine-level browser tests (WebGL, workers, WASM) that need no running app server. */
export default defineConfig({
  testDir: "tests/browser",
  timeout: 180_000,
  workers: 1,
  reporter: [["list"]],
  use: { trace: "off", launchOptions: { args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] } },
});
