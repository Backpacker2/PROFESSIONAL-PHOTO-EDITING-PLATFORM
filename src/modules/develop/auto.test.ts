import { describe, expect, it } from "vitest";
import { measureAutoTone, measureAutoWhiteBalance, measureLateralCa } from "./auto";
import { decode } from "./color";
import { createImage, type FloatImage } from "./pipeline/image";
import { buildToneLut, LUT_SIZE } from "./toneLut";
import { defaultSettings } from "./settings";

/** Smooth grey test scene: a horizontal ramp with a few neutral patches. */
function greyScene(width: number, height: number, cast: [number, number, number], brightness = 1): FloatImage {
  const img = createImage(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = (0.05 + 0.4 * (x / width) + 0.1 * Math.sin(y / 7)) * brightness;
      const i = (y * width + x) * 4;
      img.data[i] = v * cast[0];
      img.data[i + 1] = v * cast[1];
      img.data[i + 2] = v * cast[2];
      img.data[i + 3] = 1;
    }
  }
  return img;
}

describe("Auto white balance", () => {
  it("neutralises a colour cast", () => {
    const img = greyScene(120, 80, [1.3, 1, 0.7]);
    const gains = measureAutoWhiteBalance(img);
    const r = 1.3 * gains[0];
    const g = 1 * gains[1];
    const b = 0.7 * gains[2];
    expect(r / g).toBeCloseTo(1, 3);
    expect(b / g).toBeCloseTo(1, 3);
  });

  it("leaves a neutral image (almost) unchanged", () => {
    const gains = measureAutoWhiteBalance(greyScene(64, 64, [1, 1, 1]));
    for (const g of gains) expect(g).toBeCloseTo(1, 3);
  });
});

describe("Auto tone", () => {
  it("brightens a dark image and darkens a bright one", () => {
    const dark = measureAutoTone(greyScene(100, 60, [1, 1, 1], 0.1));
    const bright = measureAutoTone(greyScene(100, 60, [1, 1, 1], 4));
    expect(dark.exposure).toBeGreaterThan(1);
    expect(bright.exposure).toBeLessThan(-1);
  });

  it("puts the median near the target brightness", () => {
    const img = greyScene(100, 60, [1, 1, 1], 0.3);
    const tone = measureAutoTone(img);
    const values = Array.from({ length: 100 * 60 }, (_, k) => img.data[k * 4 + 1]).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)] * Math.pow(2, tone.exposure);
    expect(median).toBeCloseTo(decode(0.42), 1);
  });
});

describe("Lateral chromatic aberration", () => {
  it("measures a known radial magnification of red and blue", () => {
    const w = 400;
    const h = 300;
    const img = createImage(w, h);
    const cx = w / 2;
    const cy = h / 2;
    // Concentric rings: radial edges everywhere. Red is magnified, blue shrunk.
    const ring = (r: number) => (Math.sin(r / 3) > 0 ? 0.8 : 0.1);
    const redScale = 1.002;
    const blueScale = 0.9985;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const i = (y * w + x) * 4;
        img.data[i] = ring(r / redScale);
        img.data[i + 1] = ring(r);
        img.data[i + 2] = ring(r / blueScale);
        img.data[i + 3] = 1;
      }
    }
    const ca = measureLateralCa(img);
    expect(ca.red).toBeCloseTo(redScale - 1, 3);
    expect(ca.blue).toBeCloseTo(blueScale - 1, 3);
  });

  it("finds the edges of a regular pattern that fall between its sample points", () => {
    // 1200 × 800 is sampled every 4 px, and the checkerboard's edges (every 40 px) all lie
    // between two sample points. A colour cast must not matter either.
    const w = 1200;
    const h = 800;
    const cx = w / 2;
    const cy = h / 2;
    const magnification = [1.003, 1, 0.997];
    const cast = [1.25, 1, 0.75];
    const scene = (x: number, y: number) => ((Math.floor(x / 40) + Math.floor(y / 40)) % 2 === 0 ? 0.55 : 0.08);
    const img = createImage(w, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          // 2 × 2 samples per pixel, so the shifted edges are antialiased.
          let sum = 0;
          for (const sy of [0.25, 0.75]) {
            for (const sx of [0.25, 0.75]) sum += scene(cx + (x + sx - cx) / magnification[c], cy + (y + sy - cy) / magnification[c]);
          }
          img.data[i + c] = (sum / 4) * cast[c];
        }
        img.data[i + 3] = 1;
      }
    }
    const ca = measureLateralCa(img);
    expect(ca.red).toBeCloseTo(0.003, 4);
    expect(ca.blue).toBeCloseTo(-0.003, 4);
  });

  it("reports nothing for an image without edges", () => {
    expect(measureLateralCa(greyScene(80, 60, [1, 1, 1]))).toEqual({ red: 0, blue: 0 });
  });
});

describe("Tone LUT with user point curves", () => {
  it("lets the master point curve invert tones", () => {
    const s = defaultSettings();
    s.toneCurve.master = [
      { x: 0, y: 255 },
      { x: 255, y: 0 },
    ];
    const lut = buildToneLut({ light: s.light, toneCurve: s.toneCurve });
    // Domain 0..4: index for input 0.25 and input 0.0 (encoded).
    const at = (v: number) => lut[Math.round((v / 4) * (LUT_SIZE - 1))];
    expect(at(0)).toBeCloseTo(1, 2);
    expect(at(0.75)).toBeLessThan(at(0.25));
  });
});
