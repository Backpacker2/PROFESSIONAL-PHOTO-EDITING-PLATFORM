import { encode, luma, smoothstep } from "../color";
import type { RetouchSpot } from "../retouch";
import type { FloatImage } from "./image";

/**
 * Retouching on the linear source image, before every other stage (like a camera-level cleanup).
 *
 * - Clone copies the source area onto the target area.
 * - Heal copies the source area and then adds a smooth correction so that its colour and
 *   brightness match the target's surroundings: the difference between the two areas' borders is
 *   spread over the inside by harmonic (membrane) interpolation, computed with the Poisson kernel
 *   of the disc. Texture comes from the source, tone from the target.
 * - Red eye pulls the red channel of strongly red pixels down to the other channels and darkens
 *   them.
 *
 * Every spot is computed from the original pixels only, and overlapping spots are blended in list
 * order. That keeps each spot independent, which lets RetouchCanvas update only the area around a
 * changed spot.
 */

/** Pixel rectangle; x1 and y1 are exclusive. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Number of border samples of the heal correction. */
const BORDER_SAMPLES = 96;
/** The correction is evaluated no closer to the border than this (the kernel gets spiky there). */
const MAX_RHO = 0.92;

function radiusPx(spot: RetouchSpot, width: number, height: number): number {
  return Math.max(0.5, spot.radius * Math.max(width, height));
}

/** The pixels a spot writes to, clipped to the image. */
export function spotRect(spot: RetouchSpot, width: number, height: number): Rect {
  const r = radiusPx(spot, width, height);
  const cx = spot.x * width;
  const cy = spot.y * height;
  return {
    x0: Math.max(0, Math.floor(cx - r)),
    y0: Math.max(0, Math.floor(cy - r)),
    x1: Math.min(width, Math.ceil(cx + r)),
    y1: Math.min(height, Math.ceil(cy + r)),
  };
}

function intersect(a: Rect, b: Rect): Rect | null {
  const r = { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) };
  return r.x0 < r.x1 && r.y0 < r.y1 ? r : null;
}

function union(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** Bilinear RGB sample at continuous pixel coordinates (pixel centres at i + 0.5), edge-clamped. */
function sampleRgb(img: FloatImage, px: number, py: number, out: Float64Array | number[], offset = 0): void {
  const { width, height, data } = img;
  const x = Math.min(Math.max(px - 0.5, 0), width - 1);
  const y = Math.min(Math.max(py - 0.5, 0), height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = x - x0;
  const fy = y - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  for (let c = 0; c < 3; c++) {
    const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * fx;
    const bottom = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * fx;
    out[offset + c] = top + (bottom - top) * fy;
  }
}

/**
 * Border difference (target minus source) per border sample, averaged over a thin ring and
 * smoothed along the border to keep single noisy pixels from showing up as streaks.
 */
function borderDifference(orig: FloatImage, cx: number, cy: number, sx: number, sy: number, r: number): { cos: Float64Array; sin: Float64Array; diff: Float64Array } {
  const n = BORDER_SAMPLES;
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  const raw = new Float64Array(n * 3);
  const t = [0, 0, 0];
  const s = [0, 0, 0];
  const radii = [r - Math.max(1, r * 0.05), r, r + Math.max(1, r * 0.05)];
  for (let k = 0; k < n; k++) {
    const phi = (k / n) * Math.PI * 2;
    cos[k] = Math.cos(phi);
    sin[k] = Math.sin(phi);
    for (const rr of radii) {
      sampleRgb(orig, cx + rr * cos[k], cy + rr * sin[k], t);
      sampleRgb(orig, sx + rr * cos[k], sy + rr * sin[k], s);
      for (let c = 0; c < 3; c++) raw[k * 3 + c] += (t[c] - s[c]) / radii.length;
    }
  }
  const diff = new Float64Array(n * 3);
  for (let k = 0; k < n; k++) {
    const prev = ((k + n - 1) % n) * 3;
    const next = ((k + 1) % n) * 3;
    for (let c = 0; c < 3; c++) diff[k * 3 + c] = 0.25 * raw[prev + c] + 0.5 * raw[k * 3 + c] + 0.25 * raw[next + c];
  }
  return { cos, sin, diff };
}

/**
 * Renders one spot into `dst`, limited to `clip`. Reads only `orig`, so the result does not
 * depend on other spots except through the blending order.
 */
export function renderSpot(orig: FloatImage, dst: FloatImage, spot: RetouchSpot, clip: Rect): void {
  const { width, height } = orig;
  const area = intersect(spotRect(spot, width, height), clip);
  if (!area || spot.opacity <= 0) return;
  const r = radiusPx(spot, width, height);
  const cx = spot.x * width;
  const cy = spot.y * height;
  const sx = spot.sx * width;
  const sy = spot.sy * height;
  const inner = r * (1 - spot.feather / 100);
  const opacity = spot.opacity / 100;
  const border = spot.kind === "heal" ? borderDifference(orig, cx, cy, sx, sy, r) : null;
  const darken = 1 - 0.85 * (spot.darken / 100);
  const patch = [0, 0, 0];
  const data = dst.data;
  const src = orig.data;

  for (let y = area.y0; y < area.y1; y++) {
    for (let x = area.x0; x < area.x1; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      if (d >= r) continue;
      const w = (d <= inner ? 1 : 1 - smoothstep(inner, r, d)) * opacity;
      if (w <= 0) continue;
      const i = (y * width + x) * 4;

      if (spot.kind === "redEye") {
        const red = src[i];
        const other = Math.max(src[i + 1], src[i + 2]);
        const redness = red > 1e-6 ? (red - other) / red : 0;
        const k = smoothstep(0.3, 0.6, redness);
        patch[0] = red + ((src[i + 1] + src[i + 2]) * 0.5 * darken - red) * k;
        patch[1] = src[i + 1] * (1 + (darken - 1) * k);
        patch[2] = src[i + 2] * (1 + (darken - 1) * k);
      } else {
        sampleRgb(orig, sx + dx, sy + dy, patch);
        if (border) {
          // Harmonic interpolation of the border difference (Poisson kernel of the unit disc).
          const scale = d / r > MAX_RHO ? (MAX_RHO * r) / d : 1;
          const ux = (dx * scale) / r;
          const uy = (dy * scale) / r;
          const rho2 = ux * ux + uy * uy;
          let sum = 0;
          let c0 = 0;
          let c1 = 0;
          let c2 = 0;
          for (let k = 0; k < BORDER_SAMPLES; k++) {
            const proj = ux * border.cos[k] + uy * border.sin[k];
            const kernel = (1 - rho2) / (1 - 2 * proj + rho2);
            sum += kernel;
            c0 += kernel * border.diff[k * 3];
            c1 += kernel * border.diff[k * 3 + 1];
            c2 += kernel * border.diff[k * 3 + 2];
          }
          patch[0] = Math.max(0, patch[0] + c0 / sum);
          patch[1] = Math.max(0, patch[1] + c1 / sum);
          patch[2] = Math.max(0, patch[2] + c2 / sum);
        }
      }
      for (let c = 0; c < 3; c++) data[i + c] += (patch[c] - data[i + c]) * w;
    }
  }
}

function copyRect(from: FloatImage, to: FloatImage, rect: Rect): void {
  const w = from.width;
  for (let y = rect.y0; y < rect.y1; y++) {
    const start = (y * w + rect.x0) * 4;
    to.data.set(from.data.subarray(start, (y * w + rect.x1) * 4), start);
  }
}

/** Applies all spots to a copy of `orig` (the reference used by the CPU pipeline). */
export function applyRetouch(orig: FloatImage, spots: readonly RetouchSpot[]): FloatImage {
  if (spots.length === 0) return orig;
  const out: FloatImage = { width: orig.width, height: orig.height, data: new Float32Array(orig.data) };
  const all: Rect = { x0: 0, y0: 0, x1: orig.width, y1: orig.height };
  for (const spot of spots) renderSpot(orig, out, spot, all);
  return out;
}

const spotKey = (s: RetouchSpot) =>
  `${s.kind}|${s.x}|${s.y}|${s.radius}|${s.feather}|${s.opacity}|${s.sx}|${s.sy}|${s.darken}`;

/**
 * Keeps a retouched copy of an image up to date while spots are added, moved or removed: only
 * the area of the spots that changed is restored from the original and drawn again.
 */
export class RetouchCanvas {
  private work: FloatImage | null = null;
  private applied: string[] = [];
  private appliedSpots: RetouchSpot[] = [];

  constructor(readonly original: FloatImage) {}

  /** The image to render (the original while there are no spots). */
  get image(): FloatImage {
    return this.work ?? this.original;
  }

  /** Brings the image up to date. Returns the changed area, or null when nothing changed. */
  update(spots: readonly RetouchSpot[]): Rect | null {
    const keys = spots.map(spotKey);
    const old = this.applied;
    let start = 0;
    while (start < keys.length && start < old.length && keys[start] === old[start]) start++;
    if (start === keys.length && start === old.length) return null;
    let endNew = keys.length;
    let endOld = old.length;
    while (endNew > start && endOld > start && keys[endNew - 1] === old[endOld - 1]) {
      endNew--;
      endOld--;
    }
    const { width, height } = this.original;
    let dirty: Rect | null = null;
    for (let i = start; i < endOld; i++) dirty = union(dirty, spotRect(this.appliedSpots[i], width, height));
    for (let i = start; i < endNew; i++) dirty = union(dirty, spotRect(spots[i], width, height));

    this.applied = keys;
    this.appliedSpots = spots.map((s) => ({ ...s }));
    if (spots.length === 0) {
      this.work = null;
      return { x0: 0, y0: 0, x1: width, y1: height };
    }
    if (!this.work) {
      this.work = { width, height, data: new Float32Array(this.original.data) };
      dirty = { x0: 0, y0: 0, x1: width, y1: height };
      for (const spot of spots) renderSpot(this.original, this.work, spot, dirty);
      return dirty;
    }
    if (!dirty || dirty.x0 >= dirty.x1 || dirty.y0 >= dirty.y1) return null;
    copyRect(this.original, this.work, dirty);
    for (const spot of spots) renderSpot(this.original, this.work, spot, dirty);
    return dirty;
  }
}

/** Perceptual brightness of a pixel (encoded luma), for matching areas. */
function tone(img: FloatImage, px: number, py: number, tmp: number[]): number {
  sampleRgb(img, px, py, tmp);
  return encode(Math.max(0, luma(tmp[0], tmp[1], tmp[2])));
}

/**
 * Picks a source area for a heal or clone spot at (x, y) with `radius` (normalised like a spot):
 * nearby candidates are scored on how well their surroundings match the target's surroundings
 * and how plain their inside is compared with those surroundings. Returns normalised coordinates.
 */
export function findSpotSource(img: FloatImage, x: number, y: number, radius: number): { sx: number; sy: number } {
  const { width, height } = img;
  const r = Math.max(0.5, radius * Math.max(width, height));
  const cx = x * width;
  const cy = y * height;
  const tmp = [0, 0, 0];
  const RING = 32;
  const ringOf = (px: number, py: number) => {
    const values = new Float64Array(RING);
    for (let k = 0; k < RING; k++) {
      const phi = (k / RING) * Math.PI * 2;
      values[k] = tone(img, px + 1.25 * r * Math.cos(phi), py + 1.25 * r * Math.sin(phi), tmp);
    }
    return values;
  };
  const target = ringOf(cx, cy);
  const ringMean = target.reduce((a, b) => a + b, 0) / RING;
  const ringSpread = Math.sqrt(target.reduce((a, b) => a + (b - ringMean) ** 2, 0) / RING);

  let best: { sx: number; sy: number; score: number } | null = null;
  const margin = 1.3 * r;
  for (const distance of [2.2, 3, 4, 5.5]) {
    for (let a = 0; a < 16; a++) {
      const phi = (a / 16) * Math.PI * 2;
      const px = cx + distance * r * Math.cos(phi);
      const py = cy + distance * r * Math.sin(phi);
      if (px < margin || py < margin || px > width - margin || py > height - margin) continue;
      const ring = ringOf(px, py);
      let ringDiff = 0;
      for (let k = 0; k < RING; k++) ringDiff += Math.abs(ring[k] - target[k]);
      ringDiff /= RING;
      // Inside of the candidate: should look like the target's surroundings (no other blemish).
      let mean = 0;
      let sq = 0;
      let count = 0;
      for (let j = -3; j <= 3; j++) {
        for (let i = -3; i <= 3; i++) {
          if (i * i + j * j > 9) continue;
          const v = tone(img, px + (i / 3) * r * 0.9, py + (j / 3) * r * 0.9, tmp);
          mean += v;
          sq += v * v;
          count++;
        }
      }
      mean /= count;
      const spread = Math.sqrt(Math.max(0, sq / count - mean * mean));
      const score = ringDiff + Math.abs(mean - ringMean) + 0.5 * Math.max(0, spread - ringSpread) + 0.002 * distance;
      if (!best || score < best.score) best = { sx: px / width, sy: py / height, score };
    }
  }
  if (best) return { sx: best.sx, sy: best.sy };
  // Spot too big for any candidate inside the image: take the side with the most room.
  const toRight = cx < width / 2;
  return { sx: Math.min(1, Math.max(0, (cx + (toRight ? 2.2 : -2.2) * r) / width)), sy: y };
}
