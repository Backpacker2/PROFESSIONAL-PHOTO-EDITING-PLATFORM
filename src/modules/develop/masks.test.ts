import { describe, expect, it } from "vitest";
import { decode, luma } from "./color";
import { migrateEditDocument, createEditDocument } from "./editDocument";
import { brushUsage, defaultLocalAdjustments, MAX_BRUSH_COST, MAX_BRUSH_SIZE, newComponent, newMask, sanitizeMasks, type BrushComponent, type Mask, type MaskComponent } from "./masks";
import { beginBrushFrame, brushStats, rasterizeBrush, rasterizeBrushUncached } from "./pipeline/brushRaster";
import { renderCpu } from "./pipeline/cpuRenderer";
import { createImage, type FloatImage } from "./pipeline/image";
import { combineWeight, componentParams, componentWeight, COMPONENT_MODE_IDS } from "./pipeline/maskOps";
import { buildRenderParams } from "./pipeline/params";
import { defaultSettings, sanitizeSettingsPatch, SETTINGS_GROUPS } from "./settings";

const ASPECT: [number, number] = [1, 0.75];

function weightAt(c: MaskComponent, u: number, v: number, rgb: [number, number, number] = [0.5, 0.5, 0.5]): number {
  return componentWeight(componentParams(c, ASPECT, true)!, u * ASPECT[0], v * ASPECT[1], u, v, rgb);
}

/** Flat mid-grey image (linear 0.18). */
function grey(width = 40, height = 30): FloatImage {
  const img = createImage(width, height);
  for (let i = 0; i < width * height; i++) img.data.set([0.18, 0.18, 0.18, 1], i * 4);
  return img;
}

function renderWith(masks: Mask[], img = grey()): FloatImage {
  const s = defaultSettings();
  s.masks = masks;
  const params = buildRenderParams(s, { isRaw: false, srcWidth: img.width, srcHeight: img.height, fullWidth: img.width, fullHeight: img.height });
  return renderCpu({ source: img, params });
}

const linearAt = (img: FloatImage, x: number, y: number) => {
  const i = (y * img.width + x) * 4;
  return decode(luma(img.data[i], img.data[i + 1], img.data[i + 2]));
};

describe("mask components", () => {
  it("linear gradient: full effect at the start, none past the end", () => {
    const c = { ...newComponent("linear", "c"), x0: 0.5, y0: 0.2, x1: 0.5, y1: 0.6 } as MaskComponent;
    expect(weightAt(c, 0.5, 0.1)).toBe(1);
    expect(weightAt(c, 0.3, 0.2)).toBe(1);
    expect(weightAt(c, 0.5, 0.4)).toBeCloseTo(0.5, 5);
    expect(weightAt(c, 0.9, 0.7)).toBe(0);
  });

  it("radial gradient: inside, outside, rotation and inversion", () => {
    const c = { ...newComponent("radial", "c"), cx: 0.5, cy: 0.5, rx: 0.3, ry: 0.1, angle: 90, feather: 0 } as MaskComponent;
    // Rotated by 90°: the long radius runs vertically (in aspect space: 0.3 of the long side).
    expect(weightAt(c, 0.5, 0.5 + 0.25 / ASPECT[1])).toBe(1);
    expect(weightAt(c, 0.5 + 0.25, 0.5)).toBe(0);
    expect(weightAt({ ...c, invert: true }, 0.5, 0.5)).toBe(0);
  });

  it("luminance range selects the given tones with a soft edge", () => {
    const c = { ...newComponent("luminance", "c"), low: 40, high: 60, smoothness: 0 } as MaskComponent;
    expect(weightAt(c, 0, 0, [0.5, 0.5, 0.5])).toBe(1);
    expect(weightAt(c, 0, 0, [0.9, 0.9, 0.9])).toBe(0);
    expect(weightAt(c, 0, 0, [0.1, 0.1, 0.1])).toBe(0);
  });

  it("colour range selects colours near the sample, independent of brightness", () => {
    const c = { ...newComponent("color", "c"), sample: [0.8, 0.2, 0.2], range: 30 } as MaskComponent;
    expect(weightAt(c, 0, 0, [0.8, 0.2, 0.2])).toBe(1);
    expect(weightAt(c, 0, 0, [0.2, 0.3, 0.8])).toBe(0);
    expect(weightAt(c, 0, 0, [0.5, 0.5, 0.5])).toBe(0);
  });

  it("combines components: add, subtract, intersect", () => {
    expect(combineWeight(0.3, 0.6, COMPONENT_MODE_IDS.add)).toBe(0.6);
    expect(combineWeight(0.8, 0.5, COMPONENT_MODE_IDS.subtract)).toBeCloseTo(0.4);
    expect(combineWeight(0.8, 0.5, COMPONENT_MODE_IDS.intersect)).toBeCloseTo(0.4);
    expect(combineWeight(0.8, 0.5, COMPONENT_MODE_IDS.replace)).toBe(0.5);
  });
});

describe("brush rasterisation", () => {
  it("paints and erases; drawing a stroke point by point gives the same plane as drawing it at once", () => {
    const full: BrushComponent = {
      id: "b1",
      type: "brush",
      mode: "add",
      invert: false,
      strokes: [
        { size: 0.05, feather: 0.5, flow: 0.8, density: 1, erase: false, points: [0.2, 0.3, 0.5, 0.35, 0.8, 0.3] },
        { size: 0.03, feather: 0, flow: 1, density: 1, erase: true, points: [0.5, 0.2, 0.5, 0.5] },
      ],
    };
    const reference = rasterizeBrushUncached(full, ASPECT);
    // Simulate painting: points arrive one by one, then the second stroke starts.
    let last = rasterizeBrush({ ...full, strokes: [] }, ASPECT).plane;
    for (let s = 0; s < full.strokes.length; s++) {
      const stroke = full.strokes[s];
      for (let n = 2; n <= stroke.points.length; n += 2) {
        const partial = { ...stroke, points: stroke.points.slice(0, n) };
        // The develop store clones the settings on every change: strokes arrive as new objects.
        last = rasterizeBrush(structuredClone({ ...full, strokes: [...full.strokes.slice(0, s), partial] }), ASPECT).plane;
      }
    }
    expect(Array.from(last.data)).toEqual(Array.from(reference.data));

    const at = (u: number, v: number) => reference.data[Math.floor(v * reference.height) * reference.width + Math.floor(u * reference.width)];
    expect(at(0.2, 0.3)).toBeCloseTo(0.8); // painted with flow 0.8
    expect(at(0.5, 0.33)).toBe(0); // erased by the second stroke
    expect(at(0.2, 0.8)).toBe(0); // never painted
  });

  it("density caps how far repeated painting strokes build up, and never lowers existing weight", () => {
    const stroke = { size: 0.05, feather: 0, flow: 0.5, density: 0.6, erase: false, points: [0.3, 0.5] };
    const make = (strokes: (typeof stroke)[]): BrushComponent => ({ id: "d", type: "brush", mode: "add", invert: false, strokes });
    const at = (c: BrushComponent) => {
      const p = rasterizeBrushUncached(c, ASPECT);
      return p.data[Math.floor(0.5 * p.height) * p.width + Math.floor(0.3 * p.width)];
    };
    expect(at(make([stroke]))).toBeCloseTo(0.3); // half-way to 0.6
    expect(at(make([stroke, stroke]))).toBeCloseTo(0.45);
    expect(at(make(Array(20).fill(stroke)))).toBeCloseTo(0.6, 4); // never above the density
    const full = { ...stroke, flow: 1, density: 1 };
    expect(at(make([full, stroke]))).toBeCloseTo(1); // a low-density stroke does not reduce full weight
  });

  it("reuses the cached plane for equal strokes that are new objects (settings are cloned on every change)", () => {
    const strokes = Array.from({ length: 30 }, (_, i) => ({
      size: 0.04,
      feather: 0.5,
      flow: 1,
      density: 1,
      erase: false,
      points: Array.from({ length: 60 }, (_, k) => (k % 2 === 0 ? 0.1 + (k / 120) * 0.8 : 0.1 + (i / 30) * 0.8)),
    }));
    const c: BrushComponent = { id: "clone-test", type: "brush", mode: "add", invert: false, strokes };
    const first = rasterizeBrush(c, ASPECT);
    const drawn = brushStats.segmentsDrawn;
    for (let n = 0; n < 20; n++) {
      const again = rasterizeBrush(structuredClone(c), ASPECT);
      expect(again.version).toBe(first.version);
    }
    expect(brushStats.segmentsDrawn).toBe(drawn); // nothing was drawn again
  });

  /** A horizontal stroke across the image at height v, with points every `step`. */
  const line = (v: number, size = 0.04, step = 0.01) => ({
    size,
    feather: 0.5,
    flow: 1,
    density: 1,
    erase: false,
    points: Array.from({ length: Math.round(0.8 / step) + 1 }, (_, k) => [0.1 + k * step, v]).flat(),
  });

  it("keeps every brush part of a frame cached, however many there are", () => {
    // More parts than the memory budget holds (a square photo: 1024×1024 planes).
    const square: [number, number] = [1, 1];
    const parts: BrushComponent[] = Array.from({ length: 24 }, (_, p) => ({
      id: `part-${p}`,
      type: "brush",
      mode: "add",
      invert: false,
      strokes: Array.from({ length: 5 }, (_, i) => line(0.1 + ((p * 5 + i) % 40) * 0.02)),
    }));
    const frame = () => {
      beginBrushFrame();
      return parts.map((c) => rasterizeBrush(structuredClone(c), square).version);
    };
    const first = frame();
    const drawn = brushStats.segmentsDrawn;
    for (let n = 0; n < 5; n++) expect(frame()).toEqual(first);
    expect(brushStats.segmentsDrawn).toBe(drawn); // no part was drawn again
  });

  it("undoing the stroke being painted needs no rebuild; painting in another part keeps both correct", () => {
    const a: BrushComponent = { id: "undo-a", type: "brush", mode: "add", invert: false, strokes: Array.from({ length: 40 }, (_, i) => line(0.1 + i * 0.02)) };
    const b: BrushComponent = { id: "undo-b", type: "brush", mode: "add", invert: false, strokes: [line(0.5, 0.08)] };
    rasterizeBrush(a, ASPECT);
    rasterizeBrush(b, ASPECT);
    // Paint a new stroke in a, point by point.
    const extra = { ...line(0.33, 0.06), erase: true };
    for (let n = 2; n <= extra.points.length; n += 10) {
      rasterizeBrush(structuredClone({ ...a, strokes: [...a.strokes, { ...extra, points: extra.points.slice(0, n) }] }), ASPECT);
    }
    const painted = rasterizeBrush(structuredClone({ ...a, strokes: [...a.strokes, extra] }), ASPECT);
    expect(Array.from(painted.plane.data)).toEqual(Array.from(rasterizeBrushUncached({ ...a, strokes: [...a.strokes, extra] }, ASPECT).data));
    // Undo: back to the 40 strokes, without redrawing them.
    const drawn = brushStats.segmentsDrawn;
    const undone = rasterizeBrush(structuredClone(a), ASPECT);
    expect(brushStats.segmentsDrawn).toBe(drawn); // the 40 strokes were not drawn again
    expect(undone.version).not.toBe(painted.version);
    expect(Array.from(undone.plane.data)).toEqual(Array.from(rasterizeBrushUncached(a, ASPECT).data));
    // Redo, then paint in b (a's stroke gets folded into its base): both stay correct.
    rasterizeBrush(structuredClone({ ...a, strokes: [...a.strokes, extra] }), ASPECT);
    const b2 = { ...b, strokes: [...b.strokes, line(0.7)] };
    expect(Array.from(rasterizeBrush(structuredClone(b2), ASPECT).plane.data)).toEqual(Array.from(rasterizeBrushUncached(b2, ASPECT).data));
    const a2 = { ...a, strokes: [...a.strokes, extra] };
    expect(Array.from(rasterizeBrush(structuredClone(a2), ASPECT).plane.data)).toEqual(Array.from(rasterizeBrushUncached(a2, ASPECT).data));
  }, 20_000); // draws 40 strokes uncached as the reference

  it("rebuilds when an earlier stroke changes (e.g. after undo)", () => {
    const a: BrushComponent = { id: "b2", type: "brush", mode: "add", invert: false, strokes: [{ size: 0.05, feather: 0, flow: 1, density: 1, erase: false, points: [0.2, 0.2] }] };
    const before = rasterizeBrush(a, ASPECT);
    const b = { ...a, strokes: [{ ...a.strokes[0], points: [0.7, 0.7] }] };
    const after = rasterizeBrush(b, ASPECT);
    expect(after.version).not.toBe(before.version);
    expect(Array.from(after.plane.data)).toEqual(Array.from(rasterizeBrushUncached(b, ASPECT).data));
  });
});

describe("masks in the pipeline", () => {
  it("applies the local adjustment only where the mask is", () => {
    const mask = newMask("m", "Centre", { ...newComponent("radial", "c"), cx: 0.5, cy: 0.5, rx: 0.15, ry: 0.15, feather: 0 } as MaskComponent);
    mask.adjust.exposure = 1;
    const out = renderWith([mask]);
    const base = renderWith([]);
    expect(linearAt(out, 20, 15) / linearAt(base, 20, 15)).toBeCloseTo(2, 1); // +1 EV in the centre
    expect(linearAt(out, 1, 1)).toBeCloseTo(linearAt(base, 1, 1), 6); // corner untouched
  });

  it("inverts, respects opacity and ignores hidden or empty masks", () => {
    const make = (patch: Partial<Mask>) => {
      const m = newMask("m", "M", { ...newComponent("radial", "c"), rx: 0.15, ry: 0.15, feather: 0 } as MaskComponent);
      m.adjust.exposure = 1;
      return { ...m, ...patch };
    };
    const base = renderWith([]);
    const inverted = renderWith([make({ invert: true })]);
    expect(linearAt(inverted, 20, 15)).toBeCloseTo(linearAt(base, 20, 15), 6);
    expect(linearAt(inverted, 1, 1) / linearAt(base, 1, 1)).toBeCloseTo(2, 1);
    const half = renderWith([make({ opacity: 50 })]);
    expect(linearAt(half, 20, 15) / linearAt(base, 20, 15)).toBeCloseTo(Math.SQRT2, 1);
    expect(Array.from(renderWith([make({ visible: false })]).data)).toEqual(Array.from(base.data));
    expect(Array.from(renderWith([make({ components: [] })]).data)).toEqual(Array.from(base.data));
  });

  it("follows the content when the photo is cropped", () => {
    // Mask on the left half; crop to the right half → nothing of the mask is visible.
    const mask = newMask("m", "Left", { ...newComponent("radial", "c"), cx: 0.2, cy: 0.5, rx: 0.15, ry: 0.15, feather: 0 } as MaskComponent);
    mask.adjust.exposure = 1;
    const s = defaultSettings();
    s.masks = [mask];
    s.crop = { ...s.crop, left: 0.5 };
    const img = grey();
    const params = buildRenderParams(s, { isRaw: false, srcWidth: 40, srcHeight: 30, fullWidth: 40, fullHeight: 30 });
    const out = renderCpu({ source: img, params });
    s.masks = [];
    const plain = renderCpu({ source: img, params: buildRenderParams(s, { isRaw: false, srcWidth: 40, srcHeight: 30, fullWidth: 40, fullHeight: 30 }) });
    expect(Array.from(out.data)).toEqual(Array.from(plain.data));
  });
});

describe("mask data", () => {
  it("validates untrusted mask lists", () => {
    const masks = sanitizeMasks([
      {
        id: "m1",
        name: "Ok",
        opacity: 500,
        components: [
          { type: "radial", cx: 0.5, cy: 0.5, rx: -1, ry: 0.2, feather: 50, mode: "nonsense" },
          { type: "evil" },
          { type: "brush", strokes: [{ size: 0.1, points: [0.1, "x"] }, { size: 0.1, points: [0.1, 0.2] }] },
        ],
        adjust: { exposure: 99, __proto__: { polluted: true }, saturation: "x" },
      },
      "junk",
    ]);
    expect(masks).toHaveLength(1);
    const [m] = masks;
    expect(m.opacity).toBe(100);
    expect(m.adjust).toEqual({ ...defaultLocalAdjustments(), exposure: 4 });
    expect(m.components.map((c) => c.type)).toEqual(["radial", "brush"]);
    expect(m.components[0]).toMatchObject({ mode: "add", rx: 0.001 });
    expect((m.components[1] as BrushComponent).strokes).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("keeps a hostile brush list within the work budget and makes ids unique", () => {
    // Huge brushes zig-zagging over the whole image: far more work than the budget allows.
    const points = Array.from({ length: 2000 }, (_, i) => (i % 4 < 2 ? 0 : 1));
    const stroke = { size: 1, feather: 0, flow: 1, points };
    const masks = sanitizeMasks([
      { id: "m", components: [{ id: "c", type: "brush", strokes: Array(50).fill(stroke) }, { id: "c", type: "radial" }] },
      { id: "m", components: [{ id: "c", type: "brush", strokes: [{ size: 0.01, points: [0.5, 0.5] }] }] },
    ]);
    expect(brushUsage(masks).cost).toBeLessThanOrEqual(MAX_BRUSH_COST);
    const brush = masks[0].components[0] as BrushComponent;
    expect(brush.strokes.every((s) => s.size === MAX_BRUSH_SIZE)).toBe(true);
    const ids = [...masks.map((m) => m.id), ...masks.flatMap((m) => m.components.map((c) => c.id))];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is part of settings files, the copy groups and old edit documents", () => {
    const patch = sanitizeSettingsPatch({ masks: [{ id: "a", components: [{ type: "linear" }] }], light: { exposure: 1 } });
    expect(patch.masks).toHaveLength(1);
    expect(SETTINGS_GROUPS.some((g) => g.id === "masks")).toBe(true);
    const old = createEditDocument("p", false) as unknown as { settings: Record<string, unknown>; history: Array<{ settings: Record<string, unknown> }> };
    delete old.settings.masks;
    delete old.history[0].settings.masks;
    const migrated = migrateEditDocument(old);
    expect(migrated.settings.masks).toEqual([]);
    expect(migrated.history[0].settings.masks).toEqual([]);
  });
});

describe("mask coordinates", () => {
  it("maps between output and image space in both directions, also with crop and geometry", async () => {
    const { outputToImage, imageToOutput } = await import("./pipeline/geometry");
    const s = defaultSettings();
    s.crop = { ...s.crop, left: 0.1, top: 0.05, right: 0.85, bottom: 0.9, angle: 4 };
    s.geometry = { ...s.geometry, vertical: 30, rotate: 2, scale: 110 };
    s.optics = { ...s.optics, distortion: 40 };
    const p = buildRenderParams(s, { isRaw: false, srcWidth: 400, srcHeight: 300, fullWidth: 400, fullHeight: 300 });
    for (const [ox, oy] of [[10, 10], [p.outWidth / 2, p.outHeight / 2], [p.outWidth - 5, p.outHeight - 20]]) {
      const [u, v] = outputToImage(p, 400, 300, ox, oy);
      const [x, y] = imageToOutput(p, 400, 300, u, v);
      expect(x).toBeCloseTo(ox, 3);
      expect(y).toBeCloseTo(oy, 3);
    }
    const plain = buildRenderParams(defaultSettings(), { isRaw: false, srcWidth: 400, srcHeight: 300, fullWidth: 400, fullHeight: 300 });
    expect(outputToImage(plain, 400, 300, 100, 75)).toEqual([0.25, 0.25]);
  });
});
