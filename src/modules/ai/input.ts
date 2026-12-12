import { encode, WORKING_TO_SRGB } from "@/modules/develop/color";
import { downscaleImage } from "@/modules/develop/pipeline/convert";
import type { FloatImage } from "@/modules/develop/pipeline/image";
import type { RgbaImage } from "./refine";
import { AI_MASK_SIZE } from "./targets";

/**
 * The image the AI masks are computed on: the Develop decode (linear working RGB) reduced to at
 * most AI_MASK_SIZE (or `maxSize`) and converted to 8-bit sRGB, which is what the models were trained on.
 *
 * Develop and export both start from the same Develop decode, so they compute the same masks.
 * RAW data is scene-linear and not yet brightened by the develop settings; it is scaled so its
 * bright end (98th percentile of luminance) sits near white, otherwise the models would see a
 * very dark photo.
 */
export function segmentationInput(image: FloatImage, isRaw: boolean, maxSize = AI_MASK_SIZE): RgbaImage {
  const small = downscaleImage(image, maxSize);
  const n = small.width * small.height;
  const gain = isRaw ? rawGain(small) : 1;
  const m = WORKING_TO_SRGB;
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const r = small.data[i * 4] * gain;
    const g = small.data[i * 4 + 1] * gain;
    const b = small.data[i * 4 + 2] * gain;
    data[i * 4] = Math.round(encode(Math.min(1, Math.max(0, m[0] * r + m[1] * g + m[2] * b))) * 255);
    data[i * 4 + 1] = Math.round(encode(Math.min(1, Math.max(0, m[3] * r + m[4] * g + m[5] * b))) * 255);
    data[i * 4 + 2] = Math.round(encode(Math.min(1, Math.max(0, m[6] * r + m[7] * g + m[8] * b))) * 255);
    data[i * 4 + 3] = 255;
  }
  return { width: small.width, height: small.height, data };
}

/** Gain that puts the 98th percentile of luminance at 0.9 (linear). */
function rawGain(image: FloatImage): number {
  const n = image.width * image.height;
  const step = Math.max(1, Math.floor(n / 50_000));
  const values: number[] = [];
  for (let i = 0; i < n; i += step) values.push(0.2627 * image.data[i * 4] + 0.678 * image.data[i * 4 + 1] + 0.0593 * image.data[i * 4 + 2]);
  values.sort((a, b) => a - b);
  const p98 = values[Math.min(values.length - 1, Math.floor(values.length * 0.98))] ?? 0;
  return p98 > 1e-6 ? 0.9 / p98 : 1;
}
