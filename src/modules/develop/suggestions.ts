import { deepEqual } from "@/lib/deepEqual";
import { createId } from "@/lib/id";
import { segmentationInput } from "@/modules/ai/input";
import { greyOf } from "@/modules/ai/refine";
import { skyMask } from "@/modules/ai/sky";
import { encode, luma } from "./color";
import type { AutoAnalysis } from "./auto";
import { newMask, type MaskComponent } from "./masks";
import type { FloatImage } from "./pipeline/image";
import { cloneSettings, defaultSettingsFor, type DevelopSettings } from "./settings";

/**
 * Edit suggestions and Auto enhance.
 *
 * Each suggestion comes from a measurement of the photo (the Develop decode) or from what the
 * on-device models found in it, and proposes concrete settings the user can apply in one click.
 * A suggestion only touches a group the user has not edited yet (it compares with the photo's
 * defaults), so applying or editing by hand makes it go away. "Auto enhance" applies all the
 * corrections at once; creative suggestions (such as blurring the background) stay a choice.
 *
 * These are rules on measurements, not a learned model: each one says what it measured.
 */

export type SuggestionId = "tone" | "whiteBalance" | "straighten" | "noise" | "sky" | "portraitBackground";

export interface Suggestion {
  id: SuggestionId;
  /** "correction": fixes a measured problem (part of Auto enhance). "creative": a look to try. */
  kind: "correction" | "creative";
  title: string;
  /** What was measured, in words. */
  reason: string;
  /** The settings with the suggestion applied (a new object; the input is not changed). */
  apply(settings: DevelopSettings): DevelopSettings;
}

/** Measurements of the photo used by the suggestions (see measureForSuggestions). */
export interface PhotoMeasures {
  /** Tilt of the photo's dominant horizontal/vertical lines in degrees (y down), or null when there are none to trust. */
  tilt: number | null;
  /** Noise (standard deviation of encoded luminance, 0..1) estimated at full resolution. */
  noise: number;
  /** Fraction of the frame that looks like blue sky (the sky estimate of ai/sky.ts, blue pixels only). */
  sky: number;
}

export interface SuggestionInput {
  settings: DevelopSettings;
  isRaw: boolean;
  analysis: AutoAnalysis;
  measures: PhotoMeasures;
  /** Full size of the photo (width, height), for straightening. */
  size: [number, number];
  /** Content labels of the photo (catalog aiLabels), when known. */
  labels?: readonly string[];
}

/** Long side of the small sRGB copy used for the sky and line measurements. */
export const MEASURE_SIZE = 384;

/** Smallest exposure change (EV) worth suggesting. */
const MIN_EXPOSURE = 0.3;
/** Smallest straightening worth suggesting, and the largest that is believed to be a tilt. */
const MIN_TILT = 0.4;
const MAX_TILT = 10;
/** Noise (encoded luminance σ at full size) above which noise reduction is suggested (≈ 2/255). */
const NOISE_THRESHOLD = 0.008;
/** Sky share of the frame above which a sky mask is suggested. */
const MIN_SKY = 0.08;
/** White balance gains further apart than this ratio count as a colour cast. */
const CAST_RATIO = 1.08;
/** Sky share of the frame above which a cool cast is put down to the sky rather than the light. */
const SKY_CAST_SHARE = 0.25;

// ---------------------------------------------------------------------------------------------
// Measurements
// ---------------------------------------------------------------------------------------------

/**
 * Measures the Develop decode (linear working RGB). `fullWidth` is the photo's full width, so
 * noise measured on a reduced decode can be scaled to full resolution.
 */
export function measureForSuggestions(image: FloatImage, isRaw: boolean, fullWidth: number): PhotoMeasures {
  const small = segmentationInput(image, isRaw, MEASURE_SIZE);
  const sky = skyMask(small);
  // Only blue sky counts: the sky estimate also takes bright grey for (overcast) sky, which would
  // make white and grey studio backdrops, walls and ceilings "sky" here.
  let skySum = 0;
  for (let i = 0; i < sky.length; i++) {
    const [r, g, b] = [small.data[i * 4] / 255, small.data[i * 4 + 1] / 255, small.data[i * 4 + 2] / 255];
    if (b >= r + 0.04 && b >= g - 0.02 && b > 0.3) skySum += sky[i];
  }
  // Box downscaling by k divides white noise by about k.
  const reduction = Math.max(1, fullWidth / Math.max(1, image.width));
  return {
    tilt: measureTilt(greyOf(small), small.width, small.height),
    noise: measureNoise(image) * reduction,
    sky: skySum / Math.max(1, sky.length),
  };
}

/** Edges within this many degrees of the peak take part in the summed-gradient angle. */
const PEAK_REACH = 5;

/**
 * Tilt of the photo from its straight edges. Every pixel with a strong gradient votes, weighted by
 * gradient strength, for the angle of its edge folded onto the nearest horizontal or vertical
 * (±45°). A clear peak within ±MAX_TILT means the photo has dominant straight lines; a spread-out
 * vote (texture, foliage) gives null. The angle itself comes from the summed gradient vectors of
 * the pixels near the peak: per-pixel Sobel angles are biased towards the axes on pixel-stepped
 * edges, but their sum over an edge is not (the differences telescope along each row and column).
 */
export function measureTilt(grey: Float32Array, width: number, height: number): number | null {
  if (width < 5 || height < 5) return null;
  const g = binomialBlur(grey, width, height); // keeps noise from scattering the votes
  const BIN = 0.25; // degrees
  const bins = new Float64Array(Math.round(90 / BIN));
  const count = (width - 2) * (height - 2);
  const gxs = new Float32Array(count);
  const gys = new Float32Array(count);
  const folds = new Float32Array(count);
  let total = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++, n++) {
      const i = y * width + x;
      const gx = g[i - width + 1] + 2 * g[i + 1] + g[i + width + 1] - g[i - width - 1] - 2 * g[i - 1] - g[i + width - 1];
      const gy = g[i + width - 1] + 2 * g[i + width] + g[i + width + 1] - g[i - width - 1] - 2 * g[i - width] - g[i - width + 1];
      const m = Math.hypot(gx, gy);
      folds[n] = NaN;
      if (m < 0.1) continue; // weak edges and noise do not vote
      // Direction of the edge (perpendicular to the gradient), folded to -45..45°.
      const angle = (Math.atan2(-gx, gy) * 180) / Math.PI;
      const folded = ((((angle + 45) % 90) + 90) % 90) - 45;
      gxs[n] = gx;
      gys[n] = gy;
      folds[n] = folded;
      bins[Math.min(bins.length - 1, Math.floor((folded + 45) / BIN))] += m;
      total += m;
    }
  }
  if (total === 0) return null;
  // Peak of the votes smoothed over ±1.5°, only within the believable range.
  const reach = 6;
  let best = -1;
  let bestWeight = 0;
  for (let b = 0; b < bins.length; b++) {
    const centre = (b + 0.5) * BIN - 45;
    if (Math.abs(centre) > MAX_TILT) continue;
    let w = 0;
    for (let k = -reach; k <= reach; k++) w += bins[(b + k + bins.length) % bins.length];
    if (w > bestWeight) {
      bestWeight = w;
      best = b;
    }
  }
  // Straight lines concentrate their votes; texture and foliage spread them over all angles.
  if (best < 0 || bestWeight < 0.2 * total) return null;
  const peak = (best + 0.5) * BIN - 45;
  // Sum the gradients near the peak, each turned by a multiple of 90° so it points along +y.
  let sx = 0;
  let sy = 0;
  for (let k = 0; k < count; k++) {
    const f = folds[k];
    if (Number.isNaN(f) || Math.abs(f - peak) > PEAK_REACH) continue;
    let gx = gxs[k];
    let gy = gys[k];
    // Quarter turns until the gradient lies within 45° of +y.
    for (let turn = 0; turn < 4 && !(gy > 0 && Math.abs(gx) <= gy); turn++) [gx, gy] = [-gy, gx];
    sx += gx;
    sy += gy;
  }
  const tilt = (Math.atan2(-sx, sy) * 180) / Math.PI;
  return Math.round(tilt * 10) / 10;
}

/** 3×3 binomial blur ([1 2 1]² / 16) with clamped edges. */
function binomialBlur(src: Float32Array, width: number, height: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const l = src[row + Math.max(0, x - 1)];
      const r = src[row + Math.min(width - 1, x + 1)];
      tmp[row + x] = (l + 2 * src[row + x] + r) / 4;
    }
  }
  for (let y = 0; y < height; y++) {
    const up = Math.max(0, y - 1) * width;
    const down = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) out[y * width + x] = (tmp[up + x] + 2 * tmp[y * width + x] + tmp[down + x]) / 4;
  }
  return out;
}

/**
 * Noise of an image: standard deviation of encoded luminance, from the response to a filter that
 * cancels smooth gradients (Immerkær 1996), using only the flattest 70 % of the pixels so edges
 * and texture are not taken for noise.
 */
export function measureNoise(image: FloatImage): number {
  const { width, height, data } = image;
  if (width < 3 || height < 3) return 0;
  // Every pixel of every `step`-th row (about 400 000 samples): three rows of encoded luminance
  // at a time, so each luminance is computed once per sampled row.
  const step = Math.max(1, Math.floor((width * height) / 400_000));
  const rowLuma = (y: number, out: Float32Array) => {
    for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
      // The real sRGB curve: its linear toe keeps noise in deep shadows from being blown up.
      out[x] = encode(Math.min(1, Math.max(0, luma(data[i], data[i + 1], data[i + 2]))));
    }
  };
  const above = new Float32Array(width);
  const row = new Float32Array(width);
  const below = new Float32Array(width);
  const rows = Math.ceil((height - 2) / step);
  const responses = new Float32Array(rows * (width - 2));
  const edges = new Float32Array(rows * (width - 2));
  let n = 0;
  for (let y = 1; y < height - 1; y += step) {
    rowLuma(y - 1, above);
    rowLuma(y, row);
    rowLuma(y + 1, below);
    for (let x = 1; x < width - 1; x++, n++) {
      const corners = above[x - 1] + above[x + 1] + below[x - 1] + below[x + 1];
      responses[n] = Math.abs(4 * row[x] - 2 * (above[x] + below[x] + row[x - 1] + row[x + 1]) + corners);
      edges[n] = Math.abs(row[x + 1] - row[x - 1]) + Math.abs(below[x] - above[x]);
    }
  }
  // The flattest 70 %: everything below the 70th percentile of edge strength, then ties.
  const keep = Math.max(1, Math.floor(n * 0.7));
  const threshold = edges.slice(0, n).sort()[keep - 1];
  let sum = 0;
  let taken = 0;
  for (let k = 0; k < n; k++) {
    if (edges[k] < threshold) {
      sum += responses[k];
      taken++;
    }
  }
  for (let k = 0; k < n && taken < keep; k++) {
    if (edges[k] === threshold) {
      sum += responses[k];
      taken++;
    }
  }
  // For white noise of σ, E|response| = σ · √36 · √(2/π) (the filter's weights square-sum to 36).
  return sum / keep / (6 * Math.sqrt(2 / Math.PI));
}

// ---------------------------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------------------------

const same = deepEqual;

/** The suggestions for a photo, corrections first. */
export function suggestEdits(input: SuggestionInput): Suggestion[] {
  const { settings: s, analysis, measures, isRaw } = input;
  const defaults = defaultSettingsFor(isRaw);
  const out: Suggestion[] = [];

  // Light: the Auto tone values, when they differ clearly from the untouched photo.
  const tone = analysis.tone;
  if (same(s.light, defaults.light)) {
    const reasons: string[] = [];
    if (tone.exposure >= MIN_EXPOSURE) reasons.push(`underexposed by about ${tone.exposure.toFixed(1)} EV`);
    else if (tone.exposure <= -MIN_EXPOSURE) reasons.push(`overexposed by about ${(-tone.exposure).toFixed(1)} EV`);
    if (tone.highlights <= -25) reasons.push("bright areas are close to clipping");
    if (tone.shadows >= 25) reasons.push("shadows are very dark");
    if (reasons.length > 0) {
      out.push({
        id: "tone",
        kind: "correction",
        title: "Balance the light",
        reason: capitalise(reasons.join("; ")) + ".",
        apply: (settings) => {
          const next = cloneSettings(settings);
          Object.assign(next.light, tone);
          return next;
        },
      });
    }
  }

  // White balance: a clear colour cast that Auto white balance removes.
  const g = analysis.whiteBalance;
  const ratio = Math.max(g[0], g[1], g[2]) / Math.max(1e-6, Math.min(g[0], g[1], g[2]));
  // A large blue sky pulls the grey-world estimate towards blue: a "cool cast" is then not trusted.
  const skyCast = castName(g).startsWith("cool") && measures.sky >= SKY_CAST_SHARE;
  if (same(s.whiteBalance, defaults.whiteBalance) && ratio >= CAST_RATIO && !skyCast) {
    out.push({
      id: "whiteBalance",
      kind: "correction",
      title: "Remove the colour cast",
      reason: `The photo has a ${castName(g)} cast.`,
      apply: (settings) => {
        const next = cloneSettings(settings);
        next.whiteBalance.mode = "auto";
        return next;
      },
    });
  }

  // Straighten: a clear tilt of the dominant lines, while the frame is untouched.
  const tilt = measures.tilt;
  if (tilt !== null && Math.abs(tilt) >= MIN_TILT && same(s.crop, defaults.crop) && same(s.geometry, defaults.geometry)) {
    out.push({
      id: "straighten",
      kind: "correction",
      title: `Straighten by ${Math.abs(tilt).toFixed(1)}°`,
      reason: `The main lines lean ${Math.abs(tilt).toFixed(1)}° ${tilt > 0 ? "clockwise" : "anticlockwise"}; the crop is tightened so no empty corners show.`,
      apply: (settings) => {
        const next = cloneSettings(settings);
        // The crop is rotated by its angle; the largest centred crop of the photo's shape that
        // stays inside the photo when rotated by `tilt`.
        next.crop = { ...straightCrop(tilt, input.size), aspect: settings.crop.aspect };
        return next;
      },
    });
  }

  // Noise reduction: visible noise while noise reduction is at its default.
  if (same(s.detail.noiseReduction, defaults.detail.noiseReduction) && measures.noise >= NOISE_THRESHOLD) {
    const luminance = noiseReductionFor(measures.noise);
    out.push({
      id: "noise",
      kind: "correction",
      title: "Reduce noise",
      reason: `Noise of about ${(measures.noise * 255).toFixed(1)} levels (of 255) was measured.`,
      apply: (settings) => {
        const next = cloneSettings(settings);
        next.detail.noiseReduction.luminance = luminance;
        next.detail.noiseReduction.color = Math.max(next.detail.noiseReduction.color, 25);
        return next;
      },
    });
  }

  // Sky: a mask on the estimated sky that holds back its brightness and deepens its colour.
  const hasSkyMask = s.masks.some((m) => m.components.some((c) => c.type === "ai" && c.target === "sky"));
  if (!hasSkyMask && measures.sky >= MIN_SKY) {
    out.push({
      id: "sky",
      kind: "correction",
      title: "Bring out the sky",
      reason: `About ${Math.round(measures.sky * 100)} % of the frame looks like blue sky (estimated).`,
      apply: (settings) => {
        const next = cloneSettings(settings);
        const sky: MaskComponent = { id: createId(), type: "ai", target: "sky", mode: "add", invert: false };
        const mask = newMask(createId(), "Sky", sky);
        Object.assign(mask.adjust, { highlights: -35, saturation: 15, exposure: -0.15 });
        next.masks.push(mask);
        return next;
      },
    });
  }

  // Portrait: blur what is behind the people (creative, not part of Auto enhance).
  const people = input.labels?.some((l) => l === "person" || l === "people") ?? false;
  if (people && s.background.mode === "keep") {
    out.push({
      id: "portraitBackground",
      kind: "creative",
      title: "Blur the background",
      reason: "People were found in this photo; a soft background makes them stand out.",
      apply: (settings) => {
        const next = cloneSettings(settings);
        next.background = { ...next.background, mode: "blur", subject: "person", blur: 40 };
        return next;
      },
    });
  }
  return out;
}

/** Applies every correction (Auto enhance). */
export function autoEnhance(settings: DevelopSettings, suggestions: readonly Suggestion[]): DevelopSettings {
  return suggestions.filter((x) => x.kind === "correction").reduce((acc, x) => x.apply(acc), settings);
}

/** Noise reduction luminance amount that smooths noise of σ (encoded) with the default detail. */
export function noiseReductionFor(sigma: number): number {
  // The filter's range is 0.01 + amount · 0.1 · (1.2 − detail 0.5); about 2.5 σ smooths noise.
  const amount = ((2.5 * sigma - 0.01) / 0.07) * 100;
  return Math.round(Math.min(80, Math.max(15, amount)));
}

/**
 * Crop (fractions of the photo) of the largest centred rectangle with the photo's own shape that
 * stays inside the photo when turned by `degrees`, with that angle.
 */
export function straightCrop(degrees: number, size: [number, number]): DevelopSettings["crop"] {
  const [w, h] = size;
  const a = (Math.abs(degrees) * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = Math.min(w / (w * c + h * s), h / (w * s + h * c));
  const half = k / 2;
  return { left: 0.5 - half, top: 0.5 - half, right: 0.5 + half, bottom: 0.5 + half, angle: degrees, aspect: "original" };
}

/** Name of the cast that white balance gains undo (more blue than red needed: the photo is warm). */
export function castName(gains: readonly number[]): string {
  const [r, g, b] = gains;
  const temperature = Math.log(b / r);
  const tint = Math.log(g / ((r + b) / 2));
  if (Math.abs(tint) > Math.abs(temperature)) return tint > 0 ? "magenta" : "green";
  return temperature > 0 ? "warm (yellow)" : "cool (blue)";
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
