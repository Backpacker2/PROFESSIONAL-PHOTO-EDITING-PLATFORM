import { encode } from "../color";
import type { FloatImage } from "./image";

/**
 * Content-aware fill of a disc ("Remove" spots): the disc is filled with texture copied from its
 * surroundings, chosen so that the result continues the structure around it.
 *
 * Method (after Wexler, Shechtman & Irani, "Space-Time Completion of Video", 2007, with the
 * PatchMatch search of Barnes et al., 2009):
 * - A window of WINDOW radii around the disc is resampled so the disc is at most WORK_RADIUS
 *   pixels across its radius (large spots are solved at a reduced scale), in perceptual
 *   (gamma-encoded) values, and halved into a pyramid.
 * - On the coarsest level the hole starts as a smooth fill from its border. On every level, each
 *   7 × 7 patch that overlaps the hole is matched to the most similar patch lying entirely
 *   outside it (PatchMatch: propagation from neighbours plus random search), and each hole pixel
 *   becomes the average of what the overlapping patches' matches say it should be. Repeated, this
 *   converges to a fill whose every patch looks like some patch of the surroundings.
 * - The matches are carried up to the next level and refined there.
 * - The pyramid is solved on a grid no finer than 1/REFERENCE_SIZE of the photo's long side, so a
 *   preview and the full-size photo choose the same texture. On larger photos the matches are then
 *   carried up to finer grids (each at most twice as fine, up to full resolution or WORK_RADIUS),
 *   where the hole is refilled from its border inwards near the carried matches (fillInwards) and
 *   refined with only a small random search: texture finer than the reference grid lines up
 *   again, copied from the same regions.
 * - The result is a field of offsets: for every working pixel of the hole, where in the image
 *   its texture comes from. Rendering copies full-resolution original pixels along these offsets
 *   (blending the offsets of the four nearest working pixels), so the fill keeps full detail.
 *
 * Everything is computed from the original pixels and a seed taken from the spot, so the same
 * spot on the same image gives the same fill.
 */

/** Largest hole radius (working pixels) that is solved directly; larger spots are scaled down. */
export const WORK_RADIUS = 40;
/** Image size (long side) whose pixels are the finest working pixels; see inpaintField. */
export const REFERENCE_SIZE = 1024;
/** Patch radius: patches are 7 × 7. */
const PATCH = 3;
/** Source window around the disc, in radii (texture is copied from within it). */
const WINDOW = 3;
/** The coarsest level keeps the hole at least this big (working pixels of radius). */
const MIN_LEVEL_RADIUS = 4;
/** A coarser level is used only with at least this many patches to copy from. */
const MIN_SOURCES = 64;
/** Fill/match rounds per level (the coarsest level gets twice as many). */
const ROUNDS = 4;
/**
 * Random search radius (working pixels) on the grids finer than the reference grid: the carried
 * matches are right to within a coarser pixel, so nearby is enough (a full-range search found
 * nothing better in tests, at more cost).
 */
const FINE_SEARCH = 2;
/** Finer grids are used only when the finest is at least this many times finer than the reference grid. */
const MIN_REFINE = 1.5;

/** Work counters, so tests can check how much was computed without timing it. */
export const inpaintStats = { fields: 0, patchDistances: 0 };

/** Where the fill of a disc comes from: offsets per working pixel (NaN outside the hole). */
export interface InpaintField {
  /** Working grid size. */
  width: number;
  height: number;
  /** Image position of the grid's top-left corner, and working pixels per image pixel along x and y. */
  x0: number;
  y0: number;
  scaleX: number;
  scaleY: number;
  /** Offsets to the source, in working pixels. */
  dx: Float32Array;
  dy: Float32Array;
}

interface Level {
  w: number;
  h: number;
  /** Encoded RGB, 3 values a pixel; hole pixels hold the current estimate. */
  img: Float32Array;
  hole: Uint8Array;
  /** Pixels whose patch overlaps the hole: the patches that are matched. */
  targets: Int32Array;
  inTarget: Uint8Array;
  /** Patch centres that may be copied from (patch entirely inside the level and outside the hole). */
  valid: Uint8Array;
  validList: Int32Array;
}

/** A small deterministic random generator (LCG), seeded from the spot. */
function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeLevel(w: number, h: number, img: Float32Array, hole: Uint8Array): Level {
  // Dilate the hole by the patch radius (square): every patch centred there overlaps the hole.
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let any = 0;
      for (let k = Math.max(0, x - PATCH); k <= Math.min(w - 1, x + PATCH) && !any; k++) any = hole[y * w + k];
      rows[y * w + x] = any;
    }
  }
  const inTarget = new Uint8Array(w * h);
  const targets: number[] = [];
  const validList: number[] = [];
  const valid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let any = 0;
      for (let k = Math.max(0, y - PATCH); k <= Math.min(h - 1, y + PATCH) && !any; k++) any = rows[k * w + x];
      const i = y * w + x;
      if (any) {
        inTarget[i] = 1;
        targets.push(i);
      } else if (x >= PATCH && y >= PATCH && x < w - PATCH && y < h - PATCH) {
        valid[i] = 1;
        validList.push(i);
      }
    }
  }
  return { w, h, img, hole, targets: Int32Array.from(targets), inTarget, valid, validList: Int32Array.from(validList) };
}

/** Halves a level: averages 2 × 2 blocks; a coarse pixel is in the hole when any of its children is. */
function halve(level: Level): Level {
  const w = Math.ceil(level.w / 2);
  const h = Math.ceil(level.h / 2);
  const img = new Float32Array(w * h * 3);
  const hole = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      const o = (y * w + x) * 3;
      for (let j = 2 * y; j < Math.min(level.h, 2 * y + 2); j++) {
        for (let i = 2 * x; i < Math.min(level.w, 2 * x + 2); i++) {
          const s = j * level.w + i;
          if (level.hole[s]) hole[y * w + x] = 1;
          img[o] += level.img[s * 3];
          img[o + 1] += level.img[s * 3 + 1];
          img[o + 2] += level.img[s * 3 + 2];
          n++;
        }
      }
      img[o] /= n;
      img[o + 1] /= n;
      img[o + 2] /= n;
    }
  }
  return makeLevel(w, h, img, hole);
}

/** Squared difference of the patches at p (target, may reach outside the level) and q (valid source); stops past `limit`. */
function patchDistance(level: Level, p: number, q: number, limit: number): number {
  inpaintStats.patchDistances++;
  const { w, h, img } = level;
  const px = p % w;
  const py = (p - px) / w;
  const dq = q - p;
  let sum = 0;
  for (let dy = -PATCH; dy <= PATCH; dy++) {
    const y = py + dy;
    if (y < 0 || y >= h) continue;
    for (let dx = -PATCH; dx <= PATCH; dx++) {
      const x = px + dx;
      if (x < 0 || x >= w) continue;
      const a = (y * w + x) * 3;
      const b = a + dq * 3;
      const d0 = img[a] - img[b];
      const d1 = img[a + 1] - img[b + 1];
      const d2 = img[a + 2] - img[b + 2];
      sum += d0 * d0 + d1 * d1 + d2 * d2;
    }
    if (sum > limit) return sum;
  }
  return sum;
}

/** One PatchMatch pass over the targets: propagation from the previous neighbours, then random search. */
function patchMatch(level: Level, nnf: Int32Array, dist: Float64Array, rand: () => number, reverse: boolean, maxRadius: number): void {
  const { w, h, targets, valid, inTarget } = level;
  const step = reverse ? -1 : 1;
  const try_ = (p: number, q: number) => {
    if (q < 0 || q >= w * h || !valid[q]) return;
    const d = patchDistance(level, p, q, dist[p]);
    if (d < dist[p]) {
      dist[p] = d;
      nnf[p] = q;
    }
  };
  for (let t = reverse ? targets.length - 1 : 0; reverse ? t >= 0 : t < targets.length; t += step) {
    const p = targets[t];
    const x = p % w;
    // Propagation: the neighbour's match, shifted by one pixel.
    const nx = x - step;
    if (nx >= 0 && nx < w && inTarget[p - step]) {
      const q = nnf[p - step] + step;
      if (q % w === (nnf[p - step] % w) + step) try_(p, q); // not wrapped into another row
    }
    const ny = p - step * w;
    if (ny >= 0 && ny < w * h && inTarget[ny]) try_(p, nnf[ny] + step * w);
    // Random search around the current match, in shrinking windows.
    for (let radius = maxRadius; radius >= 1; radius >>= 1) {
      const q0 = nnf[p];
      const qx = (q0 % w) + Math.round((rand() * 2 - 1) * radius);
      const qy = Math.floor(q0 / w) + Math.round((rand() * 2 - 1) * radius);
      if (qx >= 0 && qy >= 0 && qx < w && qy < h) try_(p, qy * w + qx);
    }
  }
}

/** Sets every hole pixel to the mean of what the patches overlapping it propose (their matches). */
function vote(level: Level, nnf: Int32Array): void {
  const { w, h, img, hole, inTarget } = level;
  const next = new Float32Array(img);
  for (let p = 0; p < w * h; p++) {
    if (!hole[p]) continue;
    const px = p % w;
    const py = (p - px) / w;
    let n = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let dy = -PATCH; dy <= PATCH; dy++) {
      const cy = py - dy;
      if (cy < 0 || cy >= h) continue;
      for (let dx = -PATCH; dx <= PATCH; dx++) {
        const cx = px - dx;
        if (cx < 0 || cx >= w) continue;
        const c = cy * w + cx;
        if (!inTarget[c]) continue;
        const s = (nnf[c] + dy * w + dx) * 3;
        r += img[s];
        g += img[s + 1];
        b += img[s + 2];
        n++;
      }
    }
    if (n) {
      next[p * 3] = r / n;
      next[p * 3 + 1] = g / n;
      next[p * 3 + 2] = b / n;
    }
  }
  img.set(next);
}

/** Initial fill of the coarsest hole: repeatedly averages the known 8-neighbours (inwards from the border). */
function fillFromBorder(level: Level): void {
  const { w, h, img, hole } = level;
  const known = Uint8Array.from(hole, (v) => 1 - v);
  for (let changed = true; changed; ) {
    changed = false;
    const done: number[] = [];
    for (let p = 0; p < w * h; p++) {
      if (known[p]) continue;
      const x = p % w;
      const y = (p - x) / w;
      let n = 0;
      const sum = [0, 0, 0];
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
          const q = j * w + i;
          if (!known[q]) continue;
          for (let c = 0; c < 3; c++) sum[c] += img[q * 3 + c];
          n++;
        }
      }
      if (n) {
        for (let c = 0; c < 3; c++) img[p * 3 + c] = sum[c] / n;
        done.push(p);
      }
    }
    for (const p of done) known[p] = 1;
    changed = done.length > 0;
  }
}

/** Rounds of matching and voting; the random search looks at most `maxRadius` working pixels away. */
function refine(level: Level, nnf: Int32Array, rounds: number, rand: () => number, maxRadius: number): void {
  const dist = new Float64Array(level.w * level.h);
  for (let round = 0; round < rounds; round++) {
    for (const p of level.targets) dist[p] = patchDistance(level, p, nnf[p], Infinity);
    patchMatch(level, nnf, dist, rand, false, maxRadius);
    patchMatch(level, nnf, dist, rand, true, maxRadius);
    vote(level, nnf);
  }
}

/** Pixels inpaintField reads: a FloatImage (RGBA), or an RGB window of one (`channels` 3). */
export interface FillPixels {
  width: number;
  height: number;
  data: Float32Array;
  /** Values per pixel: 4 unless given. */
  channels?: 3 | 4;
}

/** The window around a disc, resampled onto a working grid. */
interface Grid {
  w: number;
  h: number;
  /** Image position of the top-left corner, and working pixels per image pixel. */
  x0: number;
  y0: number;
  scale: number;
  level: Level;
}

/**
 * Resamples the window around the disc at (cx, cy), radius r, onto a grid of `scale` working pixels
 * per image pixel. The grid is aligned on the disc's centre (a working pixel edge lies on it) and
 * clipped to whole working pixels inside the image. Returns null when nothing can be copied from.
 */
function buildGrid(orig: FillPixels, frame: ImageFrame, cx: number, cy: number, r: number, scale: number): Grid | null {
  const { left: originX, top: originY, fullWidth, fullHeight } = frame;
  const channels = orig.channels ?? 4;
  const step = 1 / scale;
  const half = WINDOW * r + (PATCH + 2) * step;
  const reachOut = Math.ceil(half * scale);
  const left = Math.min(reachOut, Math.floor(cx * scale));
  const above = Math.min(reachOut, Math.floor(cy * scale));
  const w = left + Math.min(reachOut, Math.floor((fullWidth - cx) * scale));
  const h = above + Math.min(reachOut, Math.floor((fullHeight - cy) * scale));
  if (w <= 0 || h <= 0) return null;
  const x0 = cx - left * step;
  const y0 = cy - above * step;

  // Area-average the window onto the working grid (linear light), then encode. Every working
  // pixel lies inside the image and holds at least one pixel centre (step >= 1).
  const sum = new Float64Array(w * h * 3);
  const count = new Float64Array(w * h);
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(fullHeight, Math.ceil(y0 + h * step)); y++) {
    const j = Math.floor((y + 0.5 - y0) * scale);
    if (j < 0 || j >= h) continue;
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(fullWidth, Math.ceil(x0 + w * step)); x++) {
      const i = Math.floor((x + 0.5 - x0) * scale);
      if (i < 0 || i >= w) continue;
      const s = ((y - originY) * orig.width + (x - originX)) * channels;
      const o = j * w + i;
      sum[o * 3] += orig.data[s];
      sum[o * 3 + 1] += orig.data[s + 1];
      sum[o * 3 + 2] += orig.data[s + 2];
      count[o]++;
    }
  }
  const img = new Float32Array(w * h * 3);
  const hole = new Uint8Array(w * h);
  // A working pixel is in the hole when its area reaches into the disc (with a pixel to spare).
  const reach = r + 1.5 * step;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const o = j * w + i;
      const n = Math.max(1, count[o]);
      for (let c = 0; c < 3; c++) img[o * 3 + c] = encode(Math.max(0, sum[o * 3 + c] / n));
      if (Math.hypot(x0 + (i + 0.5) * step - cx, y0 + (j + 0.5) * step - cy) <= reach) hole[o] = 1;
    }
  }
  const level = makeLevel(w, h, img, hole);
  return level.validList.length > 0 ? { w, h, x0, y0, scale, level } : null;
}

/**
 * Carries matches from a coarser grid to a finer one over the same disc: every target of the fine
 * grid takes the offset of the coarse working pixel it lies in, scaled to fine pixels. Targets
 * whose carried match cannot be copied from get a random source (refinement then improves it).
 */
function carryUp(coarse: Grid, nnf: Int32Array, fine: Grid, randomValid: (level: Level) => number): Int32Array {
  const ratio = fine.scale / coarse.scale;
  const { w, h } = fine.level;
  const cw = coarse.level.w;
  const ch = coarse.level.h;
  const next = new Int32Array(w * h);
  for (const p of fine.level.targets) {
    const i = p % w;
    const j = (p - i) / w;
    const ic = Math.min(cw - 1, Math.max(0, Math.floor((fine.x0 + (i + 0.5) / fine.scale - coarse.x0) * coarse.scale)));
    const jc = Math.min(ch - 1, Math.max(0, Math.floor((fine.y0 + (j + 0.5) / fine.scale - coarse.y0) * coarse.scale)));
    const c = jc * cw + ic;
    let q = -1;
    if (coarse.level.inTarget[c]) {
      const qx = i + Math.round(((nnf[c] % cw) - ic) * ratio);
      const qy = j + Math.round((Math.floor(nnf[c] / cw) - jc) * ratio);
      if (qx >= 0 && qy >= 0 && qx < w && qy < h) q = qy * w + qx;
    }
    next[p] = q >= 0 && fine.level.valid[q] ? q : randomValid(fine.level);
  }
  return next;
}

/**
 * Refills the hole of a finer grid from its border inwards, ring by ring, copying each hole
 * pixel's chosen source value into it. The carried matches say where the copied regions lie, but
 * not how texture finer than the coarser grid lines up inside them (such texture averages out to
 * flat there); matching the hole against itself would keep any alignment, so it is decided from
 * the surroundings inwards instead.
 *
 * Candidates for a pixel are its carried match shifted by up to FINE_SEARCH pixels, and the
 * matches of its already filled neighbours (so one alignment continues across the hole), the
 * latter only while they stay that close to the carried match of some target within one coarser
 * pixel (`cell`): region borders move by at most what the coarser grid can resolve, so a preview
 * still shows the same regions. The candidate whose patch best fits the pixels known or filled so
 * far wins.
 */
function fillInwards(level: Level, nnf: Int32Array, cell: number): void {
  const { w, h, img, hole, valid } = level;
  const carried = nnf.slice();
  const decided = Uint8Array.from(hole, (v) => 1 - v);
  const touches = (p: number) => {
    const x = p % w;
    const y = (p - x) / w;
    for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) if (decided[j * w + i]) return true;
    }
    return false;
  };
  let ring: number[] = [];
  for (let p = 0; p < w * h; p++) if (hole[p] && touches(p)) ring.push(p);
  const queued = new Uint8Array(w * h);
  for (const p of ring) queued[p] = 1;
  /** Squared difference of the decided pixels of p's patch and the patch at q; stops past `limit`. */
  const knownDistance = (p: number, q: number, limit: number) => {
    inpaintStats.patchDistances++;
    const px = p % w;
    const py = (p - px) / w;
    const dq = q - p;
    let sum = 0;
    for (let dy = -PATCH; dy <= PATCH; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      for (let dx = -PATCH; dx <= PATCH; dx++) {
        const x = px + dx;
        const a = y * w + x;
        if (x < 0 || x >= w || !decided[a]) continue;
        const b = (a + dq) * 3;
        const d0 = img[a * 3] - img[b];
        const d1 = img[a * 3 + 1] - img[b + 1];
        const d2 = img[a * 3 + 2] - img[b + 2];
        sum += d0 * d0 + d1 * d1 + d2 * d2;
      }
      if (sum > limit) return sum;
    }
    return sum;
  };
  while (ring.length) {
    const next: number[] = [];
    for (const p of ring) {
      const x = p % w;
      const y = (p - x) / w;
      const qx = carried[p] % w;
      const qy = (carried[p] - qx) / w;
      let best = nnf[p];
      let bestDist = valid[best] ? knownDistance(p, best, Infinity) : Infinity;
      const consider = (q: number) => {
        if (q < 0 || q >= w * h || q === best || !valid[q]) return;
        const d = knownDistance(p, q, bestDist);
        if (d < bestDist) {
          bestDist = d;
          best = q;
        }
      };
      /** True when source q for p lies near the carried match of a target within a coarser pixel of p. */
      const nearCarried = (q: number) => {
        const ox = (q % w) - x;
        const oy = Math.floor(q / w) - y;
        for (let j = Math.max(0, y - cell); j <= Math.min(h - 1, y + cell); j++) {
          for (let i = Math.max(0, x - cell); i <= Math.min(w - 1, x + cell); i++) {
            const m = j * w + i;
            if (!level.inTarget[m]) continue;
            const c = carried[m];
            if (Math.abs((c % w) - i - ox) <= FINE_SEARCH && Math.abs(Math.floor(c / w) - j - oy) <= FINE_SEARCH) return true;
          }
        }
        return false;
      };
      for (let j = -FINE_SEARCH; j <= FINE_SEARCH; j++) {
        for (let i = -FINE_SEARCH; i <= FINE_SEARCH; i++) {
          if (qx + i >= 0 && qx + i < w) consider((qy + j) * w + qx + i);
        }
      }
      // The filled neighbours' matches, shifted to p.
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
          const n = j * w + i;
          if (!hole[n] || !decided[n]) continue;
          const sx = (nnf[n] % w) + (x - i);
          if (sx >= 0 && sx < w && nearCarried(nnf[n] + (p - n))) consider(nnf[n] + (p - n));
        }
      }
      nnf[p] = best;
      img[p * 3] = img[best * 3];
      img[p * 3 + 1] = img[best * 3 + 1];
      img[p * 3 + 2] = img[best * 3 + 2];
      decided[p] = 1;
    }
    for (const p of ring) {
      const x = p % w;
      const y = (p - x) / w;
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++) {
        for (let i = Math.max(0, x - 1); i <= Math.min(w - 1, x + 1); i++) {
          const n = j * w + i;
          if (hole[n] && !queued[n]) {
            queued[n] = 1;
            next.push(n);
          }
        }
      }
    }
    ring = next;
  }
}

/**
 * The finer grids' scales after the reference grid's (`base`), ending at `fine`: halving down from
 * `fine` while still finer than `base`, so each step is at most twice as fine. None when `fine` is
 * less than MIN_REFINE times `base` (the reference grid is then nearly as fine already).
 */
function finerScales(base: number, fine: number): number[] {
  const scales: number[] = [];
  if (fine < base * MIN_REFINE) return scales;
  for (let s = fine; s > base; s /= 2) scales.unshift(s);
  return scales;
}

/** Where an image lies in the full photo when it is only a window cut out of it (see inpaintWindow). */
export interface ImageFrame {
  left: number;
  top: number;
  fullWidth: number;
  fullHeight: number;
}

/** Working pixels per image pixel of the reference grid (the coarsest grid inpaintField builds). */
function baseScale(fullWidth: number, fullHeight: number, r: number): number {
  return Math.min(1, WORK_RADIUS / r, REFERENCE_SIZE / Math.max(fullWidth, fullHeight));
}

/**
 * The part of a fullWidth × fullHeight photo that inpaintField reads for the disc at (cx, cy) with
 * radius r: a window cut out to this rectangle (x1, y1 exclusive) gives the same fill as the photo.
 */
export function inpaintWindow(fullWidth: number, fullHeight: number, cx: number, cy: number, r: number) {
  // Every grid reaches at most WINDOW·r + (PATCH + 3) working pixels beyond the centre (see
  // buildGrid); the reference grid's are the largest.
  const reach = WINDOW * r + (PATCH + 3) / baseScale(fullWidth, fullHeight, r) + 1;
  return {
    x0: Math.max(0, Math.floor(cx - reach)),
    y0: Math.max(0, Math.floor(cy - reach)),
    x1: Math.min(fullWidth, Math.ceil(cx + reach)),
    y1: Math.min(fullHeight, Math.ceil(cy + reach)),
  };
}

/**
 * Computes the fill of the disc at (cx, cy) with radius r (image pixels) of `orig`. Returns null
 * when there is not enough image around the disc to copy from. When `orig` is only a window of
 * the photo, `frame` says where it lies (coordinates stay those of the full photo).
 */
export function inpaintField(
  orig: FillPixels,
  cx: number,
  cy: number,
  r: number,
  seed: number,
  frame: ImageFrame = { left: 0, top: 0, fullWidth: orig.width, fullHeight: orig.height },
): InpaintField | null {
  inpaintStats.fields++;
  // Working pixels per image pixel. The hole is at most WORK_RADIUS working pixels across its
  // radius. The pyramid is solved with working pixels no finer than 1/REFERENCE_SIZE of the long
  // side: every rendering of the photo at REFERENCE_SIZE or more (preview or export) solves a spot
  // on the same grid (same size, aligned on the spot's centre), so they pick the same texture.
  const fineScale = Math.min(1, WORK_RADIUS / r);
  const base = buildGrid(orig, frame, cx, cy, r, baseScale(frame.fullWidth, frame.fullHeight, r));
  if (!base) return null;

  const levels = [base.level];
  let levelRadius = r * base.scale;
  // Coarser levels while the hole stays a few pixels wide and there is still something to copy from
  // (a spot covering most of the photo's height runs out of whole patches beside it when halved).
  while (levelRadius / 2 >= MIN_LEVEL_RADIUS) {
    const coarser = halve(levels[levels.length - 1]);
    if (coarser.validList.length < MIN_SOURCES) break;
    levels.push(coarser);
    levelRadius /= 2;
  }

  const rand = random(seed);
  const randomValid = (level: Level) => level.validList[Math.floor(rand() * level.validList.length)];
  let nnf: Int32Array | null = null;
  for (let k = levels.length - 1; k >= 0; k--) {
    const level = levels[k];
    const next = new Int32Array(level.w * level.h);
    if (!nnf) {
      fillFromBorder(level);
      for (const p of level.targets) next[p] = randomValid(level);
    } else {
      // Carry the coarser matches up: same relative position, doubled.
      const coarse = levels[k + 1];
      for (const p of level.targets) {
        const x = p % level.w;
        const y = (p - x) / level.w;
        const c = (y >> 1) * coarse.w + (x >> 1);
        let q = -1;
        if (coarse.inTarget[c]) {
          const qx = (nnf[c] % coarse.w) * 2 + (x & 1);
          const qy = Math.floor(nnf[c] / coarse.w) * 2 + (y & 1);
          if (qx < level.w && qy < level.h) q = qy * level.w + qx;
        }
        next[p] = q >= 0 && level.valid[q] ? q : randomValid(level);
      }
      vote(level, next);
    }
    nnf = next;
    refine(level, nnf, k === levels.length - 1 ? 2 * ROUNDS : ROUNDS, rand, Math.max(level.w, level.h));
  }

  // Finer grids (photos larger than REFERENCE_SIZE), up to fineScale, each starting from the
  // previous grid's matches and searching only near them, so the copied regions stay the same.
  let grid = base;
  for (const scale of finerScales(base.scale, fineScale)) {
    const fine = buildGrid(orig, frame, cx, cy, r, scale);
    if (!fine) break;
    nnf = carryUp(grid, nnf!, fine, randomValid);
    fillInwards(fine.level, nnf, Math.ceil(fine.scale / grid.scale));
    refine(fine.level, nnf, ROUNDS, rand, FINE_SEARCH);
    grid = fine;
  }

  const { w, h, level: top } = grid;
  const dx = new Float32Array(w * h).fill(NaN);
  const dy = new Float32Array(w * h).fill(NaN);
  for (let p = 0; p < w * h; p++) {
    if (!top.hole[p]) continue;
    dx[p] = (nnf![p] % w) - (p % w);
    dy[p] = Math.floor(nnf![p] / w) - Math.floor(p / w);
  }
  return { width: w, height: h, x0: grid.x0, y0: grid.y0, scaleX: grid.scale, scaleY: grid.scale, dx, dy };
}

/** One fill to compute elsewhere (a worker): the window of the photo it reads, and the spot. */
export interface FillRequest {
  /** RGB only: a large spot's window can be most of the photo. */
  window: FillPixels;
  frame: ImageFrame;
  cx: number;
  cy: number;
  r: number;
  seed: number;
}

/** Cuts out the window inpaintField reads for a spot of `orig` (see inpaintWindow). */
export function fillRequest(orig: FloatImage, cx: number, cy: number, r: number, seed: number): FillRequest {
  const rect = inpaintWindow(orig.width, orig.height, cx, cy, r);
  const width = rect.x1 - rect.x0;
  const height = rect.y1 - rect.y0;
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    let from = ((rect.y0 + y) * orig.width + rect.x0) * 4;
    let to = y * width * 3;
    for (let x = 0; x < width; x++, from += 4, to += 3) {
      data[to] = orig.data[from];
      data[to + 1] = orig.data[from + 1];
      data[to + 2] = orig.data[from + 2];
    }
  }
  return {
    window: { width, height, data, channels: 3 },
    frame: { left: rect.x0, top: rect.y0, fullWidth: orig.width, fullHeight: orig.height },
    cx,
    cy,
    r,
    seed,
  };
}

export function runFillRequest(request: FillRequest): InpaintField | null {
  return inpaintField(request.window, request.cx, request.cy, request.r, request.seed, request.frame);
}

/**
 * The fill's source position for image pixel centre (px, py): the offsets of the four nearest
 * working pixels in the hole, blended bilinearly. Writes the up to four positions and weights to
 * `out` ([x, y, weight] × 4) and returns how many there are (0: no fill here).
 */
export function fillSources(field: InpaintField, px: number, py: number, out: Float64Array): number {
  const u = (px - field.x0) * field.scaleX - 0.5;
  const v = (py - field.y0) * field.scaleY - 0.5;
  const i0 = Math.floor(u);
  const j0 = Math.floor(v);
  const fu = u - i0;
  const fv = v - j0;
  let n = 0;
  let total = 0;
  for (let k = 0; k < 4; k++) {
    const i = Math.min(field.width - 1, Math.max(0, i0 + (k & 1)));
    const j = Math.min(field.height - 1, Math.max(0, j0 + (k >> 1)));
    const weight = (k & 1 ? fu : 1 - fu) * (k >> 1 ? fv : 1 - fv);
    const o = j * field.width + i;
    if (weight <= 0 || Number.isNaN(field.dx[o])) continue;
    out[n * 3] = px + field.dx[o] / field.scaleX;
    out[n * 3 + 1] = py + field.dy[o] / field.scaleY;
    out[n * 3 + 2] = weight;
    total += weight;
    n++;
  }
  for (let k = 0; k < n; k++) out[k * 3 + 2] /= total;
  return n;
}

/** Fills kept per original image (a fill depends only on the image and the spot's position and size). */
const fieldCache = new WeakMap<FloatImage, Map<string, InpaintField | null>>();
/** Fills kept per image: more than the remove spots a photo can have (see REMOVE_MIN_COST). */
const FIELD_CACHE_SIZE = 48;

const fieldKey = (cx: number, cy: number, r: number, seed: number) => `${cx}|${cy}|${r}|${seed}`;

/** The remembered fill of a spot of `orig` (marked most recently used); undefined when none is. */
export function peekInpaintField(orig: FloatImage, cx: number, cy: number, r: number, seed: number): InpaintField | null | undefined {
  const cache = fieldCache.get(orig);
  const key = fieldKey(cx, cy, r, seed);
  if (!cache?.has(key)) return undefined;
  const field = cache.get(key)!;
  cache.delete(key); // most recently used last
  cache.set(key, field);
  return field;
}

/** Remembers a fill computed elsewhere (in a worker) for a spot of `orig`. */
export function storeInpaintField(orig: FloatImage, cx: number, cy: number, r: number, seed: number, field: InpaintField | null): void {
  let cache = fieldCache.get(orig);
  if (!cache) {
    cache = new Map();
    fieldCache.set(orig, cache);
  }
  const key = fieldKey(cx, cy, r, seed);
  cache.delete(key);
  cache.set(key, field);
  if (cache.size > FIELD_CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

/** inpaintField, remembered for the last FIELD_CACHE_SIZE spots of each original image. */
export function cachedInpaintField(orig: FloatImage, cx: number, cy: number, r: number, seed: number): InpaintField | null {
  const known = peekInpaintField(orig, cx, cy, r, seed);
  if (known !== undefined) return known;
  const field = inpaintField(orig, cx, cy, r, seed);
  storeInpaintField(orig, cx, cy, r, seed, field);
  return field;
}
