import { PEOPLE_CATEGORIES, type AiSource, type AiTarget } from "./targets";

/**
 * Turns model output into mask planes: combines the model's categories into targets and aligns
 * the (blurry, upsampled) model edges with the photo's own edges using a guided filter.
 * Pure functions on flat arrays, so they run in the AI worker and in unit tests alike.
 */

/** 8-bit RGBA pixels (sRGB), as passed to the segmentation model. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** Grey version of an RGBA image (0..1), used as the guide of the guided filter. */
export function greyOf(image: RgbaImage): Float32Array {
  const n = image.width * image.height;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (0.299 * image.data[i * 4] + 0.587 * image.data[i * 4 + 1] + 0.114 * image.data[i * 4 + 2]) / 255;
  return out;
}

/** Mean over a (2r+1)² box around each pixel; the box is cut at the image border. */
export function boxMean(src: Float32Array, width: number, height: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  // Horizontal running sums, then vertical; each divides by the number of pixels it covered.
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= Math.min(r, width - 1); x++) sum += src[row + x];
    for (let x = 0; x < width; x++) {
      const lo = Math.max(0, x - r);
      const hi = Math.min(width - 1, x + r);
      tmp[row + x] = sum / (hi - lo + 1);
      if (x + r + 1 < width) sum += src[row + x + r + 1];
      if (x - r >= 0) sum -= src[row + x - r];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, height - 1); y++) sum += tmp[y * width + x];
    for (let y = 0; y < height; y++) {
      const lo = Math.max(0, y - r);
      const hi = Math.min(height - 1, y + r);
      out[y * width + x] = sum / (hi - lo + 1);
      if (y + r + 1 < height) sum += tmp[(y + r + 1) * width + x];
      if (y - r >= 0) sum -= tmp[(y - r) * width + x];
    }
  }
  return out;
}

/**
 * Guided filter (He, Sun & Tang 2010) with a grey guide: the output follows `input` on average
 * but takes its edges from `guide`. `eps` sets how strong an edge in the guide must be to be
 * kept (guide values 0..1). The result is clamped to 0..1.
 */
export function guidedFilter(guide: Float32Array, input: Float32Array, width: number, height: number, r: number, eps: number): Float32Array {
  const n = width * height;
  const ip = new Float32Array(n);
  const ii = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ip[i] = guide[i] * input[i];
    ii[i] = guide[i] * guide[i];
  }
  const meanI = boxMean(guide, width, height, r);
  const meanP = boxMean(input, width, height, r);
  const corrIp = boxMean(ip, width, height, r);
  const corrII = boxMean(ii, width, height, r);
  const a = ip; // reuse the buffers
  const b = ii;
  for (let i = 0; i < n; i++) {
    const varI = corrII[i] - meanI[i] * meanI[i];
    const covIp = corrIp[i] - meanI[i] * meanP[i];
    a[i] = covIp / (varI + eps);
    b[i] = meanP[i] - a[i] * meanI[i];
  }
  const meanA = boxMean(a, width, height, r);
  const meanB = boxMean(b, width, height, r);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.min(1, Math.max(0, meanA[i] * guide[i] + meanB[i]));
  return out;
}

/**
 * Guided-filter radius for an image: about 2% of its long side, so the window reaches past the
 * model's edge error (its masks are upsampled from about 256 px, edges a few pixels off).
 */
export function refineRadius(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) * 0.02));
}
export const REFINE_EPS = 1e-3;

/**
 * After the guided filter, the edge sits on the photo's edge but the model's misplaced ramp is
 * still there as a faint tail on either side; this contrast curve removes it. Values between
 * stay soft (hair, motion blur), just over a narrower range.
 */
export function tighten(plane: Float32Array): Float32Array {
  for (let i = 0; i < plane.length; i++) {
    const t = Math.min(1, Math.max(0, (plane[i] - 0.2) / 0.6));
    plane[i] = t * t * (3 - 2 * t);
  }
  return plane;
}

/**
 * The target planes of one model from its per-category confidence masks (same size as the
 * image, categories in the model's order).
 */
export function combineCategories(source: Exclude<AiSource, "sky">, confidences: readonly Float32Array[], n: number): Partial<Record<AiTarget, Float32Array>> {
  const sum = (...indices: number[]) => {
    const out = new Float32Array(n);
    for (const k of indices) {
      const c = confidences[k];
      if (!c) throw new Error(`The model returned too few categories (${confidences.length}).`);
      for (let i = 0; i < n; i++) out[i] += c[i];
    }
    for (let i = 0; i < n; i++) out[i] = Math.min(1, out[i]);
    return out;
  };
  const not = (k: number) => {
    const c = sum(k);
    for (let i = 0; i < n; i++) c[i] = 1 - c[i];
    return c;
  };
  if (source === "objects") return { subject: not(0), background: sum(0) };
  const index = (name: (typeof PEOPLE_CATEGORIES)[number]) => PEOPLE_CATEGORIES.indexOf(name);
  return {
    person: not(index("background")),
    hair: sum(index("hair")),
    skin: sum(index("body-skin"), index("face-skin")),
    face: sum(index("face-skin")),
    clothes: sum(index("clothes")),
  };
}

/** Aligns every plane's edges with the image (see guidedFilter and tighten). */
export function refinePlanes(image: RgbaImage, planes: Partial<Record<AiTarget, Float32Array>>): Partial<Record<AiTarget, Float32Array>> {
  const guide = greyOf(image);
  const r = refineRadius(image.width, image.height);
  const out: Partial<Record<AiTarget, Float32Array>> = {};
  for (const [target, plane] of Object.entries(planes) as [AiTarget, Float32Array][]) {
    out[target] = tighten(guidedFilter(guide, plane, image.width, image.height, r, REFINE_EPS));
  }
  return out;
}
