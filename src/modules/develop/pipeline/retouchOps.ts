import { encode, luma, smoothstep } from "../color";
import type { RetouchSpot } from "../retouch";
import type { FloatImage } from "./image";
import { cachedInpaintField, fillSources, peekInpaintField, type InpaintField } from "./inpaint";

/**
 * Retouching on the linear source image, before every other stage (like a camera-level cleanup).
 *
 * - Clone copies the source area onto the target area.
 * - Heal copies the source area and then adds a smooth correction so that its colour and
 *   brightness match the target's surroundings: the difference between the two areas' borders is
 *   spread over the inside by harmonic (membrane) interpolation, computed with the Poisson kernel
 *   of the disc. Texture comes from the source, tone from the target.
 * - Remove fills the spot with texture from around it, without a source area (content-aware fill,
 *   see inpaint.ts).
 * - Red eye pulls the red channel of strongly red pixels down to the other channels and darkens
 *   them.
 *
 * Every spot is computed from the original pixels only, and overlapping spots are blended in list
 * order. That keeps each spot independent, which lets RetouchPatcher update only the area around
 * a changed spot.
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

/** A rectangle of pixels (RGBA float) at (x0, y0) of the image. */
export interface Patch extends Rect {
  data: Float32Array;
}

/**
 * Grid spacing (in radii) of the heal correction; it is smooth, so it is interpolated in between
 * (33 × 33 nodes per spot, however large: about 0.1 M kernel terms instead of 96 per pixel).
 */
const CORRECTION_STEP = 1 / 16;

/** Work counters, so tests can check how much was computed without timing it. */
export const retouchStats = { correctionNodes: 0 };

/**
 * The heal correction (harmonic interpolation of the border difference) on a coarse grid over
 * the spot's bounding square: node (i, j) lies at (cx - r + i·step, cy - r + j·step).
 */
function correctionGrid(border: ReturnType<typeof borderDifference>, r: number): { n: number; step: number; values: Float64Array } {
  const step = Math.max(1, r * CORRECTION_STEP);
  const n = Math.ceil((2 * r) / step) + 1;
  const values = new Float64Array(n * n * 3);
  retouchStats.correctionNodes += n * n;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const dx = -r + i * step;
      const dy = -r + j * step;
      const d = Math.hypot(dx, dy);
      // Nodes outside the evaluated disc take the value at its edge (keeps the kernel smooth).
      const scale = d / r > MAX_RHO ? (MAX_RHO * r) / d : 1;
      const ux = (dx * scale) / r;
      const uy = (dy * scale) / r;
      const rho2 = ux * ux + uy * uy;
      let sum = 0;
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;
      for (let k = 0; k < BORDER_SAMPLES; k++) {
        const kernel = (1 - rho2) / (1 - 2 * (ux * border.cos[k] + uy * border.sin[k]) + rho2);
        sum += kernel;
        c0 += kernel * border.diff[k * 3];
        c1 += kernel * border.diff[k * 3 + 1];
        c2 += kernel * border.diff[k * 3 + 2];
      }
      const o = (j * n + i) * 3;
      values[o] = c0 / sum;
      values[o + 1] = c1 / sum;
      values[o + 2] = c2 / sum;
    }
  }
  return { n, step, values };
}

type CorrectionGrid = ReturnType<typeof correctionGrid>;

/** Per-spot work shared by the tiles a spot is drawn into: a heal correction or a removal fill. */
export type SpotCache = Map<RetouchSpot, CorrectionGrid | InpaintField | null>;

/** Seed of a removal's fill: the same spot always gets the same fill. */
function spotSeed(spot: RetouchSpot): number {
  let h = 2166136261;
  for (const ch of `${spot.x}|${spot.y}|${spot.radius}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** A remove spot's fill as inpaintField computes it: disc in pixels of the image, and seed. */
export interface FillJob {
  cx: number;
  cy: number;
  r: number;
  seed: number;
}

function fillJob(spot: RetouchSpot, width: number, height: number): FillJob {
  return { cx: spot.x * width, cy: spot.y * height, r: radiusPx(spot, width, height), seed: spotSeed(spot) };
}

/** The fill drawing `spot` on `orig` needs, when it is not remembered yet (null otherwise). */
export function pendingFill(orig: FloatImage, spot: RetouchSpot): FillJob | null {
  if (spot.kind !== "remove" || spot.opacity <= 0) return null;
  const rect = spotRect(spot, orig.width, orig.height);
  if (rect.x0 >= rect.x1 || rect.y0 >= rect.y1) return null;
  const job = fillJob(spot, orig.width, orig.height);
  return peekInpaintField(orig, job.cx, job.cy, job.r, job.seed) === undefined ? job : null;
}

/** The fills that drawing `spots` on `orig` would compute, each spot geometry once. */
export function missingFills(orig: FloatImage, spots: readonly RetouchSpot[]): FillJob[] {
  const jobs = new Map<string, FillJob>();
  for (const spot of spots) {
    const job = pendingFill(orig, spot);
    if (job) jobs.set(fillJobKey(job), job);
  }
  return [...jobs.values()];
}

export const fillJobKey = (job: FillJob) => `${job.cx}|${job.cy}|${job.r}|${job.seed}`;

/**
 * Renders one spot into `dst` (a patch of the image), limited to `clip`. Reads only `orig`, so
 * the result does not depend on other spots except through the blending order. `cache` keeps
 * heal corrections and removal fills per spot, so a spot drawn into several patches (tiles)
 * computes its once.
 */
export function renderSpot(orig: FloatImage, dst: Patch, spot: RetouchSpot, clip: Rect, cache?: SpotCache): void {
  const { width, height } = orig;
  const inClip = intersect(spotRect(spot, width, height), clip);
  const area = inClip && intersect(inClip, dst);
  if (!area || spot.opacity <= 0) return;
  const r = radiusPx(spot, width, height);
  const cx = spot.x * width;
  const cy = spot.y * height;
  const sx = spot.sx * width;
  const sy = spot.sy * height;
  const inner = r * (1 - spot.feather / 100);
  const opacity = spot.opacity / 100;
  let grid: CorrectionGrid | null = null;
  let fill: InpaintField | null = null;
  if (spot.kind === "heal") {
    grid = (cache?.get(spot) as CorrectionGrid | undefined) ?? correctionGrid(borderDifference(orig, cx, cy, sx, sy, r), r);
    cache?.set(spot, grid);
  } else if (spot.kind === "remove") {
    fill = cache?.has(spot) ? (cache.get(spot) as InpaintField | null) : cachedInpaintField(orig, cx, cy, r, spotSeed(spot));
    cache?.set(spot, fill);
    if (!fill) return; // nothing around the spot to copy from
  }
  const sources = new Float64Array(12);
  const tmp = [0, 0, 0];
  const darken = 1 - 0.85 * (spot.darken / 100);
  const patch = [0, 0, 0];
  const data = dst.data;
  const dstWidth = dst.x1 - dst.x0;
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
      } else if (fill) {
        const n = fillSources(fill, x + 0.5, y + 0.5, sources);
        if (n === 0) continue;
        patch[0] = patch[1] = patch[2] = 0;
        for (let k = 0; k < n; k++) {
          sampleRgb(orig, sources[k * 3], sources[k * 3 + 1], tmp);
          for (let c = 0; c < 3; c++) patch[c] += tmp[c] * sources[k * 3 + 2];
        }
      } else {
        sampleRgb(orig, sx + dx, sy + dy, patch);
        if (grid) {
          // Bilinear interpolation of the correction grid.
          const gx = Math.min(grid.n - 1.000001, Math.max(0, (dx + r) / grid.step));
          const gy = Math.min(grid.n - 1.000001, Math.max(0, (dy + r) / grid.step));
          const i0 = Math.floor(gx);
          const j0 = Math.floor(gy);
          const fx = gx - i0;
          const fy = gy - j0;
          const o00 = (j0 * grid.n + i0) * 3;
          const o10 = o00 + 3;
          const o01 = o00 + grid.n * 3;
          const o11 = o01 + 3;
          for (let c = 0; c < 3; c++) {
            const v = grid.values;
            const top = v[o00 + c] + (v[o10 + c] - v[o00 + c]) * fx;
            const bottom = v[o01 + c] + (v[o11 + c] - v[o01 + c]) * fx;
            patch[c] = Math.max(0, patch[c] + top + (bottom - top) * fy);
          }
        }
      }
      const o = ((y - dst.y0) * dstWidth + (x - dst.x0)) * 4;
      for (let c = 0; c < 3; c++) data[o + c] += (patch[c] - data[o + c]) * w;
    }
  }
}

/** Copies `rect` of the original into a new patch. */
function copyPatch(orig: FloatImage, rect: Rect): Patch {
  const w = rect.x1 - rect.x0;
  const data = new Float32Array(w * (rect.y1 - rect.y0) * 4);
  for (let y = rect.y0; y < rect.y1; y++) {
    data.set(orig.data.subarray((y * orig.width + rect.x0) * 4, (y * orig.width + rect.x1) * 4), (y - rect.y0) * w * 4);
  }
  return { ...rect, data };
}

/** Applies all spots to a copy of `orig` (the CPU pipeline; returns `orig` without spots). */
export function applyRetouch(orig: FloatImage, spots: readonly RetouchSpot[]): FloatImage {
  if (spots.length === 0) return orig;
  const all: Rect = { x0: 0, y0: 0, x1: orig.width, y1: orig.height };
  const out: Patch = { ...all, data: new Float32Array(orig.data) };
  for (const spot of spots) renderSpot(orig, out, spot, all);
  return { width: orig.width, height: orig.height, data: out.data };
}

/**
 * The pixels of `rect` (x, y, width, height) of `orig` with all spots applied: the same pixels as
 * that part of applyRetouch(orig, spots), without copying the whole image (window renders).
 */
export function retouchedRegion(orig: FloatImage, spots: readonly RetouchSpot[], rect: { x: number; y: number; width: number; height: number }): FloatImage {
  const clip: Rect = { x0: rect.x, y0: rect.y, x1: rect.x + rect.width, y1: rect.y + rect.height };
  const patch = copyPatch(orig, clip);
  const cache: SpotCache = new Map();
  for (const spot of spots) {
    const r = spotRect(spot, orig.width, orig.height);
    if (r.x1 > clip.x0 && r.x0 < clip.x1 && r.y1 > clip.y0 && r.y0 < clip.y1) renderSpot(orig, patch, spot, clip, cache);
  }
  return { width: rect.width, height: rect.height, data: patch.data };
}

const spotKey = (s: RetouchSpot) =>
  `${s.kind}|${s.x}|${s.y}|${s.radius}|${s.feather}|${s.opacity}|${s.sx}|${s.sy}|${s.darken}`;

/** Edge of the tiles patches are cut into, so a patch never grows much beyond what changed. */
export const PATCH_TILE = 256;

/**
 * Cuts dirty rectangles into PATCH_TILE tiles: one patch per touched tile, covering the dirty
 * parts inside it. A chain of overlapping spots (a wire across the frame) then yields tiles
 * along the chain, not one rectangle spanning the photo.
 */
function tilePatches(rects: Rect[]): Rect[] {
  const tiles = new Map<string, Rect>();
  for (const r of rects) {
    for (let ty = Math.floor(r.y0 / PATCH_TILE); ty * PATCH_TILE < r.y1; ty++) {
      for (let tx = Math.floor(r.x0 / PATCH_TILE); tx * PATCH_TILE < r.x1; tx++) {
        const part = intersect(r, { x0: tx * PATCH_TILE, y0: ty * PATCH_TILE, x1: (tx + 1) * PATCH_TILE, y1: (ty + 1) * PATCH_TILE });
        if (!part) continue;
        const key = `${tx},${ty}`;
        tiles.set(key, union(tiles.get(key) ?? null, part));
      }
    }
  }
  return [...tiles.values()];
}

/**
 * Tracks which spots a renderer's copy of the image already shows and produces the patches that
 * bring it up to date: the areas of the spots that changed, restored from the original and
 * redrawn with every spot that touches them. No full copy of the image is made.
 */
export class RetouchPatcher {
  private applied: string[] = [];
  private appliedSpots: RetouchSpot[] = [];

  constructor(readonly original: FloatImage) {}

  /** The patches to write over the image so it shows `spots` (none when nothing changed). */
  update(spots: readonly RetouchSpot[]): Patch[] {
    const keys = spots.map(spotKey);
    const old = this.applied;
    let start = 0;
    while (start < keys.length && start < old.length && keys[start] === old[start]) start++;
    if (start === keys.length && start === old.length) return [];
    let endNew = keys.length;
    let endOld = old.length;
    while (endNew > start && endOld > start && keys[endNew - 1] === old[endOld - 1]) {
      endNew--;
      endOld--;
    }
    const { width, height } = this.original;
    const dirty: Rect[] = [];
    for (let i = start; i < endOld; i++) dirty.push(spotRect(this.appliedSpots[i], width, height));
    for (let i = start; i < endNew; i++) dirty.push(spotRect(spots[i], width, height));
    this.applied = keys;
    this.appliedSpots = spots.map((s) => ({ ...s }));
    const cache: SpotCache = new Map();
    return tilePatches(dirty.filter((r) => r.x0 < r.x1 && r.y0 < r.y1)).map((rect) => {
      const patch = copyPatch(this.original, rect);
      for (const spot of spots) renderSpot(this.original, patch, spot, rect, cache);
      return patch;
    });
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
