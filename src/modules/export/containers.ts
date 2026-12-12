import { zlibSync } from "fflate";
import { TIFF_BYTE, TIFF_LONG, TIFF_RATIONAL, TIFF_SHORT, TIFF_UNDEFINED, writeTiff, type IfdSpec } from "@/lib/tiffWriter";

/**
 * File containers for export. JPEG and WebP pixels are encoded by the browser; this module
 * adds the ICC profile, EXIF and XMP to them. PNG and TIFF are written completely here
 * because browsers cannot encode 16-bit images.
 */

export interface EmbeddedMetadata {
  icc?: Uint8Array;
  /** EXIF as an IFD tree (see metadata.ts). */
  exif?: IfdSpec | null;
  xmp?: string | null;
}

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const utf8 = (s: string) => new TextEncoder().encode(s);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---------------------------------------------------------------- JPEG

function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  if (payload.length + 2 > 0xffff) throw new Error("JPEG metadata segment too large.");
  const out = new Uint8Array(4 + payload.length);
  out[0] = 0xff;
  out[1] = marker;
  out[2] = (payload.length + 2) >> 8;
  out[3] = (payload.length + 2) & 0xff;
  out.set(payload, 4);
  return out;
}

/** Inserts EXIF (APP1), XMP (APP1) and ICC (APP2, split as needed) after SOI/JFIF. */
export function withJpegMetadata(jpeg: Uint8Array, meta: EmbeddedMetadata): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("Not a JPEG file.");
  // Keep APP0 (JFIF) first; drop any APP1/APP2 the encoder may have written.
  let at = 2;
  const keepFirst: Uint8Array[] = [];
  const rest: Uint8Array[] = [];
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] >= 0xe0 && jpeg[at + 1] <= 0xef) {
    const length = (jpeg[at + 2] << 8) | jpeg[at + 3];
    const segment = jpeg.subarray(at, at + 2 + length);
    if (jpeg[at + 1] === 0xe0) keepFirst.push(segment);
    else if (jpeg[at + 1] !== 0xe1 && jpeg[at + 1] !== 0xe2) rest.push(segment);
    at += 2 + length;
  }
  const added: Uint8Array[] = [];
  if (meta.exif) added.push(jpegSegment(0xe1, concat([ascii("Exif\0\0"), writeTiff(meta.exif)])));
  if (meta.xmp) added.push(jpegSegment(0xe1, concat([ascii("http://ns.adobe.com/xap/1.0/\0"), utf8(meta.xmp)])));
  if (meta.icc) {
    const chunkSize = 65519 - 14;
    const count = Math.ceil(meta.icc.length / chunkSize);
    for (let i = 0; i < count; i++) {
      const head = concat([ascii("ICC_PROFILE\0"), Uint8Array.from([i + 1, count])]);
      added.push(jpegSegment(0xe2, concat([head, meta.icc.subarray(i * chunkSize, (i + 1) * chunkSize)])));
    }
  }
  return concat([jpeg.subarray(0, 2), ...keepFirst, ...added, ...rest, jpeg.subarray(at)]);
}

// ---------------------------------------------------------------- WebP

function riffChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + (data.length % 2));
  out.set(ascii(fourcc), 0);
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

/** Rewrites a simple or extended WebP as extended (VP8X) with ICCP, EXIF and XMP chunks. */
export function withWebpMetadata(webp: Uint8Array, width: number, height: number, meta: EmbeddedMetadata): Uint8Array {
  const view = new DataView(webp.buffer, webp.byteOffset, webp.byteLength);
  const tag = (at: number) => String.fromCharCode(...webp.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") throw new Error("Not a WebP file.");
  const image: Uint8Array[] = [];
  let alpha = false;
  for (let at = 12; at + 8 <= webp.length; ) {
    const fourcc = tag(at);
    const size = view.getUint32(at + 4, true);
    const end = at + 8 + size + (size % 2);
    if (end > webp.length) throw new Error("Truncated WebP chunk.");
    if (fourcc === "ALPH") alpha = true;
    // VP8L header: the alpha_is_used bit follows the 14-bit width and height fields.
    if (fourcc === "VP8L" && size >= 5) alpha ||= ((view.getUint32(at + 9, true) >>> 28) & 1) === 1;
    if (fourcc === "VP8X") alpha ||= (webp[at + 8] & 0x10) !== 0;
    if (fourcc === "VP8 " || fourcc === "VP8L" || fourcc === "ALPH") image.push(webp.subarray(at, end));
    at = end;
  }
  const vp8x = new Uint8Array(10);
  vp8x[0] = (meta.icc ? 0x20 : 0) | (alpha ? 0x10 : 0) | (meta.exif ? 0x08 : 0) | (meta.xmp ? 0x04 : 0);
  const w = width - 1;
  const h = height - 1;
  vp8x.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 4);
  // ALPH must precede the VP8 bitstream; keep the encoder's order otherwise.
  const chunks = [riffChunk("VP8X", vp8x)];
  if (meta.icc) chunks.push(riffChunk("ICCP", meta.icc));
  chunks.push(...image);
  if (meta.exif) chunks.push(riffChunk("EXIF", writeTiff(meta.exif)));
  if (meta.xmp) chunks.push(riffChunk("XMP ", utf8(meta.xmp)));
  const body = concat(chunks);
  const header = new Uint8Array(12);
  header.set(ascii("RIFF"), 0);
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  header.set(ascii("WEBP"), 8);
  return concat([header, body]);
}

// ---------------------------------------------------------------- PNG

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Number of interleaved channels: 3 (RGB) or 4 (RGB + straight alpha). */
function channelCount(samples: Uint8Array | Uint16Array, width: number, height: number): 3 | 4 {
  const pixels = width * height;
  if (samples.length === pixels * 3) return 3;
  if (samples.length === pixels * 4) return 4;
  throw new Error("Sample count does not match the image size.");
}

/** Pixel rows → filtered scanlines (per-row filter choice by minimum absolute sum). */
function filterRows(raw: Uint8Array, rowBytes: number, height: number, bpp: number): Uint8Array {
  const out = new Uint8Array((rowBytes + 1) * height);
  const candidate = new Uint8Array(rowBytes);
  const best = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * rowBytes, (y + 1) * rowBytes);
    const prev = y > 0 ? raw.subarray((y - 1) * rowBytes, y * rowBytes) : null;
    let bestType = 0;
    let bestScore = Infinity;
    for (let type = 0; type <= 4; type++) {
      let score = 0;
      for (let i = 0; i < rowBytes; i++) {
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= bpp ? prev[i - bpp] : 0;
        let predictor = 0;
        if (type === 1) predictor = a;
        else if (type === 2) predictor = b;
        else if (type === 3) predictor = (a + b) >> 1;
        else if (type === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const v = (row[i] - predictor) & 0xff;
        candidate[i] = v;
        score += v < 128 ? v : 256 - v;
        if (score >= bestScore) break;
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = type;
        best.set(candidate);
      }
    }
    out[y * (rowBytes + 1)] = bestType;
    out.set(best, y * (rowBytes + 1) + 1);
  }
  return out;
}

/** Interleaved samples (Uint8Array for 8-bit, Uint16Array for 16-bit) → big-endian bytes. */
function sampleBytes(samples: Uint8Array | Uint16Array): Uint8Array {
  if (samples instanceof Uint8Array) return samples;
  const out = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    out[i * 2] = samples[i] >> 8;
    out[i * 2 + 1] = samples[i] & 0xff;
  }
  return out;
}

/** Encodes interleaved RGB or RGBA samples as PNG (8 or 16 bits per channel). */
export function encodePng(samples: Uint8Array | Uint16Array, width: number, height: number, meta: EmbeddedMetadata): Uint8Array {
  const depth = samples instanceof Uint16Array ? 16 : 8;
  const channels = channelCount(samples, width, height);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([depth, channels === 4 ? 6 : 2, 0, 0, 0], 8); // colour type 2 = RGB, 6 = RGB + alpha
  const bpp = channels * (depth / 8);
  const chunks = [pngChunk("IHDR", ihdr)];
  if (meta.icc) chunks.push(pngChunk("iCCP", concat([ascii("ICC profile\0"), Uint8Array.from([0]), zlibSync(meta.icc)])));
  if (meta.exif) chunks.push(pngChunk("eXIf", writeTiff(meta.exif)));
  if (meta.xmp) chunks.push(pngChunk("iTXt", concat([ascii("XML:com.adobe.xmp\0"), Uint8Array.from([0, 0, 0, 0]), utf8(meta.xmp)])));
  const filtered = filterRows(sampleBytes(samples), width * bpp, height, bpp);
  chunks.push(pngChunk("IDAT", zlibSync(filtered, { level: 6 })));
  chunks.push(pngChunk("IEND", new Uint8Array(0)));
  return concat([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks]);
}

// ---------------------------------------------------------------- TIFF

/** Encodes interleaved RGB or RGBA samples as a TIFF (8 or 16 bits, Deflate compressed, one strip). */
export function encodeTiff(samples: Uint8Array | Uint16Array, width: number, height: number, meta: EmbeddedMetadata): Uint8Array {
  const depth = samples instanceof Uint16Array ? 16 : 8;
  const channels = channelCount(samples, width, height);
  const compressed = zlibSync(sampleBytes(samples), { level: 6 });
  const tags: IfdSpec["tags"] = [
    { tag: 256, type: TIFF_LONG, value: [width] },
    { tag: 257, type: TIFF_LONG, value: [height] },
    { tag: 258, type: TIFF_SHORT, value: new Array(channels).fill(depth) },
    { tag: 259, type: TIFF_SHORT, value: [8] }, // Adobe Deflate
    { tag: 262, type: TIFF_SHORT, value: [2] }, // RGB
    { tag: 277, type: TIFF_SHORT, value: [channels] },
    { tag: 278, type: TIFF_LONG, value: [height] },
    { tag: 279, type: TIFF_LONG, value: [compressed.length] },
    { tag: 282, type: TIFF_RATIONAL, value: [[300, 1]] },
    { tag: 283, type: TIFF_RATIONAL, value: [[300, 1]] },
    { tag: 284, type: TIFF_SHORT, value: [1] },
    { tag: 296, type: TIFF_SHORT, value: [2] },
  ];
  // ExtraSamples: the fourth sample is unassociated (straight) alpha.
  if (channels === 4) tags.push({ tag: 338, type: TIFF_SHORT, value: [2] });
  // EXIF IFD0 tags (camera, dates, copyright) live in the TIFF's own IFD0.
  if (meta.exif) tags.push(...meta.exif.tags);
  if (meta.xmp) tags.push({ tag: 700, type: TIFF_BYTE, value: utf8(meta.xmp) });
  if (meta.icc) tags.push({ tag: 34675, type: TIFF_UNDEFINED, value: meta.icc });
  return writeTiff({ tags, subIfds: meta.exif?.subIfds }, { offsetTag: 273, bytes: compressed });
}
