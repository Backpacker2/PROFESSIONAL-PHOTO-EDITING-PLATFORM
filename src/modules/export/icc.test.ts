import { describe, expect, it } from "vitest";
import { applyMat3 } from "@/modules/develop/color";
import { encodeOutput, iccProfile, pcsMatrix, type OutputSpace } from "./icc";

const SPACES: OutputSpace[] = ["srgb", "displayP3", "adobeRgb"];

function readTags(p: Uint8Array) {
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const tags = new Map<string, { offset: number; size: number }>();
  const count = v.getUint32(128);
  for (let i = 0; i < count; i++) {
    const at = 132 + i * 12;
    const sig = String.fromCharCode(...p.subarray(at, at + 4));
    tags.set(sig, { offset: v.getUint32(at + 4), size: v.getUint32(at + 8) });
  }
  const xyz = (sig: string) => {
    const t = tags.get(sig)!;
    return [0, 1, 2].map((i) => v.getInt32(t.offset + 8 + i * 4) / 65536);
  };
  return { v, tags, xyz };
}

describe("ICC profiles", () => {
  it.each(SPACES)("%s: valid header, aligned in-bounds tags", (space) => {
    const p = iccProfile(space);
    const { v, tags } = readTags(p);
    expect(v.getUint32(0)).toBe(p.length);
    expect(String.fromCharCode(...p.subarray(36, 40))).toBe("acsp");
    expect(String.fromCharCode(...p.subarray(12, 24))).toBe("mntrRGB XYZ ");
    for (const sig of ["desc", "cprt", "wtpt", "rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC"]) {
      const t = tags.get(sig)!;
      expect(t, sig).toBeDefined();
      expect(t.offset % 4).toBe(0);
      expect(t.offset + t.size).toBeLessThanOrEqual(p.length);
    }
  });

  it.each(SPACES)("%s: colorants add up to the D50 white", (space) => {
    const { xyz } = readTags(iccProfile(space));
    const [r, g, b] = [xyz("rXYZ"), xyz("gXYZ"), xyz("bXYZ")];
    const white = [0, 1, 2].map((i) => r[i] + g[i] + b[i]);
    expect(white[0]).toBeCloseTo(0.9642, 3);
    expect(white[1]).toBeCloseTo(1, 3);
    expect(white[2]).toBeCloseTo(0.8249, 3);
  });

  it("matches the published D50 sRGB colorants", () => {
    // Values from the sRGB IEC 61966-2.1 profile (Bradford-adapted).
    const m = pcsMatrix("srgb");
    expect(m[0]).toBeCloseTo(0.4361, 3);
    expect(m[3]).toBeCloseTo(0.2225, 3);
    expect(m[7]).toBeCloseTo(0.0971, 3);
    expect(applyMat3(m, [1, 1, 1])[1]).toBeCloseTo(1, 4);
  });

  it("encodes with the transfer curve of each space", () => {
    expect(encodeOutput("srgb", 0.5)).toBeCloseTo(0.7354, 4);
    expect(encodeOutput("displayP3", 0.5)).toBeCloseTo(0.7354, 4);
    expect(encodeOutput("adobeRgb", 0.5)).toBeCloseTo(Math.pow(0.5, 256 / 563), 6);
    expect(encodeOutput("srgb", -1)).toBe(0);
    expect(encodeOutput("srgb", 2)).toBeCloseTo(1, 10);
  });
});
