import { describe, expect, it } from "vitest";
import { applyPointColors, MAX_POINT_COLORS, newPointColor, pickedToWorkingHsv, pointColorWeight, sanitizePointColors, swatchCss } from "./pointColor";

describe("point color", () => {
  const red = { ...newPointColor("r", [10, 0.8, 0.7]), hueShift: 100 };

  it("weighs the picked colour fully and far colours and greys not at all", () => {
    expect(pointColorWeight(10, 0.8, 0.7, red)).toBe(1);
    expect(pointColorWeight(220, 0.8, 0.7, red)).toBe(0); // blue
    expect(pointColorWeight(10, 0.01, 0.7, red)).toBe(0); // grey: no reliable hue
    // Across 0°/360°: 355° is as close to 10° as 25° is.
    expect(pointColorWeight(355, 0.8, 0.7, red)).toBeCloseTo(pointColorWeight(25, 0.8, 0.7, red), 9);
    // A wider range reaches further.
    expect(pointColorWeight(40, 0.8, 0.7, { ...red, range: 100 })).toBeGreaterThan(pointColorWeight(40, 0.8, 0.7, { ...red, range: 20 }));
  });

  it("shifts hue, saturation and luminance by the swatch's amounts", () => {
    const [h, s, v] = applyPointColors([10, 0.8, 0.7], [{ ...red, saturationShift: -50, luminanceShift: 50 }]);
    expect(h).toBeCloseTo(40, 9); // +100 = +30°
    expect(s).toBeCloseTo(0.4, 9);
    expect(v).toBeCloseTo(0.7 * 1.3, 9);
    expect(applyPointColors([220, 0.8, 0.7], [red])).toEqual([220, 0.8, 0.7]);
    // Hues wrap around 0°, also between swatches: the second one finds the colour at 340°.
    const down = { ...red, hueShift: -100 };
    expect(applyPointColors([10, 0.8, 0.7], [down])[0]).toBeCloseTo(340, 9);
    const atWrapped = { ...newPointColor("w", [340, 0.8, 0.7]), hueShift: -100 };
    expect(applyPointColors([10, 0.8, 0.7], [down, atWrapped])[0]).toBeCloseTo(310, 9);
  });

  it("round-trips a picked screen colour for display", () => {
    expect(swatchCss({ ...newPointColor("x", pickedToWorkingHsv([200, 60, 50])) })).toBe("rgb(200, 60, 50)");
  });

  it("validates untrusted swatch lists", () => {
    const list = sanitizePointColors([
      { id: "a", hue: 400, saturation: 2, value: -1, hueShift: 500, range: "wide" },
      null,
      { id: "a", hue: 20 },
      ...Array.from({ length: 20 }, () => ({ hue: 1 })),
    ]);
    expect(list).toHaveLength(MAX_POINT_COLORS);
    expect(list[0]).toMatchObject({ id: "a", hue: 0, saturation: 1, value: 0, hueShift: 100, range: 50 });
    expect(list[1].id).toBe("a-2");
    expect(sanitizePointColors("nope")).toEqual([]);
  });
});
