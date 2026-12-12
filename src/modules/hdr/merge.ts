import { luma, smoothstep, WORKING_TO_SRGB } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import { findShift } from "./align";

/**
 * Merges bracketed exposures of one scene into a single linear HDR image.
 *
 * 1. The exposure with the middle brightness becomes the reference; the result has its
 *    brightness, with the highlights and shadows of the other exposures added.
 * 2. Optional alignment (translation, see align.ts) of every exposure onto the reference.
 * 3. Relative exposures are measured from the pixels (median brightness ratio of pixels that are
 *    well exposed in two neighbouring exposures), so no metadata is needed and JPEGs work too.
 * 4. Each pixel is a weighted average of the exposures' radiance: clipped pixels get no weight,
 *    mid-tones the most, and brighter exposures more (less noise in the shadows).
 * 5. Optional deghosting: where an exposure disagrees with the reference (something moved), it
 *    is left out around that spot, so moving things come from the reference only.
 */

export type DeghostAmount = "off" | "low" | "medium" | "high";

export interface HdrOptions {
  align: boolean;
  deghost: DeghostAmount;
}

export interface HdrResult {
  image: FloatImage;
  /** Index (in the input order) of the reference exposure. */
  reference: number;
  /** Per input: the shift applied to align it (see findShift). */
  shifts: Array<[number, number]>;
  /** Per input: brightness relative to the reference (2 = one stop brighter). */
  gains: number[];
  /** Share of the pixels where deghosting left at least one exposure out. */
  ghostShare: number;
}

export const MIN_HDR_PHOTOS = 2;
export const MAX_HDR_PHOTOS = 9;

/** A pixel is treated as clipped when its brightest sRGB channel reaches this (linear). */
const CLIP = 0.92;
/** Allowed disagreement with the reference, in stops, before a pixel counts as a ghost. */
const DEGHOST_STOPS: Record<Exclude<DeghostAmount, "off">, number> = { low: 1.2, medium: 0.7, high: 0.4 };
/** Ghost areas are widened by this many pixels per 1000 px of the long side (avoids seams). */
const GHOST_GROW_PER_1000 = 3;

/** Brightest linear sRGB channel of a working-space pixel (to detect clipping). */
function peak(d: Float32Array, i: number): number {
  const m = WORKING_TO_SRGB;
  const r = d[i];
  const g = d[i + 1];
  const b = d[i + 2];
  return Math.max(m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b);
}

/**
 * Weight of a pixel by how well exposed it is: 0 when clipped, highest in the mid-tones. Above
 * half of the clip level it falls off steeply, so a soft highlight roll-off (JPEG tone curves,
 * RAW highlight reconstruction) is taken from a darker exposure instead.
 */
function exposureWeight(p: number): number {
  if (p >= CLIP) return 0;
  const e = Math.sqrt(Math.max(0, p / CLIP)); // roughly perceptual
  const t = 2 * e - 1;
  const highlights = 1 - smoothstep(0.5, CLIP, p);
  return Math.max(0.002, (1 - t * t * t * t) * highlights);
}

function meanLuma(image: FloatImage): number {
  const { data } = image;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4 * 7) {
    sum += luma(data[i], data[i + 1], data[i + 2]);
    n++;
  }
  return sum / Math.max(1, n);
}

/** Reads pixel (x + dx, y + dy) of an image: its data offset, or -1 outside. */
function at(image: FloatImage, x: number, y: number, [dx, dy]: [number, number]): number {
  const sx = x + dx;
  const sy = y + dy;
  if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) return -1;
  return (sy * image.width + sx) * 4;
}

/** Brightness of `b` relative to `a` (b ≈ ratio · a), from pixels well exposed in both. */
function brightnessRatio(a: FloatImage, b: FloatImage, shiftA: [number, number], shiftB: [number, number]): number | null {
  const ratios: number[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((a.width * a.height) / 200_000)));
  for (let y = 0; y < a.height; y += step) {
    for (let x = 0; x < a.width; x += step) {
      const i = at(a, x, y, shiftA);
      const j = at(b, x, y, shiftB);
      if (i < 0 || j < 0) continue;
      const pa = peak(a.data, i);
      const pb = peak(b.data, j);
      if (pa < 0.01 || pb < 0.01 || pa > 0.8 || pb > 0.8) continue;
      const la = luma(a.data[i], a.data[i + 1], a.data[i + 2]);
      const lb = luma(b.data[j], b.data[j + 1], b.data[j + 2]);
      if (la > 1e-5 && lb > 1e-5) ratios.push(lb / la);
    }
  }
  if (ratios.length < 50) return null;
  ratios.sort((p, q) => p - q);
  return ratios[ratios.length >> 1];
}

/** Widens a mask by `radius` pixels along one axis (`count` lines of `length` pixels). */
function growLines(mask: Uint8Array, count: number, length: number, stride: number, step: number, radius: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let line = 0; line < count; line++) {
    const base = line * stride;
    // Distance to the nearest set pixel before and after each position, in one pass each way.
    let last = -Infinity;
    for (let k = 0; k < length; k++) {
      if (mask[base + k * step]) last = k;
      if (k - last <= radius) out[base + k * step] = 1;
    }
    last = Infinity;
    for (let k = length - 1; k >= 0; k--) {
      if (mask[base + k * step]) last = k;
      if (last - k <= radius) out[base + k * step] = 1;
    }
  }
  return out;
}

/** Widens a mask by `radius` pixels (square neighbourhood): rows first, then columns. */
function grow(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius < 1) return mask;
  const rows = growLines(mask, height, width, width, 1, radius);
  return growLines(rows, width, height, 1, width, radius);
}

/** Merges 2–9 exposures of the same size into one linear HDR image. */
export function mergeHdr(images: readonly FloatImage[], options: HdrOptions): HdrResult {
  if (images.length < MIN_HDR_PHOTOS || images.length > MAX_HDR_PHOTOS) {
    throw new Error(`HDR merge needs ${MIN_HDR_PHOTOS} to ${MAX_HDR_PHOTOS} photos.`);
  }
  const { width, height } = images[0];
  if (images.some((im) => im.width !== width || im.height !== height)) {
    throw new Error("The photos differ in size; HDR merge needs exposures of the same scene from the same camera.");
  }

  // Order by brightness; the middle one is the reference.
  const order = images.map((_, i) => i).sort((p, q) => meanLuma(images[p]) - meanLuma(images[q]));
  const reference = order[(order.length - 1) >> 1];
  const shifts: Array<[number, number]> = images.map((im, i) => (options.align && i !== reference ? findShift(images[reference], im) : [0, 0]));

  // Chain the brightness ratios of neighbouring exposures out from the reference.
  const gains = new Array<number>(images.length).fill(1);
  const refPos = order.indexOf(reference);
  for (const direction of [-1, 1]) {
    for (let k = refPos + direction; k >= 0 && k < order.length; k += direction) {
      const prev = order[k - direction];
      const cur = order[k];
      const ratio = brightnessRatio(images[prev], images[cur], shifts[prev], shifts[cur]);
      if (ratio === null) throw new Error("The exposures overlap too little to be matched. Use brackets at most 3 stops apart.");
      gains[cur] = gains[prev] * ratio;
    }
  }

  // Deghosting: mark pixels where an exposure disagrees with the reference.
  const ghosts: Array<Uint8Array | null> = images.map(() => null);
  let ghostPixels = 0;
  if (options.deghost !== "off") {
    const limit = DEGHOST_STOPS[options.deghost];
    const ref = images[reference];
    const any = new Uint8Array(width * height);
    for (let n = 0; n < images.length; n++) {
      if (n === reference) continue;
      const mask = new Uint8Array(width * height);
      const im = images[n];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const r = (y * width + x) * 4;
          const j = at(im, x, y, shifts[n]);
          if (j < 0) continue;
          const pr = peak(ref.data, r);
          const pn = peak(im.data, j);
          // Only compare where both are reliable: neither clipped, neither deep in the noise.
          if (pr >= CLIP || pn >= CLIP || pr < 0.01 || pn < 0.01) continue;
          const lr = luma(ref.data[r], ref.data[r + 1], ref.data[r + 2]);
          const ln = luma(im.data[j], im.data[j + 1], im.data[j + 2]) / gains[n];
          if (Math.abs(Math.log2((ln + 1e-4) / (lr + 1e-4))) > limit) mask[y * width + x] = 1;
        }
      }
      ghosts[n] = grow(mask, width, height, Math.round((GHOST_GROW_PER_1000 * Math.max(width, height)) / 1000));
      for (let i = 0; i < any.length; i++) any[i] |= ghosts[n]![i];
    }
    for (let i = 0; i < any.length; i++) ghostPixels += any[i];
  }

  const darkest = order[0];
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const o = p * 4;
      // A ghost pixel takes the reference, plus exposures that can see where the reference is clipped.
      const refClipped = peak(images[reference].data, o) >= CLIP;
      let sum0 = 0;
      let sum1 = 0;
      let sum2 = 0;
      let weights = 0;
      for (let n = 0; n < images.length; n++) {
        const im = images[n];
        const j = at(im, x, y, shifts[n]);
        if (j < 0) continue;
        const ghost = ghosts[n]?.[p] === 1;
        if (ghost && !(refClipped && gains[n] < 1)) continue;
        const w = exposureWeight(peak(im.data, j)) * gains[n];
        if (w <= 0) continue;
        const g = gains[n];
        sum0 += (w * im.data[j]) / g;
        sum1 += (w * im.data[j + 1]) / g;
        sum2 += (w * im.data[j + 2]) / g;
        weights += w;
      }
      if (weights > 0) {
        out[o] = sum0 / weights;
        out[o + 1] = sum1 / weights;
        out[o + 2] = sum2 / weights;
      } else {
        // Clipped in every exposure: the darkest one is the closest there is.
        const im = images[darkest];
        const j = at(im, x, y, shifts[darkest]);
        const k = j < 0 ? o : j;
        const src = j < 0 ? images[reference] : im;
        const g = j < 0 ? 1 : gains[darkest];
        out[o] = src.data[k] / g;
        out[o + 1] = src.data[k + 1] / g;
        out[o + 2] = src.data[k + 2] / g;
      }
      out[o + 3] = 1;
    }
  }
  return { image: { width, height, data: out }, reference, shifts, gains, ghostShare: ghostPixels / (width * height) };
}
