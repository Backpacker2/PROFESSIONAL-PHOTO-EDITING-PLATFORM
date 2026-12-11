import { TIFF_ASCII, TIFF_LONG, TIFF_RATIONAL, TIFF_SHORT, TIFF_BYTE, type IfdSpec, type TiffTag } from "@/lib/tiffWriter";
import type { PhotoMetadata } from "@/modules/catalog/types";

/**
 * Metadata written into exported files: EXIF (camera, exposure, dates, copyright, GPS) and
 * an XMP packet (title, caption, keywords, creator, rights).
 */

export type MetadataMode = "all" | "noLocation" | "copyright" | "none";

export const METADATA_MODES: Record<MetadataMode, string> = {
  all: "All metadata",
  noLocation: "All except location",
  copyright: "Copyright and creator only",
  none: "None",
};

export interface ExportMetadataInput {
  metadata: PhotoMetadata;
  /** Pixel size of the exported image. */
  width: number;
  height: number;
  software: string;
  /** EXIF ColorSpace is 1 only for sRGB; other spaces are "uncalibrated" plus an ICC profile. */
  isSrgb: boolean;
}

/** Capture dates are wall-clock times stored as UTC (see src/lib/time.ts). */
export function exifDate(time: number): string {
  const d = new Date(time);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}:${p(d.getUTCMonth() + 1)}:${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** Exposure time as a rational: 1/250 for short times, otherwise decimal. */
export function exposureRational(seconds: number): [number, number] {
  if (seconds < 1) {
    const inverse = 1 / seconds;
    if (Math.abs(inverse - Math.round(inverse)) < 0.01 * inverse) return [1, Math.round(inverse)];
  }
  return [Math.round(seconds * 10000), 10000];
}

function degreesRational(value: number): Array<[number, number]> {
  const a = Math.abs(value);
  const deg = Math.floor(a);
  const minutes = Math.floor((a - deg) * 60);
  const seconds = ((a - deg) * 60 - minutes) * 60;
  return [
    [deg, 1],
    [minutes, 1],
    [Math.round(seconds * 1000), 1000],
  ];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** EXIF IFD tree (IFD0 + EXIF IFD + optional GPS IFD), or null when nothing is written. */
export function exifIfd(input: ExportMetadataInput, mode: MetadataMode): IfdSpec | null {
  if (mode === "none") return null;
  const m = input.metadata;
  const ifd0: TiffTag[] = [];
  const exif: TiffTag[] = [];
  const text = (list: TiffTag[], tag: number, value?: string) => {
    if (value?.trim()) list.push({ tag, type: TIFF_ASCII, value: value.trim() });
  };

  text(ifd0, 0x013b, m.artist);
  text(ifd0, 0x8298, m.copyright);
  if (mode === "copyright") return ifd0.length ? { tags: ifd0 } : null;

  text(ifd0, 0x010f, m.make);
  text(ifd0, 0x0110, m.model);
  // Pixels are written upright, so the orientation is always "normal".
  ifd0.push({ tag: 0x0112, type: TIFF_SHORT, value: [1] });
  text(ifd0, 0x0131, input.software);
  if (m.captureDate) text(ifd0, 0x0132, exifDate(m.captureDate));

  if (finite(m.shutter)) exif.push({ tag: 0x829a, type: TIFF_RATIONAL, value: [exposureRational(m.shutter)] });
  if (finite(m.aperture)) exif.push({ tag: 0x829d, type: TIFF_RATIONAL, value: [[Math.round(m.aperture * 10), 10]] });
  if (finite(m.iso)) exif.push({ tag: 0x8827, type: TIFF_SHORT, value: [Math.min(65535, m.iso)] });
  if (m.captureDate) text(exif, 0x9003, exifDate(m.captureDate));
  if (finite(m.focalLength)) exif.push({ tag: 0x920a, type: TIFF_RATIONAL, value: [[Math.round(m.focalLength * 10), 10]] });
  exif.push({ tag: 0xa001, type: TIFF_SHORT, value: [input.isSrgb ? 1 : 0xffff] });
  exif.push({ tag: 0xa002, type: TIFF_LONG, value: [input.width] });
  exif.push({ tag: 0xa003, type: TIFF_LONG, value: [input.height] });
  text(exif, 0xa434, m.lens);

  const subIfds: NonNullable<IfdSpec["subIfds"]> = [{ tag: 0x8769, ifd: { tags: exif } }];
  if (mode === "all" && m.gps && Math.abs(m.gps.latitude) <= 90 && Math.abs(m.gps.longitude) <= 180) {
    subIfds.push({
      tag: 0x8825,
      ifd: {
        tags: [
          { tag: 0x0000, type: TIFF_BYTE, value: Uint8Array.from([2, 3, 0, 0]) },
          { tag: 0x0001, type: TIFF_ASCII, value: m.gps.latitude >= 0 ? "N" : "S" },
          { tag: 0x0002, type: TIFF_RATIONAL, value: degreesRational(m.gps.latitude) },
          { tag: 0x0003, type: TIFF_ASCII, value: m.gps.longitude >= 0 ? "E" : "W" },
          { tag: 0x0004, type: TIFF_RATIONAL, value: degreesRational(m.gps.longitude) },
        ],
      },
    });
  }
  return { tags: ifd0, subIfds };
}

function escapeXml(s: string): string {
  // Control characters (other than tab and newline) are not allowed in XML 1.0.
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
}

/** XMP packet with descriptive metadata, or null when there is nothing to write. */
export function xmpPacket(metadata: PhotoMetadata, mode: MetadataMode): string | null {
  if (mode === "none") return null;
  const parts: string[] = [];
  const alt = (name: string, value?: string) => {
    if (value?.trim()) parts.push(`<dc:${name}><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(value.trim())}</rdf:li></rdf:Alt></dc:${name}>`);
  };
  if (metadata.artist?.trim()) parts.push(`<dc:creator><rdf:Seq><rdf:li>${escapeXml(metadata.artist.trim())}</rdf:li></rdf:Seq></dc:creator>`);
  alt("rights", metadata.copyright);
  if (mode !== "copyright") {
    alt("title", metadata.title);
    alt("description", metadata.caption);
    const keywords = (metadata.keywords ?? []).map((k) => k.trim()).filter(Boolean);
    if (keywords.length) parts.push(`<dc:subject><rdf:Bag>${keywords.map((k) => `<rdf:li>${escapeXml(k)}</rdf:li>`).join("")}</rdf:Bag></dc:subject>`);
  }
  if (parts.length === 0) return null;
  return (
    `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${parts.join("")}</rdf:Description>` +
    `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
  );
}
