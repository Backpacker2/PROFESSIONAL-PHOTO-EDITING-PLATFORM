import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectFileType } from "./fileTypes";
import { expandFolder } from "./importPhotos";
import { exifNumber, exifText, readMetadata, sha256Hex } from "./metadata";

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

describe("file type detection (robustness)", () => {
  it("does not treat built-in object property names as RAW extensions", () => {
    const bytes = new Uint8Array(4096);
    expect(detectFileType(bytes, "photo.constructor")).toBeNull();
    expect(detectFileType(bytes, "photo.__proto__")).toBeNull();
  });
});

describe("folder templates", () => {
  it("expands date patterns that contain slashes into subfolders", () => {
    const date = Date.UTC(2024, 5, 9, 12, 0, 0);
    expect(expandFolder("{date:YYYY/MM}", date)).toBe("2024/06");
    expect(expandFolder("Shoots/{date:YYYY}/{date:MM-DD} Wedding", date)).toBe("Shoots/2024/06-09 Wedding");
    // ".." can never climb out of the catalog's folder tree.
    expect(expandFolder("a/../b", date)).toBe("a/untitled/b");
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

  it("stores capture dates independently of the computer's time zone", async () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const utc = (await readMetadata(raw("canon-5d-mark-ii.cr2"), "raw", "cr2")).captureDate;
      process.env.TZ = "Asia/Tokyo";
      const tokyo = (await readMetadata(raw("canon-5d-mark-ii.cr2"), "raw", "cr2")).captureDate;
      expect(utc).toBeDefined();
      expect(tokyo).toBe(utc);
    } finally {
      process.env.TZ = original;
    }
  });
});

describe("JPEG metadata (committed fixtures)", () => {
  const dir = path.resolve(__dirname, "../../../tests/fixtures/images");

  it("reads rationals stored as [numerator, denominator] pairs as numbers", async () => {
    // This fixture stores FNumber/ExposureTime as SHORT pairs, as some writers do.
    const m = await readMetadata(new Uint8Array(readFileSync(path.join(dir, "gradient-a.jpg"))), "jpeg");
    expect(m.make).toBe("TestCam");
    expect(m.model).toBe("Model A");
    expect(m.iso).toBe(200);
    expect(m.aperture).toBeCloseTo(2.8);
    expect(m.shutter).toBeCloseTo(1 / 250);
    expect(m.captureDate).toBe(Date.UTC(2024, 5, 15, 14, 30, 0));
  });
});

describe("metadata value validation", () => {
  it("accepts numbers and rational pairs and rejects everything else", () => {
    expect(exifNumber(2.8)).toBe(2.8);
    expect(exifNumber([28, 10])).toBeCloseTo(2.8);
    expect(exifNumber(new Uint16Array([1, 250]))).toBeCloseTo(0.004);
    expect(exifNumber([1, 0])).toBeUndefined();
    expect(exifNumber("2.8")).toBeUndefined();
    expect(exifNumber(NaN)).toBeUndefined();
    expect(exifNumber({ valueOf: () => 3 })).toBeUndefined();
  });

  it("keeps only real text", () => {
    expect(exifText("  Canon\0\0")).toBe("Canon");
    expect(exifText({ lang: "x-default", value: "Title" })).toBe("Title");
    expect(exifText(42)).toBeUndefined();
    expect(exifText("   ")).toBeUndefined();
  });
});
