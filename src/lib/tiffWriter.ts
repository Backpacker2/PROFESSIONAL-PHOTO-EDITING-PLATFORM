/**
 * Writes TIFF structures (big-endian): used for TIFF image files and for EXIF blocks, which
 * are TIFF structures too. Sub-IFDs (EXIF, GPS) are linked through pointer tags, and an
 * optional payload (pixel data) is placed after the IFDs with its offset written to a tag.
 */

export const TIFF_BYTE = 1;
export const TIFF_ASCII = 2;
export const TIFF_SHORT = 3;
export const TIFF_LONG = 4;
export const TIFF_RATIONAL = 5;
export const TIFF_UNDEFINED = 7;

export type TiffTag =
  | { tag: number; type: typeof TIFF_ASCII; value: string }
  | { tag: number; type: typeof TIFF_BYTE | typeof TIFF_UNDEFINED; value: Uint8Array }
  | { tag: number; type: typeof TIFF_SHORT | typeof TIFF_LONG; value: number[] }
  /** Rationals as [numerator, denominator] pairs. */
  | { tag: number; type: typeof TIFF_RATIONAL; value: Array<[number, number]> };

export interface IfdSpec {
  tags: TiffTag[];
  subIfds?: Array<{ tag: number; ifd: IfdSpec }>;
}

export interface TiffPayload {
  /** Tag that receives the payload's file offset (e.g. 273 StripOffsets). */
  offsetTag: number;
  bytes: Uint8Array;
}

function encodeValue(t: TiffTag): { count: number; bytes: Uint8Array } {
  switch (t.type) {
    case TIFF_ASCII: {
      // EXIF ASCII is nominally 7-bit, but readers (ExifTool, Lightroom) accept UTF-8, which
      // keeps "©" and accented names intact. Control characters other than tab and newline are dropped.
      const text = new TextEncoder().encode(t.value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ""));
      const bytes = new Uint8Array(text.length + 1);
      bytes.set(text);
      return { count: bytes.length, bytes };
    }
    case TIFF_BYTE:
    case TIFF_UNDEFINED:
      return { count: t.value.length, bytes: t.value };
    case TIFF_SHORT: {
      const bytes = new Uint8Array(t.value.length * 2);
      const v = new DataView(bytes.buffer);
      t.value.forEach((n, i) => v.setUint16(i * 2, Math.min(65535, Math.max(0, Math.round(n)))));
      return { count: t.value.length, bytes };
    }
    case TIFF_LONG: {
      const bytes = new Uint8Array(t.value.length * 4);
      const v = new DataView(bytes.buffer);
      t.value.forEach((n, i) => v.setUint32(i * 4, Math.max(0, Math.round(n))));
      return { count: t.value.length, bytes };
    }
    case TIFF_RATIONAL: {
      const bytes = new Uint8Array(t.value.length * 8);
      const v = new DataView(bytes.buffer);
      t.value.forEach(([n, d], i) => {
        v.setUint32(i * 8, Math.max(0, Math.round(n)));
        v.setUint32(i * 8 + 4, Math.max(1, Math.round(d)));
      });
      return { count: t.value.length, bytes };
    }
  }
}

interface Laid {
  spec: IfdSpec;
  entries: Array<{ tag: number; type: number; count: number; bytes: Uint8Array }>;
  offset: number;
  size: number;
}

/** Builds a complete TIFF structure ("MM" header, IFDs, out-of-line values, payload). */
export function writeTiff(root: IfdSpec, payload?: TiffPayload): Uint8Array {
  // Flatten the IFD tree (root first, then sub-IFDs depth-first).
  const order: IfdSpec[] = [];
  const visit = (ifd: IfdSpec) => {
    order.push(ifd);
    for (const sub of ifd.subIfds ?? []) visit(sub.ifd);
  };
  visit(root);

  // Pointer values are LONGs (inline), so sizes are known before offsets.
  const laid: Laid[] = order.map((spec) => {
    const entries = spec.tags.map((t) => ({ tag: t.tag, type: t.type, ...encodeValue(t) }));
    for (const sub of spec.subIfds ?? []) entries.push({ tag: sub.tag, type: TIFF_LONG, count: 1, bytes: new Uint8Array(4) });
    if (spec === root && payload) entries.push({ tag: payload.offsetTag, type: TIFF_LONG, count: 1, bytes: new Uint8Array(4) });
    entries.sort((a, b) => a.tag - b.tag);
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].tag === entries[i - 1].tag) throw new Error(`Duplicate TIFF tag ${entries[i].tag}`);
    }
    const outOfLine = entries.reduce((sum, e) => sum + (e.bytes.length > 4 ? e.bytes.length + (e.bytes.length % 2) : 0), 0);
    return { spec, entries, offset: 0, size: 2 + entries.length * 12 + 4 + outOfLine };
  });
  let offset = 8;
  for (const l of laid) {
    l.offset = offset;
    offset += l.size + (l.size % 2);
  }
  const payloadOffset = offset;
  const total = offset + (payload?.bytes.length ?? 0);

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set([0x4d, 0x4d, 0, 42]);
  view.setUint32(4, laid[0].offset);

  const offsetOf = (spec: IfdSpec) => laid.find((l) => l.spec === spec)!.offset;
  for (const l of laid) {
    const pointers = new Map<number, number>((l.spec.subIfds ?? []).map((s) => [s.tag, offsetOf(s.ifd)]));
    if (l.spec === root && payload) pointers.set(payload.offsetTag, payloadOffset);
    let at = l.offset;
    view.setUint16(at, l.entries.length);
    at += 2;
    let data = l.offset + 2 + l.entries.length * 12 + 4;
    for (const e of l.entries) {
      view.setUint16(at, e.tag);
      view.setUint16(at + 2, e.type);
      view.setUint32(at + 4, e.count);
      const pointer = pointers.get(e.tag);
      if (pointer !== undefined) {
        view.setUint32(at + 8, pointer);
      } else if (e.bytes.length <= 4) {
        out.set(e.bytes, at + 8);
      } else {
        view.setUint32(at + 8, data);
        out.set(e.bytes, data);
        data += e.bytes.length + (e.bytes.length % 2);
      }
      at += 12;
    }
    view.setUint32(at, 0); // no next IFD
  }
  if (payload) out.set(payload.bytes, payloadOffset);
  return out;
}
