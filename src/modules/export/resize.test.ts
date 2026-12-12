import { describe, expect, it } from "vitest";
import { createImage } from "@/modules/develop/pipeline/image";
import { resample, targetSize } from "./resize";

describe("resample with transparency", () => {
  it("does not let the colour of transparent pixels bleed into the edge", () => {
    // Left half opaque red, right half fully transparent with a green colour that must not show.
    const img = createImage(40, 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 40; x++) img.data.set(x < 20 ? [1, 0, 0, 1] : [0, 1, 0, 0], (y * 40 + x) * 4);
    }
    const out = resample(img, 13, 2);
    for (let x = 0; x < 13; x++) {
      const i = (1 * 13 + x) * 4;
      const a = out.data[i + 3];
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(1);
      if (a > 0.01) expect(out.data[i + 1]).toBeLessThan(0.02); // no green
    }
    expect(out.data[3]).toBeCloseTo(1, 3);
    expect(out.data[12 * 4 + 3]).toBeCloseTo(0, 3);
  });

  it("leaves opaque images opaque", () => {
    const img = createImage(10, 10);
    for (let i = 0; i < 100; i++) img.data.set([0.3, 0.4, 0.5, 1], i * 4);
    const out = resample(img, 4, 4);
    for (let i = 0; i < 16; i++) expect(out.data[i * 4 + 3]).toBe(1);
  });
});

describe("targetSize", () => {
  it("keeps the size when resizing is off", () => {
    expect(targetSize(6000, 4000, { mode: "none", value: 100, dontEnlarge: true })).toEqual([6000, 4000]);
  });

  it("fits the long and short edge", () => {
    expect(targetSize(6000, 4000, { mode: "longEdge", value: 2048, dontEnlarge: true })).toEqual([2048, 1365]);
    expect(targetSize(4000, 6000, { mode: "longEdge", value: 2048, dontEnlarge: true })).toEqual([1365, 2048]);
    expect(targetSize(6000, 4000, { mode: "shortEdge", value: 1000, dontEnlarge: true })).toEqual([1500, 1000]);
  });

  it("fits width, height and megapixels", () => {
    expect(targetSize(6000, 4000, { mode: "width", value: 3000, dontEnlarge: true })).toEqual([3000, 2000]);
    expect(targetSize(6000, 4000, { mode: "height", value: 1000, dontEnlarge: true })).toEqual([1500, 1000]);
    const [w, h] = targetSize(6000, 4000, { mode: "megapixels", value: 6, dontEnlarge: true });
    expect(w * h).toBeGreaterThan(5_990_000);
    expect(w * h).toBeLessThan(6_010_000);
  });

  it("only enlarges when allowed", () => {
    expect(targetSize(800, 600, { mode: "longEdge", value: 1600, dontEnlarge: true })).toEqual([800, 600]);
    expect(targetSize(800, 600, { mode: "longEdge", value: 1600, dontEnlarge: false })).toEqual([1600, 1200]);
  });
});

function fill(width: number, height: number, f: (x: number, y: number) => number) {
  const img = createImage(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = f(x, y);
      img.data[i + 3] = 1;
    }
  return img;
}

describe("resample", () => {
  it("preserves a flat field exactly", () => {
    const out = resample(fill(37, 23, () => 0.4), 11, 7);
    for (let i = 0; i < out.data.length; i += 4) expect(out.data[i]).toBeCloseTo(0.4, 5);
  });

  it("averages fine detail when shrinking instead of aliasing", () => {
    // A one-pixel checkerboard has mean 0.5; a 4× shrink must land close to it everywhere.
    const out = resample(fill(64, 64, (x, y) => (x + y) % 2), 16, 16);
    for (let y = 2; y < 14; y++)
      for (let x = 2; x < 14; x++) expect(out.data[(y * 16 + x) * 4]).toBeCloseTo(0.5, 2);
  });

  it("keeps a horizontal ramp linear when enlarging", () => {
    const out = resample(fill(20, 4, (x) => x / 19), 40, 8);
    for (let x = 6; x < 34; x++) {
      const expected = ((x + 0.5) / 2 - 0.5) / 19;
      expect(out.data[(4 * 40 + x) * 4]).toBeCloseTo(expected, 2); // Lanczos-3 reproduces a ramp to within ~0.1%
    }
  });

  it("never produces negative values at hard edges", () => {
    const out = resample(fill(30, 30, (x) => (x < 15 ? 0 : 1)), 70, 70);
    for (let i = 0; i < out.data.length; i += 4) expect(out.data[i]).toBeGreaterThanOrEqual(0);
  });
});
