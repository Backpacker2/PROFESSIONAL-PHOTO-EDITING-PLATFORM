import type { RenderParams } from "./params";

/**
 * Inverse geometric mapping: output (cropped) pixel → source pixel.
 *
 * Chain, applied backwards from what the user sees:
 *   output pixel → crop box (rotated by the straighten angle) → Geometry homography⁻¹
 *   → lens distortion → per-channel lateral CA scale → source pixel.
 * Coordinates are normalised by the half-diagonal of the source, so the corners are at radius 1.
 */

export interface SourceSample {
  /** Source pixel coordinates for red, green and blue (CA shifts red/blue radially). */
  rx: number;
  ry: number;
  gx: number;
  gy: number;
  bx: number;
  by: number;
  /** Squared normalised radius in the source (for lens vignetting correction). */
  r2: number;
}

export function mapOutputToSource(
  params: RenderParams,
  srcWidth: number,
  srcHeight: number,
  ox: number,
  oy: number,
): SourceSample {
  const R = 0.5 * Math.hypot(srcWidth, srcHeight);
  const cx = srcWidth / 2;
  const cy = srcHeight / 2;

  // Output pixel centre relative to the crop centre, in source pixels.
  const lx = (ox + 0.5 - params.outWidth / 2) * (params.cropSize[0] / params.outWidth);
  const ly = (oy + 0.5 - params.outHeight / 2) * (params.cropSize[1] / params.outHeight);
  const cos = Math.cos(params.cropAngle);
  const sin = Math.sin(params.cropAngle);
  const tx = (params.cropCenter[0] + cos * lx - sin * ly - cx) / R;
  const ty = (params.cropCenter[1] + sin * lx + cos * ly - cy) / R;

  const h = params.inverseHomography;
  const hw = h[6] * tx + h[7] * ty + h[8];
  const ux = (h[0] * tx + h[1] * ty + h[2]) / hw;
  const uy = (h[3] * tx + h[4] * ty + h[5]) / hw;

  const r2u = ux * ux + uy * uy;
  const dist = 1 + params.distortionK * r2u;
  const dx = ux * dist;
  const dy = uy * dist;

  return {
    rx: dx * params.caScaleRed * R + cx,
    ry: dy * params.caScaleRed * R + cy,
    gx: dx * R + cx,
    gy: dy * R + cy,
    bx: dx * params.caScaleBlue * R + cx,
    by: dy * params.caScaleBlue * R + cy,
    r2: dx * dx + dy * dy,
  };
}

/** Lens vignetting correction gain at squared radius r2. */
export function lensVignetteGain(params: RenderParams, r2: number): number {
  return Math.max(0, 1 + params.lensVignette * r2 * 0.8);
}
