import { describe, expect, it } from "vitest";
import { fromHalf, toHalf } from "@/lib/half";
import { TIFF_LONG, TIFF_SHORT, writeTiff } from "@/lib/tiffWriter";
import { decode, encode } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { findShift } from "./align";
import { isFloatTiff, readHdrTiff, writeHdrTiff } from "./hdrTiff";
import { mergeHdr } from "./merge";

const W = 320;
const H = 200;

/** Deterministic texture spanning three stops (8 px blocks), so alignment has detail to lock on to. */
function texture(x: number, y: number): number {
  const bx = Math.floor(x / 8);
  const by = Math.floor(y / 8);
  const h = Math.sin(bx * 12.9898 + by * 78.233) * 43758.5453;
  return 2 ** ((h - Math.floor(h) - 0.5) * 3);
}

/** Scene radiance: 12 stops left to right (2^-8 … 2^4), with texture. */
function radiance(x: number, y: number): number {
  return 2 ** ((x / W) * 12 - 8) * texture(x, y);
}

/** A grey exposure of the scene at `ev` stops, clipped and quantised like an 8-bit file. */
function exposure(ev: number, shift: [number, number] = [0, 0], object?: (x: number, y: number) => number | null): FloatImage {
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const sx = Math.min(W - 1, Math.max(0, x - shift[0]));
      const sy = Math.min(H - 1, Math.max(0, y - shift[1]));
      const override = object?.(sx, sy);
      const linear = override ?? radiance(sx, sy) * 2 ** ev;
      const v = decode(Math.round(encode(Math.min(1, linear)) * 255) / 255);
      data.set([v, v, v, 1], (y * W + x) * 4);
    }
  }
  return { width: W, height: H, data };
}

const value = (im: FloatImage, x: number, y: number) => im.data[(y * im.width + x) * 4];

describe("half floats", () => {
  it("round-trips exactly representable values and rounds the rest to nearest", () => {
    for (const v of [0, 1, 0.5, 2, 1024, 65504, 2 ** -14, 2 ** -24, 3 * 2 ** -20]) expect(fromHalf(toHalf(v))).toBe(v);
    expect(fromHalf(toHalf(1 + 2 ** -11))).toBe(1); // halfway: rounds to even
    expect(fromHalf(toHalf(1 + 3 * 2 ** -11))).toBe(1 + 2 ** -9);
    expect(fromHalf(toHalf(70000))).toBe(Infinity);
    expect(fromHalf(toHalf(-2))).toBe(-2);
    expect(fromHalf(toHalf(2 ** -26))).toBe(0);
    for (let v = 0.001; v < 60000; v *= 1.37) expect(Math.abs(fromHalf(toHalf(v)) - v) / v).toBeLessThan(2 ** -11 + 1e-9);
  });
});

describe("HDR TIFF files", () => {
  it("keeps values above 1.0 and the colour space through a write and read", () => {
    const image: FloatImage = { width: 3, height: 2, data: new Float32Array(3 * 2 * 4) };
    const values = [0, 0.001, 0.18, 1, 7.5, 40, 0.5, 2, 3, 0.25, 12, 100, 0.01, 0.02, 0.03, 9, 8, 7];
    for (let p = 0; p < 6; p++) image.data.set([...values.slice(p * 3, p * 3 + 3), 1], p * 4);
    const bytes = writeHdrTiff(image, { make: "Canon", model: "EOS R5", captureDate: Date.UTC(2024, 5, 1, 12) });
    expect(isFloatTiff(bytes)).toBe(true);
    const { image: back, sceneReferred } = readHdrTiff(bytes);
    expect(sceneReferred).toBe(false);
    expect(readHdrTiff(writeHdrTiff(image, { sceneReferred: true })).sceneReferred).toBe(true);
    expect([back.width, back.height]).toEqual([3, 2]);
    for (let p = 0; p < 6; p++) {
      for (let c = 0; c < 3; c++) {
        const v = values[p * 3 + c];
        expect(Math.abs(back.data[p * 4 + c] - v)).toBeLessThanOrEqual(v * 2 ** -11 + 1e-7);
      }
      expect(back.data[p * 4 + 3]).toBe(1);
    }
  });

  it("refuses 8-bit TIFFs and headers that declare huge images", () => {
    const eightBit = writeTiff({
      tags: [
        { tag: 256, type: TIFF_LONG, value: [1] },
        { tag: 257, type: TIFF_LONG, value: [1] },
        { tag: 258, type: TIFF_SHORT, value: [8, 8, 8] },
        { tag: 277, type: TIFF_SHORT, value: [3] },
      ],
    });
    expect(isFloatTiff(eightBit)).toBe(false);
    const huge = writeTiff({
      tags: [
        { tag: 256, type: TIFF_LONG, value: [20000] },
        { tag: 257, type: TIFF_LONG, value: [20000] },
        { tag: 258, type: TIFF_SHORT, value: [16, 16, 16] },
        { tag: 259, type: TIFF_SHORT, value: [1] },
        { tag: 273, type: TIFF_LONG, value: [8] },
        { tag: 277, type: TIFF_SHORT, value: [3] },
        { tag: 279, type: TIFF_LONG, value: [6] },
        { tag: 339, type: TIFF_SHORT, value: [3, 3, 3] },
      ],
    });
    expect(isFloatTiff(huge)).toBe(true);
    expect(() => readHdrTiff(huge)).toThrow(/too large/);
    // Predictors (as in Deflate float TIFFs from other apps) would decode to garbage: refused.
    const predicted = writeTiff({
      tags: [
        { tag: 256, type: TIFF_LONG, value: [1] },
        { tag: 257, type: TIFF_LONG, value: [1] },
        { tag: 258, type: TIFF_SHORT, value: [16, 16, 16] },
        { tag: 259, type: TIFF_SHORT, value: [8] },
        { tag: 273, type: TIFF_LONG, value: [8] },
        { tag: 277, type: TIFF_SHORT, value: [3] },
        { tag: 279, type: TIFF_LONG, value: [6] },
        { tag: 317, type: TIFF_SHORT, value: [3] },
        { tag: 339, type: TIFF_SHORT, value: [3, 3, 3] },
      ],
    });
    expect(() => readHdrTiff(predicted)).toThrow(/predictor/);
  });
});

describe("HDR merge", () => {
  it("aligns shifted exposures", () => {
    expect(findShift(exposure(0), exposure(3, [5, -3]))).toEqual([5, -3]);
    expect(findShift(exposure(0), exposure(-3, [-11, 7]))).toEqual([-11, 7]);
    expect(findShift(exposure(0), exposure(2))).toEqual([0, 0]);
  });

  it("measures the exposures and recovers the scene's full range", () => {
    // Input order does not matter: the middle exposure is found and used as the reference.
    const result = mergeHdr([exposure(3), exposure(-3), exposure(0)], { align: false, deghost: "off" });
    expect(result.reference).toBe(2);
    expect(result.gains[0]).toBeCloseTo(8, 0);
    expect(Math.abs(result.gains[0] / 8 - 1)).toBeLessThan(0.03);
    expect(Math.abs(result.gains[1] * 8 - 1)).toBeLessThan(0.03);
    let worst = 0;
    for (let y = 2; y < H - 2; y += 3) {
      for (let x = 4; x < W - 4; x += 3) {
        const r = radiance(x, y);
        if (r < 2 ** -6 || r > 4) continue; // beyond the brackets: noise or clipped everywhere
        worst = Math.max(worst, Math.abs(value(result.image, x, y) / r - 1));
      }
    }
    expect(worst).toBeLessThan(0.06);
    // The reference alone clips at 1.0; the merge keeps highlights up to 4 (two stops more).
    expect(Math.max(...Array.from({ length: W }, (_, x) => value(result.image, x, 100)))).toBeGreaterThan(4);
  });

  it("merges hand-held brackets after aligning them", () => {
    const shifted = mergeHdr([exposure(-3, [-6, 4]), exposure(0), exposure(3, [5, -3])], { align: true, deghost: "off" });
    expect(shifted.shifts).toEqual([
      [-6, 4],
      [0, 0],
      [5, -3],
    ]);
    const x = Math.round(W * (9 / 12)); // radiance about 2: clipped in the reference
    const y = 100;
    expect(Math.abs(value(shifted.image, x, y) / radiance(x, y) - 1)).toBeLessThan(0.06);
  });

  it("deghosting keeps something that moved out of the merge", () => {
    // A dark object appears only in the brightest exposure, in a mid-dark area of the scene.
    const inObject = (x: number, y: number) => x >= 100 && x < 130 && y >= 80 && y < 110;
    const ghosted = (dark: boolean) => [exposure(-3), exposure(0), exposure(3, [0, 0], (x, y) => (dark && inObject(x, y) ? 0.02 : null))];
    const plain = mergeHdr(ghosted(true), { align: false, deghost: "off" });
    const clean = mergeHdr(ghosted(true), { align: false, deghost: "medium" });
    const x = 115;
    const y = 95;
    expect(Math.abs(value(plain.image, x, y) / radiance(x, y) - 1)).toBeGreaterThan(0.5); // the ghost shows
    expect(Math.abs(value(clean.image, x, y) / radiance(x, y) - 1)).toBeLessThan(0.08);
    expect(clean.ghostShare).toBeGreaterThan(0);
    expect(clean.ghostShare).toBeLessThan(0.05); // only around the object
    // Without movement, deghosting changes (almost) nothing.
    expect(mergeHdr(ghosted(false), { align: false, deghost: "high" }).ghostShare).toBeLessThan(0.01);
  });

  it("refuses photos of different sizes and too few or too many photos", () => {
    const small: FloatImage = { width: 10, height: 10, data: new Float32Array(400) };
    expect(() => mergeHdr([exposure(0)], { align: false, deghost: "off" })).toThrow(/2 to 9/);
    expect(() => mergeHdr([exposure(0), small], { align: false, deghost: "off" })).toThrow(/differ in size/);
    expect(() => mergeHdr(Array.from({ length: 10 }, () => exposure(0)), { align: false, deghost: "off" })).toThrow(/2 to 9/);
  });
});
