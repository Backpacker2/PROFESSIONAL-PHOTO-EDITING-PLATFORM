/**
 * Float RGBA image used throughout the develop pipeline.
 * Pixel (x, y) channel c lives at data[(y * width + x) * 4 + c].
 */
export interface FloatImage {
  width: number;
  height: number;
  data: Float32Array;
}

export function createImage(width: number, height: number): FloatImage {
  return { width, height, data: new Float32Array(width * height * 4) };
}

/** Single-channel float plane (luma, masks, dark channel…). */
export interface Plane {
  width: number;
  height: number;
  data: Float32Array;
}

export function createPlane(width: number, height: number): Plane {
  return { width, height, data: new Float32Array(width * height) };
}

/** Bilinear sample of a plane at continuous pixel coordinates (pixel centres at i + 0.5), edge-clamped. */
export function samplePlane(plane: Plane, px: number, py: number): number {
  const { width, height, data } = plane;
  const x = Math.min(Math.max(px - 0.5, 0), width - 1);
  const y = Math.min(Math.max(py - 0.5, 0), height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const a = data[y0 * width + x0];
  const b = data[y0 * width + x1];
  const c = data[y1 * width + x0];
  const d = data[y1 * width + x1];
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/**
 * Samples a low-resolution plane that was produced by downsampling a full-size image by `factor`,
 * at the centre of full-size pixel (x, y).
 */
export function sampleDownsampled(plane: Plane, factor: number, x: number, y: number): number {
  return samplePlane(plane, (x + 0.5) / factor, (y + 0.5) / factor);
}
