import { applyMat3, decode, encode, luma, smoothstep, SRGB_TO_WORKING, type Vec3 } from "../color";
import { blurPlan, gaussianKernel } from "./filters";
import type { FloatImage } from "./image";
import type { RenderParams } from "./params";

/**
 * Creative Studio looks (CPU reference; shaders.ts CREATIVE_* mirror it).
 *
 * Glow, halation and soft focus spread light: each takes the image (or only its bright parts)
 * in linear light, blurs it at reduced resolution and adds it back. Light leak and flare are
 * light added by position; duotone maps brightness to a two-colour gradient. Tilt-shift blends
 * the image towards two blurred copies (TILT_NEAR of the strongest blur, and the strongest) by
 * distance from a sharp band. All of them work on the colour-stage image (after local
 * adjustments), before sharpening, vignette and grain. Tilt-shift is applied first, but the glow,
 * halation and soft-focus buffers are made from the image before it (their own blur hides this).
 */

/** Colour of halation (the red layer of film glows first). */
export const HALATION_COLOR: Vec3 = [1, 0.35, 0.12];
/** Colour of the flare light (warm white). */
export const FLARE_COLOR: Vec3 = [1, 0.92, 0.8];

/** The weaker tilt-shift blur, as a fraction of the strongest. */
export const TILT_NEAR = 1 / 3;
/** Distance (fraction of the long side) over which tilt-shift goes from sharp to the strongest blur. */
export const TILT_RAMP = 0.25;

/** Which part of the image a light buffer spreads. */
export enum Spread {
  /** Highlights above the glow threshold. */
  Glow = 0,
  /** Bright areas (fixed threshold), for halation. */
  Halation = 1,
  /** Everything, for soft focus. */
  All = 2,
}

/** An RGB image blurred at 1/factor of the output resolution (linear light). */
export interface LightBuffer {
  image: FloatImage;
  factor: number;
}

/** The part of a linear pixel that a buffer of this kind spreads. */
export function spreadSource(lin: Vec3, kind: Spread, glowThreshold: number): Vec3 {
  if (kind === Spread.All) return lin;
  const l = luma(lin[0], lin[1], lin[2]);
  const k = kind === Spread.Glow ? smoothstep(glowThreshold * 0.8, glowThreshold * 1.25 + 0.01, l) : smoothstep(0.45, 0.9, l);
  return [lin[0] * k, lin[1] * k, lin[2] * k];
}

/** Linear-light colour (working space) of hue `hue`° at HSV saturation `sat` and full value, chosen in sRGB. */
export function hueColor(hue: number, sat: number): Vec3 {
  const h = (((hue % 360) + 360) % 360) / 60;
  const c = sat;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const m = 1 - c;
  return applyMat3(SRGB_TO_WORKING, [decode(r + m), decode(g + m), decode(b + m)]);
}

/** Chroma (colour minus its grey) of a hue in encoded working values, for duotone. */
export function hueChroma(hue: number): Vec3 {
  const lin = hueColor(hue, 1);
  const enc: Vec3 = [encode(Math.max(0, lin[0])), encode(Math.max(0, lin[1])), encode(Math.max(0, lin[2]))];
  const grey = luma(enc[0], enc[1], enc[2]);
  return [enc[0] - grey, enc[1] - grey, enc[2] - grey];
}

/**
 * Builds a light buffer from the encoded image: the spread part of each pixel (linear light),
 * averaged over factor × factor blocks, then blurred (separable Gaussian, edge-clamped).
 */
export function lightBuffer(img: FloatImage, kind: Spread, sigma: number, glowThreshold: number): LightBuffer {
  const { factor, sigma: small } = blurPlan(sigma);
  const w = Math.ceil(img.width / factor);
  const h = Math.ceil(img.height / factor);
  const down = new Float32Array(w * h * 4);
  for (let by = 0; by < h; by++) {
    for (let bx = 0; bx < w; bx++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = by * factor; y < Math.min((by + 1) * factor, img.height); y++) {
        for (let x = bx * factor; x < Math.min((bx + 1) * factor, img.width); x++) {
          const i = (y * img.width + x) * 4;
          const s = spreadSource([decode(img.data[i]), decode(img.data[i + 1]), decode(img.data[i + 2])], kind, glowThreshold);
          sum[0] += s[0];
          sum[1] += s[1];
          sum[2] += s[2];
          n++;
        }
      }
      down.set([sum[0] / n, sum[1] / n, sum[2] / n, 1], (by * w + bx) * 4);
    }
  }
  return { image: blurBuffer({ width: w, height: h, data: down }, small), factor };
}

/** Separable Gaussian blur of all four channels (edge-clamped), as the shaders' BLUR_RGB_SHADER. */
export function blurBuffer(img: FloatImage, sigma: number): FloatImage {
  const { width: w, height: h } = img;
  const k = gaussianKernel(sigma);
  const r = (k.length - 1) / 2;
  const pass = (src: Float32Array, dx: number, dy: number) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let a = 0;
        let b = 0;
        let c = 0;
        let d = 0;
        for (let t = -r; t <= r; t++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx * t));
          const yy = Math.min(h - 1, Math.max(0, y + dy * t));
          const i = (yy * w + xx) * 4;
          a += src[i] * k[t + r];
          b += src[i + 1] * k[t + r];
          c += src[i + 2] * k[t + r];
          d += src[i + 3] * k[t + r];
        }
        out.set([a, b, c, d], (y * w + x) * 4);
      }
    }
    return out;
  };
  return { width: w, height: h, data: pass(pass(img.data, 1, 0), 0, 1) };
}

/** Bilinear RGB read of a light buffer at full-resolution pixel (x, y) (same as the shaders' samplePlane). */
export function sampleLight(buffer: LightBuffer, x: number, y: number): Vec3 {
  const v = sampleBuffer(buffer, x, y);
  return [v[0], v[1], v[2]];
}

/** Bilinear RGBA read of a buffer at full-resolution pixel (x, y). */
export function sampleBuffer(buffer: LightBuffer, x: number, y: number): [number, number, number, number] {
  const { width, height, data } = buffer.image;
  const px = Math.min(Math.max((x + 0.5) / buffer.factor - 0.5, 0), width - 1);
  const py = Math.min(Math.max((y + 0.5) / buffer.factor - 0.5, 0), height - 1);
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = px - x0;
  const fy = py - y0;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const a = data[(y0 * width + x0) * 4 + c];
    const b = data[(y0 * width + x1) * 4 + c];
    const d = data[(y1 * width + x0) * 4 + c];
    const e = data[(y1 * width + x1) * 4 + c];
    out[c] = (a + (b - a) * fx) * (1 - fy) + (d + (e - d) * fx) * fy;
  }
  return out;
}

/** True when any creative look is on. */
export function creativeActive(p: RenderParams): boolean {
  return p.glowAmount > 0 || p.halationAmount > 0 || p.softAmount > 0 || p.leakAmount > 0 || p.flareAmount > 0 || p.duoAmount > 0 || p.tiltSigma > 0;
}

/**
 * The tilt-shift band's normal and a point on its centre line (fraction of a width × height
 * frame). The band turns about the frame's centre; `position` (0..100) moves it across itself,
 * over the frame's whole extent in that direction (at 0°: the height, top to bottom; at 90°:
 * the width, left to right), so the slider moves the band at every angle.
 */
export function tiltBand(angle: number, position: number, width: number, height: number): { tiltCenter: [number, number]; tiltNormal: [number, number] } {
  const n: [number, number] = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)];
  const extent = Math.abs(n[0]) * width + Math.abs(n[1]) * height;
  const t = ((position - 50) / 100) * extent;
  return { tiltCenter: [0.5 + (t * n[0]) / width, 0.5 + (t * n[1]) / height], tiltNormal: n };
}

/**
 * How blurred tilt-shift makes output pixel (x, y): 0 inside the sharp band, rising smoothly to 1
 * at TILT_RAMP beyond its edge (distances in fractions of the long side).
 */
export function tiltWeight(x: number, y: number, p: RenderParams): number {
  const long = Math.max(p.outWidth, p.outHeight);
  const dx = (x + 0.5 - p.tiltCenter[0] * p.outWidth) / long;
  const dy = (y + 0.5 - p.tiltCenter[1] * p.outHeight) / long;
  const d = Math.abs(dx * p.tiltNormal[0] + dy * p.tiltNormal[1]);
  return smoothstep(p.tiltHalf, p.tiltHalf + TILT_RAMP, d);
}

export interface LightBuffers {
  glow: LightBuffer | null;
  halation: LightBuffer | null;
  soft: LightBuffer | null;
  tiltNear: LightBuffer | null;
  tiltFar: LightBuffer | null;
}

export function lightBuffers(img: FloatImage, p: RenderParams): LightBuffers {
  return {
    glow: p.glowAmount > 0 ? lightBuffer(img, Spread.Glow, p.glowSigma, p.glowThreshold) : null,
    halation: p.halationAmount > 0 ? lightBuffer(img, Spread.Halation, p.halationSigma, 0) : null,
    soft: p.softAmount > 0 ? lightBuffer(img, Spread.All, p.softSigma, 0) : null,
    tiltNear: p.tiltSigma > 0 ? lightBuffer(img, Spread.All, tiltNearSigma(p.tiltSigma), 0) : null,
    tiltFar: p.tiltSigma > 0 ? lightBuffer(img, Spread.All, p.tiltSigma, 0) : null,
  };
}

/** The weaker tilt-shift blur (at least one pixel). */
export function tiltNearSigma(sigma: number): number {
  return Math.max(1, sigma * TILT_NEAR);
}

/** The creative stage for one pixel: encoded working values in and out. */
export function creativeStage(input: Vec3, x: number, y: number, buffers: LightBuffers, p: RenderParams): Vec3 {
  let lin: Vec3 = [decode(input[0]), decode(input[1]), decode(input[2])];
  if (buffers.tiltNear && buffers.tiltFar) {
    // Sharp → weaker blur over the first half of the ramp, weaker → strongest over the second.
    const w = tiltWeight(x, y, p);
    const near = sampleLight(buffers.tiltNear, x, y);
    const far = sampleLight(buffers.tiltFar, x, y);
    lin = w < 0.5 ? mix3(lin, near, 2 * w) : mix3(near, far, 2 * w - 1);
  }
  if (buffers.glow) {
    const g = sampleLight(buffers.glow, x, y);
    for (let c = 0; c < 3; c++) lin[c] += 2 * p.glowAmount * g[c];
  }
  if (buffers.halation) {
    const h = sampleLight(buffers.halation, x, y);
    const l = luma(h[0], h[1], h[2]);
    for (let c = 0; c < 3; c++) lin[c] += 2 * p.halationAmount * l * HALATION_COLOR[c];
  }
  if (buffers.soft) {
    const s = sampleLight(buffers.soft, x, y);
    for (let c = 0; c < 3; c++) lin[c] += 0.8 * p.softAmount * (Math.max(lin[c], s[c]) - lin[c]);
  }
  const u = (x + 0.5) / p.outWidth - 0.5;
  const v = (y + 0.5) / p.outHeight - 0.5;
  if (p.leakAmount > 0) {
    // 0 at the far side, rising towards the edge the light comes from.
    const e = u * p.leakDir[0] + v * p.leakDir[1] + 0.5;
    const w = p.leakAmount * smoothstep(0.35, 1.15, e);
    for (let c = 0; c < 3; c++) if (lin[c] < 1) lin[c] = 1 - (1 - lin[c]) * (1 - w * p.leakColor[c]); // screen
  }
  if (p.flareAmount > 0) {
    const long = Math.max(p.outWidth, p.outHeight);
    const dx = (x + 0.5 - p.flareCenter[0] * p.outWidth) / long;
    const dy = (y + 0.5 - p.flareCenter[1] * p.outHeight) / long;
    const r2 = dx * dx + dy * dy;
    const ring = (Math.sqrt(r2) - 0.22) / 0.012;
    const f = 1.6 * Math.exp(-r2 / (2 * 0.015 * 0.015)) + 0.35 * Math.exp(-r2 / (2 * 0.12 * 0.12)) + 0.12 * Math.exp(-ring * ring);
    for (let c = 0; c < 3; c++) lin[c] += p.flareAmount * f * FLARE_COLOR[c];
  }
  const out: Vec3 = [encode(lin[0]), encode(lin[1]), encode(lin[2])];
  if (p.duoAmount > 0) {
    const t = Math.min(1, Math.max(0, luma(out[0], out[1], out[2])));
    const k = 3.6 * t * (1 - t);
    for (let c = 0; c < 3; c++) {
      const duo = t + k * (p.duoShadow[c] + (p.duoHighlight[c] - p.duoShadow[c]) * t);
      out[c] += (duo - out[c]) * p.duoAmount;
    }
  }
  return out;
}

const mix3 = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
