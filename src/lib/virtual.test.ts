import { describe, expect, it } from "vitest";
import { scrollToShow, visibleRange } from "./virtual";

describe("visibleRange", () => {
  it("covers the visible items plus overscan, clamped to the list", () => {
    // Items of 100 px from 8 px on; the view shows 250–650.
    expect(visibleRange(250, 400, 100, 1000, 0, 8)).toEqual([2, 7]);
    expect(visibleRange(250, 400, 100, 1000, 2, 8)).toEqual([0, 9]);
    expect(visibleRange(0, 400, 100, 3, 2)).toEqual([0, 2]);
    expect(visibleRange(99_000, 400, 100, 1000, 1)).toEqual([989, 995]);
    expect(visibleRange(99_800, 400, 100, 1000, 1)).toEqual([997, 999]);
  });

  it("gives an empty range for an empty list or a view past its end", () => {
    expect(visibleRange(0, 400, 100, 0, 2)).toEqual([0, -1]);
    expect(visibleRange(500_000, 400, 100, 10, 2)).toEqual([0, -1]);
  });
});

describe("scrollToShow", () => {
  it("scrolls as little as needed and not at all for a visible item", () => {
    expect(scrollToShow(500, 300, 520, 620)).toBe(500);
    expect(scrollToShow(500, 300, 400, 500)).toBe(400);
    expect(scrollToShow(500, 300, 750, 850)).toBe(550);
  });
});
