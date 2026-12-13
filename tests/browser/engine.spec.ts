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
  creativeLight: {
    light: { exposure: 0.8 },
    creative: {
      glow: { amount: 60, threshold: 50, size: 60 },
      halation: { amount: 50, size: 30 },
      softFocus: { amount: 40, size: 70 },
      tiltShift: { amount: 80, position: 40, angle: 30, width: 10 },
    },
  },
  // Alone, so a window's margin is set by the tilt-shift blur only.
  tiltShift: { creative: { tiltShift: { amount: 100, position: 65, angle: 120, width: 0 } } },
  creativeColor: {
    creative: {
      lightLeak: { amount: 70, hue: 20, angle: 135 },
      flare: { amount: 50, x: 30, y: 40 },
      duotone: { amount: 60, shadowHue: 210, highlightHue: 35 },
    },
  },
  geometry: {
    crop: { left: 0.1, top: 0.05, right: 0.85, bottom: 0.9, angle: 4 },
    geometry: { vertical: 30, horizontal: -20, rotate: 2, scale: 110, aspect: 15, offsetX: 5, offsetY: -5 },
    optics: { distortion: 40, vignetting: 30, caRedCyan: 50, caBlueYellow: -50 },
  },
  // The GL renderer is reused across variants: these two update its retouched source in place,
  // and the mask variants after them check that the original comes back.
  retouch: {
    retouch: [
      { id: "s1", kind: "heal", x: 0.3, y: 0.5, radius: 0.06, feather: 30, opacity: 100, sx: 0.6, sy: 0.5, darken: 50 },
      { id: "s2", kind: "clone", x: 0.7, y: 0.2, radius: 0.05, feather: 50, opacity: 80, sx: 0.2, sy: 0.8, darken: 50 },
      { id: "s3", kind: "redEye", x: 0.1, y: 0.5, radius: 0.08, feather: 20, opacity: 100, sx: 0.1, sy: 0.5, darken: 70 },
      { id: "s4", kind: "remove", x: 0.5, y: 0.7, radius: 0.07, feather: 15, opacity: 100, sx: 0.5, sy: 0.7, darken: 50 },
    ],
  },
  retouchMoved: {
    geometry: { rotate: 3, scale: 105 },
    retouch: [
      { id: "s1", kind: "heal", x: 0.35, y: 0.45, radius: 0.06, feather: 30, opacity: 100, sx: 0.6, sy: 0.5, darken: 50 },
      { id: "s3", kind: "redEye", x: 0.1, y: 0.5, radius: 0.08, feather: 20, opacity: 100, sx: 0.1, sy: 0.5, darken: 70 },
    ],
  },
  masks: {
    masks: [
      {
        id: "m1", name: "Sky", visible: true, invert: false, opacity: 90,
        components: [
          { id: "c1", type: "linear", mode: "add", invert: false, x0: 0.5, y0: 0.1, x1: 0.6, y1: 0.7 },
          { id: "c2", type: "radial", mode: "subtract", invert: false, cx: 0.4, cy: 0.3, rx: 0.15, ry: 0.1, angle: 30, feather: 60 },
        ],
        adjust: { temperature: -30, tint: 10, exposure: -0.8, contrast: 30, highlights: -40, shadows: 20, whites: 0, blacks: -10, clarity: 0, saturation: 25 },
      },
      {
        id: "m2", name: "Brush", visible: true, invert: true, opacity: 70,
        components: [
          { id: "c3", type: "brush", mode: "add", invert: false, strokes: [
            { size: 0.08, feather: 0.6, flow: 0.8, density: 1, erase: false, points: [0.2, 0.6, 0.5, 0.65, 0.8, 0.55] },
            { size: 0.04, feather: 0.2, flow: 1, density: 1, erase: true, points: [0.5, 0.5, 0.5, 0.8] },
          ] },
        ],
        adjust: { temperature: 0, tint: 0, exposure: 0.5, contrast: 0, highlights: 0, shadows: 0, whites: 20, blacks: 0, clarity: 0, saturation: -40 },
      },
    ],
  },
  rangeMasks: {
    effects: { clarity: 20 },
    masks: [
      {
        id: "m3", name: "Ranges", visible: true, invert: false, opacity: 100,
        components: [
          { id: "c4", type: "luminance", mode: "add", invert: false, low: 40, high: 85, smoothness: 40 },
          { id: "c5", type: "color", mode: "intersect", invert: true, sample: [0.7, 0.3, 0.2], range: 45 },
        ],
        adjust: { temperature: 25, tint: 0, exposure: 0.3, contrast: -20, highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 60, saturation: 0 },
      },
    ],
  },
  aiMask: {
    masks: [
      {
        id: "m5", name: "AI", visible: true, invert: false, opacity: 100,
        components: [{ id: "c7", type: "ai", mode: "add", invert: false, target: "person" }],
        adjust: { temperature: 30, tint: 0, exposure: 0.8, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0, saturation: -40 },
      },
    ],
  },
  backgroundRemove: { background: { mode: "remove" } },
  backgroundColor: {
    background: { mode: "color", color: "#3366cc", subject: "person" },
    crop: { left: 0.05, top: 0.1, right: 0.9, bottom: 0.95, angle: 3 },
    effects: { vignette: { amount: -50 }, grain: { amount: 40 } },
  },
  backgroundBlur: { background: { mode: "blur", blur: 70 }, creative: { glow: { amount: 40 } } },
  geometryMasks: {
    crop: { left: 0.1, top: 0.05, right: 0.85, bottom: 0.9, angle: 4 },
    geometry: { vertical: 30, rotate: 2, scale: 110 },
    optics: { distortion: 40 },
    masks: [
      {
        id: "m4", name: "Radial", visible: true, invert: false, opacity: 100,
        components: [{ id: "c6", type: "radial", mode: "add", invert: false, cx: 0.55, cy: 0.45, rx: 0.3, ry: 0.2, angle: -20, feather: 30 }],
        adjust: { temperature: 0, tint: 0, exposure: 1, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0, saturation: 0 },
      },
    ],
  },
};

/** Variants whose filters downsample at larger sizes (blur pyramid, dark channel). */
const LARGE_VARIANTS = ["backgroundBlur", "backgroundColor", "creativeLight", "tiltShift", "retouch", "retouchMoved", "rangeMasks", "localContrast", "dehaze", "negativeDehaze", "noiseReduction", "colorSmoothness", "sharpening", "geometry"] as const;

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
  for (const r of results as Array<{ name: string; maxDiff: number; meanDiff: number; rawMaxDiff: number }>) {
    expect.soft(r.maxDiff, `${r.name} max difference`).toBeLessThanOrEqual(4);
    expect.soft(r.rawMaxDiff, `${r.name} max difference of the raw output (alpha, premultiplied colour)`).toBeLessThanOrEqual(4);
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

/** Everything at once: every neighbourhood filter adds to the margin a window needs. */
const COMBINED = {
  ...VARIANTS.geometry,
  retouch: VARIANTS.retouch.retouch,
  detail: { noiseReduction: { luminance: 50, color: 50 }, sharpening: { amount: 90, radius: 1.2, detail: 30, masking: 20 } },
  effects: { clarity: 40, texture: 30, dehaze: 40, vignette: { amount: -40 }, grain: { amount: 30, size: 30 } },
  masks: [...VARIANTS.masks.masks, ...VARIANTS.rangeMasks.masks, ...VARIANTS.aiMask.masks],
  // Small radii for the wide filters, so the padded windows still leave part of the image out.
  creative: {
    glow: { amount: 50, size: 5 },
    halation: { amount: 30, size: 5 },
    softFocus: { amount: 30, size: 5 },
    lightLeak: { amount: 50 },
    flare: { amount: 40, x: 60, y: 30 },
    tiltShift: { amount: 15, position: 60, angle: 160, width: 5 },
  },
  background: { mode: "blur", blur: 5 },
};

test("a render in tiles (windows of the output) equals the render in one piece", async ({ page }) => {
  const TILE = 80;
  const script = await bundleEntry(path.resolve(__dirname, "engineEntry.ts"));
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ content: script });
  const variants = { ...VARIANTS, combined: COMBINED };
  const results = await page.evaluate(
    ([v, TILE]) => (window as unknown as { tileCheck: (v: unknown, w: number, h: number, t: number) => unknown }).tileCheck(v, 480, 320, TILE),
    [variants, TILE] as const,
  );
  if (typeof results === "string") throw new Error(results);
  console.table(results);
  for (const r of results as Array<{ name: string; maxDiff: number; meanDiff: number; tiles: number; padding: number; width: number }>) {
    expect.soft(r.tiles, `${r.name} is rendered in several tiles`).toBeGreaterThan(4);
    // A padded window must leave out part of the image, or the comparison proves nothing.
    expect.soft(2 * r.padding + TILE, `${r.name} windows are smaller than the image`).toBeLessThan(r.width);
    expect.soft(r.maxDiff, `${r.name} max difference`).toBeLessThanOrEqual(1);
    expect.soft(r.meanDiff, `${r.name} mean difference`).toBeLessThanOrEqual(0.02);
  }
});

test("a render in tiles gives the page back between tiles, so it can be cancelled", async ({ page }) => {
  const script = await bundleEntry(path.resolve(__dirname, "engineEntry.ts"));
  await page.setContent("<!doctype html><html><body></body></html>");
  await page.addScriptTag({ content: script });
  const result = await page.evaluate(() => (window as unknown as { tileCancelCheck: () => Promise<string> }).tileCancelCheck());
  expect(result).toBe("aborted");
});
