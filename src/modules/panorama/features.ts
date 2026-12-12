import { encode, luma } from "@/modules/develop/color";
import type { FloatImage } from "@/modules/develop/pipeline/image";

/**
 * Feature points for stitching: Harris corners, described with upright BRIEF (256 brightness
 * comparisons around the point). Comparisons do not change when an exposure is brighter or
 * darker, so frames with different exposures still match; "upright" assumes the camera is not
 * rolled much between frames, as when panning for a panorama.
 */

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

export interface Features {
  /** Point positions (x0, y0, x1, y1, …) in the gray image's pixels. */
  points: Float32Array;
  /** 8 words (256 bits) per point. */
  descriptors: Uint32Array;
  count: number;
}

/** Patch radius of the descriptor; points closer to the border are not used. */
const PATCH_RADIUS = 15;
const BORDER = PATCH_RADIUS + 4;
const DESCRIPTOR_WORDS = 8;

/** Perceptual brightness (0..1) of a linear image, downscaled so its long side is at most `maxSize`. */
export function grayFrom(image: FloatImage, maxSize: number): { gray: GrayImage; scale: number } {
  const factor = Math.max(1, Math.ceil(Math.max(image.width, image.height) / maxSize));
  const width = Math.max(1, Math.floor(image.width / factor));
  const height = Math.max(1, Math.floor(image.height / factor));
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let j = 0; j < factor; j++) {
        for (let i = 0; i < factor; i++) {
          const o = ((y * factor + j) * image.width + x * factor + i) * 4;
          sum += luma(image.data[o], image.data[o + 1], image.data[o + 2]);
        }
      }
      data[y * width + x] = encode(Math.max(0, Math.min(1, sum / (factor * factor))));
    }
  }
  return { gray: { width, height, data }, scale: 1 / factor };
}

/** Box blur with radius `r`, applied separably (twice gives a good Gaussian approximation). */
export function boxBlur(src: GrayImage, r: number): GrayImage {
  const { width, height } = src;
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const n = 2 * r + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src.data[row + Math.min(width - 1, Math.max(0, k))];
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum / n;
      sum += src.data[row + Math.min(width - 1, x + r + 1)] - src.data[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(height - 1, Math.max(0, k)) * width + x];
    for (let y = 0; y < height; y++) {
      out[y * width + x] = sum / n;
      sum += tmp[Math.min(height - 1, y + r + 1) * width + x] - tmp[Math.max(0, y - r) * width + x];
    }
  }
  return { width, height, data: out };
}

/** Harris corner response (structure tensor summed over a ~5 px window). */
function harris(gray: GrayImage): Float32Array {
  const { width, height, data } = gray;
  const xx: GrayImage = { width, height, data: new Float32Array(width * height) };
  const yy: GrayImage = { width, height, data: new Float32Array(width * height) };
  const xy: GrayImage = { width, height, data: new Float32Array(width * height) };
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx = data[i - width + 1] + 2 * data[i + 1] + data[i + width + 1] - data[i - width - 1] - 2 * data[i - 1] - data[i + width - 1];
      const gy = data[i + width - 1] + 2 * data[i + width] + data[i + width + 1] - data[i - width - 1] - 2 * data[i - width] - data[i - width + 1];
      xx.data[i] = gx * gx;
      yy.data[i] = gy * gy;
      xy.data[i] = gx * gy;
    }
  }
  const a = boxBlur(boxBlur(xx, 1), 1).data;
  const b = boxBlur(boxBlur(yy, 1), 1).data;
  const c = boxBlur(boxBlur(xy, 1), 1).data;
  const response = new Float32Array(width * height);
  for (let i = 0; i < response.length; i++) {
    const trace = a[i] + b[i];
    response[i] = a[i] * b[i] - c[i] * c[i] - 0.04 * trace * trace;
  }
  return response;
}

/** Fixed pseudo-random comparison pairs (same for every image), Gaussian around the point. */
const PAIRS: Int8Array = (() => {
  let seed = 0x2545f491;
  const random = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const gaussian = () => {
    const u = Math.max(1e-9, random());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
  };
  const pairs = new Int8Array(DESCRIPTOR_WORDS * 32 * 4);
  for (let i = 0; i < pairs.length; i++) pairs[i] = Math.max(-PATCH_RADIUS, Math.min(PATCH_RADIUS, Math.round(gaussian() * (PATCH_RADIUS / 2.5))));
  return pairs;
})();

/**
 * Detects up to `maxPoints` corners, spread over the image (each cell of an 8 × 8 grid keeps its
 * strongest points), and describes them.
 */
export function detectFeatures(gray: GrayImage, maxPoints = 1500): Features {
  const { width, height } = gray;
  const response = harris(gray);
  let peak = 0;
  for (let i = 0; i < response.length; i++) peak = Math.max(peak, response[i]);
  const threshold = peak * 1e-4;

  const CELLS = 8;
  const perCell = Math.ceil(maxPoints / (CELLS * CELLS));
  const cells: Array<Array<{ x: number; y: number; r: number }>> = Array.from({ length: CELLS * CELLS }, () => []);
  for (let y = BORDER; y < height - BORDER; y++) {
    for (let x = BORDER; x < width - BORDER; x++) {
      const r = response[y * width + x];
      if (r <= threshold) continue;
      // Local maximum in a 5 × 5 neighbourhood.
      let isMax = true;
      for (let j = -2; j <= 2 && isMax; j++) {
        for (let i = -2; i <= 2; i++) {
          if ((i || j) && response[(y + j) * width + x + i] >= r) {
            isMax = false;
            break;
          }
        }
      }
      if (!isMax) continue;
      const cell = Math.min(CELLS - 1, Math.floor((y / height) * CELLS)) * CELLS + Math.min(CELLS - 1, Math.floor((x / width) * CELLS));
      cells[cell].push({ x, y, r });
    }
  }
  const chosen = cells.flatMap((list) => list.sort((p, q) => q.r - p.r).slice(0, perCell));

  const smooth = boxBlur(boxBlur(gray, 2), 2).data;
  const points = new Float32Array(chosen.length * 2);
  const descriptors = new Uint32Array(chosen.length * DESCRIPTOR_WORDS);
  chosen.forEach((p, n) => {
    points[n * 2] = p.x;
    points[n * 2 + 1] = p.y;
    for (let w = 0; w < DESCRIPTOR_WORDS; w++) {
      let word = 0;
      for (let bit = 0; bit < 32; bit++) {
        const k = (w * 32 + bit) * 4;
        const a = smooth[(p.y + PAIRS[k + 1]) * width + p.x + PAIRS[k]];
        const b = smooth[(p.y + PAIRS[k + 3]) * width + p.x + PAIRS[k + 2]];
        if (a < b) word |= 1 << bit;
      }
      descriptors[n * DESCRIPTOR_WORDS + w] = word >>> 0;
    }
  });
  return { points, descriptors, count: chosen.length };
}

function popcount(v: number): number {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function distance(a: Uint32Array, i: number, b: Uint32Array, j: number): number {
  let d = 0;
  for (let w = 0; w < DESCRIPTOR_WORDS; w++) d += popcount(a[i * DESCRIPTOR_WORDS + w] ^ b[j * DESCRIPTOR_WORDS + w]);
  return d;
}

/** For every point of `a`, its nearest point in `b` and the distances to the nearest two. */
function nearest(a: Features, b: Features): { index: Int32Array; best: Uint16Array; second: Uint16Array } {
  const index = new Int32Array(a.count).fill(-1);
  const best = new Uint16Array(a.count).fill(257);
  const second = new Uint16Array(a.count).fill(257);
  for (let i = 0; i < a.count; i++) {
    for (let j = 0; j < b.count; j++) {
      const d = distance(a.descriptors, i, b.descriptors, j);
      if (d < best[i]) {
        second[i] = best[i];
        best[i] = d;
        index[i] = j;
      } else if (d < second[i]) {
        second[i] = d;
      }
    }
  }
  return { index, best, second };
}

/**
 * Matches that are distinctive (clearly better than the second-best candidate) and mutual (each
 * point is the other's nearest). Returns pairs of point indices [a0, b0, a1, b1, …].
 */
export function matchFeatures(a: Features, b: Features): Int32Array {
  const ab = nearest(a, b);
  const ba = nearest(b, a);
  const out: number[] = [];
  for (let i = 0; i < a.count; i++) {
    const j = ab.index[i];
    if (j < 0 || ba.index[j] !== i) continue;
    if (ab.best[i] > 70 || ab.best[i] > 0.8 * ab.second[i]) continue;
    out.push(i, j);
  }
  return Int32Array.from(out);
}
