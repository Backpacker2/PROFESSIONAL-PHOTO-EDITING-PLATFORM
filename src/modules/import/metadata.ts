import exifr from "exifr";
import type { FileKind, PhotoMetadata, RawFormat } from "@/modules/catalog/types";
import { parseExifDate, readCr3Metadata } from "./cr3";

/**
 * Reads EXIF/TIFF/XMP metadata. exifr handles JPEG, PNG, WebP, TIFF and TIFF-based RAW
 * (CR2, NEF, ARW, DNG, ORF, RW2, PEF); CR3 uses the dedicated reader in cr3.ts.
 * RAW decoding (LibRaw) can complete missing fields later (see raw/rawDecoder.ts).
 */

interface ExifrOutput {
  Make?: string;
  Model?: string;
  LensModel?: string;
  Lens?: string;
  ISO?: number;
  FNumber?: number;
  ExposureTime?: number;
  FocalLength?: number;
  DateTimeOriginal?: Date | string;
  CreateDate?: Date | string;
  Orientation?: number;
  Software?: string;
  Artist?: string;
  Copyright?: string;
  latitude?: number;
  longitude?: number;
  ExifImageWidth?: number;
  ExifImageHeight?: number;
  ImageWidth?: number;
  ImageHeight?: number;
  subject?: string[] | string;
  title?: string | { value?: string };
  description?: string | { value?: string };
}

/**
 * Capture times are stored as the camera's wall-clock time encoded as UTC (EXIF dates carry
 * no time zone). exifr builds Dates in the computer's local zone, so its local components
 * are re-encoded as UTC; this makes dates, date folders and renames identical on every
 * computer, and matches the CR3 reader. Display code must format with timeZone "UTC".
 */
function toTime(value: Date | string | undefined): number | undefined {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return undefined;
    return Date.UTC(
      value.getFullYear(),
      value.getMonth(),
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
      value.getMilliseconds(),
    );
  }
  if (typeof value === "string") {
    const exif = parseExifDate(value);
    if (exif !== undefined) return exif;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function langText(value: ExifrOutput["title"]): string | undefined {
  if (!value) return undefined;
  return typeof value === "string" ? value : value.value;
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
  const subject = Array.isArray(m.subject) ? m.subject : m.subject ? [m.subject] : undefined;
  return compact({
    make: m.Make?.trim(),
    model: m.Model?.trim(),
    lens: (m.LensModel ?? m.Lens)?.trim(),
    iso: m.ISO,
    aperture: m.FNumber,
    shutter: m.ExposureTime,
    focalLength: m.FocalLength,
    captureDate: toTime(m.DateTimeOriginal) ?? toTime(m.CreateDate),
    orientation: typeof m.Orientation === "number" ? m.Orientation : undefined,
    software: m.Software,
    artist: m.Artist,
    copyright: m.Copyright,
    gps: m.latitude !== undefined && m.longitude !== undefined ? { latitude: m.latitude, longitude: m.longitude } : undefined,
    keywords: subject,
    title: langText(m.title),
    caption: langText(m.description),
    width: kind === "raw" ? undefined : (m.ExifImageWidth ?? m.ImageWidth),
    height: kind === "raw" ? undefined : (m.ExifImageHeight ?? m.ImageHeight),
  });
}

/** SHA-256 of file content as hex (duplicate detection). */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
