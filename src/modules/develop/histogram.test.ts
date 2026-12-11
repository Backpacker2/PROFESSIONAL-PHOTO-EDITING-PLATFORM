import { describe, expect, it } from "vitest";
import { computeHistogram } from "./histogram";

function rgba(pixels: Array<[number, number, number]>): Uint8ClampedArray {
  return new Uint8ClampedArray(pixels.flatMap(([r, g, b]) => [r, g, b, 255]));
}

describe("histogram", () => {
  it("counts each channel and Rec.709 luminance", () => {
    const h = computeHistogram(rgba([[10, 20, 30], [10, 200, 30], [255, 255, 255]]));
    expect(h.pixels).toBe(3);
    expect(h.red[10]).toBe(2);
    expect(h.green[20]).toBe(1);
    expect(h.green[200]).toBe(1);
    expect(h.blue[30]).toBe(2);
    expect(h.luminance[255]).toBe(1);
    expect(h.luminance[Math.round(0.2126 * 10 + 0.7152 * 20 + 0.0722 * 30)]).toBe(1);
  });

  it("reports clipping per channel", () => {
    const h = computeHistogram(rgba([[0, 50, 50], [50, 50, 50], [50, 255, 50], [50, 50, 50]]));
    expect(h.shadowClipping).toBe(0.25);
    expect(h.highlightClipping).toBe(0.25);
  });

  it("samples every n-th pixel and handles empty input", () => {
    const data = rgba(Array.from({ length: 10 }, (_, i): [number, number, number] => [i, i, i]));
    expect(computeHistogram(data, 2).pixels).toBe(5);
    expect(computeHistogram(new Uint8ClampedArray(0)).pixels).toBe(0);
    expect(computeHistogram(new Uint8ClampedArray(0)).shadowClipping).toBe(0);
  });
});
