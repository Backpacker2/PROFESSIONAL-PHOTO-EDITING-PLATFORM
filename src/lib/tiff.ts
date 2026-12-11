/**
 * Minimal TIFF structure reader (also used for DNG, CR2, NEF, ARW which are TIFF-based).
 * It walks IFDs and returns raw tag entries; it never decodes image data.
 */

export interface TiffEntry {
  tag: number;
  type: number;
  count: number;
  /** Byte offset of the value data within the file. */
  valueOffset: number;
  /** Byte length of the value data. */
  byteLength: number;
}

export interface TiffIfd {
  offset: number;
  entries: Map<number, TiffEntry>;
}

export interface TiffFile {
  littleEndian: boolean;
  view: DataView;
  bytes: Uint8Array;
  ifds: TiffIfd[];
}

const TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
  13: 4, // IFD
};

export const TAG_SUBIFDS = 330;
export const TAG_XMP = 700;
export const TAG_EXIF_IFD = 34665;

export function isTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  return le || be;
}

const MAX_IFDS = 64;
const MAX_QUEUED_IFDS = 256;
const MAX_POINTERS_PER_TAG = 16;

/**
 * Reads IFD0, its chain (IFD1…), and SubIFDs/EXIF IFD. Guards against loops and
 * out-of-range offsets so malformed files fail safely.
 */
export function readTiff(bytes: Uint8Array): TiffFile {
  if (!isTiff(bytes)) throw new Error("Not a TIFF-based file.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const littleEndian = bytes[0] === 0x49;
  const ifds: TiffIfd[] = [];
  const visited = new Set<number>();
  const queue: number[] = [view.getUint32(4, littleEndian)];
  // Bounded breadth-first walk: an index instead of shift() keeps it linear, and the
  // queue is capped so a crafted file with millions of SubIFD pointers stays cheap.
  let head = 0;
  const enqueue = (offset: number) => {
    if (queue.length < MAX_QUEUED_IFDS) queue.push(offset);
  };

  while (head < queue.length && ifds.length < MAX_IFDS) {
    const offset = queue[head++];
    if (offset === 0 || visited.has(offset) || offset + 2 > bytes.length) continue;
    visited.add(offset);
    const count = view.getUint16(offset, littleEndian);
    if (offset + 2 + count * 12 + 4 > bytes.length) continue;
    const entries = new Map<number, TiffEntry>();
    for (let i = 0; i < count; i++) {
      const p = offset + 2 + i * 12;
      const tag = view.getUint16(p, littleEndian);
      const type = view.getUint16(p + 2, littleEndian);
      const n = view.getUint32(p + 4, littleEndian);
      const size = (TYPE_SIZES[type] ?? 1) * n;
      const valueOffset = size <= 4 ? p + 8 : view.getUint32(p + 8, littleEndian);
      if (valueOffset + size > bytes.length) continue;
      entries.set(tag, { tag, type, count: n, valueOffset, byteLength: size });
    }
    ifds.push({ offset, entries });
    const next = view.getUint32(offset + 2 + count * 12, littleEndian);
    if (next) enqueue(next);
    for (const pointerTag of [TAG_SUBIFDS, TAG_EXIF_IFD]) {
      const entry = entries.get(pointerTag);
      if (!entry) continue;
      const pointers = Math.min(entry.count, MAX_POINTERS_PER_TAG);
      for (let i = 0; i < pointers; i++) enqueue(view.getUint32(entry.valueOffset + i * 4, littleEndian));
    }
  }
  return { littleEndian, view, bytes, ifds };
}

/** Finds the first entry with `tag` in any IFD. */
export function findEntry(file: TiffFile, tag: number): TiffEntry | undefined {
  for (const ifd of file.ifds) {
    const entry = ifd.entries.get(tag);
    if (entry) return entry;
  }
  return undefined;
}

export function entryBytes(file: TiffFile, entry: TiffEntry): Uint8Array {
  return file.bytes.subarray(entry.valueOffset, entry.valueOffset + entry.byteLength);
}

/** Default cap on values read from one entry; metadata never needs more. */
const MAX_ENTRY_VALUES = 4096;

/** Reads up to `limit` values of a numeric entry (rationals become fractions). */
export function entryNumbers(file: TiffFile, entry: TiffEntry, limit = MAX_ENTRY_VALUES): number[] {
  const { view, littleEndian } = file;
  const out: number[] = [];
  const size = TYPE_SIZES[entry.type] ?? 1;
  const count = Math.min(entry.count, limit);
  for (let i = 0; i < count; i++) {
    const p = entry.valueOffset + i * size;
    switch (entry.type) {
      case 1:
      case 7:
        out.push(view.getUint8(p));
        break;
      case 6:
        out.push(view.getInt8(p));
        break;
      case 3:
        out.push(view.getUint16(p, littleEndian));
        break;
      case 8:
        out.push(view.getInt16(p, littleEndian));
        break;
      case 4:
      case 13:
        out.push(view.getUint32(p, littleEndian));
        break;
      case 9:
        out.push(view.getInt32(p, littleEndian));
        break;
      case 5:
        out.push(view.getUint32(p, littleEndian) / (view.getUint32(p + 4, littleEndian) || 1));
        break;
      case 10:
        out.push(view.getInt32(p, littleEndian) / (view.getInt32(p + 4, littleEndian) || 1));
        break;
      case 11:
        out.push(view.getFloat32(p, littleEndian));
        break;
      case 12:
        out.push(view.getFloat64(p, littleEndian));
        break;
      default:
        out.push(view.getUint8(p));
    }
  }
  return out;
}

export function entryAscii(file: TiffFile, entry: TiffEntry): string {
  return new TextDecoder("latin1").decode(entryBytes(file, entry)).replace(/\0+$/, "");
}
