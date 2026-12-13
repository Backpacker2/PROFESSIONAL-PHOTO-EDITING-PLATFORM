import { describe, expect, it } from "vitest";
import { detailPixelLimit, MAX_DETAIL_PIXELS } from "./DetailView";

describe("full-resolution detail memory limit", () => {
  it("lets a decoded source take at most an eighth of the device's memory", () => {
    // 16 bytes a pixel: 8 GiB allows 67 MP, capped at 50 MP; 4 GiB 33.5 MP; 2 GiB 16.7 MP.
    expect(detailPixelLimit(8, false)).toBe(MAX_DETAIL_PIXELS);
    expect(detailPixelLimit(4, false)).toBe(33_554_432);
    expect(detailPixelLimit(2, false)).toBe(16_777_216);
    expect(detailPixelLimit(0.5, true)).toBe(4_194_304);
  });

  it("counts phones and tablets as 2 GiB and other devices as 8 GiB when the browser does not tell", () => {
    expect(detailPixelLimit(undefined, true)).toBe(16_777_216); // a 24 MP photo gets no detail
    expect(detailPixelLimit(undefined, false)).toBe(MAX_DETAIL_PIXELS);
  });
});
