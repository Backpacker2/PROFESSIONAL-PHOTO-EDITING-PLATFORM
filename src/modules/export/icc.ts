import { applyMat3, decode, invertMat3, mulMat3, XYZ_FROM, type Mat3, type Vec3 } from "@/modules/develop/color";

/**
 * Output colour spaces and their ICC profiles.
 *
 * The profiles are generated here (ICC v2 matrix/TRC display profiles) instead of being
 * copied from elsewhere: three primaries adapted to the D50 profile connection space with
 * the Bradford transform, plus the transfer curve of the space.
 */

export type OutputSpace = "srgb" | "displayP3" | "adobeRgb";

export const OUTPUT_SPACES: Record<OutputSpace, { label: string; profileName: string }> = {
  srgb: { label: "sRGB", profileName: "sRGB" },
  displayP3: { label: "Display P3", profileName: "Display P3" },
  // "Adobe RGB" is a trademark; this profile has the same primaries, white and gamma.
  adobeRgb: { label: "Adobe RGB (1998) compatible", profileName: "Compatible with Adobe RGB (1998)" },
};

/** Gamma of Adobe RGB (1998): 2 + 51/256, exactly representable in the ICC u8Fixed8 type. */
export const ADOBE_GAMMA = 563 / 256;

/** Linear → encoded value for an output space (input clamped to 0..1). */
export function encodeOutput(space: OutputSpace, linear: number): number {
  const v = Math.min(1, Math.max(0, linear));
  if (space === "adobeRgb") return Math.pow(v, 1 / ADOBE_GAMMA);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

const D50: Vec3 = [0.9642, 1, 0.8249];
/** D65 as the working-space matrices define it (from xy 0.3127, 0.3290), so white maps exactly to D50. */
const D65_XYZ: Vec3 = applyMat3(XYZ_FROM.srgb, [1, 1, 1]);

const BRADFORD: Mat3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];

/** Chromatic adaptation matrix (Bradford) from one white point to another, in XYZ. */
export function bradford(from: Vec3, to: Vec3): Mat3 {
  const s = applyMat3(BRADFORD, from);
  const d = applyMat3(BRADFORD, to);
  const scale: Mat3 = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
  return mulMat3(invertMat3(BRADFORD), mulMat3(scale, BRADFORD));
}

/** RGB → XYZ (D50 PCS) matrix of an output space, as stored in the profile's colorant tags. */
export function pcsMatrix(space: OutputSpace): Mat3 {
  return mulMat3(bradford(D65_XYZ, D50), XYZ_FROM[space]);
}

class Writer {
  private bytes: number[] = [];
  get length(): number {
    return this.bytes.length;
  }
  u8(v: number): void {
    this.bytes.push(v & 0xff);
  }
  u16(v: number): void {
    this.u8(v >> 8);
    this.u8(v);
  }
  u32(v: number): void {
    this.u16(v >>> 16);
    this.u16(v & 0xffff);
  }
  s15f16(v: number): void {
    this.u32(Math.round(v * 65536) | 0);
  }
  ascii(s: string): void {
    for (const c of s) this.u8(c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 63);
  }
  pad4(): void {
    while (this.bytes.length % 4) this.u8(0);
  }
  toBytes(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

function xyzTag(v: Vec3): Uint8Array {
  const w = new Writer();
  w.ascii("XYZ ");
  w.u32(0);
  for (const c of v) w.s15f16(c);
  return w.toBytes();
}

function descTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii("desc");
  w.u32(0);
  w.u32(text.length + 1);
  w.ascii(text);
  w.u8(0);
  w.u32(0); // Unicode language code
  w.u32(0); // Unicode count
  w.u16(0); // ScriptCode code
  w.u8(0); // ScriptCode count
  for (let i = 0; i < 67; i++) w.u8(0);
  return w.toBytes();
}

function textTag(text: string): Uint8Array {
  const w = new Writer();
  w.ascii("text");
  w.u32(0);
  w.ascii(text);
  w.u8(0);
  return w.toBytes();
}

function curveTag(space: OutputSpace): Uint8Array {
  const w = new Writer();
  w.ascii("curv");
  w.u32(0);
  if (space === "adobeRgb") {
    w.u32(1);
    w.u16(Math.round(ADOBE_GAMMA * 256));
  } else {
    // The sRGB curve (also used by Display P3) as a 1024-entry table: encoded → linear.
    const n = 1024;
    w.u32(n);
    for (let i = 0; i < n; i++) w.u16(Math.round(decode(i / (n - 1)) * 65535));
  }
  return w.toBytes();
}

const cache = new Map<OutputSpace, Uint8Array>();

/** ICC v2 display profile for an output space. */
export function iccProfile(space: OutputSpace): Uint8Array {
  const cached = cache.get(space);
  if (cached) return cached;
  const m = pcsMatrix(space);
  const curve = curveTag(space);
  const tags: Array<[string, Uint8Array]> = [
    ["desc", descTag(OUTPUT_SPACES[space].profileName)],
    ["cprt", textTag("No copyright, use freely")],
    ["wtpt", xyzTag(D50)],
    ["rXYZ", xyzTag([m[0], m[3], m[6]])],
    ["gXYZ", xyzTag([m[1], m[4], m[7]])],
    ["bXYZ", xyzTag([m[2], m[5], m[8]])],
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];

  // Lay out tag data after the header (128) and tag table (4 + 12 per tag); shared curves once.
  let offset = 128 + 4 + 12 * tags.length;
  const placed = new Map<Uint8Array, number>();
  const entries: Array<[string, number, number]> = [];
  const data: Uint8Array[] = [];
  for (const [sig, bytes] of tags) {
    let at = placed.get(bytes);
    if (at === undefined) {
      at = offset;
      placed.set(bytes, at);
      const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
      padded.set(bytes);
      data.push(padded);
      offset += padded.length;
    }
    entries.push([sig, at, bytes.length]);
  }
  const size = offset;

  const w = new Writer();
  w.u32(size);
  w.u32(0); // preferred CMM
  w.u32(0x02100000); // version 2.1
  w.ascii("mntrRGB XYZ ");
  // Fixed creation date keeps output deterministic.
  for (const v of [2024, 1, 1, 0, 0, 0]) w.u16(v);
  w.ascii("acsp");
  for (let i = 0; i < 6; i++) w.u32(0); // platform, flags, manufacturer, model, attributes (8)
  w.u32(0); // rendering intent: perceptual
  for (const c of D50) w.s15f16(c); // PCS illuminant
  while (w.length < 128) w.u8(0);
  w.u32(tags.length);
  for (const [sig, at, len] of entries) {
    w.ascii(sig);
    w.u32(at);
    w.u32(len);
  }
  const head = w.toBytes();
  const out = new Uint8Array(size);
  out.set(head, 0);
  let at = head.length;
  for (const d of data) {
    out.set(d, at);
    at += d.length;
  }
  cache.set(space, out);
  return out;
}
