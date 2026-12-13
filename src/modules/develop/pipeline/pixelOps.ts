import { decode, encode, hsvToRgb, luma, rgbToHsv, smoothstep, type Vec3 } from "../color";
import { MASTER_DOMAIN, sampleLut } from "../toneLut";
import { applyPointColors } from "../pointColor";
import { grainNoise } from "./noise";
import { BAND_HUES, type GradeParams, type RenderParams } from "./params";

/**
 * Per-pixel operations of the pipeline, in pipeline order. The GLSL shaders in shaders.ts are
 * line-by-line translations of these functions; keep both in sync (the GL/CPU consistency test
 * in the browser suite fails when they drift).
 */

/** Stage A: linear working RGB → white balance, exposure, calibration → encoded. */
export function linearStage(rgb: Vec3, p: RenderParams): Vec3 {
  const m = p.linearMatrix;
  const r = m[0] * rgb[0] + m[1] * rgb[1] + m[2] * rgb[2];
  const g = m[3] * rgb[0] + m[4] * rgb[1] + m[5] * rgb[2];
  const b = m[6] * rgb[0] + m[7] * rgb[1] + m[8] * rgb[2];
  return [encode(Math.max(0, r)), encode(Math.max(0, g)), encode(Math.max(0, b))];
}

/**
 * Weights of the eight colour bands for a hue (degrees). Piecewise linear between neighbouring
 * band centres, so the weights always sum to 1.
 */
export function bandWeights(hue: number, out: Float32Array): void {
  out.fill(0);
  const n = BAND_HUES.length;
  for (let i = 0; i < n; i++) {
    const a = BAND_HUES[i];
    const b = i + 1 < n ? BAND_HUES[i + 1] : 360;
    if (hue >= a && hue < b) {
      const t = (hue - a) / (b - a);
      out[i] = 1 - t;
      out[(i + 1) % n] += t;
      return;
    }
  }
  out[0] = 1;
}

/** Stage Tone: dehaze (linear) then global tone LUT. Input/output encoded. */
export function toneStage(enc: Vec3, dark: number, atmosphere: Vec3, p: RenderParams): Vec3 {
  let c = enc;
  if (p.dehaze !== 0) {
    const lin: Vec3 = [decode(c[0]), decode(c[1]), decode(c[2])];
    let out: Vec3;
    if (p.dehaze > 0) {
      const t = Math.max(0.15, 1 - 0.95 * p.dehaze * dark);
      out = [
        (lin[0] - atmosphere[0]) / t + atmosphere[0],
        (lin[1] - atmosphere[1]) / t + atmosphere[1],
        (lin[2] - atmosphere[2]) / t + atmosphere[2],
      ];
    } else {
      const k = -p.dehaze * 0.6;
      out = [lin[0] + (atmosphere[0] - lin[0]) * k, lin[1] + (atmosphere[1] - lin[1]) * k, lin[2] + (atmosphere[2] - lin[2]) * k];
    }
    c = [encode(Math.max(0, out[0])), encode(Math.max(0, out[1])), encode(Math.max(0, out[2]))];
  }
  const lut = p.toneLut;
  const t: Vec3 = [
    sampleLut(lut, 0, c[0], MASTER_DOMAIN),
    sampleLut(lut, 0, c[1], MASTER_DOMAIN),
    sampleLut(lut, 0, c[2], MASTER_DOMAIN),
  ];
  return [sampleLut(lut, 1, t[0], 1), sampleLut(lut, 2, t[1], 1), sampleLut(lut, 3, t[2], 1)];
}

const weights = new Float32Array(8);

function addGrade(rgb: Vec3, g: GradeParams, w: number): void {
  rgb[0] += (g.tint[0] + g.lum) * w;
  rgb[1] += (g.tint[1] + g.lum) * w;
  rgb[2] += (g.tint[2] + g.lum) * w;
}

/** Stage Colour: clarity/texture, colour mixer or B&W, vibrance/saturation, colour grading. */
export function colorStage(input: Vec3, clarityBlur: number, textureBlur: number, p: RenderParams): Vec3 {
  let rgb: Vec3 = [input[0], input[1], input[2]];

  // Local contrast (luminance only).
  if (p.clarity !== 0 || p.texture !== 0) {
    const y = luma(rgb[0], rgb[1], rgb[2]);
    const mid = 1 - (2 * y - 1) * (2 * y - 1);
    let y2 = y + p.clarity * (y - clarityBlur) * 1.5 * mid + p.texture * (y - textureBlur) * 1.2;
    y2 = Math.max(0, y2);
    if (y > 1e-4) {
      const k = y2 / y;
      rgb = [rgb[0] * k, rgb[1] * k, rgb[2] * k];
    } else {
      rgb = [y2, y2, y2];
    }
  }

  const [h, s, v] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
  bandWeights(h, weights);
  const satWeight = smoothstep(0, 0.25, s);

  if (p.bwEnabled) {
    // Black & white: per-band brightness mix of the original colours.
    const y = luma(rgb[0], rgb[1], rgb[2]);
    let mixAmount = 0;
    for (let i = 0; i < 8; i++) mixAmount += weights[i] * p.bwMix[i];
    const gray = Math.max(0, y * (1 + mixAmount * s * 0.8));
    rgb = [gray, gray, gray];
  } else {
    if (p.hslActive) {
      let dh = 0;
      let sf = 1;
      let lf = 0;
      for (let i = 0; i < 8; i++) {
        dh += weights[i] * p.hslHue[i];
        sf += weights[i] * p.hslSat[i];
        lf += weights[i] * p.hslLum[i];
      }
      const s2 = Math.min(1, Math.max(0, s * sf));
      const v2 = Math.max(0, v * (1 + lf * 0.6 * satWeight * Math.min(1, s * 2)));
      rgb = hsvToRgb(h + dh * satWeight, s2, v2);
    }
    if (p.pointColors.length > 0) {
      const [ph, ps, pv] = applyPointColors(rgbToHsv(rgb[0], rgb[1], rgb[2]), p.pointColors);
      rgb = hsvToRgb(ph, ps, pv);
    }
    if (p.saturation !== 0 || p.vibrance !== 0) {
      const y = luma(rgb[0], rgb[1], rgb[2]);
      const sat = Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
      const skin = weights[1] + weights[0] * 0.5;
      const vib = p.vibrance > 0 ? p.vibrance * (1 - Math.min(1, sat)) * (1 - 0.5 * skin) : p.vibrance * (1 - 0.5 * Math.min(1, sat));
      const k = Math.max(0, (1 + p.saturation) * (1 + vib));
      rgb = [y + (rgb[0] - y) * k, y + (rgb[1] - y) * k, y + (rgb[2] - y) * k];
    }
  }

  if (p.gradeActive || p.shadowTint !== 0) {
    const y = luma(rgb[0], rgb[1], rgb[2]);
    const hi = smoothstep(p.gradePivot - p.gradeWidth, p.gradePivot + p.gradeWidth, y);
    const mid = 1 - Math.abs(2 * smoothstep(p.gradePivot - p.gradeWidth * 1.6, p.gradePivot + p.gradeWidth * 1.6, y) - 1);
    const wS = (1 - hi) * (1 - mid * 0.5);
    const wH = hi * (1 - mid * 0.5);
    if (p.gradeActive) {
      addGrade(rgb, p.gradeShadows, wS);
      addGrade(rgb, p.gradeMidtones, mid);
      addGrade(rgb, p.gradeHighlights, wH);
      addGrade(rgb, p.gradeGlobal, 1);
    }
    if (p.shadowTint !== 0) rgb[1] *= 1 - p.shadowTint * 0.12 * (1 - hi);
  }

  return [Math.min(1, Math.max(0, rgb[0])), Math.min(1, Math.max(0, rgb[1])), Math.min(1, Math.max(0, rgb[2]))];
}

/**
 * Post-crop vignette shape factor (0 in the centre … 1 at the corners) for output pixel (x, y).
 * Roundness 0 follows the frame's aspect (ellipse), +1 is a circle, -1 approaches a rounded rectangle.
 */
export function vignetteShape(p: RenderParams, x: number, y: number): number {
  const qx = Math.abs(((x + 0.5) / p.outWidth - 0.5) * 2);
  const qy = Math.abs(((y + 0.5) / p.outHeight - 0.5) * 2);
  const aspect = p.outWidth / p.outHeight;
  const ax = 1 + (aspect - 1) * Math.max(0, p.vignetteRoundness);
  const power = p.vignetteRoundness < 0 ? 2 - p.vignetteRoundness * 6 : 2;
  const corner = Math.pow(Math.pow(ax, power) + 1, 1 / power);
  const d = Math.pow(Math.pow(qx * ax, power) + Math.pow(qy, power), 1 / power) / corner;
  const start = 0.15 + p.vignetteMidpoint * 0.75;
  const width = 0.05 + p.vignetteFeather * 0.6;
  return smoothstep(start - width * 0.5, start + width * 0.5, d);
}

/** Stage Final: sharpening, post-crop vignette and grain. Input/output encoded 0..1. */
export function finalStage(
  input: Vec3,
  sharpenBlur: number,
  edgeStrength: number,
  x: number,
  y: number,
  p: RenderParams,
): Vec3 {
  const rgb: Vec3 = [input[0], input[1], input[2]];

  if (p.sharpenAmount > 0) {
    const l = luma(rgb[0], rgb[1], rgb[2]);
    let d = l - sharpenBlur;
    // Low Detail dampens large differences (halo suppression); high Detail keeps them.
    d *= p.sharpenDetail + (1 - p.sharpenDetail) / (1 + Math.abs(d) * 30);
    const mask = p.sharpenMasking > 0 ? smoothstep(p.sharpenMasking * 0.06, p.sharpenMasking * 0.06 + 0.03, edgeStrength) : 1;
    const add = d * p.sharpenAmount * mask;
    rgb[0] += add;
    rgb[1] += add;
    rgb[2] += add;
  }

  if (p.vignetteAmount !== 0) {
    const t = vignetteShape(p, x, y);
    const l = luma(rgb[0], rgb[1], rgb[2]);
    if (p.vignetteAmount < 0) {
      let k = 1 + p.vignetteAmount * t;
      k += (1 - k) * p.vignetteHighlights * smoothstep(0.5, 1, l);
      rgb[0] *= k;
      rgb[1] *= k;
      rgb[2] *= k;
    } else {
      const k = p.vignetteAmount * t * 0.8;
      rgb[0] += (1 - rgb[0]) * k;
      rgb[1] += (1 - rgb[1]) * k;
      rgb[2] += (1 - rgb[2]) * k;
    }
  }

  if (p.grainAmount > 0) {
    const l = luma(rgb[0], rgb[1], rgb[2]);
    const weight = 0.3 + 0.7 * 4 * l * (1 - l);
    const n = grainNoise(x, y, p.grainSize, p.grainRoughness) * p.grainAmount * 0.09 * weight;
    rgb[0] += n;
    rgb[1] += n;
    rgb[2] += n;
  }

  return [Math.min(1, Math.max(0, rgb[0])), Math.min(1, Math.max(0, rgb[1])), Math.min(1, Math.max(0, rgb[2]))];
}
