import type { FloatImage } from "@/modules/develop/pipeline/image";

/** How the exported image is sized. Values are in pixels (megapixels for "megapixels"). */
export type ResizeMode = "none" | "longEdge" | "shortEdge" | "width" | "height" | "megapixels";

export interface ResizeOptions {
  mode: ResizeMode;
  value: number;
  /** Never enlarge beyond the rendered size (the usual choice). */
  dontEnlarge: boolean;
}

/** Target size for an image of `width`×`height`, keeping the aspect ratio. */
export function targetSize(width: number, height: number, o: ResizeOptions): [number, number] {
  if (o.mode === "none" || !(o.value > 0)) return [width, height];
  let scale: number;
  switch (o.mode) {
    case "longEdge":
      scale = o.value / Math.max(width, height);
      break;
    case "shortEdge":
      scale = o.value / Math.min(width, height);
      break;
    case "width":
      scale = o.value / width;
      break;
    case "height":
      scale = o.value / height;
      break;
    case "megapixels":
      scale = Math.sqrt((o.value * 1_000_000) / (width * height));
      break;
  }
  if (o.dontEnlarge) scale = Math.min(1, scale);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

const LANCZOS_A = 3;

function lanczos(x: number): number {
  if (x === 0) return 1;
  if (x <= -LANCZOS_A || x >= LANCZOS_A) return 0;
  const px = Math.PI * x;
  return (LANCZOS_A * Math.sin(px) * Math.sin(px / LANCZOS_A)) / (px * px);
}

/** Per output pixel: first source index and normalised weights (Lanczos-3, widened when shrinking). */
function weights(srcSize: number, dstSize: number): { start: Int32Array; count: number; w: Float32Array } {
  const scale = dstSize / srcSize;
  const support = scale < 1 ? LANCZOS_A / scale : LANCZOS_A;
  const count = Math.ceil(support * 2) + 1;
  const start = new Int32Array(dstSize);
  const w = new Float32Array(dstSize * count);
  for (let i = 0; i < dstSize; i++) {
    const center = (i + 0.5) / scale;
    const first = Math.floor(center - support);
    start[i] = first;
    let sum = 0;
    for (let k = 0; k < count; k++) {
      const s = first + k;
      const v = lanczos(((s + 0.5 - center) * Math.min(1, scale)));
      w[i * count + k] = v;
      sum += v;
    }
    for (let k = 0; k < count; k++) w[i * count + k] /= sum || 1;
  }
  return { start, count, w };
}

/**
 * Resamples a float RGBA image with a separable Lanczos-3 filter (antialiased when shrinking).
 * Feed it linear-light data: resampling encoded values darkens fine detail.
 */
export function resample(img: FloatImage, width: number, height: number): FloatImage {
  if (width === img.width && height === img.height) return img;
  const hx = weights(img.width, width);
  const hy = weights(img.height, height);
  const tmp = new Float32Array(width * img.height * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < hx.count; k++) {
        const sx = Math.min(img.width - 1, Math.max(0, hx.start[x] + k));
        const wk = hx.w[x * hx.count + k];
        const i = (y * img.width + sx) * 4;
        r += img.data[i] * wk;
        g += img.data[i + 1] * wk;
        b += img.data[i + 2] * wk;
      }
      const o = (y * width + x) * 4;
      tmp[o] = r;
      tmp[o + 1] = g;
      tmp[o + 2] = b;
    }
  }
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < hy.count; k++) {
        const sy = Math.min(img.height - 1, Math.max(0, hy.start[y] + k));
        const wk = hy.w[y * hy.count + k];
        const i = (sy * width + x) * 4;
        r += tmp[i] * wk;
        g += tmp[i + 1] * wk;
        b += tmp[i + 2] * wk;
      }
      const o = (y * width + x) * 4;
      // Lanczos rings slightly below zero at hard edges; negative light is not meaningful.
      out[o] = Math.max(0, r);
      out[o + 1] = Math.max(0, g);
      out[o + 2] = Math.max(0, b);
      out[o + 3] = 1;
    }
  }
  return { width, height, data: out };
}
