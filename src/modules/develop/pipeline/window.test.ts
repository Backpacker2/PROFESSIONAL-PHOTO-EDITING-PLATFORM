import { describe, expect, it } from "vitest";
import { defaultSettings, mergeSettings, type DeepPartial, type DevelopSettings } from "../settings";
import { mapOutputToSource } from "./geometry";
import { buildRenderParams } from "./params";
import { padWindow, tileGrid, windowPadding, windowSourceRect } from "./window";

const params = (patch: DeepPartial<DevelopSettings>, w = 3000, h = 2000) =>
  buildRenderParams(mergeSettings(defaultSettings(), patch), { isRaw: false, srcWidth: w, srcHeight: h, fullWidth: w, fullHeight: h });

describe("window rendering helpers", () => {
  it("tiles cover the output once, row by row", () => {
    const tiles = tileGrid(1000, 650, 300);
    expect(tiles).toHaveLength(4 * 3);
    expect(tiles[3]).toEqual({ x: 900, y: 0, width: 100, height: 300 });
    expect(tiles.at(-1)).toEqual({ x: 900, y: 600, width: 100, height: 50 });
    expect(tiles.reduce((sum, t) => sum + t.width * t.height, 0)).toBe(1000 * 650);
  });

  it("pads a window within the output", () => {
    expect(padWindow({ x: 10, y: 500, width: 100, height: 100 }, 40, 1000, 620)).toEqual({ x: 0, y: 460, width: 150, height: 160 });
    expect(padWindow({ x: 400, y: 200, width: 100, height: 100 }, 0, 1000, 620)).toEqual({ x: 400, y: 200, width: 100, height: 100 });
  });

  it("needs no margin for pixel-by-pixel settings and a growing one for each neighbourhood filter", () => {
    expect(windowPadding(params({ light: { exposure: 1, contrast: 40 }, effects: { vignette: { amount: -50 }, grain: { amount: 40 } } }))).toBe(0);
    const clarity = windowPadding(params({ effects: { clarity: 40 } }));
    expect(clarity).toBeGreaterThan(3 * 0.012 * 2000 - 1); // three sigmas of the clarity blur
    const withSharpening = windowPadding(params({ effects: { clarity: 40 }, detail: { sharpening: { amount: 60 } } }));
    expect(withSharpening).toBeGreaterThan(clarity);
    const withBackground = windowPadding(params({ effects: { clarity: 40 }, detail: { sharpening: { amount: 60 } }, background: { mode: "blur", blur: 50 } }));
    // Without an AI selection the background stays off (bgMode 0): no extra margin.
    expect(withBackground).toBe(withSharpening);
    expect(windowPadding(params({ effects: { dehaze: 30 } }))).toBeGreaterThan(0);
    expect(windowPadding(params({ detail: { noiseReduction: { luminance: 50 } } }))).toBeGreaterThan(0);
  });

  it("finds every source pixel a window reads, also through crop, perspective, lens distortion and CA", () => {
    const p = params({
      crop: { left: 0.1, top: 0.05, right: 0.85, bottom: 0.9, angle: 4 },
      geometry: { vertical: 30, horizontal: -20, rotate: 2, scale: 110 },
      optics: { distortion: 40, caRedCyan: 50, caBlueYellow: -50 },
    });
    const win = { x: 300, y: 200, width: 400, height: 300 };
    const rect = windowSourceRect(p, 3000, 2000, win);
    expect(rect.width).toBeLessThan(3000 / 2);
    for (let y = win.y; y < win.y + win.height; y += 7) {
      for (let x = win.x; x < win.x + win.width; x += 7) {
        const s = mapOutputToSource(p, 3000, 2000, x, y);
        for (const [sx, sy] of [[s.rx, s.ry], [s.gx, s.gy], [s.bx, s.by]]) {
          // Bilinear reads take the pixel below and the one above.
          expect(Math.floor(sx - 0.5)).toBeGreaterThanOrEqual(rect.x);
          expect(Math.floor(sx - 0.5) + 1).toBeLessThan(rect.x + rect.width);
          expect(Math.floor(sy - 0.5)).toBeGreaterThanOrEqual(rect.y);
          expect(Math.floor(sy - 0.5) + 1).toBeLessThan(rect.y + rect.height);
        }
      }
    }
  });

  it("keeps the source part within the source, at least one pixel", () => {
    const p = params({ geometry: { scale: 50 } }); // zoomed out: the output corners show nothing
    const corner = windowSourceRect(p, 3000, 2000, { x: 0, y: 0, width: 20, height: 20 });
    expect(corner.x).toBeGreaterThanOrEqual(0);
    expect(corner.y).toBeGreaterThanOrEqual(0);
    expect(corner.width).toBeGreaterThanOrEqual(1);
    expect(corner.height).toBeGreaterThanOrEqual(1);
    const all = windowSourceRect(p, 3000, 2000, { x: 0, y: 0, width: p.outWidth, height: p.outHeight });
    expect(all).toEqual({ x: 0, y: 0, width: 3000, height: 2000 });
  });
});
