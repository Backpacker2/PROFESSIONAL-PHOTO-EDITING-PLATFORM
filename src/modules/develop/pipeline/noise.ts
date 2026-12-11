import { smoothstep } from "../color";

/**
 * Deterministic integer hash noise. The GLSL version (shaders.ts) uses the same constants with
 * 32-bit unsigned arithmetic, so CPU and GPU grain are identical.
 */
export function hash2(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

/** Smooth value noise with lattice spacing `cell` pixels. Returns 0..1. */
export function valueNoise(px: number, py: number, cell: number, seed: number): number {
  const gx = px / cell;
  const gy = py / cell;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = smoothstep(0, 1, gx - ix);
  const fy = smoothstep(0, 1, gy - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

/** Film grain value for an output pixel: 0 mean, roughly -1..1. */
export function grainNoise(x: number, y: number, size: number, roughness: number): number {
  const fine = valueNoise(x + 0.5, y + 0.5, size, 17);
  const coarse = valueNoise(x + 0.5, y + 0.5, size * 2.3, 29);
  const n = fine + (coarse - fine) * (1 - roughness) * 0.6;
  return (n - 0.5) * 2;
}
