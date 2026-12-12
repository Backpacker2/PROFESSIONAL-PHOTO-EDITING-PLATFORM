import { applyMat3, conversionMatrix, decode, type Vec3 } from "@/modules/develop/color";
import { gaussianBlurPlane } from "@/modules/develop/pipeline/filters";
import { createPlane, type FloatImage } from "@/modules/develop/pipeline/image";
import { encodeOutput, type OutputSpace } from "./icc";

/**
 * Final export stage: renderer output (encoded working space) → linear → output colour space
 * → transfer curve → optional sharpening and watermark → 8- or 16-bit samples.
 */

export type OutputSharpening = "off" | "low" | "standard" | "high";

/** Unsharp-mask strength and radius for screen output, applied at the final size. */
export const SHARPENING: Record<Exclude<OutputSharpening, "off">, { amount: number; sigma: number }> = {
  low: { amount: 0.25, sigma: 0.7 },
  standard: { amount: 0.5, sigma: 0.7 },
  high: { amount: 0.85, sigma: 0.8 },
};

/** Renderer output uses the sRGB curve on Rec.2020 values; this undoes the curve (alpha is kept). */
export function encodedWorkingToLinear(img: FloatImage): FloatImage {
  const data = new Float32Array(img.data.length);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = decode(img.data[i]);
    data[i + 1] = decode(img.data[i + 1]);
    data[i + 2] = decode(img.data[i + 2]);
    data[i + 3] = Math.min(1, Math.max(0, img.data[i + 3]));
  }
  return { width: img.width, height: img.height, data };
}

export interface Watermark {
  /** Coverage 0..1 per output pixel (row-major, width × height). */
  mask: Float32Array;
  /** Colour in the output space's encoded values, 0..1. */
  color: Vec3;
}

export interface OutputOptions {
  space: OutputSpace;
  bitDepth: 8 | 16;
  sharpening: OutputSharpening;
  watermark?: Watermark;
  /**
   * Keep transparency: interleaved RGBA samples (straight alpha) instead of RGB. Without it,
   * transparent parts (a removed background) are flattened onto white.
   */
  alpha?: boolean;
}

/** Linear working-space image (straight alpha) → interleaved RGB or RGBA samples in the output space. */
export function toOutputSamples(linear: FloatImage, o: OutputOptions): Uint8Array | Uint16Array {
  const { width, height } = linear;
  const n = width * height;
  const m = conversionMatrix("rec2020", o.space);
  const encoded = new Float32Array(n * 3);
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = linear.data[i * 4 + 3];
    let rgb: Vec3 = [linear.data[i * 4], linear.data[i * 4 + 1], linear.data[i * 4 + 2]];
    // White is (1, 1, 1) in linear light in every RGB space.
    if (!o.alpha && a < 1) rgb = [rgb[0] * a + 1 - a, rgb[1] * a + 1 - a, rgb[2] * a + 1 - a];
    alpha[i] = o.alpha ? a : 1;
    // Out-of-gamut colours are clipped per channel (relative colorimetric).
    const v = applyMat3(m, rgb);
    encoded[i * 3] = encodeOutput(o.space, v[0]);
    encoded[i * 3 + 1] = encodeOutput(o.space, v[1]);
    encoded[i * 3 + 2] = encodeOutput(o.space, v[2]);
  }

  if (o.sharpening !== "off") {
    // Sharpen luminance only, so edges do not gain colour fringes. The surroundings are averaged
    // weighted by alpha, so the colour of transparent pixels does not leak into the edges.
    const { amount, sigma } = SHARPENING[o.sharpening];
    const luma = createPlane(width, height);
    const weighted = createPlane(width, height);
    const weights = createPlane(width, height);
    for (let i = 0; i < n; i++) {
      luma.data[i] = 0.2126 * encoded[i * 3] + 0.7152 * encoded[i * 3 + 1] + 0.0722 * encoded[i * 3 + 2];
      weighted.data[i] = luma.data[i] * alpha[i];
      weights.data[i] = alpha[i];
    }
    const blurred = gaussianBlurPlane(weighted, sigma);
    const blurredWeights = gaussianBlurPlane(weights, sigma);
    for (let i = 0; i < n; i++) {
      const around = blurredWeights.data[i] > 1e-6 ? blurred.data[i] / blurredWeights.data[i] : luma.data[i];
      const detail = (luma.data[i] - around) * amount;
      encoded[i * 3] += detail;
      encoded[i * 3 + 1] += detail;
      encoded[i * 3 + 2] += detail;
    }
  }

  if (o.watermark) {
    const { mask, color } = o.watermark;
    for (let i = 0; i < n; i++) {
      const w = mask[i];
      if (w <= 0) continue;
      // The watermark is laid over the image ("over" with straight alpha; opaque images keep a = 1).
      const a = alpha[i];
      const outA = w + a * (1 - w);
      for (let c = 0; c < 3; c++) encoded[i * 3 + c] = (color[c] * w + encoded[i * 3 + c] * a * (1 - w)) / outA;
      alpha[i] = outA;
    }
  }

  const channels = o.alpha ? 4 : 3;
  const max = o.bitDepth === 16 ? 65535 : 255;
  const out = o.bitDepth === 16 ? new Uint16Array(n * channels) : new Uint8Array(n * channels);
  const quantize = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * max);
  for (let i = 0; i < n; i++) {
    const a = quantize(alpha[i]);
    // A fully transparent sample stores black: what was removed must not stay in the file.
    for (let c = 0; c < 3; c++) out[i * channels + c] = o.alpha && a === 0 ? 0 : quantize(encoded[i * 3 + c]);
    if (o.alpha) out[i * 4 + 3] = a;
  }
  return out;
}
