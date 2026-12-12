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
 * Feed it linear-light data: resampling encoded values darkens fine detail. Straight alpha is
 * carried: colours are weighted by alpha (premultiplied) while filtering, so the colour of
 * transparent pixels does not bleed into the edges.
 */
export function resample(img: FloatImage, width: number, height: number): FloatImage {
  if (width === img.width && height === img.height) return img;
  let hasAlpha = false;
  for (let i = 3; i < img.data.length && !hasAlpha; i += 4) hasAlpha = img.data[i] < 1;
  const hx = weights(img.width, width);
  const hy = weights(img.height, height);
  const tmp = new Float32Array(width * img.height * 4);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < hx.count; k++) {
        const sx = Math.min(img.width - 1, Math.max(0, hx.start[x] + k));
        const wk = hx.w[x * hx.count + k];
        const i = (y * img.width + sx) * 4;
        const pa = hasAlpha ? img.data[i + 3] : 1;
        r += img.data[i] * pa * wk;
        g += img.data[i + 1] * pa * wk;
        b += img.data[i + 2] * pa * wk;
        a += pa * wk;
      }
      const o = (y * width + x) * 4;
      tmp[o] = r;
      tmp[o + 1] = g;
      tmp[o + 2] = b;
      tmp[o + 3] = a;
    }
  }
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < hy.count; k++) {
        const sy = Math.min(img.height - 1, Math.max(0, hy.start[y] + k));
        const wk = hy.w[y * hy.count + k];
        const i = (sy * width + x) * 4;
        r += tmp[i] * wk;
        g += tmp[i + 1] * wk;
        b += tmp[i + 2] * wk;
        a += tmp[i + 3] * wk;
      }
      const o = (y * width + x) * 4;
      // Lanczos rings slightly below zero at hard edges; negative light is not meaningful.
      if (!hasAlpha) {
        out[o] = Math.max(0, r);
        out[o + 1] = Math.max(0, g);
        out[o + 2] = Math.max(0, b);
        out[o + 3] = 1;
        continue;
      }
      const alpha = Math.min(1, Math.max(0, a));
      // Back to straight alpha; fully transparent pixels get black.
      const k = alpha > 1e-6 ? 1 / Math.max(a, alpha) : 0;
      out[o] = Math.max(0, r * k);
      out[o + 1] = Math.max(0, g * k);
      out[o + 2] = Math.max(0, b * k);
      out[o + 3] = alpha;
    }
  }
  return { width, height, data: out };
}
