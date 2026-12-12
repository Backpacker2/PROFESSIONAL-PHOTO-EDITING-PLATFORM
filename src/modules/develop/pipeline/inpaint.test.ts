import { describe, expect, it } from "vitest";
import { hasSource, newSpot, sanitizeRetouch, type RetouchSpot } from "../retouch";
import type { FloatImage } from "./image";
import { inpaintStats, WORK_RADIUS } from "./inpaint";
import { applyRetouch, PATCH_TILE, RetouchPatcher, type Patch } from "./retouchOps";

function image(width: number, height: number, fn: (x: number, y: number) => number): FloatImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = fn(x, y);
      data.set([v, v * 0.9, v * 0.8, 1], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/** Puts a bright red disc (the thing to remove) of radius `r` at (cx, cy) on a copy of `clean`. */
function withBlemish(clean: FloatImage, cx: number, cy: number, r: number): FloatImage {
  const data = new Float32Array(clean.data);
  for (let y = 0; y < clean.height; y++) {
    for (let x = 0; x < clean.width; x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < r) data.set([0.9, 0.05, 0.05], (y * clean.width + x) * 4);
    }
  }
  return { ...clean, data };
}

/** Mean absolute difference (all channels) between two images inside the disc at (cx, cy) with radius r. */
function discError(a: FloatImage, b: FloatImage, cx: number, cy: number, r: number): number {
  let sum = 0;
  let n = 0;
  for (let y = Math.floor(cy - r); y < cy + r; y++) {
    for (let x = Math.floor(cx - r); x < cx + r; x++) {
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) >= r) continue;
      const i = (y * a.width + x) * 4;
      for (let c = 0; c < 3; c++) sum += Math.abs(a.data[i + c] - b.data[i + c]);
      n += 3;
    }
  }
  return sum / n;
}

const removeSpot = (img: FloatImage, cx: number, cy: number, r: number, extra: Partial<RetouchSpot> = {}): RetouchSpot => ({
  ...newSpot("remove", "remove", cx / img.width, cy / img.height, r / Math.max(img.width, img.height)),
  feather: 0,
  ...extra,
});

describe("content-aware removal", () => {
  it("rebuilds a regular texture through the removed area", () => {
    // 6 px checkerboard; a red disc of radius 8 px on it, removed with a 12 px spot.
    const clean = image(160, 120, (x, y) => ((Math.floor(x / 6) + Math.floor(y / 6)) % 2 ? 0.5 : 0.1));
    const blemished = withBlemish(clean, 80, 60, 8);
    expect(discError(blemished, clean, 80, 60, 12)).toBeGreaterThan(0.1);
    const out = applyRetouch(blemished, [removeSpot(blemished, 80, 60, 12)]);
    expect(discError(out, clean, 80, 60, 12)).toBeLessThan(0.01);
  });

  it("continues the tone of a gradient with fine texture, with no visible patch", () => {
    const clean = image(200, 120, (x, y) => 0.1 + (x / 200) * 0.4 + 0.03 * Math.sin(x * 1.3) * Math.sin(y * 1.7));
    const blemished = withBlemish(clean, 100, 60, 10);
    const out = applyRetouch(blemished, [removeSpot(blemished, 100, 60, 14)]);
    expect(discError(out, clean, 100, 60, 14)).toBeLessThan(0.03);
    // No red left anywhere in the spot.
    for (let y = 46; y < 74; y++) {
      for (let x = 86; x < 114; x++) {
        const i = (y * 200 + x) * 4;
        expect(out.data[i] - out.data[i + 1]).toBeLessThan(0.1);
      }
    }
  });

  it("fills large spots at a reduced working scale, copying full-resolution texture", () => {
    // Vertical stripes 32 px apart and a removal spot of 100 px radius (well above WORK_RADIUS).
    const clean = image(900, 600, (x) => 0.2 + 0.2 * Math.sin((x * 2 * Math.PI) / 32));
    const blemished = withBlemish(clean, 450, 300, 80);
    expect(100).toBeGreaterThan(WORK_RADIUS * 2);
    const out = applyRetouch(blemished, [removeSpot(blemished, 450, 300, 100)]);
    expect(discError(out, clean, 450, 300, 100)).toBeLessThan(0.03);
    expect(discError(blemished, clean, 450, 300, 100)).toBeGreaterThan(0.2);
  });

  it("fills the largest spot (a quarter of the long side), which covers most of the photo's height", () => {
    const clean = image(300, 200, (x) => 0.2 + 0.2 * Math.sin((x * 2 * Math.PI) / 20));
    const blemished = withBlemish(clean, 150, 100, 60);
    const spot = { ...newSpot("remove", "big", 0.5, 0.5, 0.25), feather: 0 };
    const out = applyRetouch(blemished, [spot]);
    // The red disc is gone: the stripes continue through it.
    expect(discError(blemished, clean, 150, 100, 60)).toBeGreaterThan(0.2);
    expect(discError(out, clean, 150, 100, 60)).toBeLessThan(0.05);
  });

  it("gives the same fill every time, and in tiles the same as in one piece (computed once per spot)", () => {
    const clean = image(600, 400, (x, y) => 0.15 + 0.1 * Math.sin(x * 0.4) * Math.cos(y * 0.3) + (x / 600) * 0.3);
    const blemished = withBlemish(clean, 300, 200, 40);
    const spot = removeSpot(blemished, 300, 200, 60, { feather: 20 });
    const whole = applyRetouch(blemished, [spot]);
    expect(applyRetouch(blemished, [spot]).data).toEqual(whole.data);

    const copy = new Float32Array(blemished.data);
    const before = inpaintStats.fields;
    const patches: Patch[] = new RetouchPatcher(blemished).update([spot]);
    expect(inpaintStats.fields - before).toBe(1);
    expect(patches.length).toBeGreaterThan(1); // 120 px across, on PATCH_TILE tiles
    expect(PATCH_TILE).toBeLessThan(300);
    for (const p of patches) {
      const w = p.x1 - p.x0;
      for (let y = p.y0; y < p.y1; y++) copy.set(p.data.subarray((y - p.y0) * w * 4, (y - p.y0 + 1) * w * 4), (y * 600 + p.x0) * 4);
    }
    expect(copy).toEqual(whole.data);
  });

  it("is a spot kind without a source area, kept by validation", () => {
    expect(hasSource("remove")).toBe(false);
    expect(hasSource("heal")).toBe(true);
    const [spot] = sanitizeRetouch([{ kind: "remove", x: 0.4, y: 0.5, radius: 0.03, feather: 10, opacity: 100 }]);
    expect(spot.kind).toBe("remove");
  });
});
