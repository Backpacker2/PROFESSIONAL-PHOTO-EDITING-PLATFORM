import { readFileSync } from "node:fs";
import path from "node:path";
import exifr from "exifr";
import { unzlibSync } from "fflate";
import * as UTIF from "utif";
import { describe, expect, it } from "vitest";
import { encodePng, encodeTiff, withJpegMetadata, withWebpMetadata, type EmbeddedMetadata } from "./containers";
import { iccProfile } from "./icc";
import { exifIfd, xmpPacket } from "./metadata";
import type { PhotoMetadata } from "@/modules/catalog/types";

const FIXTURES = path.resolve(__dirname, "../../../tests/fixtures/images");
const fixture = (name: string) => new Uint8Array(readFileSync(path.join(FIXTURES, name)));

const PHOTO: PhotoMetadata = {
  make: "TestCam",
  model: "Model A",
  lens: "50mm F1.8",
  iso: 400,
  aperture: 2.8,
  shutter: 1 / 250,
  focalLength: 50,
  captureDate: Date.UTC(2024, 5, 15, 14, 30, 5),
  artist: "Jane Doe",
  copyright: "© 2024 Jane Doe",
  gps: { latitude: 52.0907, longitude: -5.1214 },
  keywords: ["beach", "sunset & sea"],
  title: "Evening <light>",
};

function metaFor(mode: Parameters<typeof exifIfd>[1], width = 4, height = 3): EmbeddedMetadata {
  return {
    icc: iccProfile("displayP3"),
    exif: exifIfd({ metadata: PHOTO, width, height, software: "Photo Editing Platform", isSrgb: false }, mode),
    xmp: xmpPacket(PHOTO, mode),
  };
}

function rgb8(width: number, height: number): Uint8Array {
  const s = new Uint8Array(width * height * 3);
  for (let i = 0; i < s.length; i++) s[i] = (i * 37) & 0xff;
  return s;
}

function rgb16(width: number, height: number): Uint16Array {
  const s = new Uint16Array(width * height * 3);
  for (let i = 0; i < s.length; i++) s[i] = (i * 4099) & 0xffff;
  return s;
}

/** exifr returns XMP text without decoding XML entities; decode them for comparison. */
const unescapeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]!);

async function parseAll(bytes: Uint8Array) {
  return exifr.parse(bytes, { tiff: true, exif: true, gps: true, xmp: true, icc: true, translateValues: false, reviveValues: true, mergeOutput: true });
}

describe("EXIF / XMP round trip (JPEG)", () => {
  it("writes camera, exposure, dates, copyright, GPS, XMP and ICC", async () => {
    const out = withJpegMetadata(fixture("gradient-a.jpg"), metaFor("all"));
    const m = await parseAll(out);
    expect(m.Make).toBe("TestCam");
    expect(m.Model).toBe("Model A");
    expect(m.LensModel).toBe("50mm F1.8");
    expect(m.ISO).toBe(400);
    expect(m.FNumber).toBeCloseTo(2.8);
    expect(m.ExposureTime).toBeCloseTo(1 / 250);
    expect(m.FocalLength).toBe(50);
    expect(m.Artist).toBe("Jane Doe");
    // Written as UTF-8, as ExifTool and Lightroom do, so "©" survives.
    expect(m.Copyright).toBe("© 2024 Jane Doe");
    expect(m.DateTimeOriginal.getFullYear()).toBe(2024);
    expect(m.DateTimeOriginal.getHours()).toBe(14);
    expect(m.latitude).toBeCloseTo(52.0907, 4);
    expect(m.longitude).toBeCloseTo(-5.1214, 4);
    expect(m.Orientation).toBe(1);
    expect(m.subject.map(unescapeXml)).toEqual(["beach", "sunset & sea"]);
    expect(unescapeXml(String(m.title?.value ?? m.title))).toBe("Evening <light>");
    expect(String(m.rights?.value ?? m.rights)).toBe("© 2024 Jane Doe");
    expect(m.ProfileDescription).toBe("Display P3");
    // The original image data is untouched after the new segments.
    const original = fixture("gradient-a.jpg");
    expect(out.subarray(out.length - 1000)).toEqual(original.subarray(original.length - 1000));
  });

  it("leaves out location and camera data when asked", async () => {
    const noLocation = await parseAll(withJpegMetadata(fixture("gradient-a.jpg"), metaFor("noLocation")));
    expect(noLocation.latitude).toBeUndefined();
    expect(noLocation.Make).toBe("TestCam");

    const copyright = await parseAll(withJpegMetadata(fixture("gradient-a.jpg"), metaFor("copyright")));
    expect(copyright.Artist).toBe("Jane Doe");
    expect(copyright.Make).toBeUndefined();
    expect(copyright.ISO).toBeUndefined();
    expect(copyright.subject).toBeUndefined();

    const none = withJpegMetadata(fixture("gradient-a.jpg"), { exif: exifIfd({ metadata: PHOTO, width: 1, height: 1, software: "x", isSrgb: true }, "none"), xmp: xmpPacket(PHOTO, "none") });
    const parsed = await exifr.parse(none, { tiff: true, exif: true, xmp: true });
    // The fixture's own EXIF is removed too: "none" really means none.
    expect(parsed?.Make).toBeUndefined();
  });
});

describe("PNG encoder", () => {
  function decodePng(png: Uint8Array) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    let at = 8;
    const idat: Uint8Array[] = [];
    let width = 0;
    let height = 0;
    let depth = 0;
    let colourType = 0;
    const types: string[] = [];
    while (at < png.length) {
      const len = view.getUint32(at);
      const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
      types.push(type);
      const data = png.subarray(at + 8, at + 8 + len);
      if (type === "IHDR") {
        width = view.getUint32(at + 8);
        height = view.getUint32(at + 12);
        depth = png[at + 16];
        colourType = png[at + 17];
      }
      if (type === "IDAT") idat.push(data);
      at += 12 + len;
    }
    const raw = unzlibSync(new Uint8Array(idat.flatMap((d) => [...d])));
    const bpp = (colourType === 6 ? 4 : 3) * (depth / 8);
    const rowBytes = width * bpp;
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      const type = raw[y * (rowBytes + 1)];
      for (let i = 0; i < rowBytes; i++) {
        const x = raw[y * (rowBytes + 1) + 1 + i];
        const a = i >= bpp ? out[y * rowBytes + i - bpp] : 0;
        const b = y > 0 ? out[(y - 1) * rowBytes + i] : 0;
        const c = y > 0 && i >= bpp ? out[(y - 1) * rowBytes + i - bpp] : 0;
        let p = 0;
        if (type === 1) p = a;
        else if (type === 2) p = b;
        else if (type === 3) p = (a + b) >> 1;
        else if (type === 4) {
          const q = a + b - c;
          const pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
          p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        out[y * rowBytes + i] = (x + p) & 0xff;
      }
    }
    return { width, height, depth, colourType, bytes: out, types };
  }

  it("round-trips 8-bit pixels with metadata chunks", async () => {
    const samples = rgb8(7, 5);
    const png = encodePng(samples, 7, 5, metaFor("all", 7, 5));
    const d = decodePng(png);
    expect([d.width, d.height, d.depth, d.colourType]).toEqual([7, 5, 8, 2]);
    expect(d.bytes).toEqual(samples);
    expect(d.types).toEqual(["IHDR", "iCCP", "eXIf", "iTXt", "IDAT", "IEND"]);
    const m = await parseAll(png);
    expect(m.ProfileDescription).toBe("Display P3");
    expect(m.subject.map(unescapeXml)).toEqual(["beach", "sunset & sea"]);
  });

  it("round-trips 16-bit pixels (big-endian)", () => {
    const samples = rgb16(6, 4);
    const d = decodePng(encodePng(samples, 6, 4, {}));
    expect(d.depth).toBe(16);
    const back = new Uint16Array(samples.length);
    for (let i = 0; i < back.length; i++) back[i] = (d.bytes[i * 2] << 8) | d.bytes[i * 2 + 1];
    expect(back).toEqual(samples);
  });

  it("writes RGBA samples as colour type 6 (transparency)", () => {
    const samples = new Uint8Array(5 * 3 * 4).map((_, i) => (i * 37) % 256);
    const d = decodePng(encodePng(samples, 5, 3, {}));
    expect([d.depth, d.colourType]).toEqual([8, 6]);
    expect(d.bytes).toEqual(samples);
    expect(() => encodePng(new Uint8Array(5 * 3 * 2), 5, 3, {})).toThrow(/Sample count/);
  });
});

describe("TIFF encoder", () => {
  it.each([8, 16])("round-trips %i-bit pixels and metadata", async (depth) => {
    const samples = depth === 8 ? rgb8(9, 4) : rgb16(9, 4);
    const tiff = encodeTiff(samples, 9, 4, metaFor("all", 9, 4));
    const buffer = tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength) as ArrayBuffer;
    const [ifd] = UTIF.decode(buffer);
    UTIF.decodeImage(buffer, ifd);
    expect([ifd.width, ifd.height]).toEqual([9, 4]);
    const data = ifd.data as Uint8Array;
    if (depth === 8) expect(Array.from(data.subarray(0, samples.length))).toEqual(Array.from(samples));
    // UTIF converts 16-bit samples to little-endian on decode.
    else for (let i = 0; i < samples.length; i++) expect(data[i * 2] | (data[i * 2 + 1] << 8)).toBe(samples[i]);
    const m = await parseAll(tiff);
    expect(m.Make).toBe("TestCam");
    expect(m.ISO).toBe(400);
    expect(m.latitude).toBeCloseTo(52.0907, 4);
    expect(m.ProfileDescription).toBe("Display P3");
  });

  it("writes RGBA samples with an unassociated alpha extra sample", () => {
    const samples = new Uint8Array(4 * 2 * 4).map((_, i) => (i * 53) % 256);
    const tiff = encodeTiff(samples, 4, 2, {});
    const buffer = tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength) as ArrayBuffer;
    const [ifd] = UTIF.decode(buffer);
    UTIF.decodeImage(buffer, ifd);
    expect(ifd.t277).toEqual([4]);
    expect(ifd.t258).toEqual([8, 8, 8, 8]);
    expect(ifd.t338).toEqual([2]);
    expect(Array.from((ifd.data as Uint8Array).subarray(0, samples.length))).toEqual(Array.from(samples));
  });
});

describe("WebP metadata", () => {
  function chunks(webp: Uint8Array) {
    const view = new DataView(webp.buffer, webp.byteOffset, webp.byteLength);
    const list: Array<{ fourcc: string; size: number; at: number }> = [];
    expect(view.getUint32(4, true)).toBe(webp.length - 8);
    for (let at = 12; at < webp.length; ) {
      const size = view.getUint32(at + 4, true);
      list.push({ fourcc: String.fromCharCode(...webp.subarray(at, at + 4)), size, at });
      at += 8 + size + (size % 2);
    }
    return list;
  }

  it.each(["small-lossy.webp", "small-lossless.webp"])("%s becomes an extended WebP with ICCP, EXIF and XMP", (name) => {
    const input = fixture(name);
    const out = withWebpMetadata(input, 60, 40, metaFor("all", 60, 40));
    const list = chunks(out);
    expect(list.map((c) => c.fourcc)).toEqual(["VP8X", list[2].fourcc === "ALPH" ? "ICCP" : "ICCP", ...list.slice(2, -2).map((c) => c.fourcc), "EXIF", "XMP "]);
    const vp8x = list[0];
    expect(out[vp8x.at + 8] & 0x2c).toBe(0x2c); // ICC, EXIF and XMP flags
    const w = out[vp8x.at + 12] | (out[vp8x.at + 13] << 8) | (out[vp8x.at + 14] << 16);
    expect(w + 1).toBe(60);
    // The image bitstream is copied unchanged.
    const original = chunks(input).find((c) => c.fourcc.startsWith("VP8"))!;
    const copied = list.find((c) => c.fourcc === original.fourcc)!;
    expect(out.subarray(copied.at, copied.at + 8 + copied.size)).toEqual(input.subarray(original.at, original.at + 8 + original.size));
  });
});
