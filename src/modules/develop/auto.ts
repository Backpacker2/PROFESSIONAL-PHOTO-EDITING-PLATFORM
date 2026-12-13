import { encode, luma, type Vec3 } from "./color";
import type { FloatImage } from "./pipeline/image";
import type { DevelopSettings } from "./settings";

/**
 * Automatic adjustments measured from the image itself ("Auto" in the UI and the
 * Auto* flags of Lightroom presets). Every function takes the *unedited* source in linear
 * working space (usually a ≤1600 px proxy) and is deterministic, so results can be cached
 * per photo. These are this app's own algorithms; they aim for a neutral, well-exposed
 * starting point, not for Lightroom's exact numbers.
 */

/** Pixels are sampled on a grid so analysis stays fast on large images. */
const MAX_SAMPLES = 200_000;

function sampleStep(img: FloatImage): number {
  return Math.max(1, Math.floor(Math.sqrt((img.width * img.height) / MAX_SAMPLES)));
}

// ---------------------------------------------------------------------------
// White balance
// ---------------------------------------------------------------------------

/**
 * Gray-world white balance restricted to trustworthy pixels: unclipped, not too dark,
 * and weighted towards low-saturation pixels (strongly coloured objects are poor evidence
 * of the illuminant). Returns linear RGB gains normalised to unit luminance.
 */
export function measureAutoWhiteBalance(img: FloatImage): Vec3 {
  const step = sampleStep(img);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let weight = 0;
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const i = (y * img.width + x) * 4;
      const r = img.data[i];
      const g = img.data[i + 1];
      const b = img.data[i + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max >= 0.95 || luma(r, g, b) < 0.01 || min <= 0) continue;
      const saturation = (max - min) / max;
      const w = 1 / (1 + 8 * saturation * saturation);
      sr += r * w;
      sg += g * w;
      sb += b * w;
      weight += w;
    }
  }
  if (weight === 0 || sr <= 0 || sb <= 0) return [1, 1, 1];
  const gains: Vec3 = [clampGain(sg / sr), 1, clampGain(sg / sb)];
  const norm = luma(gains[0], gains[1], gains[2]);
  return [gains[0] / norm, gains[1] / norm, gains[2] / norm];
}

function clampGain(g: number): number {
  return Math.min(4, Math.max(0.25, g));
}

// ---------------------------------------------------------------------------
// Tone
// ---------------------------------------------------------------------------

export type AutoTone = Pick<DevelopSettings["light"], "exposure" | "contrast" | "highlights" | "shadows" | "whites" | "blacks">;

/** Target brightness (encoded 0..1) for the median pixel after auto exposure. */
const TARGET_MEDIAN = 0.42;

/**
 * Exposure from the median, then highlight/shadow recovery and white/black points from
 * the encoded luminance distribution after that exposure. `gains` are optional white balance
 * gains to apply first (so Auto tone sees the same colours the user sees). `exposureOffset`
 * is exposure (EV) the pipeline adds on its own, e.g. a RAW file's BaselineExposure; it is
 * subtracted from the returned slider value so the total lands on the target.
 */
export function measureAutoTone(img: FloatImage, gains: Vec3 = [1, 1, 1], exposureOffset = 0): AutoTone {
  const lumas = sampledLuma(img, gains);
  if (lumas.length === 0) return { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0 };
  lumas.sort();

  const median = Math.max(1e-5, percentile(lumas, 0.5));
  const targetLinear = Math.pow((TARGET_MEDIAN + 0.055) / 1.055, 2.4);
  const exposure = clampRound(Math.log2(targetLinear / median) - exposureOffset, -5, 5, 0.05);
  const gain = Math.pow(2, exposure + exposureOffset);

  const enc = (q: number) => encode(percentile(lumas, q) * gain);
  const p005 = enc(0.005);
  const p25 = enc(0.25);
  const p75 = enc(0.75);
  const p995 = enc(0.995);

  let bright = 0;
  let dark = 0;
  for (let i = 0; i < lumas.length; i++) {
    const e = encode(lumas[i] * gain);
    if (e > 0.85) bright++;
    else if (e < 0.15) dark++;
  }
  const brightFraction = bright / lumas.length;
  const darkFraction = dark / lumas.length;

  return {
    exposure,
    contrast: clampRound((0.35 - (p75 - p25)) * 120, -30, 40, 1),
    highlights: clampRound(-brightFraction * 300, -80, 0, 1),
    shadows: clampRound(darkFraction * 250, 0, 70, 1),
    whites: clampRound((0.97 - p995) * 150, -60, 60, 1),
    blacks: clampRound((0.02 - p005) * 200, -60, 30, 1),
  };
}

function sampledLuma(img: FloatImage, gains: Vec3): Float32Array {
  const step = sampleStep(img);
  const out = new Float32Array(Math.ceil(img.width / step) * Math.ceil(img.height / step));
  let n = 0;
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const i = (y * img.width + x) * 4;
      out[n++] = Math.max(0, luma(img.data[i] * gains[0], img.data[i + 1] * gains[1], img.data[i + 2] * gains[2]));
    }
  }
  return out.subarray(0, n);
}

/** `sorted` must be sorted ascending. */
function percentile(sorted: Float32Array, q: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[index];
}

function clampRound(value: number, min: number, max: number, step: number): number {
  const v = Math.min(max, Math.max(min, value));
  return Math.round(v / step) * step + 0; // "+ 0" turns -0 into 0
}

// ---------------------------------------------------------------------------
// Lateral chromatic aberration
// ---------------------------------------------------------------------------

/** Radial scale offsets searched for red and blue relative to green. */
const CA_SEARCH_RANGE = 0.004;
const CA_SEARCH_STEPS = 32;

/**
 * Lateral CA shows up as the red and blue images being slightly larger or smaller than green
 * around the optical centre. For each candidate scale s, red/blue are sampled at radius
 * r·(1+s) and compared with green's radial gradient at strong edges; the best-correlating
 * scale is the measured offset. The result plugs into RenderContext.autoCa, where the
 * geometry stage samples red at d·(1 + red) — exactly undoing the measured magnification.
 */
export function measureLateralCa(img: FloatImage): { red: number; blue: number } {
  const edges = collectRadialEdges(img);
  if (edges.length < 50) return { red: 0, blue: 0 };
  return { red: bestScale(img, edges, 0), blue: bestScale(img, edges, 2) };
}

interface EdgeSample {
  /** Offset from the centre, in pixels. */
  dx: number;
  dy: number;
  /** Radial direction, as long as the probe's half width (see collectRadialEdges). */
  ux: number;
  uy: number;
  /** Green's radial derivative at this point. */
  gradient: number;
}

function collectRadialEdges(img: FloatImage): EdgeSample[] {
  const { width: w, height: h } = img;
  const cx = w / 2;
  const cy = h / 2;
  const radius = Math.hypot(cx, cy);
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 60_000)));
  // The gradient is read across ±probe pixels. It must span the sampling step, or an edge that
  // lies between two sample points is never seen (on a regular pattern: none at all).
  const probe = Math.max(1, step / 2);
  const candidates: EdgeSample[] = [];
  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.hypot(dx, dy);
      // CA grows with radius; the centre carries almost no information.
      if (r < radius * 0.3) continue;
      const ux = (dx / r) * probe;
      const uy = (dy / r) * probe;
      const gradient =
        sampleChannel(img, 1, x + 0.5 + ux, y + 0.5 + uy) - sampleChannel(img, 1, x + 0.5 - ux, y + 0.5 - uy);
      if (Math.abs(gradient) > 0.02) candidates.push({ dx, dy, ux, uy, gradient });
    }
  }
  // Keep the strongest edges only.
  candidates.sort((a, b) => Math.abs(b.gradient) - Math.abs(a.gradient));
  return candidates.slice(0, 4000);
}

function bestScale(img: FloatImage, edges: EdgeSample[], channel: number): number {
  const cx = img.width / 2;
  const cy = img.height / 2;
  let best = 0;
  let bestScore = -Infinity;
  for (let k = 0; k <= CA_SEARCH_STEPS; k++) {
    const s = -CA_SEARCH_RANGE + (2 * CA_SEARCH_RANGE * k) / CA_SEARCH_STEPS;
    let dot = 0;
    let norm = 0;
    for (const e of edges) {
      const px = cx + e.dx * (1 + s);
      const py = cy + e.dy * (1 + s);
      const g = sampleChannel(img, channel, px + e.ux, py + e.uy) - sampleChannel(img, channel, px - e.ux, py - e.uy);
      dot += g * e.gradient;
      norm += g * g;
    }
    const score = norm > 0 ? dot / Math.sqrt(norm) : -Infinity;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

/** Bilinear sample of one channel at continuous pixel coordinates (centres at i + 0.5). */
function sampleChannel(img: FloatImage, c: number, px: number, py: number): number {
  const x = Math.min(Math.max(px - 0.5, 0), img.width - 1);
  const y = Math.min(Math.max(py - 0.5, 0), img.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, img.width - 1);
  const y1 = Math.min(y0 + 1, img.height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = img.data;
  const w = img.width;
  const a = d[(y0 * w + x0) * 4 + c];
  const b = d[(y0 * w + x1) * 4 + c];
  const e = d[(y1 * w + x0) * 4 + c];
  const f = d[(y1 * w + x1) * 4 + c];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (e * (1 - fx) + f * fx) * fy;
}

// ---------------------------------------------------------------------------
// Combined analysis
// ---------------------------------------------------------------------------

export interface AutoAnalysis {
  whiteBalance: Vec3;
  tone: AutoTone;
  lateralCa: { red: number; blue: number };
}

/** Runs all measurements once; cache the result per photo. */
export function analyzeImage(img: FloatImage, options: { exposureOffset?: number } = {}): AutoAnalysis {
  const whiteBalance = measureAutoWhiteBalance(img);
  return {
    whiteBalance,
    tone: measureAutoTone(img, whiteBalance, options.exposureOffset ?? 0),
    lateralCa: measureLateralCa(img),
  };
}
