import { describe, expect, it } from "vitest";
import { createEditDocument, migrateEditDocument } from "./editDocument";
import { renderCpu } from "./pipeline/cpuRenderer";
import type { FloatImage } from "./pipeline/image";
import { buildRenderParams } from "./pipeline/params";
import { defaultSettings, PHOTO_SPECIFIC_GROUPS, sanitizeSettingsPatch, SETTINGS_GROUPS } from "./settings";
import { applyRetouch, findSpotSource, PATCH_TILE, RetouchPatcher, retouchedRegion, retouchStats, type Patch } from "./pipeline/retouchOps";
import { MAX_RETOUCH_AREA, newSpot, retouchArea, sanitizeRetouch, type RetouchSpot } from "./retouch";

const W = 200;
const H = 120;

function image(fn: (x: number, y: number) => [number, number, number]): FloatImage {
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = fn(x, y);
      data.set([r, g, b, 1], (y * W + x) * 4);
    }
  }
  return { width: W, height: H, data };
}

const px = (img: FloatImage, x: number, y: number) => Array.from(img.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 3));

/** Smooth horizontal gradient with a dark blemish of radius 6 px at (60, 60). */
const background = (x: number) => 0.1 + (x / W) * 0.5;
const blemished = image((x, y) => {
  const v = Math.hypot(x + 0.5 - 60, y + 0.5 - 60) < 6 ? 0.02 : background(x);
  return [v, v * 0.9, v * 0.8];
});

/** Spot over the blemish (radius 10 px of the 200 px long side), copying from 50 px to the right. */
const spotAt = (kind: RetouchSpot["kind"], extra: Partial<RetouchSpot> = {}): RetouchSpot => ({
  ...newSpot(kind, kind, 60 / W, 60 / H, 10 / W, 110 / W, 60 / H),
  ...extra,
});

describe("retouch spots", () => {
  it("a region of the retouched image equals that part of the whole retouched image", () => {
    // Overlapping spots of every kind, one reading its source from another's area; the regions
    // cut through spots and their sources.
    const spots = [
      spotAt("heal"),
      spotAt("clone", { x: 70 / W, sx: 60 / W, sy: 64 / H, feather: 40 }),
      { ...newSpot("redEye", "r", 150 / W, 30 / H, 12 / W), feather: 20 },
      spotAt("heal", { x: 30 / W, y: 90 / H, sx: 64 / W, sy: 60 / H, opacity: 60 }),
    ];
    const whole = applyRetouch(blemished, spots);
    for (const rect of [
      { x: 0, y: 0, width: W, height: H },
      { x: 55, y: 50, width: 21, height: 17 },
      { x: 72, y: 40, width: 40, height: 41 },
      { x: 3, y: 80, width: 50, height: 40 },
    ]) {
      const part = retouchedRegion(blemished, spots, rect);
      expect([part.width, part.height]).toEqual([rect.width, rect.height]);
      let differs = 0;
      let changed = 0;
      for (let y = 0; y < rect.height; y++) {
        for (let x = 0; x < rect.width * 4; x++) {
          const i = ((rect.y + y) * W + rect.x) * 4 + x;
          if (part.data[y * rect.width * 4 + x] !== whole.data[i]) differs++;
          if (whole.data[i] !== blemished.data[i]) changed++;
        }
      }
      expect(differs, `region ${JSON.stringify(rect)}`).toBe(0);
      expect(changed, `region ${JSON.stringify(rect)} holds retouched pixels`).toBeGreaterThan(0);
    }
  });

  it("clone copies the source area unchanged at full strength", () => {
    const out = applyRetouch(blemished, [spotAt("clone", { feather: 0 })]);
    expect(px(out, 60, 60)).toEqual(px(blemished, 110, 60)); // copied from 50 px to the right…
    expect(px(out, 60, 60)[0]).toBeGreaterThan(background(60) + 0.1); // …so it is too bright here
    expect(px(out, 60, 75)).toEqual(px(blemished, 60, 75)); // outside the spot: untouched
  });

  it("heal takes the source texture but matches the brightness of the target's surroundings", () => {
    const out = applyRetouch(blemished, [spotAt("heal")]);
    for (const [x, y] of [[60, 60], [55, 58], [66, 63]]) {
      const [r, g, b] = px(out, x, y);
      expect(Math.abs(r - background(x))).toBeLessThan(0.01);
      expect(Math.abs(g - background(x) * 0.9)).toBeLessThan(0.01);
      expect(Math.abs(b - background(x) * 0.8)).toBeLessThan(0.01);
    }
  });

  it("opacity blends with the original", () => {
    const half = applyRetouch(blemished, [spotAt("clone", { feather: 0, opacity: 50 })]);
    expect(px(half, 60, 60)[0]).toBeCloseTo((px(blemished, 60, 60)[0] + px(blemished, 110, 60)[0]) / 2, 5);
  });

  it("red eye neutralises strongly red pixels and leaves skin tones alone", () => {
    const eye = image((x, y) => (Math.hypot(x + 0.5 - 100, y + 0.5 - 60) < 5 ? [0.6, 0.05, 0.05] : [0.5, 0.35, 0.3]));
    const out = applyRetouch(eye, [{ ...newSpot("redEye", "r", 100 / W, 60 / H, 12 / W), feather: 0, darken: 0 }]);
    const [r, g, b] = px(out, 100, 60);
    expect(r).toBeCloseTo(0.05, 5);
    expect(g).toBeCloseTo(0.05, 5);
    expect(b).toBeCloseTo(0.05, 5);
    expect(px(out, 108, 60)).toEqual(px(eye, 108, 60)); // skin inside the spot: redness too low
    const dark = applyRetouch(eye, [{ ...newSpot("redEye", "r", 100 / W, 60 / H, 12 / W), feather: 0, darken: 100 }]);
    expect(px(dark, 100, 60)[1]).toBeCloseTo(0.05 * 0.15, 5);
  });

  it("patches bring a copy of the image up to date with the same pixels as applying the spots from scratch", () => {
    const patcher = new RetouchPatcher(blemished);
    const shown = new Float32Array(blemished.data); // what a renderer's texture holds
    const write = (p: Patch) => {
      const w = p.x1 - p.x0;
      for (let y = p.y0; y < p.y1; y++) shown.set(p.data.subarray((y - p.y0) * w * 4, (y - p.y0 + 1) * w * 4), (y * W + p.x0) * 4);
    };
    const a = spotAt("heal");
    const b = { ...spotAt("clone"), id: "b", x: 70 / W, y: 65 / H };
    const c = { ...newSpot("redEye", "c", 150 / W, 30 / H, 8 / W) };
    const steps: RetouchSpot[][] = [[a], [a, b], [a, b, c], [a, { ...b, x: 140 / W }, c], [b, a, c], [a, c], [c], []];
    expect(patcher.update([])).toEqual([]);
    for (const spots of steps) {
      for (const patch of patcher.update(spots)) write(patch);
      expect(Array.from(shown)).toEqual(Array.from(applyRetouch(blemished, spots).data));
    }
    expect(patcher.update([])).toEqual([]);
  });

  it("only redraws the area of the spot that changed", () => {
    const patcher = new RetouchPatcher(blemished);
    const a = spotAt("heal");
    const far = { ...newSpot("clone", "far", 170 / W, 90 / H, 5 / W, 150 / W, 90 / H) };
    patcher.update([a]);
    const [patch, ...rest] = patcher.update([a, far]);
    expect(rest).toEqual([]);
    expect(patch.x0).toBeGreaterThanOrEqual(160);
    expect(patch.y0).toBeGreaterThanOrEqual(80);
    expect(patch.data.length).toBe((patch.x1 - patch.x0) * (patch.y1 - patch.y0) * 4);
  });

  it("patches cover only the changed areas, even for a chain of overlapping spots across the photo", () => {
    const big: FloatImage = { width: 2560, height: 1700, data: new Float32Array(2560 * 1700 * 4).fill(0.4) };
    const patcher = new RetouchPatcher(big);
    // A diagonal chain of 200 overlapping spots (removing a wire), radius 10 px.
    const chain = Array.from({ length: 200 }, (_, i) => newSpot("clone", `w${i}`, (20 + i * 12.5) / 2560, (20 + i * 8) / 1700, 10 / 2560, (40 + i * 12.5) / 2560, (20 + i * 8) / 1700));
    const patches = patcher.update(chain);
    const area = patches.reduce((sum, p) => sum + (p.x1 - p.x0) * (p.y1 - p.y0), 0);
    expect(area).toBeLessThan(0.15 * 2560 * 1700); // one bounding patch would be the whole image
    for (const p of patches) expect(Math.max(p.x1 - p.x0, p.y1 - p.y0)).toBeLessThanOrEqual(PATCH_TILE);
  });

  it("computes a heal correction once per spot, however many tiles the spot covers", () => {
    const big: FloatImage = { width: 1200, height: 800, data: new Float32Array(1200 * 800 * 4).fill(0.4) };
    const before = retouchStats.correctionNodes;
    // Radius 300 px: the spot covers about nine 256 px tiles.
    expect(new RetouchPatcher(big).update([newSpot("heal", "h", 0.5, 0.5, 0.25, 0.2, 0.5)]).length).toBeGreaterThan(4);
    expect(retouchStats.correctionNodes - before).toBe(33 * 33);
  });

  it("heals a large spot from a coarse correction grid, not a kernel sum per pixel", () => {
    const big: FloatImage = { width: 2400, height: 1600, data: new Float32Array(2400 * 1600 * 4).fill(0.3) };
    const before = retouchStats.correctionNodes;
    const out = applyRetouch(big, [newSpot("heal", "h", 0.3, 0.5, 0.25, 0.7, 0.5)]);
    // 33 × 33 grid nodes for a spot of radius 600 px (over a million pixels).
    expect(retouchStats.correctionNodes - before).toBe(33 * 33);
    expect(out.data[(800 * 2400 + 720) * 4]).toBeCloseTo(0.3, 5); // flat image: healing changes nothing
  });

  it("finds a plain source area next to the spot, avoiding busy areas", () => {
    // Plain grey with a noisy band below the spot and a blemish at (100, 40).
    const busy = image((x, y) => {
      if (Math.hypot(x + 0.5 - 100, y + 0.5 - 40) < 5) return [0.9, 0.9, 0.9];
      const v = y > 60 ? ((x * 7 + y * 13) % 5) / 5 : 0.3;
      return [v, v, v];
    });
    const { sx, sy } = findSpotSource(busy, 100 / W, 40 / H, 8 / W);
    const dx = sx * W - 100;
    const dy = sy * H - 40;
    expect(Math.hypot(dx, dy)).toBeGreaterThan(16); // does not overlap the spot
    expect(sy * H + 1.3 * 8).toBeLessThan(60); // stays out of the noisy band
  });

  it("validates spot lists from untrusted data", () => {
    const spots = sanitizeRetouch([
      { id: "a", kind: "heal", x: 5, y: -1, radius: 9, feather: 500, opacity: "x", sx: 0.2 },
      { id: "a", kind: "clone", x: 0.5, y: 0.5 },
      { kind: "magic" },
      null,
      "spot",
    ]);
    expect(spots).toHaveLength(2);
    expect(spots[0]).toMatchObject({ id: "a", x: 1, y: 0, radius: 0.25, feather: 100, opacity: 100, sx: 0.2, sy: 0 });
    expect(spots[1].id).not.toBe("a");
    expect(sanitizeRetouch({ length: 3 })).toEqual([]);
    // Renamed duplicates never collide with a later original id.
    const ids = sanitizeRetouch([
      { id: "a", kind: "heal" },
      { id: "a", kind: "heal" },
      { id: "a-2", kind: "heal" },
    ]).map((s) => s.id);
    expect(new Set(ids).size).toBe(3);
    // The summed spot area is capped.
    const big = sanitizeRetouch(Array.from({ length: 100 }, () => ({ kind: "heal", radius: 0.25 })));
    expect(big.length).toBeGreaterThan(0);
    expect(retouchArea(big)).toBeLessThanOrEqual(MAX_RETOUCH_AREA);
  });

  it("is part of the settings, the pipeline, settings files and old edit documents", () => {
    // The pipeline applies the spots to the source: same result as rendering a retouched source.
    const s = defaultSettings();
    s.retouch = [spotAt("heal")];
    const ctx = { isRaw: false, srcWidth: W, srcHeight: H, fullWidth: W, fullHeight: H };
    const withSpots = renderCpu({ source: blemished, params: buildRenderParams(s, ctx) });
    const reference = renderCpu({ source: applyRetouch(blemished, s.retouch), params: buildRenderParams(defaultSettings(), ctx) });
    expect(Array.from(withSpots.data)).toEqual(Array.from(reference.data));
    expect(Array.from(withSpots.data)).not.toEqual(Array.from(renderCpu({ source: blemished, params: buildRenderParams(defaultSettings(), ctx) }).data));

    expect(sanitizeSettingsPatch({ retouch: [{ kind: "clone", x: 0.1, y: 0.2 }, { kind: "x" }] }).retouch).toHaveLength(1);
    expect(SETTINGS_GROUPS.some((g) => g.id === "retouch")).toBe(true);
    expect(PHOTO_SPECIFIC_GROUPS).toContain("retouch"); // not copied into presets by default

    const old = createEditDocument("p1", false) as unknown as { settings: Record<string, unknown> };
    delete old.settings.retouch;
    expect(migrateEditDocument(old).settings.retouch).toEqual([]);
  });
});
