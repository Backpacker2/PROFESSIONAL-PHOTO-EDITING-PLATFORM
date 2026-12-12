import { unzlibSync, zlibSync } from "fflate";
import { fromHalf, toHalf } from "@/lib/half";
import { entryAscii, entryNumbers, findEntry, readTiff, type TiffFile } from "@/lib/tiff";
import { TIFF_ASCII, TIFF_LONG, TIFF_SHORT, writeTiff, type TiffTag } from "@/lib/tiffWriter";
import { SRGB_TO_WORKING } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";

/**
 * Floating-point TIFF files for merged HDR (and later panorama) results: RGB, 16-bit half
 * floats (SampleFormat 3), Deflate-compressed, holding linear Rec.2020 values, the editor's
 * working space, so highlights above 1.0 survive and can be recovered in Develop.
 *
 * The reader accepts uncompressed or Deflate-compressed (without predictor), interleaved RGB
 * float TIFFs with 16- or 32-bit samples; values are taken as linear Rec.2020 when the description says so and
 * as linear sRGB (the usual meaning of float TIFFs) otherwise.
 */

export const HDR_DESCRIPTION = "Linear Rec.2020 (Photo Editing Platform)";
/** Marks data merged from RAW files, which is developed like a RAW file. */
const SCENE_REFERRED = "scene-referred RAW data";
/** Largest pixel count read from a float TIFF (keeps a crafted header from allocating gigabytes). */
export const MAX_HDR_PIXELS = 100_000_000;

const TAG = {
  width: 256,
  height: 257,
  bitsPerSample: 258,
  compression: 259,
  photometric: 262,
  description: 270,
  make: 271,
  model: 272,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  predictor: 317,
  stripByteCounts: 279,
  planar: 284,
  software: 305,
  dateTime: 306,
  sampleFormat: 339,
} as const;

export interface HdrTiffMetadata {
  make?: string;
  model?: string;
  captureDate?: number;
  /** Merged from RAW files: develop it like RAW data. */
  sceneReferred?: boolean;
}

function exifDate(time: number): string {
  const d = new Date(time);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}:${p(d.getUTCMonth() + 1)}:${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** Encodes a linear Rec.2020 image as a half-float RGB TIFF (one Deflate strip). */
export function writeHdrTiff(image: FloatImage, meta: HdrTiffMetadata = {}): Uint8Array {
  const { width, height, data } = image;
  const raw = new Uint8Array(width * height * 6);
  const view = new DataView(raw.buffer);
  for (let i = 0, o = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++, o += 2) {
      const v = data[i * 4 + c];
      view.setUint16(o, toHalf(Number.isFinite(v) ? Math.max(0, v) : 0)); // big-endian, like the header
    }
  }
  const strip = zlibSync(raw, { level: 6 });
  const tags: TiffTag[] = [
    { tag: TAG.width, type: TIFF_LONG, value: [width] },
    { tag: TAG.height, type: TIFF_LONG, value: [height] },
    { tag: TAG.bitsPerSample, type: TIFF_SHORT, value: [16, 16, 16] },
    { tag: TAG.compression, type: TIFF_SHORT, value: [8] },
    { tag: TAG.photometric, type: TIFF_SHORT, value: [2] },
    { tag: TAG.description, type: TIFF_ASCII, value: meta.sceneReferred ? `${HDR_DESCRIPTION}, ${SCENE_REFERRED}` : HDR_DESCRIPTION },
    { tag: TAG.samplesPerPixel, type: TIFF_SHORT, value: [3] },
    { tag: TAG.rowsPerStrip, type: TIFF_LONG, value: [height] },
    { tag: TAG.stripByteCounts, type: TIFF_LONG, value: [strip.length] },
    { tag: TAG.planar, type: TIFF_SHORT, value: [1] },
    { tag: TAG.software, type: TIFF_ASCII, value: "Photo Editing Platform" },
    { tag: TAG.sampleFormat, type: TIFF_SHORT, value: [3, 3, 3] },
  ];
  if (meta.make) tags.push({ tag: TAG.make, type: TIFF_ASCII, value: meta.make });
  if (meta.model) tags.push({ tag: TAG.model, type: TIFF_ASCII, value: meta.model });
  if (meta.captureDate !== undefined) tags.push({ tag: TAG.dateTime, type: TIFF_ASCII, value: exifDate(meta.captureDate) });
  return writeTiff({ tags }, { offsetTag: TAG.stripOffsets, bytes: strip });
}

function numbers(file: TiffFile, tag: number): number[] {
  const entry = findEntry(file, tag);
  return entry ? entryNumbers(file, entry, 1 << 20) : [];
}

/** True for an RGB TIFF with floating-point samples (the kind this module reads). */
export function isFloatTiff(bytes: Uint8Array): boolean {
  try {
    const file = readTiff(bytes);
    return numbers(file, TAG.sampleFormat)[0] === 3 && numbers(file, TAG.samplesPerPixel)[0] === 3;
  } catch {
    return false;
  }
}

/**
 * Decodes a float RGB TIFF to a linear Rec.2020 image; `sceneReferred` tells whether it holds
 * merged RAW data. Throws on unsupported layouts.
 */
export function readHdrTiff(bytes: Uint8Array): { image: FloatImage; sceneReferred: boolean } {
  const file = readTiff(bytes);
  const width = numbers(file, TAG.width)[0] ?? 0;
  const height = numbers(file, TAG.height)[0] ?? 0;
  const bits = numbers(file, TAG.bitsPerSample)[0];
  const compression = numbers(file, TAG.compression)[0] ?? 1;
  if (numbers(file, TAG.sampleFormat)[0] !== 3 || numbers(file, TAG.samplesPerPixel)[0] !== 3) throw new Error("Not an RGB float TIFF.");
  if ((numbers(file, TAG.planar)[0] ?? 1) !== 1) throw new Error("Planar float TIFFs are not supported.");
  if (bits !== 16 && bits !== 32) throw new Error(`Unsupported float sample size: ${bits} bits.`);
  if (compression !== 1 && compression !== 8 && compression !== 32946) throw new Error("Unsupported float TIFF compression.");
  // Horizontal and floating-point predictors (common in Deflate files from other apps) are not decoded.
  if ((numbers(file, TAG.predictor)[0] ?? 1) !== 1) throw new Error("Float TIFFs with a predictor are not supported; save without one.");
  if (!width || !height || width * height > MAX_HDR_PIXELS) throw new Error("The float TIFF is too large or has no size.");

  const offsets = numbers(file, TAG.stripOffsets);
  const counts = numbers(file, TAG.stripByteCounts);
  const rowsPerStrip = Math.min(height, numbers(file, TAG.rowsPerStrip)[0] ?? height) || height;
  const bytesPerPixel = (bits / 8) * 3;
  const rowBytes = width * bytesPerPixel;
  const strips = Math.ceil(height / rowsPerStrip);
  if (offsets.length < strips || counts.length < strips) throw new Error("The float TIFF has missing strips.");

  const descriptionEntry = findEntry(file, TAG.description);
  const description = descriptionEntry ? entryAscii(file, descriptionEntry) : "";
  const isRec2020 = description.includes("Rec.2020");
  const out = new Float32Array(width * height * 4);
  for (let s = 0; s < strips; s++) {
    const rows = Math.min(rowsPerStrip, height - s * rowsPerStrip);
    const stored = bytes.subarray(offsets[s], offsets[s] + counts[s]);
    if (stored.length !== counts[s]) throw new Error("A float TIFF strip lies outside the file.");
    const data = compression === 1 ? stored : unzlibSync(stored, { out: new Uint8Array(rows * rowBytes) });
    if (data.length < rows * rowBytes) throw new Error("A float TIFF strip is truncated.");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < width; x++) {
        const at = y * rowBytes + x * bytesPerPixel;
        const o = ((s * rowsPerStrip + y) * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          const v = bits === 16 ? fromHalf(view.getUint16(at + c * 2, file.littleEndian)) : view.getFloat32(at + c * 4, file.littleEndian);
          out[o + c] = Number.isFinite(v) ? Math.max(0, v) : 0;
        }
        out[o + 3] = 1;
      }
    }
  }
  if (!isRec2020) {
    const m = SRGB_TO_WORKING;
    for (let i = 0; i < out.length; i += 4) {
      const r = out[i];
      const g = out[i + 1];
      const b = out[i + 2];
      out[i] = m[0] * r + m[1] * g + m[2] * b;
      out[i + 1] = m[3] * r + m[4] * g + m[5] * b;
      out[i + 2] = m[6] * r + m[7] * g + m[8] * b;
    }
  }
  return { image: { width, height, data: out }, sceneReferred: isRec2020 && description.includes(SCENE_REFERRED) };
}
