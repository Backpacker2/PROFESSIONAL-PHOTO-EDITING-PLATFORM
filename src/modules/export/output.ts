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

/** Renderer output uses the sRGB curve on Rec.2020 values; this undoes the curve. */
export function encodedWorkingToLinear(img: FloatImage): FloatImage {
  const data = new Float32Array(img.data.length);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = decode(img.data[i]);
    data[i + 1] = decode(img.data[i + 1]);
    data[i + 2] = decode(img.data[i + 2]);
    data[i + 3] = 1;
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
}

/** Linear working-space image → interleaved RGB samples in the output space. */
export function toOutputSamples(linear: FloatImage, o: OutputOptions): Uint8Array | Uint16Array {
  const { width, height } = linear;
  const n = width * height;
  const m = conversionMatrix("rec2020", o.space);
  const encoded = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    // Out-of-gamut colours are clipped per channel (relative colorimetric).
    const v = applyMat3(m, [linear.data[i * 4], linear.data[i * 4 + 1], linear.data[i * 4 + 2]]);
    encoded[i * 3] = encodeOutput(o.space, v[0]);
    encoded[i * 3 + 1] = encodeOutput(o.space, v[1]);
    encoded[i * 3 + 2] = encodeOutput(o.space, v[2]);
  }

  if (o.sharpening !== "off") {
    // Sharpen luminance only, so edges do not gain colour fringes.
    const { amount, sigma } = SHARPENING[o.sharpening];
    const luma = createPlane(width, height);
    for (let i = 0; i < n; i++) luma.data[i] = 0.2126 * encoded[i * 3] + 0.7152 * encoded[i * 3 + 1] + 0.0722 * encoded[i * 3 + 2];
    const blurred = gaussianBlurPlane(luma, sigma);
    for (let i = 0; i < n; i++) {
      const detail = (luma.data[i] - blurred.data[i]) * amount;
      encoded[i * 3] += detail;
      encoded[i * 3 + 1] += detail;
      encoded[i * 3 + 2] += detail;
    }
  }

  if (o.watermark) {
    const { mask, color } = o.watermark;
    for (let i = 0; i < n; i++) {
      const a = mask[i];
      if (a <= 0) continue;
      for (let c = 0; c < 3; c++) encoded[i * 3 + c] = encoded[i * 3 + c] * (1 - a) + color[c] * a;
    }
  }

  const max = o.bitDepth === 16 ? 65535 : 255;
  const out = o.bitDepth === 16 ? new Uint16Array(n * 3) : new Uint8Array(n * 3);
  for (let i = 0; i < n * 3; i++) out[i] = Math.round(Math.min(1, Math.max(0, encoded[i])) * max);
  return out;
}
