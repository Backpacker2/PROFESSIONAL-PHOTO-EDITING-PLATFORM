import { isTiff } from "@/lib/tiff";
import type { FileKind, RawFormat } from "@/modules/catalog/types";

/**
 * File type detection from content (magic bytes), cross-checked with the extension.
 * Uploads are validated by content, never by extension or MIME type alone.
 */

export interface DetectedType {
  kind: FileKind;
  rawFormat?: RawFormat;
  mimeType: string;
}

const RAW_EXTENSIONS: Record<string, RawFormat> = {
  cr2: "cr2",
  cr3: "cr3",
  arw: "arw",
  srf: "arw",
  sr2: "arw",
  nef: "nef",
  nrw: "nef",
  dng: "dng",
  raf: "raf",
  rw2: "rw2",
  orf: "orf",
  pef: "pef",
  srw: "srw",
  "3fr": "other",
  iiq: "other",
  erf: "other",
  kdc: "other",
  mos: "other",
  mrw: "other",
  x3f: "other",
};

export const SUPPORTED_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "tif", "tiff", ...Object.keys(RAW_EXTENSIONS)];

function rawFormatFor(ext: string): RawFormat | undefined {
  return Object.hasOwn(RAW_EXTENSIONS, ext) ? RAW_EXTENSIONS[ext] : undefined;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((b, i) => bytes[offset + i] === b);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

/** Returns the detected type, or null when the content is not a supported image. */
export function detectFileType(bytes: Uint8Array, fileName: string): DetectedType | null {
  const ext = extensionOf(fileName);
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: "jpeg", mimeType: "image/jpeg" };
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "png", mimeType: "image/png" };
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return { kind: "webp", mimeType: "image/webp" };
  // ISO base media (CR3): 'ftyp' box with brand 'crx '.
  if (ascii(bytes, 4, 4) === "ftyp" && ascii(bytes, 8, 4) === "crx ") {
    return { kind: "raw", rawFormat: "cr3", mimeType: "image/x-canon-cr3" };
  }
  if (ascii(bytes, 0, 15) === "FUJIFILMCCD-RAW") return { kind: "raw", rawFormat: "raf", mimeType: "image/x-fuji-raf" };
  // Olympus ORF and Panasonic RW2 use TIFF-like headers with custom magic numbers.
  if (ascii(bytes, 0, 4) === "IIRO" || ascii(bytes, 0, 4) === "IIRS" || ascii(bytes, 0, 4) === "MMOR") {
    return { kind: "raw", rawFormat: "orf", mimeType: "image/x-olympus-orf" };
  }
  if (startsWith(bytes, [0x49, 0x49, 0x55, 0x00])) return { kind: "raw", rawFormat: "rw2", mimeType: "image/x-panasonic-rw2" };
  if (isTiff(bytes)) {
    // Canon CR2: TIFF header followed by "CR" at offset 8.
    if (ascii(bytes, 8, 2) === "CR") return { kind: "raw", rawFormat: "cr2", mimeType: "image/x-canon-cr2" };
    const raw = rawFormatFor(ext);
    if (raw) return { kind: "raw", rawFormat: raw, mimeType: `image/x-${raw}` };
    return { kind: "tiff", mimeType: "image/tiff" };
  }
  // Remaining proprietary containers are recognised by extension and decoded by LibRaw.
  const raw = rawFormatFor(ext);
  if (raw && bytes.length > 1024) return { kind: "raw", rawFormat: raw, mimeType: `image/x-${raw}` };
  return null;
}
