import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectFileType } from "./fileTypes";
import { readMetadata, sha256Hex } from "./metadata";

const RAW_DIR = path.resolve(__dirname, "../../../tests/fixtures/raw");
const hasFixtures = existsSync(path.join(RAW_DIR, "canon-eos-m50.cr3"));
const raw = (name: string) => new Uint8Array(readFileSync(path.join(RAW_DIR, name)));

describe("file type detection", () => {
  it("detects common formats by content", () => {
    expect(detectFileType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "x.bin")?.kind).toBe("jpeg");
    expect(detectFileType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "x")?.kind).toBe("png");
    expect(detectFileType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "), "x")?.kind).toBe("webp");
    expect(detectFileType(new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0]), "scan.tif")?.kind).toBe("tiff");
    expect(detectFileType(new Uint8Array([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0, 0]), "x.dng")?.rawFormat).toBe("dng");
  });

  it("rejects files whose content is not an image, whatever the extension", () => {
    expect(detectFileType(new TextEncoder().encode("<html>hello</html>"), "photo.jpg")).toBeNull();
    expect(detectFileType(new TextEncoder().encode("%PDF-1.7"), "photo.png")).toBeNull();
  });
});

describe("hashing", () => {
  it("computes SHA-256", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe.skipIf(!hasFixtures)("real RAW files (run `npm run fixtures` first)", () => {
  it("detects CR2, CR3, ARW and NEF", () => {
    expect(detectFileType(raw("canon-5d-mark-ii.cr2"), "a.cr2")?.rawFormat).toBe("cr2");
    expect(detectFileType(raw("canon-eos-m50.cr3"), "a.cr3")?.rawFormat).toBe("cr3");
    expect(detectFileType(raw("sony.arw"), "a.arw")?.rawFormat).toBe("arw");
    expect(detectFileType(raw("nikon-iss030.nef"), "a.nef")?.rawFormat).toBe("nef");
  });

  it("reads Canon CR3 metadata with the built-in ISO-BMFF reader", async () => {
    const m = await readMetadata(raw("canon-eos-m50.cr3"), "raw", "cr3");
    expect(m.make).toBe("Canon");
    expect(m.model).toMatch(/EOS M50/);
    expect(m.iso).toBeGreaterThan(0);
    expect(m.aperture).toBeGreaterThan(0);
    expect(m.shutter).toBeGreaterThan(0);
    expect(m.captureDate).toBeGreaterThan(Date.UTC(2018, 0, 1));
  });

  it("reads CR2, ARW and NEF metadata", async () => {
    const cr2 = await readMetadata(raw("canon-5d-mark-ii.cr2"), "raw", "cr2");
    expect(cr2).toMatchObject({ make: "Canon", model: "Canon EOS 5D Mark II", iso: 3200, aperture: 1.2, focalLength: 50 });
    const arw = await readMetadata(raw("sony.arw"), "raw", "arw");
    expect(arw).toMatchObject({ make: "SONY", model: "ILME-FX30", iso: 800, lens: "E 18-135mm F3.5-5.6 OSS" });
    const nef = await readMetadata(raw("nikon-iss030.nef"), "raw", "nef");
    expect(nef).toMatchObject({ model: "NIKON D3S", iso: 3200 });
  });
});
