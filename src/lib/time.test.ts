import { describe, expect, it } from "vitest";
import { localFieldsAsUtc, parseWallClock } from "./time";

describe("wall-clock capture times", () => {
  it("parses EXIF and XMP forms to the same value, ignoring offsets", () => {
    const expected = Date.UTC(2024, 5, 9, 12, 0, 0);
    expect(parseWallClock("2024:06:09 12:00:00")).toBe(expected);
    expect(parseWallClock("2024-06-09T12:00:00")).toBe(expected);
    expect(parseWallClock("2024-06-09T12:00")).toBe(expected);
    expect(parseWallClock("2024-06-09T12:00:00+02:00")).toBe(expected);
    expect(parseWallClock("2024-06-09T12:00:00.5Z")).toBe(expected + 500);
    expect(parseWallClock("2024-06-09")).toBe(Date.UTC(2024, 5, 9));
    expect(parseWallClock("0000:00:00 00:00:00")).toBeUndefined();
    expect(parseWallClock("garbage")).toBeUndefined();
    expect(parseWallClock("2024:02:31 12:00:00")).toBeUndefined();
    expect(parseWallClock("2024:06:09 25:61:00")).toBeUndefined();
    expect(parseWallClock("2024:02:29 23:59:59")).toBe(Date.UTC(2024, 1, 29, 23, 59, 59));
  });

  it("re-encodes local Date fields as UTC whatever the time zone", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "America/Los_Angeles";
      const la = localFieldsAsUtc(new Date(2024, 5, 9, 12, 0, 0));
      process.env.TZ = "Asia/Tokyo";
      const tokyo = localFieldsAsUtc(new Date(2024, 5, 9, 12, 0, 0));
      expect(la).toBe(Date.UTC(2024, 5, 9, 12, 0, 0));
      expect(tokyo).toBe(la);
    } finally {
      process.env.TZ = original;
    }
  });
});
