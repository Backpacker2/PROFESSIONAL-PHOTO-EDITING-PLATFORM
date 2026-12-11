import exifr from "exifr";
import type { FileKind, PhotoMetadata, RawFormat } from "@/modules/catalog/types";
import { localFieldsAsUtc, parseWallClock } from "@/lib/time";
import { readCr3Metadata } from "./cr3";

/**
 * Reads EXIF/TIFF/XMP metadata. exifr handles JPEG, PNG, WebP, TIFF and TIFF-based RAW
 * (CR2, NEF, ARW, DNG, ORF, RW2, PEF); CR3 uses the dedicated reader in cr3.ts.
 * RAW decoding (LibRaw) can complete missing fields later (see raw/rawDecoder.ts).
 */

/**
 * exifr output is untyped: malformed or unusual files can store numbers as arrays, text as
 * numbers, and so on. Every field is therefore validated before it enters the catalog.
 */
type ExifrOutput = Record<string, unknown>;

/** A finite number, or a [numerator, denominator] pair as some writers store rationals. */
export function exifNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if ((Array.isArray(value) || ArrayBuffer.isView(value)) && (value as ArrayLike<number>).length === 2) {
    const [n, d] = Array.from(value as ArrayLike<number>);
    if (typeof n === "number" && typeof d === "number" && d !== 0 && Number.isFinite(n / d)) return n / d;
  }
  return undefined;
}

/** A positive number (ISO, aperture, shutter, focal length, dimensions). */
function positive(value: unknown): number | undefined {
  const n = exifNumber(value);
  return n !== undefined && n > 0 ? n : undefined;
}

export function exifText(value: unknown): string | undefined {
  if (typeof value === "string") return value.replace(/\0+$/, "").trim() || undefined;
  // XMP language alternatives: { lang: "x-default", value: "…" }
  if (value && typeof value === "object" && "value" in value) return exifText((value as { value: unknown }).value);
  return undefined;
}

function textList(value: unknown): string[] | undefined {
  const list = (Array.isArray(value) ? value : [value]).map(exifText).filter((v): v is string => v !== undefined);
  return list.length > 0 ? list : undefined;
}

/** See src/lib/time.ts for how capture times are encoded. */
function toTime(value: unknown): number | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : localFieldsAsUtc(value);
  return typeof value === "string" ? parseWallClock(value) : undefined;
}

/** Removes undefined fields so stored metadata stays compact. */
function compact<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== "")) as T;
}

export async function readMetadata(bytes: Uint8Array, kind: FileKind, rawFormat?: RawFormat): Promise<PhotoMetadata> {
  if (rawFormat === "cr3") {
    try {
      return compact(readCr3Metadata(bytes));
    } catch {
      return {};
    }
  }
  let m: ExifrOutput | undefined;
  try {
    m = (await exifr.parse(bytes, {
      tiff: true,
      exif: true,
      gps: true,
      xmp: kind !== "raw",
      iptc: kind === "jpeg" || kind === "tiff",
      translateValues: false,
      reviveValues: true,
    })) as ExifrOutput | undefined;
  } catch {
    return {};
  }
  if (!m) return {};
  const latitude = exifNumber(m.latitude);
  const longitude = exifNumber(m.longitude);
  const orientation = exifNumber(m.Orientation);
  return compact({
    make: exifText(m.Make),
    model: exifText(m.Model),
    lens: exifText(m.LensModel) ?? exifText(m.Lens),
    iso: positive(Array.isArray(m.ISO) ? m.ISO[0] : m.ISO),
    aperture: positive(m.FNumber),
    shutter: positive(m.ExposureTime),
    focalLength: positive(m.FocalLength),
    captureDate: toTime(m.DateTimeOriginal) ?? toTime(m.CreateDate),
    orientation: orientation !== undefined && Number.isInteger(orientation) && orientation >= 1 && orientation <= 8 ? orientation : undefined,
    software: exifText(m.Software),
    artist: exifText(m.Artist),
    copyright: exifText(m.Copyright),
    gps:
      latitude !== undefined && longitude !== undefined && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
        ? { latitude, longitude }
        : undefined,
    keywords: textList(m.subject),
    title: exifText(m.title),
    caption: exifText(m.description),
    width: kind === "raw" ? undefined : (positive(m.ExifImageWidth) ?? positive(m.ImageWidth)),
    height: kind === "raw" ? undefined : (positive(m.ExifImageHeight) ?? positive(m.ImageHeight)),
  });
}

/** SHA-256 of file content as hex (duplicate detection). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
