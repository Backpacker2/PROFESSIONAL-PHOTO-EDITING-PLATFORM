import { describe, expect, it } from "vitest";
import { FillPrefetcher, prepareFills } from "./fillTask";
import type { FloatImage } from "./pipeline/image";
import { fillRequest, inpaintField, inpaintStats, inpaintWindow, runFillRequest } from "./pipeline/inpaint";
import { applyRetouch, missingFills } from "./pipeline/retouchOps";
import { newSpot, type RetouchSpot } from "./retouch";

function texture(width: number, height: number): FloatImage {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = 0.2 + 0.1 * Math.sin(x * 0.7) * Math.cos(y * 0.45) + 0.05 * Math.sin((x + 2 * y) * 0.13);
      data.set([v, v * 0.9, v * 0.8, 1], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const remove = (x: number, y: number, radius: number): RetouchSpot => ({ ...newSpot("remove", `r${x}${y}`, x, y, radius), feather: 10 });

/** Lets queued promise callbacks (the inline fallback of the worker) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("remove fills computed from a window of the photo", () => {
  it("gives exactly the fill of the whole photo, also near the edges and on large photos", () => {
    const small = texture(600, 400);
    const large = texture(2600, 1500); // above REFERENCE_SIZE: the finer grids are used too
    const cases: [FloatImage, number, number, number][] = [
      [small, 300, 200, 20],
      [small, 8, 390, 14], // corner
      [small, 590, 30, 60],
      [large, 1300.4, 700.7, 30],
      [large, 40, 1480, 90],
      [large, 2000, 300, 300],
    ];
    for (const [img, cx, cy, r] of cases) {
      const request = fillRequest(img, cx, cy, r, 7);
      const rect = inpaintWindow(img.width, img.height, cx, cy, r);
      expect(request.window.width).toBe(rect.x1 - rect.x0);
      expect(request.window.data.length).toBe(request.window.width * request.window.height * 3); // RGB only
      expect(request.window.width * request.window.height).toBeLessThan(img.width * img.height + 1);
      const whole = inpaintField(img, cx, cy, r, 7);
      const part = runFillRequest(request);
      expect(part).toEqual(whole);
      expect(whole).not.toBeNull();
    }
    // A small spot on a large photo reads only a small part of it.
    const rect = inpaintWindow(2600, 1500, 1300, 700, 30);
    expect((rect.x1 - rect.x0) * (rect.y1 - rect.y0)).toBeLessThan(2600 * 1500 * 0.02);
  });

  it("prepareFills computes every fill a render needs, so the render computes none", async () => {
    const img = texture(500, 400);
    const spots = [remove(0.3, 0.4, 0.04), remove(0.7, 0.6, 0.03), { ...newSpot("heal", "h", 0.5, 0.2, 0.02, 0.6, 0.2) }];
    expect(missingFills(img, spots)).toHaveLength(2);
    await prepareFills(img, spots);
    expect(missingFills(img, spots)).toHaveLength(0);
    const before = inpaintStats.fields;
    const out = applyRetouch(img, spots);
    expect(inpaintStats.fields).toBe(before);
    expect(out.data).toEqual(applyRetouch(texture(500, 400), spots).data); // same as computing them inline
  });
});

describe("FillPrefetcher", () => {
  it("leaves remove spots out until their fill is ready, then reports it", async () => {
    const img = texture(400, 300);
    const heal = { ...newSpot("heal", "h", 0.5, 0.2, 0.02, 0.6, 0.2) };
    const spots = [heal, remove(0.3, 0.5, 0.04)];
    let fills = 0;
    const prefetcher = new FillPrefetcher(() => fills++);
    const first = prefetcher.ready(img, spots);
    expect(first.complete).toBe(false);
    expect(first.spots).toEqual([heal]);
    await settle();
    expect(fills).toBe(1);
    const second = prefetcher.ready(img, spots);
    expect(second).toEqual({ spots, complete: true });
    prefetcher.dispose();
  });

  it("computes only the positions asked for last while a spot is dragged", async () => {
    const img = texture(400, 300);
    const prefetcher = new FillPrefetcher(() => undefined);
    const before = inpaintStats.fields;
    prefetcher.ready(img, [remove(0.3, 0.5, 0.04)]); // starts at once
    prefetcher.ready(img, [remove(0.32, 0.5, 0.04)]); // replaced before it runs
    prefetcher.ready(img, [remove(0.34, 0.5, 0.04)]);
    await settle();
    await settle();
    // The first position was already being computed; the second was skipped.
    expect(inpaintStats.fields - before).toBe(2);
    expect(prefetcher.ready(img, [remove(0.34, 0.5, 0.04)]).complete).toBe(true);
    expect(prefetcher.ready(img, [remove(0.32, 0.5, 0.04)]).complete).toBe(false);
    prefetcher.dispose();
  });

  it("starts over for another image and stops when disposed", async () => {
    const a = texture(400, 300);
    const b = texture(400, 300);
    let fills = 0;
    const prefetcher = new FillPrefetcher(() => fills++);
    prefetcher.ready(a, [remove(0.3, 0.5, 0.04)]);
    prefetcher.dispose();
    await settle();
    expect(fills).toBe(0); // nothing reported after dispose
    expect(prefetcher.ready(b, [remove(0.3, 0.5, 0.04)]).complete).toBe(false);
    await settle();
    expect(fills).toBe(1);
    expect(missingFills(b, [remove(0.3, 0.5, 0.04)])).toHaveLength(0);
    prefetcher.dispose();
  });
});
