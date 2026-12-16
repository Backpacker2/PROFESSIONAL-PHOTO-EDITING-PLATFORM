/**
 * Writes golden data for the Rust port of the develop pipeline: a small synthetic photo is
 * rendered by the TypeScript CPU reference renderer (the specification of the pipeline) with a
 * set of settings, and the Rust tests must reproduce every output value.
 *
 * Run: npx vitest run --config native/golden/vitest.config.mts
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { conversionMatrix } from "@/modules/develop/color";
import { buildRenderParams } from "@/modules/develop/pipeline/params";
import { outputTransform, renderCpu } from "@/modules/develop/pipeline/cpuRenderer";
import { createImage, type FloatImage } from "@/modules/develop/pipeline/image";
import { newPointColor, type PointColor } from "@/modules/develop/pointColor";
import { defaultSettings, mergeSettings, type DevelopSettings } from "@/modules/develop/settings";

const WIDTH = 32;
const HEIGHT = 24;

/** Linear working-space test photo: hue sweep across, brightness ramp down, highlights above 1. */
function testImage(): FloatImage {
  const img = createImage(WIDTH, HEIGHT);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const hue = (x / WIDTH) * Math.PI * 2;
      const level = 2.5 * Math.pow(1 - y / (HEIGHT - 1), 2.2); // 2.5 … 0 (values above 1: highlight data)
      const sat = (x % 4) / 3; // greys and strong colours side by side
      const i = (y * WIDTH + x) * 4;
      for (let c = 0; c < 3; c++) {
        const wave = 0.5 + 0.5 * Math.cos(hue - (c * 2 * Math.PI) / 3);
        img.data[i + c] = level * (1 - sat + sat * wave);
      }
      img.data[i + 3] = 1;
    }
  }
  return img;
}

const CASES: Array<{ name: string; isRaw: boolean; patch: Parameters<typeof mergeSettings>[1] }> = [
  { name: "default", isRaw: false, patch: {} },
  { name: "exposure_plus", isRaw: false, patch: { light: { exposure: 1.3 } } },
  { name: "exposure_minus", isRaw: false, patch: { light: { exposure: -2 } } },
  { name: "contrast_plus", isRaw: false, patch: { light: { contrast: 60 } } },
  { name: "contrast_minus", isRaw: false, patch: { light: { contrast: -70 } } },
  { name: "highlights_whites_recover", isRaw: false, patch: { light: { highlights: -80, whites: -40 } } },
  { name: "highlights_plus", isRaw: false, patch: { light: { highlights: 50 } } },
  { name: "shadows_blacks", isRaw: false, patch: { light: { shadows: 60, blacks: -40 } } },
  { name: "whites_blacks_plus", isRaw: false, patch: { light: { whites: 45, blacks: 35 } } },
  { name: "white_balance", isRaw: false, patch: { whiteBalance: { temperature: 35, tint: -25 } } },
  { name: "white_balance_cool", isRaw: false, patch: { whiteBalance: { temperature: -60, tint: 40 } } },
  { name: "vibrance_plus", isRaw: false, patch: { color: { vibrance: 70 } } },
  { name: "vibrance_minus", isRaw: false, patch: { color: { vibrance: -50 } } },
  { name: "saturation", isRaw: false, patch: { color: { saturation: -45 } } },
  {
    name: "combined",
    isRaw: false,
    patch: {
      whiteBalance: { temperature: 15, tint: 5 },
      light: { exposure: 0.4, contrast: 25, highlights: -50, shadows: 30, whites: 10, blacks: -10 },
      color: { vibrance: 30, saturation: 10 },
    },
  },
  // RAW sources get the profile's base contrast (Standard: 25).
  { name: "raw_default", isRaw: true, patch: {} },
  { name: "raw_combined", isRaw: true, patch: { light: { exposure: 0.7, highlights: -40, shadows: 20 }, color: { vibrance: 20 } } },

  // Colour mixer: every band, edge values, and combined with vibrance/saturation.
  {
    name: "mixer_hue",
    isRaw: false,
    patch: { colorMixer: { red: hsl(100, 0, 0), orange: hsl(-60, 0, 0), yellow: hsl(40, 0, 0), green: hsl(-100, 0, 0), aqua: hsl(70, 0, 0), blue: hsl(-30, 0, 0), purple: hsl(100, 0, 0), magenta: hsl(-80, 0, 0) } },
  },
  {
    name: "mixer_saturation_luminance",
    isRaw: false,
    patch: { colorMixer: { red: hsl(0, -100, 100), orange: hsl(0, 60, -40), green: hsl(0, 100, -100), aqua: hsl(0, -50, 30), blue: hsl(0, 80, 60), magenta: hsl(0, -30, -70) } },
  },
  {
    name: "mixer_with_vibrance",
    isRaw: true,
    patch: { colorMixer: { orange: hsl(20, -20, 15), blue: hsl(-40, 50, -20) }, color: { vibrance: 40, saturation: -15 } },
  },
  // Black & white: neutral mix, extreme mix; the colour mixer and saturation are ignored in B&W.
  { name: "bw_neutral", isRaw: false, patch: { blackAndWhite: { enabled: true } } },
  {
    name: "bw_mix",
    isRaw: false,
    patch: { blackAndWhite: { enabled: true, mix: { red: 100, orange: 60, yellow: -100, green: -60, aqua: 40, blue: -100, purple: 80, magenta: 100 } } },
  },
  {
    name: "bw_ignores_colour",
    isRaw: true,
    patch: { blackAndWhite: { enabled: true, mix: { blue: -50 } }, colorMixer: { blue: hsl(100, 100, 100) }, color: { saturation: 80 } },
  },
  // Point Color: ranges 0/50/100, hue wrap-around, an inactive swatch, more than eight swatches.
  {
    name: "point_colors",
    isRaw: false,
    patch: {
      pointColors: [
        swatch({ hue: 0, saturation: 0.8, value: 0.8, hueShift: 100, saturationShift: -40, luminanceShift: 30, range: 50 }),
        swatch({ hue: 120, saturation: 0.6, value: 0.9, hueShift: -100, saturationShift: 100, luminanceShift: -100, range: 0 }),
        swatch({ hue: 240, saturation: 0.5, value: 0.5, saturationShift: -100, range: 100 }),
        swatch({ hue: 60, saturation: 0.5, value: 0.5, range: 100 }), // changes nothing: left out
      ],
    },
  },
  {
    name: "point_colors_wrap",
    isRaw: false,
    patch: { pointColors: [swatch({ hue: 350, saturation: 0.7, value: 0.7, hueShift: 100, range: 80 }), swatch({ hue: 10, saturation: 0.7, value: 0.7, hueShift: -100, luminanceShift: 100, range: 60 })] },
  },
  {
    name: "point_colors_nine",
    isRaw: false,
    patch: { pointColors: Array.from({ length: 9 }, (_, i) => swatch({ hue: i * 40, saturation: 0.6, value: 0.7, hueShift: 50, saturationShift: 50, range: 70 })) },
  },
  // Colour grading: each wheel, balance and blending at their ends, with the mixer and point colour.
  {
    name: "grading_wheels",
    isRaw: false,
    patch: { colorGrading: { shadows: wheel(220, 80, -40), midtones: wheel(30, 50, 20), highlights: wheel(50, 100, 60) } },
  },
  { name: "grading_global", isRaw: false, patch: { colorGrading: { global: wheel(300, 60, -30) } } },
  {
    name: "grading_balance_blending_low",
    isRaw: false,
    patch: { colorGrading: { shadows: wheel(180, 70, 0), highlights: wheel(20, 70, 0), balance: -100, blending: 0 } },
  },
  {
    name: "grading_balance_blending_high",
    isRaw: false,
    patch: { colorGrading: { shadows: wheel(180, 70, 30), highlights: wheel(20, 70, -30), balance: 100, blending: 100 } },
  },
  { name: "grading_luminance_only", isRaw: false, patch: { colorGrading: { midtones: wheel(0, 0, 100) } } },
  // Calibration: primaries (hue and saturation) and the shadow tint, alone and with grading.
  { name: "calibration_primaries", isRaw: false, patch: { calibration: { redHue: 100, redSaturation: -100, greenHue: -60, greenSaturation: 50, blueHue: 40, blueSaturation: 100 } } },
  { name: "calibration_shadow_tint_plus", isRaw: false, patch: { calibration: { shadowTint: 100 } } },
  { name: "calibration_shadow_tint_minus", isRaw: true, patch: { calibration: { shadowTint: -100, redHue: -100, blueSaturation: -100 }, colorGrading: { global: wheel(90, 30, 0) } } },
  // Vignette: dark and light, roundness/feather/midpoint ends, highlight protection.
  { name: "vignette_dark", isRaw: false, patch: { effects: { vignette: { amount: -80 } } } },
  { name: "vignette_light_circle", isRaw: false, patch: { effects: { vignette: { amount: 60, roundness: 100, feather: 0, midpoint: 0 } } } },
  { name: "vignette_rectangle_highlights", isRaw: false, patch: { effects: { vignette: { amount: -100, roundness: -100, feather: 100, midpoint: 100, highlights: 100 } } } },
  { name: "vignette_half_round", isRaw: false, patch: { effects: { vignette: { amount: -50, roundness: 50, feather: 20, midpoint: 30, highlights: 40 } } } },
  // Grain: fine and smooth, coarse and rough.
  { name: "grain_fine", isRaw: false, patch: { effects: { grain: { amount: 100, size: 0, roughness: 0 } } } },
  { name: "grain_coarse", isRaw: false, patch: { effects: { grain: { amount: 60, size: 100, roughness: 100 } } } },
  // Profiles: every profile's look and RAW base contrast, Profile Amount, the grading hue rule.
  ...["neutral", "vivid", "portrait", "landscape", "monochrome", "matte", "cinematic", "vintage"].map((profile) => ({
    name: `profile_${profile}`,
    isRaw: true,
    patch: { profile },
  })),
  { name: "profile_vivid_amount_200", isRaw: false, patch: { profile: "vivid", profileAmount: 200 } },
  { name: "profile_cinematic_amount_50", isRaw: true, patch: { profile: "cinematic", profileAmount: 50 } },
  // The user's own shadow wheel keeps its hue; the look's saturation is still added.
  { name: "profile_cinematic_user_wheel", isRaw: true, patch: { profile: "cinematic", colorGrading: { shadows: wheel(300, 20, 0) } } },
  // Amount 0: no look (monochrome stays in colour), no base contrast.
  { name: "profile_monochrome_amount_0", isRaw: true, patch: { profile: "monochrome", profileAmount: 0, light: { exposure: 0.5 } } },
  // Profile Amount outside its range is used as it is for the look (see profiles.ts).
  { name: "profile_vintage_amount_out_of_range", isRaw: true, patch: { profile: "vintage", profileAmount: 260 } },
  {
    name: "everything",
    isRaw: true,
    patch: {
      profile: "landscape",
      profileAmount: 80,
      whiteBalance: { temperature: 10, tint: -5 },
      light: { exposure: 0.3, contrast: 15, highlights: -30, shadows: 25 },
      color: { vibrance: 25, saturation: 5 },
      colorMixer: { orange: hsl(-10, 10, 20), green: hsl(30, -20, 0) },
      pointColors: [swatch({ hue: 200, saturation: 0.6, value: 0.7, hueShift: 30, saturationShift: 20, range: 60 })],
      colorGrading: { shadows: wheel(210, 30, -10), highlights: wheel(40, 25, 10), balance: 20, blending: 60 },
      calibration: { shadowTint: 20, redHue: 15, blueSaturation: 25 },
      effects: { vignette: { amount: -35, midpoint: 40, feather: 70 }, grain: { amount: 30, size: 40, roughness: 60 } },
    },
  },
];

function hsl(hue: number, saturation: number, luminance: number) {
  return { hue, saturation, luminance };
}

function wheel(hue: number, saturation: number, luminance: number) {
  return { hue, saturation, luminance };
}

function swatch(values: Partial<PointColor> & { hue: number }): PointColor {
  return { ...newPointColor(`swatch-${values.hue}`, [0, 0.5, 0.5]), ...values };
}

/** RGB of an RGBA float image, at the precision of its Float32Array (9 significant digits). */
function compact(data: Float32Array): number[] {
  return Array.from(data)
    .filter((_, i) => i % 4 !== 3)
    .map((v) => Number(v.toPrecision(9)));
}

test("write golden data", () => {
  const source = testImage();
  const toSrgb = conversionMatrix("rec2020", "srgb");
  const cases = CASES.map(({ name, isRaw, patch }) => {
    const settings: DevelopSettings = mergeSettings(defaultSettings(), patch);
    const params = buildRenderParams(settings, {
      isRaw,
      srcWidth: WIDTH,
      srcHeight: HEIGHT,
      fullWidth: WIDTH,
      fullHeight: HEIGHT,
    });
    const encoded = renderCpu({ source, params });
    const srgb = outputTransform(encoded, toSrgb);
    const rgb = (img: FloatImage) => compact(img.data);
    return { name, isRaw, settings, encoded: rgb(encoded), srgb: rgb(srgb) };
  });
  const out = {
    note: "Generated by native/golden/develop.golden.ts from the TypeScript CPU reference renderer. Do not edit.",
    width: WIDTH,
    height: HEIGHT,
    input: compact(source.data),
    cases,
  };
  const path = fileURLToPath(new URL("../crates/pe-develop/tests/golden/develop.json", import.meta.url));
  writeFileSync(path, JSON.stringify(out));
  // The web app's defaults: the Rust port reports every setting that differs from them and that it
  // cannot render yet.
  const defaultsPath = fileURLToPath(new URL("../crates/pe-develop/tests/golden/default-settings.json", import.meta.url));
  writeFileSync(defaultsPath, JSON.stringify(defaultSettings(), null, 2) + "\n");
});
