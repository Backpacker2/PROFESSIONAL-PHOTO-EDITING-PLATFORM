import { encode, luma } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";

/**
 * Translation alignment of bracketed exposures with median threshold bitmaps (Ward, 2003):
 * each exposure is reduced to "brighter or darker than its own median" (another shared
 * percentile when an exposure is mostly clipped), which looks the same
 * at every exposure, and the shift that best matches the reference is found coarse to fine on
 * an image pyramid. Handles hand-held brackets (shifts up to MAX_SHIFT pixels), not rotation.
 */

/**
 * Pyramid levels: each level searches ±1 pixel, so shifts up to 2^LEVELS - 1 pixels are found
 * (fewer on small images, whose smallest level stays at least MIN_LEVEL_SIZE pixels).
 */
const LEVELS = 8;
const MIN_LEVEL_SIZE = 16;
export const MAX_SHIFT = (1 << LEVELS) - 1;
/** Pixels this close to the median (in 8-bit steps) are left out: they flip with noise. */
const NOISE_BAND = 4;

interface Gray {
  width: number;
  height: number;
  data: Uint8Array;
}

/** Encoded luminance (0..255) of a linear image. */
export function toGray(image: FloatImage): Gray {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    out[i] = Math.round(255 * Math.min(1, encode(Math.max(0, luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])))));
  }
  return { width, height, data: out };
}

function halve(g: Gray): Gray {
  const width = Math.max(1, g.width >> 1);
  const height = Math.max(1, g.height >> 1);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const x0 = Math.min(g.width - 1, x * 2);
      const y0 = Math.min(g.height - 1, y * 2);
      const x1 = Math.min(g.width - 1, x0 + 1);
      const y1 = Math.min(g.height - 1, y0 + 1);
      out[y * width + x] = (g.data[y0 * g.width + x0] + g.data[y0 * g.width + x1] + g.data[y1 * g.width + x0] + g.data[y1 * g.width + x1] + 2) >> 2;
    }
  }
  return { width, height, data: out };
}

/** The value below which `share` (0..1) of the pixels lie. */
function percentile(g: Gray, share: number): number {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < g.data.length; i++) histogram[g.data[i]]++;
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += histogram[v];
    if (seen >= share * g.data.length) return v;
  }
  return 255;
}

/**
 * The percentile both bitmaps are thresholded at. Exposures keep the order of brightness (until
 * they clip), so the same percentile splits both at the same place in the scene; the median is
 * preferred, but it must not fall in either image's clipped highlights or black shadows.
 */
function sharedPercentile(a: Gray, b: Gray): number {
  for (const share of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]) {
    const va = percentile(a, share);
    const vb = percentile(b, share);
    if (va > 2 * NOISE_BAND && va < 255 - 2 * NOISE_BAND && vb > 2 * NOISE_BAND && vb < 255 - 2 * NOISE_BAND) return share;
  }
  return 0.5;
}

/** Threshold bitmap (above the percentile) and exclusion bitmap (outside the noise band). */
function bitmaps(g: Gray, share: number): { above: Uint8Array; use: Uint8Array } {
  const m = percentile(g, share);
  const above = new Uint8Array(g.data.length);
  const use = new Uint8Array(g.data.length);
  for (let i = 0; i < g.data.length; i++) {
    above[i] = g.data[i] > m ? 1 : 0;
    use[i] = Math.abs(g.data[i] - m) > NOISE_BAND ? 1 : 0;
  }
  return { above, use };
}

/** Number of disagreeing pixels when `moving` is sampled at (x + dx, y + dy). */
function mismatch(ref: ReturnType<typeof bitmaps>, moving: ReturnType<typeof bitmaps>, width: number, height: number, dx: number, dy: number): number {
  let errors = 0;
  const x0 = Math.max(0, -dx);
  const x1 = Math.min(width, width - dx);
  const y0 = Math.max(0, -dy);
  const y1 = Math.min(height, height - dy);
  for (let y = y0; y < y1; y++) {
    let a = y * width + x0;
    let b = (y + dy) * width + x0 + dx;
    for (let x = x0; x < x1; x++, a++, b++) {
      if (ref.use[a] & moving.use[b] && ref.above[a] !== moving.above[b]) errors++;
    }
  }
  return errors;
}

/**
 * The shift (dx, dy) such that `moving` at (x + dx, y + dy) shows what `reference` shows at
 * (x, y). Both images must have the same size.
 */
export function findShift(reference: FloatImage, moving: FloatImage): [number, number] {
  if (reference.width !== moving.width || reference.height !== moving.height) throw new Error("Images to align differ in size.");
  const refs: Gray[] = [toGray(reference)];
  const movs: Gray[] = [toGray(moving)];
  for (let l = 1; l < LEVELS && Math.min(refs[l - 1].width, refs[l - 1].height) >= 2 * MIN_LEVEL_SIZE; l++) {
    refs.push(halve(refs[l - 1]));
    movs.push(halve(movs[l - 1]));
  }
  const share = sharedPercentile(refs[0], movs[0]);
  let dx = 0;
  let dy = 0;
  for (let l = refs.length - 1; l >= 0; l--) {
    dx *= 2;
    dy *= 2;
    const r = bitmaps(refs[l], share);
    const m = bitmaps(movs[l], share);
    let best = { errors: Infinity, dx, dy };
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const errors = mismatch(r, m, refs[l].width, refs[l].height, dx + i, dy + j);
        // Ties prefer the smaller shift, so flat images stay put.
        if (errors < best.errors || (errors === best.errors && Math.abs(dx + i) + Math.abs(dy + j) < Math.abs(best.dx) + Math.abs(best.dy))) {
          best = { errors, dx: dx + i, dy: dy + j };
        }
      }
    }
    dx = best.dx;
    dy = best.dy;
  }
  return [dx, dy];
}
