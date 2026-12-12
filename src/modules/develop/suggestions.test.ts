import { describe, expect, it } from "vitest";
import { analyzeImage } from "./auto";
import { decode, encode, SRGB_TO_WORKING, applyMat3, type Vec3 } from "./color";
import { renderCpu } from "./pipeline/cpuRenderer";
import type { FloatImage } from "./pipeline/image";
import { buildRenderParams } from "./pipeline/params";
import { defaultSettings, defaultSettingsFor } from "./settings";
import {
  autoEnhance,
  castName,
  measureForSuggestions,
  measureNoise,
  measureTilt,
  noiseReductionFor,
  straightCrop,
  suggestEdits,
  type PhotoMeasures,
  type SuggestionInput,
} from "./suggestions";

/** Deterministic pseudo-random numbers in 0..1. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Normal-distributed noise (Box–Muller). */
function gaussian(rand: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-12, rand()))) * Math.cos(2 * Math.PI * rand());
}

/** Linear working-space image from an encoded sRGB colour function. */
function image(width: number, height: number, srgb: (x: number, y: number) => Vec3): FloatImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = srgb(x, y).map((v) => decode(Math.min(1, Math.max(0, v)))) as Vec3;
      data.set([...applyMat3(SRGB_TO_WORKING, c), 1], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/**
 * A landscape: light sky above a darker field, the horizon tilted by `degrees` (y down: positive
 * goes down to the right) and anti-aliased like a photographed edge.
 */
function horizon(width: number, height: number, degrees: number, noise = 0): FloatImage {
  const a = (degrees * Math.PI) / 180;
  const rand = random(7);
  return image(width, height, (x, y) => {
    // Signed distance (px) below the horizon line through the centre.
    const d = (y + 0.5 - height / 2) * Math.cos(a) - (x + 0.5 - width / 2) * Math.sin(a);
    const below = Math.min(1, Math.max(0, d + 0.5));
    const n = noise ? gaussian(rand) * noise : 0;
    const sky: Vec3 = [0.75, 0.8, 0.85];
    const field: Vec3 = [0.3, 0.4, 0.2];
    return sky.map((v, c) => v + (field[c] - v) * below + n) as Vec3;
  });
}

/** Encoded grey of an image (for measureTilt). */
function greyOfImage(img: FloatImage): Float32Array {
  const out = new Float32Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = encode(Math.max(0, img.data[i * 4 + 1]));
  return out;
}

const NO_MEASURES: PhotoMeasures = { tilt: null, noise: 0, sky: 0 };

function input(img: FloatImage, patch: Partial<SuggestionInput> = {}): SuggestionInput {
  return {
    settings: defaultSettings(),
    isRaw: false,
    analysis: analyzeImage(img),
    measures: NO_MEASURES,
    size: [img.width, img.height],
    ...patch,
  };
}

const ids = (list: { id: string }[]) => list.map((s) => s.id);

describe("tilt", () => {
  it("measures a tilted horizon", () => {
    for (const degrees of [3, -2, 6.5]) {
      const img = horizon(300, 200, degrees);
      expect(measureTilt(greyOfImage(img), img.width, img.height)).toBeCloseTo(degrees, 0);
    }
  });

  it("finds nothing to trust in texture or in lines far from level", () => {
    const rand = random(3);
    const noise = new Float32Array(200 * 150).map(() => rand());
    expect(measureTilt(noise, 200, 150)).toBeNull();
    const diagonal = image(200, 150, (x, y) => (Math.floor((x + y * 0.58) / 12) % 2 ? [0.8, 0.8, 0.8] : [0.2, 0.2, 0.2]));
    expect(measureTilt(greyOfImage(diagonal), 200, 150)).toBeNull();
    expect(measureTilt(new Float32Array(100 * 100).fill(0.5), 100, 100)).toBeNull();
  });

  it("straightening with the suggestion levels the horizon, without empty corners", () => {
    for (const [w, h, degrees] of [[300, 200, 4], [200, 300, -6]]) {
      const img = horizon(w, h, degrees);
      const measures = { ...NO_MEASURES, tilt: measureTilt(greyOfImage(img), w, h) };
      const suggestion = suggestEdits(input(img, { measures, size: [w, h] })).find((s) => s.id === "straighten")!;
      expect(measures.tilt).toBeCloseTo(degrees, 0);
      expect(suggestion.title).toBe(`Straighten by ${Math.abs(measures.tilt!).toFixed(1)}°`);
      const settings = suggestion.apply(defaultSettings());
      const params = buildRenderParams(settings, { isRaw: false, srcWidth: w, srcHeight: h, fullWidth: w, fullHeight: h });
      const out = renderCpu({ source: img, params });
      const grey = new Float32Array(out.width * out.height);
      for (let i = 0; i < grey.length; i++) grey[i] = out.data[i * 4 + 1];
      expect(Math.abs(measureTilt(grey, out.width, out.height) ?? 0)).toBeLessThan(0.4);
      // No black corners: the sky and field colours reach every corner.
      for (const [x, y] of [[0, 0], [out.width - 1, 0], [0, out.height - 1], [out.width - 1, out.height - 1]]) {
        expect(grey[y * out.width + x]).toBeGreaterThan(0.2);
      }
      // The photo's shape is kept.
      expect(out.width / out.height).toBeCloseTo(w / h, 1);
    }
  });

  it("does not suggest straightening a photo whose geometry or crop was edited", () => {
    const img = horizon(300, 200, 4);
    const measures = { ...NO_MEASURES, tilt: 4 };
    expect(ids(suggestEdits(input(img, { measures })))).toContain("straighten");
    const keystoned = defaultSettings();
    keystoned.geometry.vertical = 20;
    expect(ids(suggestEdits(input(img, { measures, settings: keystoned })))).not.toContain("straighten");
    const cropped = defaultSettings();
    cropped.crop.left = 0.1;
    expect(ids(suggestEdits(input(img, { measures, settings: cropped })))).not.toContain("straighten");
  });

  it("the straight crop is the largest that fits", () => {
    const crop = straightCrop(10, [300, 200]);
    const a = (10 * Math.PI) / 180;
    const w = (crop.right - crop.left) * 300;
    const h = (crop.bottom - crop.top) * 200;
    // The rotated crop's bounding box fits the photo, touching it on one side.
    const bw = w * Math.cos(a) + h * Math.sin(a);
    const bh = w * Math.sin(a) + h * Math.cos(a);
    expect(Math.max(bw / 300, bh / 200)).toBeCloseTo(1, 6);
    expect(straightCrop(0, [300, 200])).toMatchObject({ left: 0, top: 0, right: 1, bottom: 1 });
  });
});

describe("noise", () => {
  const smooth = (x: number, y: number): Vec3 => [0.2 + x / 1000, 0.4 + y / 1000, 0.5];

  it("estimates added noise and ignores edges", () => {
    const rand = random(11);
    // Luminance noise of σ = 0.02 (the same offset in every channel).
    const noisy = image(400, 300, (x, y) => {
      const n = gaussian(rand) * 0.02;
      return smooth(x, y).map((v) => v + n) as Vec3;
    });
    expect(measureNoise(noisy)).toBeGreaterThan(0.016);
    expect(measureNoise(noisy)).toBeLessThan(0.025);
    expect(measureNoise(image(400, 300, smooth))).toBeLessThan(0.002);
    // Large clean blocks: strong edges, no noise.
    const blocks = image(400, 300, (x, y) => ((Math.floor(x / 40) + Math.floor(y / 40)) % 2 ? [0.9, 0.9, 0.9] : [0.1, 0.1, 0.1]));
    expect(measureNoise(blocks)).toBeLessThan(0.002);
  });

  it("does not blow up the faint noise of deep shadows (night sky at sRGB levels 0–3)", () => {
    const rand = random(3);
    // 75 % black sky with noise of about 0.8 levels, quantised like an 8-bit file; a lit ground below.
    const night = image(400, 300, (x, y) => {
      if (y < 225) {
        const level = Math.max(0, Math.round(1 + 0.8 * gaussian(rand)));
        return [level / 255, level / 255, level / 255];
      }
      return smooth(x, y);
    });
    const measured = measureNoise(night);
    expect(measured).toBeLessThan(1.5 / 255);
    expect(suggestEdits(input(night, { measures: { ...NO_MEASURES, noise: measured } })).map((x) => x.id)).not.toContain("noise");
  });

  it("is scaled to full resolution when measured on a reduced decode", () => {
    const rand = random(5);
    const noisy = image(200, 150, (x, y) => smooth(x, y).map((v) => v + gaussian(rand) * 0.01) as Vec3);
    const atFull = measureForSuggestions(noisy, false, 200).noise;
    expect(measureForSuggestions(noisy, false, 800).noise).toBeCloseTo(atFull * 4, 5);
  });

  it("the noise reduction amount grows with the noise and stays in range", () => {
    expect(noiseReductionFor(0.008)).toBe(15);
    expect(noiseReductionFor(0.02)).toBeGreaterThan(noiseReductionFor(0.012));
    expect(noiseReductionFor(1)).toBe(80);
  });
});

describe("sky", () => {
  it("measures the share of the frame that looks like sky", () => {
    const img = image(300, 200, (x, y) => (y < 80 ? [0.45, 0.65, 0.95] : [0.35 + ((x * 7) % 13) / 60, 0.3, 0.15]));
    const m = measureForSuggestions(img, false, 300);
    expect(m.sky).toBeGreaterThan(0.33);
    expect(m.sky).toBeLessThan(0.47);
  });

  it("does not take white or grey backdrops for sky", () => {
    // A red disc on white (product shot) and a portrait-style light-grey backdrop.
    const disc = (bg: Vec3) =>
      image(300, 200, (x, y) => (Math.hypot(x - 150, y - 110) < 50 ? [0.8, 0.15, 0.1] : bg));
    expect(measureForSuggestions(disc([1, 1, 1]), false, 300).sky).toBe(0);
    expect(measureForSuggestions(disc([0.8, 0.8, 0.8]), false, 300).sky).toBe(0);
  });
});

describe("suggestions", () => {
  const dark = image(120, 80, (x, y) => [0.08 + x / 2000, 0.1 + y / 2000, 0.09]);

  it("suggest balancing the light of a dark photo, until the light is edited", () => {
    const list = suggestEdits(input(dark));
    const tone = list.find((s) => s.id === "tone")!;
    expect(tone.reason).toMatch(/^Underexposed by about \d\.\d EV/);
    const applied = tone.apply(defaultSettings());
    expect(applied.light.exposure).toBeGreaterThan(1);
    expect(ids(suggestEdits(input(dark, { settings: applied })))).not.toContain("tone");
    const edited = defaultSettings();
    edited.light.contrast = 10;
    expect(ids(suggestEdits(input(dark, { settings: edited })))).not.toContain("tone");
  });

  it("suggest removing a colour cast with Auto white balance", () => {
    const warm = image(120, 80, (x, y) => [0.75, 0.55 + (x % 7) / 100, 0.3 + (y % 5) / 100]);
    const wb = suggestEdits(input(warm)).find((s) => s.id === "whiteBalance")!;
    expect(wb.reason).toBe("The photo has a warm (yellow) cast.");
    expect(wb.apply(defaultSettings()).whiteBalance.mode).toBe("auto");
    const neutral = image(120, 80, (x, y) => [0.5 + (x % 7) / 100, 0.5, 0.5 + (y % 5) / 100]);
    expect(ids(suggestEdits(input(neutral)))).not.toContain("whiteBalance");
  });

  it("puts a cool cast down to the sky when much of the frame is sky", () => {
    const blue = image(120, 80, (x, y) => [0.3 + (x % 7) / 100, 0.5, 0.75 + (y % 5) / 100]);
    expect(ids(suggestEdits(input(blue)))).toContain("whiteBalance");
    const skyMeasures = { ...NO_MEASURES, sky: 0.4 };
    expect(ids(suggestEdits(input(blue, { measures: skyMeasures })))).not.toContain("whiteBalance");
    // A warm cast is still suggested with a sky in the frame.
    const warm = image(120, 80, (x, y) => [0.75, 0.55 + (x % 7) / 100, 0.3 + (y % 5) / 100]);
    expect(ids(suggestEdits(input(warm, { measures: skyMeasures })))).toContain("whiteBalance");
  });

  it("names casts by their colour", () => {
    expect(castName([0.8, 1, 1.3])).toBe("warm (yellow)");
    expect(castName([1.3, 1, 0.8])).toBe("cool (blue)");
    expect(castName([1.1, 0.8, 1.1])).toBe("green");
    expect(castName([0.9, 1.2, 0.9])).toBe("magenta");
  });

  it("suggest noise reduction, a sky mask and (creative) a blurred background from measurements", () => {
    const flat = image(60, 40, () => [0.45, 0.45, 0.45]);
    const list = suggestEdits(input(flat, { measures: { tilt: null, noise: 0.015, sky: 0.3 }, labels: ["person", "tie"] }));
    expect(ids(list)).toEqual(["noise", "sky", "portraitBackground"]);
    const noise = list[0].apply(defaultSettings());
    expect(noise.detail.noiseReduction.luminance).toBe(noiseReductionFor(0.015));
    expect(noise.detail.noiseReduction.color).toBe(25);
    const sky = list[1].apply(defaultSettings());
    expect(sky.masks).toHaveLength(1);
    expect(sky.masks[0].components[0]).toMatchObject({ type: "ai", target: "sky" });
    expect(sky.masks[0].adjust.highlights).toBe(-35);
    expect(list[2].kind).toBe("creative");
    expect(list[2].apply(defaultSettings()).background).toMatchObject({ mode: "blur", subject: "person" });
    // Below the thresholds, or without people, nothing is suggested.
    expect(suggestEdits(input(flat, { measures: { tilt: 0.2, noise: 0.004, sky: 0.03 }, labels: ["dog"] }))).toEqual([]);
  });

  it("RAW defaults count as untouched (their colour noise reduction is not an edit)", () => {
    const flat = image(60, 40, () => [0.45, 0.45, 0.45]);
    const list = suggestEdits(input(flat, { isRaw: true, settings: defaultSettingsFor(true), measures: { ...NO_MEASURES, noise: 0.02 } }));
    expect(ids(list)).toContain("noise");
  });

  it("Auto enhance applies every correction once and leaves nothing more to correct", () => {
    const img = horizon(300, 200, 3, 0.02);
    const measures = { tilt: measureTilt(greyOfImage(img), 300, 200), noise: 0.015, sky: 0.3 };
    const base = input(img, { measures, labels: ["people"] });
    const list = suggestEdits(base);
    expect(ids(list)).toEqual(expect.arrayContaining(["straighten", "noise", "sky", "portraitBackground"]));
    const enhanced = autoEnhance(defaultSettings(), list);
    expect(enhanced.crop.angle).toBeCloseTo(measures.tilt!, 5);
    expect(enhanced.background.mode).toBe("keep"); // creative suggestions are not applied
    const after = suggestEdits({ ...base, settings: enhanced });
    expect(after.filter((s) => s.kind === "correction")).toEqual([]);
    expect(ids(after)).toEqual(["portraitBackground"]);
  });
});
