import { expect, test } from "@playwright/test";
import path from "node:path";
import { bundleEntry } from "./bundle";

const VARIANTS = {
  defaults: {},
  "raw-defaults": {},
  light: { light: { exposure: 0.7, contrast: 45, highlights: -60, shadows: 40, whites: 20, blacks: -25 } },
  curves: {
    toneCurve: {
      master: [{ x: 0, y: 20 }, { x: 128, y: 150 }, { x: 255, y: 240 }],
      blue: [{ x: 0, y: 15 }, { x: 255, y: 235 }],
      darks: 30,
      lights: -20,
    },
  },
  whiteBalance: { whiteBalance: { temperature: 35, tint: -20 } },
  color: { color: { vibrance: 50, saturation: -20 } },
  hsl: { colorMixer: { red: { hue: 40, saturation: -30, luminance: 20 }, blue: { hue: -50, saturation: 60, luminance: -40 } } },
  blackAndWhite: { blackAndWhite: { enabled: true, mix: { red: 50, blue: -60 } } },
  grading: {
    colorGrading: {
      shadows: { hue: 200, saturation: 40, luminance: -10 },
      highlights: { hue: 40, saturation: 30, luminance: 10 },
      midtones: { hue: 120, saturation: 10, luminance: 0 },
      balance: 20,
      blending: 70,
    },
    calibration: { shadowTint: 30, redHue: 40, blueSaturation: 50 },
  },
  localContrast: { effects: { clarity: 60, texture: -40 } },
  dehaze: { effects: { dehaze: 60 } },
  negativeDehaze: { effects: { dehaze: -50 } },
  noiseReduction: { detail: { noiseReduction: { luminance: 70, color: 60 } } },
  colorSmoothness: { detail: { noiseReduction: { color: 80, colorSmoothness: 95 } } },
  sharpening: { detail: { sharpening: { amount: 120, radius: 1.5, detail: 40, masking: 30 } } },
  vignetteGrain: {
    effects: { vignette: { amount: -70, midpoint: 30, roundness: -40, feather: 60, highlights: 30 }, grain: { amount: 60, size: 40, roughness: 70 } },
  },
  geometry: {
    crop: { left: 0.1, top: 0.05, right: 0.85, bottom: 0.9, angle: 4 },
    geometry: { vertical: 30, horizontal: -20, rotate: 2, scale: 110, aspect: 15, offsetX: 5, offsetY: -5 },
    optics: { distortion: 40, vignetting: 30, caRedCyan: 50, caBlueYellow: -50 },
  },
};

/** Variants whose filters downsample at larger sizes (blur pyramid, dark channel). */
const LARGE_VARIANTS = ["localContrast", "dehaze", "negativeDehaze", "noiseReduction", "colorSmoothness", "sharpening", "geometry"] as const;

async function runCheck(page: import("@playwright/test").Page, variants: object, width: number, height: number) {
  const script = await bundleEntry(path.resolve(__dirname, "engineEntry.ts"));
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ content: script });
  const results = await page.evaluate(
    ([v, w, h]) => (window as unknown as { engineCheck: (v: unknown, w: number, h: number) => unknown }).engineCheck(v, w, h),
    [variants, width, height] as const,
  );
  if (typeof results === "string") throw new Error(results);
  console.table(results);
  for (const r of results as Array<{ name: string; maxDiff: number; meanDiff: number }>) {
    expect.soft(r.maxDiff, `${r.name} max difference`).toBeLessThanOrEqual(4);
    expect.soft(r.meanDiff, `${r.name} mean difference`).toBeLessThanOrEqual(0.6);
  }
}

test("WebGL renderer matches the CPU reference for every adjustment group", async ({ page }) => {
  await runCheck(page, VARIANTS, 96, 64);
});

test("WebGL renderer matches the CPU reference on a larger image (downsampled filter paths)", async ({ page }) => {
  const subset = Object.fromEntries(LARGE_VARIANTS.map((name) => [name, VARIANTS[name]]));
  await runCheck(page, subset, 480, 320);
});
