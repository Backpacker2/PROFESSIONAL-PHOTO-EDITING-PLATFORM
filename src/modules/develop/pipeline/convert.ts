import { applyMat3, conversionMatrix, decode, encode, SRGB_TO_WORKING, type ColorSpaceId, type Vec3 } from "../color";
import { createImage, type FloatImage } from "./image";

/**
 * Conversions between 8/16-bit RGBA buffers and the pipeline's linear working space.
 */

/** sRGB-encoded 8-bit RGBA (e.g. canvas ImageData) → linear working-space float image. */
export function srgb8ToWorking(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): FloatImage {
  const img = createImage(width, height);
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i++) table[i] = decode(i / 255);
  for (let i = 0; i < width * height; i++) {
    const lin: Vec3 = [table[rgba[i * 4]], table[rgba[i * 4 + 1]], table[rgba[i * 4 + 2]]];
    const w = applyMat3(SRGB_TO_WORKING, lin);
    img.data[i * 4] = w[0];
    img.data[i * 4 + 1] = w[1];
    img.data[i * 4 + 2] = w[2];
    img.data[i * 4 + 3] = 1;
  }
  return img;
}

/**
 * Linear 16-bit RGB in a given colour space (e.g. LibRaw output) → linear working-space float image.
 * `channels` is 3 for RGB or 4 for RGBA input.
 */
export function linear16ToWorking(
  data: Uint16Array,
  width: number,
  height: number,
  space: ColorSpaceId,
  channels = 3,
): FloatImage {
  const img = createImage(width, height);
  const m = conversionMatrix(space, "rec2020");
  for (let i = 0; i < width * height; i++) {
    const lin: Vec3 = [data[i * channels] / 65535, data[i * channels + 1] / 65535, data[i * channels + 2] / 65535];
    const w = applyMat3(m, lin);
    img.data[i * 4] = w[0];
    img.data[i * 4 + 1] = w[1];
    img.data[i * 4 + 2] = w[2];
    img.data[i * 4 + 3] = 1;
  }
  return img;
}

/** Encoded working-space float image (renderer output) → 8-bit RGBA in an output space. */
export function encodedWorkingTo8(img: FloatImage, space: ColorSpaceId = "srgb"): Uint8ClampedArray {
  const m = conversionMatrix("rec2020", space);
  const out = new Uint8ClampedArray(img.width * img.height * 4);
  for (let i = 0; i < img.width * img.height; i++) {
    const l: Vec3 = [decode(img.data[i * 4]), decode(img.data[i * 4 + 1]), decode(img.data[i * 4 + 2])];
    const o = applyMat3(m, l);
    out[i * 4] = Math.round(Math.min(1, Math.max(0, encode(o[0]))) * 255);
    out[i * 4 + 1] = Math.round(Math.min(1, Math.max(0, encode(o[1]))) * 255);
    out[i * 4 + 2] = Math.round(Math.min(1, Math.max(0, encode(o[2]))) * 255);
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Box-downscales a float image so its long side is at most `maxSize` (used for proxies/previews). */
export function downscaleImage(img: FloatImage, maxSize: number): FloatImage {
  const factor = Math.max(1, Math.ceil(Math.max(img.width, img.height) / maxSize));
  if (factor === 1) return img;
  const w = Math.ceil(img.width / factor);
  const h = Math.ceil(img.height / factor);
  const out = createImage(w, h);
  for (let by = 0; by < h; by++) {
    for (let bx = 0; bx < w; bx++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = by * factor; y < Math.min((by + 1) * factor, img.height); y++) {
        for (let x = bx * factor; x < Math.min((bx + 1) * factor, img.width); x++) {
          const i = (y * img.width + x) * 4;
          sum[0] += img.data[i];
          sum[1] += img.data[i + 1];
          sum[2] += img.data[i + 2];
          n++;
        }
      }
      const o = (by * w + bx) * 4;
      out.data[o] = sum[0] / n;
      out.data[o + 1] = sum[1] / n;
      out.data[o + 2] = sum[2] / n;
      out.data[o + 3] = 1;
    }
  }
  return out;
}
