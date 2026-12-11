import { luma } from "../color";
import { createPlane, type FloatImage, type Plane } from "./image";

/**
 * Spatial filters of the pipeline. Every function here has a GLSL twin in shaders.ts that
 * follows the same sampling pattern (block boundaries, kernel radius, edge clamping).
 */

/** Largest Gaussian kernel radius used by any pass. Larger blurs are done at reduced resolution. */
export const MAX_KERNEL_RADIUS = 24;

/** Picks a downsample factor so that the remaining blur sigma fits the kernel. */
export function blurPlan(sigma: number): { factor: number; sigma: number } {
  const factor = Math.max(1, Math.ceil(sigma / (MAX_KERNEL_RADIUS / 3)));
  return { factor, sigma: sigma / factor };
}

export function kernelRadius(sigma: number): number {
  return Math.min(MAX_KERNEL_RADIUS, Math.max(1, Math.ceil(sigma * 3)));
}

/** Normalised 1D Gaussian weights for offsets -radius..radius. */
export function gaussianKernel(sigma: number): Float32Array {
  const radius = kernelRadius(sigma);
  const k = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/** Average luma of each factor×factor block (partial blocks at the edges average what exists). */
export function downsampleLuma(img: FloatImage, factor: number): Plane {
  const w = Math.ceil(img.width / factor);
  const h = Math.ceil(img.height / factor);
  const out = createPlane(w, h);
  for (let by = 0; by < h; by++) {
    for (let bx = 0; bx < w; bx++) {
      let sum = 0;
      let n = 0;
      const x1 = Math.min((bx + 1) * factor, img.width);
      const y1 = Math.min((by + 1) * factor, img.height);
      for (let y = by * factor; y < y1; y++) {
        for (let x = bx * factor; x < x1; x++) {
          const i = (y * img.width + x) * 4;
          sum += luma(img.data[i], img.data[i + 1], img.data[i + 2]);
          n++;
        }
      }
      out.data[by * w + bx] = sum / n;
    }
  }
  return out;
}

/** Separable Gaussian blur of a plane, edge-clamped. */
export function gaussianBlurPlane(plane: Plane, sigma: number): Plane {
  const k = gaussianKernel(sigma);
  const r = (k.length - 1) / 2;
  const { width: w, height: h } = plane;
  const tmp = createPlane(w, h);
  const out = createPlane(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const xx = Math.min(w - 1, Math.max(0, x + i));
        s += plane.data[y * w + xx] * k[i + r];
      }
      tmp.data[y * w + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) {
        const yy = Math.min(h - 1, Math.max(0, y + i));
        s += tmp.data[yy * w + x] * k[i + r];
      }
      out.data[y * w + x] = s;
    }
  }
  return out;
}

/** Blurred luma at a given full-resolution sigma, computed at reduced resolution when large. */
export function blurredLuma(img: FloatImage, sigma: number): { plane: Plane; factor: number } {
  const plan = blurPlan(sigma);
  return { plane: gaussianBlurPlane(downsampleLuma(img, plan.factor), plan.sigma), factor: plan.factor };
}
