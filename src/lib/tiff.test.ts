import { describe, expect, it } from "vitest";
import { readTiff } from "./tiff";

/** Little-endian TIFF whose IFD0 has one SubIFD tag listing `pointers` offsets to one tiny IFD. */
function tiffWithSubIfdPointers(pointers: number): Uint8Array {
  const ifd0 = 8;
  const leaf = ifd0 + 2 + 12 + 4;
  const array = leaf + 2 + 4;
  const bytes = new Uint8Array(array + pointers * 4);
  const view = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 42, 0]);
  view.setUint32(4, ifd0, true);
  view.setUint16(ifd0, 1, true);
  view.setUint16(ifd0 + 2, 330, true); // SubIFDs
  view.setUint16(ifd0 + 4, 4, true); // LONG
  view.setUint32(ifd0 + 6, pointers, true);
  view.setUint32(ifd0 + 10, array, true);
  view.setUint16(leaf, 0, true); // empty IFD, no next
  for (let i = 0; i < pointers; i++) view.setUint32(array + i * 4, leaf, true);
  return bytes;
}

describe("TIFF reader", () => {
  it("stays fast and bounded with huge SubIFD pointer lists", () => {
    const bytes = tiffWithSubIfdPointers(2_000_000);
    const start = performance.now();
    const tiff = readTiff(bytes);
    expect(performance.now() - start).toBeLessThan(200);
    expect(tiff.ifds.length).toBe(2); // IFD0 + the shared leaf, visited once
  });
});
