import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { HDR_MAX_SIZE, HDR_PIXEL_BUDGET, hdrDecodeSize } from "./hdrMerge";

describe("HDR decode size", () => {
  it("keeps all exposures together within the pixel budget, and each within the size limit", () => {
    const photo = { width: 6000, height: 4000 };
    for (const count of [2, 3, 5, 9]) {
      const long = hdrDecodeSize(photo, count);
      expect(long).toBeLessThanOrEqual(HDR_MAX_SIZE);
      expect(count * long * ((long * 4000) / 6000)).toBeLessThanOrEqual(HDR_PIXEL_BUDGET);
    }
    expect(hdrDecodeSize(photo, 2)).toBe(HDR_MAX_SIZE);
    expect(hdrDecodeSize(photo, 9)).toBeLessThan(2500);
    // Small photos are not enlarged.
    expect(hdrDecodeSize({ width: 600, height: 400 }, 3)).toBe(600);
  });
});
