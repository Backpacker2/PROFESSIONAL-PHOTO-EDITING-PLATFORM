import { describe, expect, it } from "vitest";
import { boxCorners, boxToCrop, cropToBox, fitRotated, limitToImage, moveBox, overshoot, resizeBox, straightenCrop, type CropBox } from "./cropBox";
import { straightCrop } from "./suggestions";
import { defaultSettings } from "./settings";

const W = 600;
const H = 400;
const close = (a: CropBox, b: CropBox, digits = 6) => {
  for (const k of ["cx", "cy", "w", "h"] as const) expect(a[k]).toBeCloseTo(b[k], digits);
};

describe("crop box", () => {
  it("converts a crop to pixels and back, keeping the angle and aspect setting", () => {
    const crop = { ...defaultSettings().crop, left: 0.1, right: 0.6, top: 0.25, bottom: 0.75, angle: 7, aspect: "free" as const };
    const box = cropToBox(crop, W, H);
    close(box, { cx: 210, cy: 200, w: 300, h: 200 });
    const back = boxToCrop(box, crop, W, H);
    for (const k of ["left", "right", "top", "bottom"] as const) expect(back[k]).toBeCloseTo(crop[k], 9);
    expect(back.angle).toBe(7);
    expect(back.aspect).toBe("free");
  });

  it("drags a side or corner while the opposite one stays", () => {
    const start = { cx: 300, cy: 200, w: 400, h: 200 };
    close(resizeBox(start, "e", 450, 999, 0, null, 10), { cx: 275, cy: 200, w: 350, h: 200 });
    close(resizeBox(start, "nw", 150, 150, 0, null, 10), { cx: 325, cy: 225, w: 350, h: 150 });
    // A side cannot pass the opposite one: the minimum size holds.
    close(resizeBox(start, "w", 900, 200, 0, null, 10), { cx: 495, cy: 200, w: 10, h: 200 });
  });

  it("keeps the aspect ratio exact in pixels", () => {
    const start = { cx: 300, cy: 200, w: 300, h: 200 };
    const corner = resizeBox(start, "se", 500, 250, 0, 1.5, 10);
    expect(corner.w / corner.h).toBeCloseTo(1.5, 9);
    // The corner follows the side the pointer moved further (here the width: 350 → h 233.3).
    expect(corner.w).toBeCloseTo(350, 9);
    expect(corner.cx - corner.w / 2).toBeCloseTo(150, 9); // the opposite corner stays
    expect(corner.cy - corner.h / 2).toBeCloseTo(100, 9);
    const side = resizeBox(start, "n", 0, 50, 0, 1.5, 10);
    expect(side.h).toBeCloseTo(250, 9);
    expect(side.w).toBeCloseTo(375, 9);
    expect(side.cx).toBeCloseTo(300, 9); // a side handle grows the other dimension around the centre
    expect(side.cy + side.h / 2).toBeCloseTo(300, 9);
  });

  it("works in the rotated frame of a straightened crop", () => {
    const start = { cx: 300, cy: 200, w: 200, h: 100 };
    const angle = Math.PI / 2; // the box's "east" side now points down
    const box = resizeBox(start, "e", 300, 350, angle, null, 10);
    close(box, { cx: 300, cy: 225, w: 250, h: 100 });
    // The west side (now at the top) stays in place.
    const [nw] = boxCorners(start, angle);
    const [nwAfter] = boxCorners(box, angle);
    expect(nwAfter[0]).toBeCloseTo(nw[0], 9);
    expect(nwAfter[1]).toBeCloseTo(nw[1], 9);
  });

  it("moves inside the image only, sliding along an edge it meets", () => {
    const start = { cx: 300, cy: 200, w: 200, h: 100 };
    // Limits are found by bisection: exact to well under a hundredth of a pixel.
    close(moveBox(start, 1000, -1000, 0, W, H), { cx: 500, cy: 50, w: 200, h: 100 }, 2);
    close(moveBox(start, 20, 10, 0, W, H), { cx: 320, cy: 210, w: 200, h: 100 });
  });

  it("stops a resize at the image edge without changing a locked ratio", () => {
    const start = { cx: 300, cy: 200, w: 300, h: 200 };
    const target = resizeBox(start, "se", 900, 900, 0, 1.5, 10);
    const limited = limitToImage(start, target, 0, W, H);
    expect(overshoot(limited, 0, W, H)).toBeLessThan(1e-3);
    expect(limited.w / limited.h).toBeCloseTo(1.5, 9);
    expect(limited.cy + limited.h / 2).toBeCloseTo(H, 3); // it reaches the bottom edge
  });

  it("keeps the rotated corners of a straightened crop inside the image", () => {
    const angle = (5 * Math.PI) / 180;
    // A 4:5 crop of the full height: rotated, two corners reach outside.
    const start = { cx: 300, cy: 200, w: 320, h: 400 };
    const reach = overshoot(start, angle, W, H);
    expect(reach).toBeGreaterThan(10);
    // Smaller from the bottom-right corner (the opposite corner stays): allowed, and no further out.
    const [, , se] = boxCorners(start, angle);
    const smaller = limitToImage(start, resizeBox(start, "se", se[0] - 60, se[1] - 60, angle, 0.8, 10), angle, W, H);
    expect(smaller.w).toBeLessThan(start.w - 30);
    expect(overshoot(smaller, angle, W, H)).toBeLessThanOrEqual(reach + 1e-6);
    // Growing it is held back where it would reach further out.
    const bigger = limitToImage(start, { ...start, w: 400, h: 500 }, angle, W, H);
    close(bigger, start, 2);
    // A box well inside stops where its first corner meets the edge.
    const inside = { cx: 300, cy: 200, w: 200, h: 150 };
    const grown = limitToImage(inside, { ...inside, w: 560, h: 420 }, angle, W, H);
    expect(overshoot(grown, angle, W, H)).toBeLessThan(0.01);
    expect(grown.w).toBeGreaterThan(300);
  });

  it("straightening shrinks the crop just enough, keeping its centre and shape", () => {
    const full = defaultSettings().crop;
    // A full frame: the same as the closed form the auto-straighten suggestion uses.
    const fitted = straightenCrop(full, 3, W, H);
    const expected = straightCrop(3, [W, H]);
    for (const k of ["left", "right", "top", "bottom"] as const) expect(fitted[k]).toBeCloseTo(expected[k], 6);
    expect(fitted.angle).toBe(3);
    // An off-centre crop keeps its centre and aspect, and ends with its corners on the image.
    const crop = { ...full, left: 0.02, right: 0.5, top: 0.05, bottom: 0.7, aspect: "free" as const };
    const turned = straightenCrop(crop, -8, W, H);
    const [a, b] = [cropToBox(crop, W, H), cropToBox(turned, W, H)];
    expect(b.cx).toBeCloseTo(a.cx, 6);
    expect(b.cy).toBeCloseTo(a.cy, 6);
    expect(b.w / b.h).toBeCloseTo(a.w / a.h, 6);
    expect(b.w).toBeLessThan(a.w);
    expect(overshoot(b, (-8 * Math.PI) / 180, W, H)).toBeLessThanOrEqual(0);
    expect(overshoot(b, (-8 * Math.PI) / 180, W, H)).toBeGreaterThan(-0.01); // as large as it can be
    // A crop that already fits stays as it is.
    const small = { cx: 300, cy: 200, w: 100, h: 80 };
    expect(fitRotated(small, 0.2, W, H)).toBe(small);
  });
});

