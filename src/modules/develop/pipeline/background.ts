import type { AiTarget } from "@/modules/ai/targets";
import { decode, encode, type Vec3 } from "../color";
import type { BackgroundMode, DevelopSettings } from "../settings";
import { blurBuffer, sampleBuffer, type LightBuffer } from "./creative";
import { blurPlan } from "./filters";
import { mapOutputToSource } from "./geometry";
import { createPlane, type FloatImage, type Plane } from "./image";
import { componentWeight } from "./maskOps";
import type { RenderParams } from "./params";

/**
 * Background removal and replacement (CPU reference; shaders.ts BACKGROUND_* mirror it).
 *
 * The AI selection of the subject gives a coverage `a` per pixel (1 = subject, 0 = background,
 * in between along soft edges such as hair). A pixel on a soft edge mixes the subject's colour
 * with the old background's, so simply blending in a new background would leave a fringe of the
 * old one. The stage therefore estimates the old background behind every pixel (a blur of the
 * background only, weighted by (1 − a)^4 so pixels that are partly subject barely count:
 * "normalised convolution") and takes it out:
 *
 *   subject part = clamp(image − (1 − a) × old background, 0, a)
 *   result       = subject part + (1 − a) × new background
 *
 * all in linear light. "remove" returns the subject part divided by `a` (its own colour) with
 * `a` as alpha. The stage runs after every other one, so vignette and grain do not touch the
 * new background and transparency is exact.
 */

export const BACKGROUND_MODE_IDS: Record<BackgroundMode, number> = { keep: 0, remove: 1, color: 2, blur: 3 };

/** How strongly the background estimate prefers pure background: weight = (1 − a)^power. */
export const BACKGROUND_WEIGHT_POWER = 4; // shaders.ts BACKGROUND_DOWNSAMPLE_SHADER
/**
 * Weight of a pixel's own colour in its background estimate. Where no background is near (inside
 * the subject) the estimate becomes the pixel itself, which makes the stage a plain blend there.
 */
const OWN_WEIGHT = 0.02; // shaders.ts BACKGROUND_SHADER
/**
 * Below this coverage a removed pixel is treated as fully background: black and (almost)
 * transparent, so nothing of the old background is left in the file.
 */
const MIN_COVERAGE = 1e-3;

/** The AI target the settings' background replacement needs, or null when it is off. */
export function backgroundTarget(s: DevelopSettings): AiTarget | null {
  return s.background.mode === "keep" ? null : s.background.subject;
}

/** Subject coverage (0..1) at every output pixel, mapped to the source like masks (green channel). */
export function subjectCoverage(p: RenderParams, srcWidth: number, srcHeight: number): Plane {
  const out = createPlane(p.outWidth, p.outHeight);
  const subject = p.bgSubject;
  if (!subject) throw new Error("No subject selection to replace the background of.");
  for (let y = 0; y < p.outHeight; y++) {
    for (let x = 0; x < p.outWidth; x++) {
      const s = mapOutputToSource(p, srcWidth, srcHeight, x, y);
      out.data[y * p.outWidth + x] = componentWeight(subject, 0, 0, s.gx / srcWidth, s.gy / srcHeight, [0, 0, 0]);
    }
  }
  return out;
}

/** Weight of a pixel in the background estimate. */
export function backgroundWeight(coverage: number): number {
  return (1 - coverage) ** BACKGROUND_WEIGHT_POWER;
}

/**
 * Blurred background of an encoded image: RGB = linear colour × weight, A = weight (see
 * backgroundWeight), averaged over factor × factor blocks, then blurred. RGB / A is the
 * background colour near a pixel.
 */
export function backgroundBuffer(img: FloatImage, coverage: Plane, sigma: number): LightBuffer {
  const { factor, sigma: small } = blurPlan(sigma);
  const w = Math.ceil(img.width / factor);
  const h = Math.ceil(img.height / factor);
  const down = new Float32Array(w * h * 4);
  for (let by = 0; by < h; by++) {
    for (let bx = 0; bx < w; bx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let k = 0;
      let n = 0;
      for (let y = by * factor; y < Math.min((by + 1) * factor, img.height); y++) {
        for (let x = bx * factor; x < Math.min((bx + 1) * factor, img.width); x++) {
          const i = (y * img.width + x) * 4;
          const back = backgroundWeight(coverage.data[y * img.width + x]);
          r += decode(img.data[i]) * back;
          g += decode(img.data[i + 1]) * back;
          b += decode(img.data[i + 2]) * back;
          k += back;
          n++;
        }
      }
      down.set([r / n, g / n, b / n, k / n], (by * w + bx) * 4);
    }
  }
  return { image: blurBuffer({ width: w, height: h, data: down }, small), factor };
}

export interface BackgroundBuffers {
  coverage: Plane;
  /** Old background just around each pixel (taken out of soft edges). */
  edge: LightBuffer;
  /** Old background, blurred by the user's amount ("blur" mode only). */
  blur: LightBuffer | null;
}

export function backgroundBuffers(img: FloatImage, p: RenderParams, srcWidth: number, srcHeight: number): BackgroundBuffers {
  const coverage = subjectCoverage(p, srcWidth, srcHeight);
  return {
    coverage,
    edge: backgroundBuffer(img, coverage, p.bgEdgeSigma),
    blur: p.bgMode === BACKGROUND_MODE_IDS.blur ? backgroundBuffer(img, coverage, p.bgBlurSigma) : null,
  };
}

/** Colour (linear) of a background buffer at an output pixel whose own colour is `own`. */
function backgroundColor(buffer: LightBuffer, x: number, y: number, own: Vec3): Vec3 {
  const v = sampleBuffer(buffer, x, y);
  const k = v[3] + OWN_WEIGHT;
  return [(v[0] + OWN_WEIGHT * own[0]) / k, (v[1] + OWN_WEIGHT * own[1]) / k, (v[2] + OWN_WEIGHT * own[2]) / k];
}

/** The stage for one pixel: encoded working RGB in, encoded RGB and alpha out. */
export function backgroundStage(input: Vec3, x: number, y: number, b: BackgroundBuffers, p: RenderParams): [number, number, number, number] {
  const a = b.coverage.data[y * p.outWidth + x];
  if (a >= 1) return [input[0], input[1], input[2], 1];
  const lin: Vec3 = [decode(input[0]), decode(input[1]), decode(input[2])];
  const old = backgroundColor(b.edge, x, y, lin);
  const subject = lin.map((v, c) => Math.min(a, Math.max(0, v - (1 - a) * old[c]))) as Vec3;
  if (p.bgMode === BACKGROUND_MODE_IDS.remove) {
    if (a < MIN_COVERAGE) return [0, 0, 0, Math.max(0, a)];
    return [encode(subject[0] / a), encode(subject[1] / a), encode(subject[2] / a), a];
  }
  const back = p.bgMode === BACKGROUND_MODE_IDS.blur && b.blur ? backgroundColor(b.blur, x, y, lin) : p.bgColor;
  const out = subject.map((v, c) => Math.min(1, Math.max(0, v + (1 - a) * back[c])));
  return [encode(out[0]), encode(out[1]), encode(out[2]), 1];
}

/** Applies the stage to a whole encoded image (alpha written to channel 3). */
export function backgroundPass(img: FloatImage, p: RenderParams, srcWidth: number, srcHeight: number): FloatImage {
  const buffers = backgroundBuffers(img, p, srcWidth, srcHeight);
  const out: FloatImage = { width: img.width, height: img.height, data: new Float32Array(img.data.length) };
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      out.data.set(backgroundStage([img.data[i], img.data[i + 1], img.data[i + 2]], x, y, buffers, p), i);
    }
  }
  return out;
}
