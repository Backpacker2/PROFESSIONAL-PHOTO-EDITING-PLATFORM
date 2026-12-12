import { describe, expect, it } from "vitest";
import { hasSource, MAX_RETOUCH_AREA, newSpot, REMOVE_MIN_COST, retouchArea, sanitizeRetouch, spotCost, type RetouchSpot } from "../retouch";
import type { FloatImage } from "./image";
import { inpaintStats, REFERENCE_SIZE, WORK_RADIUS } from "./inpaint";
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
    const before = inpaintStats.fields;
    const whole = applyRetouch(blemished, [spot]);
    expect(applyRetouch(blemished, [spot]).data).toEqual(whole.data);

    const copy = new Float32Array(blemished.data);
    const patches: Patch[] = new RetouchPatcher(blemished).update([spot]);
    expect(inpaintStats.fields - before).toBe(1); // one fill for both renders and the tiles
    expect(patches.length).toBeGreaterThan(1); // 120 px across, on PATCH_TILE tiles
    expect(PATCH_TILE).toBeLessThan(300);
    for (const p of patches) {
      const w = p.x1 - p.x0;
      for (let y = p.y0; y < p.y1; y++) copy.set(p.data.subarray((y - p.y0) * w * 4, (y - p.y0 + 1) * w * 4), (y * 600 + p.x0) * 4);
    }
    expect(copy).toEqual(whole.data);
  });

  it("keeps a fill while only other spots, or the spot's opacity and feather, change", () => {
    const clean = image(400, 300, (x, y) => 0.2 + 0.1 * Math.sin(x * 0.5) * Math.cos(y * 0.4));
    const blemished = withBlemish(clean, 200, 150, 20);
    const remove = removeSpot(blemished, 200, 150, 30);
    const heal = { ...newSpot("heal", "h", 0.2, 0.2, 0.03, 0.3, 0.2) };
    const patcher = new RetouchPatcher(blemished);
    const before = inpaintStats.fields;
    patcher.update([remove, heal]);
    patcher.update([remove, { ...heal, x: 0.25 }]);
    patcher.update([{ ...remove, opacity: 60, feather: 40 }, { ...heal, x: 0.25 }]);
    expect(inpaintStats.fields - before).toBe(1);
    patcher.update([{ ...remove, x: remove.x + 0.01 }, heal]); // moved: a new fill
    expect(inpaintStats.fields - before).toBe(2);
  });

  it("solves a spot on the same grid in a preview and at full size, so both pick the same texture", () => {
    // Random blocks with a ripple: many fills would look right, so two different grids would pick different ones.
    const hash = (a: number, b: number) => {
      const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
      return h - Math.floor(h);
    };
    const scene = (u: number, v: number) => 0.15 + 0.25 * hash(Math.floor(u * 60), Math.floor(v * 60)) + 0.05 * Math.sin(u * 300);
    // The preview is the full image box-downscaled by 4, as Develop makes its previews.
    const full = image(4096, 2732, (x, y) => scene((x + 0.5) / 4096, (y + 0.5) / 4096));
    const preview = image(1024, 683, (x, y) => {
      let sum = 0;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sum += full.data[((y * 4 + j) * 4096 + x * 4 + i) * 4];
      return sum / 16;
    });
    const spot = { ...newSpot("remove", "pe", 0.43, 0.52, 0.02), feather: 0 };
    const a = applyRetouch(preview, [spot]);
    const b = applyRetouch(full, [spot]);
    // Compare the full-size fill, averaged over 4 × 4 pixels, with the preview's, inside the spot.
    let sum = 0;
    let n = 0;
    const cx = 0.43 * 1024;
    const cy = 0.52 * 683;
    const r = 0.02 * 1024 * 0.9;
    for (let y = Math.floor(cy - r); y < cy + r; y++) {
      for (let x = Math.floor(cx - r); x < cx + r; x++) {
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > r) continue;
        let s = 0;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s += b.data[((y * 4 + j) * 4096 + x * 4 + i) * 4];
        sum += Math.abs(s / 16 - a.data[(y * 1024 + x) * 4]);
        n++;
      }
    }
    // Measured 0.014 (0.010 on the reference grid alone: the finer grids realign fine texture);
    // 0.027 when the finer grids let neighbours' matches spread without staying near the carried
    // ones; 0.034 when each resolution solves on its own grid.
    expect(sum / n).toBeLessThan(0.02);
  }, 30_000);

  it("lines up texture finer than the reference grid on photos larger than REFERENCE_SIZE", () => {
    // A 6 px checkerboard on a 4000 px photo: the reference grid's cells are 3.9 px, too coarse to
    // place the squares; the finer grids line them up. Thirty spots of 6 to 22 px radius.
    const W = 4000;
    const H = 2667;
    expect(W / REFERENCE_SIZE).toBeGreaterThan(2);
    const clean = image(W, H, (x, y) => ((Math.floor(x / 6) + Math.floor(y / 6)) % 2 ? 0.5 : 0.1));
    const discs = Array.from({ length: 30 }, (_, k) => ({
      cx: 300 + (k % 6) * 640 + k * 13.37,
      cy: 300 + Math.floor(k / 6) * 450 + k * 7.1,
      r: 6 + (k % 5) * 4,
    }));
    const blemished = { ...clean, data: new Float32Array(clean.data) };
    for (const { cx, cy, r } of discs) {
      for (let y = Math.floor(cy - r); y < cy + r; y++) {
        for (let x = Math.floor(cx - r); x < cx + r; x++) {
          if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < r - 2) blemished.data.set([0.9, 0.05, 0.05], (y * W + x) * 4);
        }
      }
    }
    const out = applyRetouch(blemished, discs.map(({ cx, cy, r }) => removeSpot(blemished, cx, cy, r)));
    const errors = discs.map(({ cx, cy, r }) => discError(out, clean, cx, cy, r));
    // Measured: mean 0.0001, worst spot 0.003. Mean error without the finer grids 0.052; without
    // refining after filling them 0.0013; filling them without continuing the neighbours' matches
    // 0.005; carrying matches up unscaled 0.084.
    expect(errors.reduce((a, b) => a + b) / errors.length).toBeLessThan(0.001);
    expect(Math.max(...errors)).toBeLessThan(0.005);
  }, 30_000);

  it("lines up texture that averages out to flat on the reference grid (3 px stripes on a 4000 px photo)", () => {
    // The reference grid's cells are 3.9 px, so these stripes leave nothing to align by there: the
    // finer grids must take the alignment from the spot's surroundings.
    const W = 4000;
    const H = 2667;
    const clean = image(W, H, (x) => 0.3 + 0.12 * Math.cos((x * 2 * Math.PI) / 3));
    const discs = Array.from({ length: 10 }, (_, k) => ({
      cx: 400 + (k % 5) * 760 + k * 11.3,
      cy: 600 + Math.floor(k / 5) * 1200 + k * 31.7,
      r: 16 + (k % 4) * 11,
    }));
    const out = applyRetouch(clean, discs.map(({ cx, cy, r }) => removeSpot(clean, cx, cy, r)));
    // Share of each spot's pixels more than 0.05 off (the stripes swing ±0.12).
    const misaligned = discs.map(({ cx, cy, r }) => {
      let n = 0;
      let bad = 0;
      for (let y = Math.floor(cy - r); y < cy + r; y++) {
        for (let x = Math.floor(cx - r); x < cx + r; x++) {
          if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) >= r) continue;
          const i = (y * W + x) * 4;
          n++;
          if (Math.abs(out.data[i] - clean.data[i]) > 0.05) bad++;
        }
      }
      return bad / n;
    });
    // Measured: 0 for every spot. Without filling the finer grids from the border inwards (only
    // voting from the carried matches) up to 30 % of a spot is misaligned; without the finer
    // grids up to 7 %.
    expect(Math.max(...misaligned)).toBeLessThan(0.02);
  }, 30_000);

  it("rebuilds stripes only 3 px apart, with a slowly varying contrast", () => {
    const clean = image(240, 160, (x, y) => 0.3 + (0.12 + 0.03 * Math.sin(y * 0.05)) * Math.cos((x * 2 * Math.PI) / 3));
    const blemished = withBlemish(clean, 120, 80, 14);
    const out = applyRetouch(blemished, [removeSpot(blemished, 120, 80, 20)]);
    expect(discError(out, clean, 120, 80, 20)).toBeLessThan(0.02);
  });

  it("counts every remove spot as at least 1/40 of the spot budget", () => {
    const tiny = (i: number) => ({ kind: "remove", x: (i % 10) / 10, y: Math.floor(i / 10) / 10, radius: 0.002 });
    expect(spotCost("remove", 0.002)).toBe(REMOVE_MIN_COST);
    expect(spotCost("heal", 0.002)).toBeCloseTo(Math.PI * 0.002 * 0.002, 12);
    expect(sanitizeRetouch(Array.from({ length: 60 }, (_, i) => tiny(i)))).toHaveLength(40);
    expect(retouchArea(sanitizeRetouch(Array.from({ length: 40 }, (_, i) => tiny(i))))).toBeCloseTo(MAX_RETOUCH_AREA, 9);
  });

  it("is a spot kind without a source area, kept by validation", () => {
    expect(hasSource("remove")).toBe(false);
    expect(hasSource("heal")).toBe(true);
    const [spot] = sanitizeRetouch([{ kind: "remove", x: 0.4, y: 0.5, radius: 0.03, feather: 10, opacity: 100 }]);
    expect(spot.kind).toBe("remove");
  });
});
