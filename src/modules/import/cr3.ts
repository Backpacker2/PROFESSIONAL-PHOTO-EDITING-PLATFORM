import { entryAscii, entryNumbers, readTiff, type TiffFile } from "@/lib/tiff";

/**
 * Canon CR3 metadata reader.
 *
 * CR3 is an ISO base media file. Its `moov` box contains a Canon `uuid` box
 * (85c0b687-820f-11e0-8111-f4ce462b6a48) holding CMT1…CMT4 boxes; CMT1 is a complete TIFF
 * structure with IFD0 (Make, Model…) and CMT2 one with the EXIF IFD (exposure, lens…).
 */

const CANON_UUID = "85c0b687820f11e08111f4ce462b6a48";

interface Box {
  type: string;
  start: number;
  /** Offset of the payload (after header). */
  data: number;
  end: number;
}

function readBoxes(view: DataView, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let p = start;
  while (p + 8 <= end && boxes.length < 4096) {
    let size = view.getUint32(p);
    const type = String.fromCharCode(view.getUint8(p + 4), view.getUint8(p + 5), view.getUint8(p + 6), view.getUint8(p + 7));
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      size = Number(view.getBigUint64(p + 8));
      header = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < header || p + size > end) break;
    boxes.push({ type, start: p, data: p + header, end: p + size });
    p += size;
  }
  return boxes;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Cr3Tiffs {
  ifd0?: TiffFile;
  exif?: TiffFile;
}

export function readCr3Tiffs(bytes: Uint8Array): Cr3Tiffs {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const moov = readBoxes(view, 0, bytes.length).find((b) => b.type === "moov");
  if (!moov) throw new Error("CR3 file has no moov box.");
  const canon = readBoxes(view, moov.data, moov.end).find(
    (b) => b.type === "uuid" && hex(bytes.subarray(b.data, b.data + 16)) === CANON_UUID,
  );
  if (!canon) throw new Error("CR3 file has no Canon metadata box.");
  const out: Cr3Tiffs = {};
  for (const box of readBoxes(view, canon.data + 16, canon.end)) {
    const payload = bytes.subarray(box.data, box.end);
    try {
      if (box.type === "CMT1") out.ifd0 = readTiff(payload);
      if (box.type === "CMT2") out.exif = readTiff(payload);
    } catch {
      // A damaged metadata block leaves that part of the metadata empty.
    }
  }
  return out;
}

function ascii(tiff: TiffFile | undefined, tag: number): string | undefined {
  if (!tiff) return undefined;
  for (const ifd of tiff.ifds) {
    const e = ifd.entries.get(tag);
    if (e) return entryAscii(tiff, e).trim() || undefined;
  }
  return undefined;
}

function num(tiff: TiffFile | undefined, tag: number): number | undefined {
  if (!tiff) return undefined;
  for (const ifd of tiff.ifds) {
    const e = ifd.entries.get(tag);
    if (e) return entryNumbers(tiff, e, 1)[0];
  }
  return undefined;
}

/** EXIF "YYYY:MM:DD HH:MM:SS" → the camera's wall-clock time encoded as UTC epoch milliseconds. */
export function parseExifDate(value?: string): number | undefined {
  const m = value ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value) : null;
  if (!m) return undefined;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

export interface Cr3Metadata {
  make?: string;
  model?: string;
  lens?: string;
  iso?: number;
  aperture?: number;
  shutter?: number;
  focalLength?: number;
  captureDate?: number;
  orientation?: number;
  artist?: string;
  copyright?: string;
}

export function readCr3Metadata(bytes: Uint8Array): Cr3Metadata {
  const { ifd0, exif } = readCr3Tiffs(bytes);
  return {
    make: ascii(ifd0, 0x010f),
    model: ascii(ifd0, 0x0110),
    orientation: num(ifd0, 0x0112),
    artist: ascii(ifd0, 0x013b),
    copyright: ascii(ifd0, 0x8298),
    shutter: num(exif, 0x829a),
    aperture: num(exif, 0x829d),
    iso: num(exif, 0x8827),
    captureDate: parseExifDate(ascii(exif, 0x9003)),
    focalLength: num(exif, 0x920a),
    lens: ascii(exif, 0xa434),
  };
}
