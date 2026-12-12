import { describe, expect, it } from "vitest";
import { conversionMatrix, applyMat3, encode } from "@/modules/develop/color";
import { createImage } from "@/modules/develop/pipeline/image";
import { encodeOutput } from "./icc";
import { encodedWorkingToLinear, toOutputSamples } from "./output";

function solid(width: number, height: number, rgb: [number, number, number]) {
  const img = createImage(width, height);
  for (let i = 0; i < width * height; i++) {
    img.data.set(rgb, i * 4);
    img.data[i * 4 + 3] = 1;
  }
  return img;
}

describe("encodedWorkingToLinear", () => {
  it("undoes the sRGB curve and keeps alpha", () => {
    const img = solid(1, 1, [encode(0.18), encode(0.5), 0]);
    img.data[3] = 0.25;
    const lin = encodedWorkingToLinear(img);
    expect(lin.data[0]).toBeCloseTo(0.18, 5);
    expect(lin.data[1]).toBeCloseTo(0.5, 5);
    expect(lin.data[3]).toBe(0.25);
  });
});

describe("toOutputSamples with transparency", () => {
  // Linear working-space mid grey, half transparent.
  const half = () => {
    const img = solid(2, 1, [0.2, 0.2, 0.2]);
    img.data[3] = 0.5;
    return img;
  };

  it("keeps straight alpha as a fourth sample when asked", () => {
    const out = toOutputSamples(half(), { space: "srgb", bitDepth: 8, sharpening: "off", alpha: true });
    expect(out.length).toBe(2 * 4);
    const grey = Math.round(encodeOutput("srgb", 0.2) * 255);
    expect(Array.from(out.slice(0, 4))).toEqual([grey, grey, grey, 128]);
    expect(out[7]).toBe(255);
  });

  it("stores black in fully transparent samples, so nothing removed stays in the file", () => {
    const img = solid(2, 1, [0.2, 0.6, 0.9]);
    img.data[3] = 0.001;
    // Alpha 0.001 rounds to 0 in 8 bits (black) but not in 16 bits (66 of 65535: the colour stays).
    expect(Array.from(toOutputSamples(img, { space: "srgb", bitDepth: 8, sharpening: "standard", alpha: true }).slice(0, 4))).toEqual([0, 0, 0, 0]);
    const deep = toOutputSamples(img, { space: "srgb", bitDepth: 16, sharpening: "off", alpha: true });
    expect(deep[3]).toBe(66);
    expect(deep[1]).toBeGreaterThan(0);
  });

  it("output sharpening ignores the colour of transparent neighbours", () => {
    // An opaque grey half next to a transparent half whose (removed) colour is white.
    const img = solid(16, 4, [0.2, 0.2, 0.2]);
    for (let y = 0; y < 4; y++) for (let x = 8; x < 16; x++) img.data.set([1, 1, 1, 0], (y * 16 + x) * 4);
    const out = toOutputSamples(img, { space: "srgb", bitDepth: 8, sharpening: "high", alpha: true });
    const grey = Math.round(encodeOutput("srgb", 0.2) * 255);
    for (let x = 0; x < 8; x++) expect(out[(16 + x) * 4]).toBe(grey);
  });

  it("flattens onto white otherwise (JPEG)", () => {
    const out = toOutputSamples(half(), { space: "srgb", bitDepth: 8, sharpening: "off" });
    expect(out.length).toBe(2 * 3);
    expect(out[0]).toBe(Math.round(encodeOutput("srgb", 0.5 * 0.2 + 0.5) * 255));
  });

  it("lays a watermark over transparent parts as opaque colour", () => {
    const img = solid(1, 1, [0.2, 0.2, 0.2]);
    img.data[3] = 0;
    const out = toOutputSamples(img, {
      space: "srgb",
      bitDepth: 8,
      sharpening: "off",
      alpha: true,
      watermark: { mask: Float32Array.of(0.5), color: [1, 1, 1] },
    });
    expect(Array.from(out)).toEqual([255, 255, 255, 128]);
  });
});

describe("toOutputSamples", () => {
  const sRgbRed = applyMat3(conversionMatrix("srgb", "rec2020"), [1, 0, 0]);

  it("maps working-space sRGB red to 255,0,0 in sRGB", () => {
    const out = toOutputSamples(solid(2, 2, sRgbRed), { space: "srgb", bitDepth: 8, sharpening: "off" });
    expect(Array.from(out.slice(0, 3))).toEqual([255, 0, 0]);
  });

  it("places sRGB red inside the Display P3 gamut", () => {
    const out = toOutputSamples(solid(1, 1, sRgbRed), { space: "displayP3", bitDepth: 8, sharpening: "off" });
    const p3 = applyMat3(conversionMatrix("srgb", "displayP3"), [1, 0, 0]);
    expect(out[0]).toBe(Math.round(encodeOutput("displayP3", p3[0]) * 255));
    expect(out[0]).toBeLessThan(255);
    expect(out[1]).toBeGreaterThan(0);
  });

  it("writes 16-bit samples", () => {
    const out = toOutputSamples(solid(1, 1, [0.18, 0.18, 0.18]), { space: "srgb", bitDepth: 16, sharpening: "off" });
    expect(out).toBeInstanceOf(Uint16Array);
    expect(out[0]).toBe(Math.round(encodeOutput("srgb", 0.18) * 65535));
  });

  it("leaves flat areas alone when sharpening", () => {
    const flat = toOutputSamples(solid(16, 16, [0.2, 0.2, 0.2]), { space: "srgb", bitDepth: 8, sharpening: "high" });
    const ref = toOutputSamples(solid(16, 16, [0.2, 0.2, 0.2]), { space: "srgb", bitDepth: 8, sharpening: "off" });
    expect(Array.from(flat)).toEqual(Array.from(ref));
  });

  it("increases edge contrast when sharpening", () => {
    const img = createImage(16, 1);
    for (let x = 0; x < 16; x++) {
      const v = x < 8 ? 0.1 : 0.5;
      img.data.set([v, v, v, 1], x * 4);
    }
    const off = toOutputSamples(img, { space: "srgb", bitDepth: 8, sharpening: "off" });
    const on = toOutputSamples(img, { space: "srgb", bitDepth: 8, sharpening: "standard" });
    expect(on[7 * 3]).toBeLessThan(off[7 * 3]);
    expect(on[8 * 3]).toBeGreaterThan(off[8 * 3]);
  });

  it("blends a watermark by its coverage", () => {
    const mask = new Float32Array([0, 0.5, 1]);
    const out = toOutputSamples(solid(3, 1, [0, 0, 0]), {
      space: "srgb",
      bitDepth: 8,
      sharpening: "off",
      watermark: { mask, color: [1, 1, 1] },
    });
    expect([out[0], out[3], out[6]]).toEqual([0, 128, 255]);
  });
});
