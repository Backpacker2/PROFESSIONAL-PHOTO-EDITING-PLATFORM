import { describe, expect, it } from "vitest";
import { boxMean, combineCategories, guidedFilter, refinePlanes, type RgbaImage } from "./refine";
import { skyMask } from "./sky";

/** Deterministic pseudo-random numbers in 0..1. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("box mean", () => {
  it("equals the brute-force mean of the box cut at the border", () => {
    const w = 17;
    const h = 11;
    const rnd = random(1);
    const src = Float32Array.from({ length: w * h }, rnd);
    const out = boxMean(src, w, h, 3);
    for (const [x, y] of [[0, 0], [5, 5], [16, 10], [2, 9]]) {
      let sum = 0;
      let n = 0;
      for (let yy = Math.max(0, y - 3); yy <= Math.min(h - 1, y + 3); yy++) {
        for (let xx = Math.max(0, x - 3); xx <= Math.min(w - 1, x + 3); xx++) {
          sum += src[yy * w + xx];
          n++;
        }
      }
      expect(out[y * w + x]).toBeCloseTo(sum / n, 5);
    }
  });
});

describe("mask refinement", () => {
  it("moves a blurry, misplaced mask edge onto the photo's edge", () => {
    // A photo 800 px wide (radius 16) with an edge at x = 400; the model's edge is 4 px off and
    // spread over 12 px, as when it is upsampled from a 256 px grid.
    const w = 800;
    const h = 40;
    const edge = 400;
    const rnd = random(2);
    const data = new Uint8ClampedArray(w * h * 4);
    const truth = new Float32Array(w * h);
    const model = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const v = (x < edge ? 190 : 64) + (rnd() - 0.5) * 10;
        data.set([v, v, v, 255], i * 4);
        truth[i] = x < edge ? 1 : 0;
        model[i] = Math.min(1, Math.max(0, (edge + 4 - x) / 12 + 0.5));
      }
    }
    const error = (p: Float32Array) => p.reduce((sum, v, i) => sum + Math.abs(v - truth[i]), 0) / p.length;
    const refined = refinePlanes({ width: w, height: h, data }, { person: model }).person!;
    expect(error(refined)).toBeLessThan(error(model) * 0.2);
    for (const v of refined) expect(v >= 0 && v <= 1).toBe(true);
    // Away from edges the mask stays what the model said.
    expect(refined[20 * w + 100]).toBeCloseTo(1, 2);
    expect(refined[20 * w + 700]).toBeCloseTo(0, 2);
  });

  it("guided filter keeps a flat input flat and clamps to 0..1", () => {
    const rnd = random(4);
    const guide = Float32Array.from({ length: 30 * 20 }, rnd);
    const flat = new Float32Array(30 * 20).fill(0.4);
    for (const v of guidedFilter(guide, flat, 30, 20, 3, 1e-3)) expect(v).toBeCloseTo(0.4, 4);
  });
});

describe("model categories", () => {
  it("combine into the targets", () => {
    const n = 2;
    const c = (a: number, b: number) => Float32Array.from([a, b]);
    // background, hair, body skin, face skin, clothes, others
    const people = combineCategories("people", [c(1, 0.1), c(0, 0.2), c(0, 0.3), c(0, 0.25), c(0, 0.1), c(0, 0.05)], n);
    expect(Array.from(people.person!)).toEqual([0, expect.closeTo(0.9, 5)]);
    expect(Array.from(people.skin!)).toEqual([0, expect.closeTo(0.55, 5)]);
    expect(Array.from(people.face!)).toEqual([0, expect.closeTo(0.25, 5)]);
    expect(Array.from(people.hair!)).toEqual([0, expect.closeTo(0.2, 5)]);
    expect(Array.from(people.clothes!)).toEqual([0, expect.closeTo(0.1, 5)]);
    const objects = combineCategories("objects", [c(0.8, 0), c(0.2, 0), c(0, 1)], n);
    expect(Array.from(objects.subject!)).toEqual([expect.closeTo(0.2, 5), 1]);
    expect(Array.from(objects.background!)).toEqual([expect.closeTo(0.8, 5), 0]);
    expect(() => combineCategories("people", [c(1, 1)], n)).toThrow("too few categories");
  });
});

describe("sky estimate", () => {
  /** Blue sky over textured ground, with a smooth blue car in the ground. */
  function landscape(sky: "blue" | "grey" | "wall" | "none"): RgbaImage {
    const w = 200;
    const h = 150;
    const rnd = random(3);
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        let rgb: number[];
        const car = y >= 100 && y < 130 && x >= 20 && x < 60;
        if (y < 60 && sky === "blue") rgb = [90 + y, 140 + y, 230];
        else if (y < 60 && sky === "grey") rgb = [205 + y / 3, 208 + y / 3, 212 + y / 3];
        else if (y < 60 && sky === "wall") {
          // Bright, nearly grey like clouds, but rough (plaster, stone).
          const t = rnd() * 50;
          rgb = [185 + t, 185 + t, 190 + t];
        }
        else if (car) rgb = [70, 110, 220];
        else {
          const t = rnd() * 90;
          rgb = [40 + t, 90 + t, 30 + t / 2];
        }
        data.set([rgb[0], rgb[1], rgb[2], 255], i);
      }
    }
    return { width: w, height: h, data };
  }
  const mean = (p: Float32Array, w: number, y0: number, y1: number, x0 = 0, x1 = w) => {
    let s = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++, n++) s += p[y * w + x];
    return s / n;
  };

  it("selects a blue or overcast sky connected to the top, not blue things below it", () => {
    for (const kind of ["blue", "grey"] as const) {
      const img = landscape(kind);
      const sky = skyMask(img);
      expect(mean(sky, 200, 0, 50)).toBeGreaterThan(0.9);
      expect(mean(sky, 200, 70, 150)).toBeLessThan(0.05);
      expect(mean(sky, 200, 100, 130, 20, 60)).toBeLessThan(0.05);
    }
  });

  it("finds nothing in a photo without sky, also under a bright rough wall", () => {
    for (const kind of ["none", "wall"] as const) {
      const sky = skyMask(landscape(kind));
      expect(mean(sky, 200, 0, 150)).toBeLessThan(0.02);
    }
  });
});
