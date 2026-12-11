import { smoothstep } from "../color";
import type { BrushComponent, BrushStroke } from "../masks";
import type { Plane } from "./image";

/**
 * Rasterises brush mask components into an image-space coverage plane (0..1).
 *
 * Each stroke is a chain of capsules (segments with the brush radius); within one stroke the
 * coverage is the maximum over its segments, so painting over the same spot in one stroke does
 * not build up. A finished stroke is composited onto the plane with its flow (paint: towards the
 * stroke's density, erase: towards 0).
 *
 * Cache per component:
 * - `base`: all finished strokes composited. Strokes are compared by value (the develop store
 *   clones the settings on every change, so they are rarely the same objects).
 * - `current`: only while a stroke is being painted (or was just redone): its own coverage and a
 *   plane with it composited, so each update only draws the new segments. Undoing that stroke is
 *   free (the plane becomes `base` again). Only one component keeps a `current` at a time.
 *
 * All work is limited to the strokes' bounding boxes. Entries used in the current or previous
 * frame are never evicted (see beginBrushFrame), so a photo with many brush parts does not thrash
 * the cache.
 */

/** Plane size along the source's long side. */
export const BRUSH_RESOLUTION = 1024;
/** Memory the cache may keep alive beyond the entries of the last two frames. */
const CACHE_BYTES = 64 * 1024 * 1024;

/** Pixel rectangle; x1 and y1 are exclusive. */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface CurrentStroke {
  /** Copy of the stroke as far as it has been drawn. */
  stroke: BrushStroke;
  /** Coverage of this stroke alone; zero outside `box`. */
  alpha: Float32Array;
  box: Box | null;
  /** `base` with this stroke composited. */
  plane: Float32Array;
}

interface CacheEntry {
  id: string;
  width: number;
  height: number;
  /** Strokes composited into `base` (copies). */
  done: BrushStroke[];
  base: Float32Array;
  current: CurrentStroke | null;
  version: number;
  /** Frame (see beginBrushFrame) in which the entry was last used. */
  frame: number;
}

const cache = new Map<string, CacheEntry>();
/** Global counter: a rebuilt plane must never reuse a version an older plane had. */
let versionCounter = 0;
let frameCounter = 0;
/** Scratch coverage buffer for strokes drawn straight into a base (rebuilds, redo of several). */
let scratch = new Float32Array(0);

/** Segments drawn so far (lets tests check that cached work is not repeated). */
export const brushStats = { segmentsDrawn: 0 };

/** Starts a new frame: the entries used from now on are kept until the next frame starts. */
export function beginBrushFrame(): void {
  frameCounter++;
}

function sameSettings(a: BrushStroke, b: BrushStroke): boolean {
  return a.size === b.size && a.feather === b.feather && a.flow === b.flow && a.density === b.density && a.erase === b.erase;
}

function sameStroke(a: BrushStroke, b: BrushStroke): boolean {
  if (a === b) return true;
  if (!sameSettings(a, b) || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i++) if (a.points[i] !== b.points[i]) return false;
  return true;
}

/** True when `stroke` continues `drawn` (same settings, its points start with drawn's points). */
function continues(stroke: BrushStroke, drawn: BrushStroke): boolean {
  if (!sameSettings(stroke, drawn) || stroke.points.length < drawn.points.length) return false;
  for (let i = 0; i < drawn.points.length; i++) if (stroke.points[i] !== drawn.points[i]) return false;
  return true;
}

const copyStroke = (s: BrushStroke): BrushStroke => ({ ...s, points: s.points.slice() });

function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** Max-accumulates the capsules of points[fromPoint-2 ..] into alpha; returns the pixels touched. */
function drawSegments(alpha: Float32Array, width: number, height: number, stroke: BrushStroke, fromPoint: number): Box | null {
  const long = Math.max(width, height);
  const r = Math.max(0.5, stroke.size * long);
  const r2 = r * r;
  const inner = r * (1 - stroke.feather);
  const inner2 = inner * inner;
  const pts = stroke.points;
  const n = pts.length / 2;
  let touched: Box | null = null;
  // Re-drawing the joint segment is harmless: coverage is a maximum.
  for (let k = Math.max(0, fromPoint / 2 - 1); k < n; k++) {
    const ax = pts[k * 2] * width;
    const ay = pts[k * 2 + 1] * height;
    const bx = (k + 1 < n ? pts[(k + 1) * 2] : pts[k * 2]) * width;
    const by = (k + 1 < n ? pts[(k + 1) * 2 + 1] : pts[k * 2 + 1]) * height;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(ay, by) + r));
    if (x0 > x1 || y0 > y1) continue;
    brushStats.segmentsDrawn++;
    touched = unionBox(touched, { x0, y0, x1: x1 + 1, y1: y1 + 1 });
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      let i = y * width + x0;
      for (let x = x0; x <= x1; x++, i++) {
        if (alpha[i] >= 1) continue; // already fully covered by an earlier segment
        const px = x + 0.5;
        const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const ex = px - (ax + dx * t);
        const ey = py - (ay + dy * t);
        const d2 = ex * ex + ey * ey;
        if (d2 >= r2) continue;
        const a = d2 <= inner2 ? 1 : 1 - smoothstep(inner, r, Math.sqrt(d2));
        if (a > alpha[i]) alpha[i] = a;
      }
    }
  }
  return touched;
}

/** out = base with the stroke's coverage composited, within `box` (out may be base). */
function composite(out: Float32Array, base: Float32Array, alpha: Float32Array, stroke: BrushStroke, box: Box, width: number): void {
  const { flow, density } = stroke;
  for (let y = box.y0; y < box.y1; y++) {
    for (let i = y * width + box.x0, end = y * width + box.x1; i < end; i++) {
      const a = alpha[i] * flow;
      // Painting moves the weight towards the density (never lowering it); erasing towards 0.
      out[i] = stroke.erase ? base[i] * (1 - a) : base[i] + Math.max(0, density - base[i]) * a;
    }
  }
}

function clearBox(data: Float32Array, box: Box, width: number): void {
  for (let y = box.y0; y < box.y1; y++) data.fill(0, y * width + box.x0, y * width + box.x1);
}

/** Draws a whole stroke straight into `base` (using the scratch buffer). */
function drawIntoBase(entry: CacheEntry, stroke: BrushStroke): void {
  const size = entry.width * entry.height;
  if (scratch.length < size) scratch = new Float32Array(size);
  const alpha = scratch.length === size ? scratch : scratch.subarray(0, size);
  const box = drawSegments(alpha, entry.width, entry.height, stroke, 0);
  if (!box) return;
  composite(entry.base, entry.base, alpha, stroke, box, entry.width);
  clearBox(alpha, box, entry.width);
}

/** Folds the entry's current stroke into its base and frees the stroke's buffers. */
function foldCurrent(entry: CacheEntry): void {
  const cur = entry.current;
  if (!cur) return;
  // The current plane already is base + stroke: it becomes the new base (same contents, so the
  // version does not change).
  entry.base = cur.plane;
  entry.done.push(cur.stroke);
  entry.current = null;
}

/** True when the cached strokes are still the first strokes of the component. */
function stillValid(entry: CacheEntry, strokes: readonly BrushStroke[]): boolean {
  if (entry.done.length > strokes.length) return false;
  for (let i = 0; i < entry.done.length; i++) if (!sameStroke(entry.done[i], strokes[i])) return false;
  if (!entry.current) return true;
  const next = strokes[entry.done.length];
  // No next stroke: the current one was undone (handled by dropping it).
  return next === undefined || continues(next, entry.current.stroke);
}

const entryBytes = (e: CacheEntry) => e.base.byteLength * (e.current ? 3 : 1);

/**
 * Drops least recently used entries beyond the budget. Entries used in this frame or the one
 * before are kept: the next frame needs them again (all parts are drawn every frame).
 */
function trimCache(): void {
  let total = 0;
  for (const e of cache.values()) total += entryBytes(e);
  for (const [id, e] of cache) {
    if (total <= CACHE_BYTES) break;
    if (e.frame >= frameCounter - 1) continue;
    cache.delete(id);
    total -= entryBytes(e);
  }
}

/**
 * Coverage plane of a brush component, in image space (`aspect` = source size / long side).
 * `version` changes whenever the plane contents change (renderers re-upload it then).
 */
export function rasterizeBrush(c: BrushComponent, aspect: [number, number]): { plane: Plane; version: string } {
  const width = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[0]));
  const height = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[1]));
  const strokes = c.strokes;
  let entry = cache.get(c.id);
  let changed = false;

  if (!entry || entry.width !== width || entry.height !== height || !stillValid(entry, strokes)) {
    // Build from scratch: every stroke goes straight into the base.
    entry = { id: c.id, width, height, done: [], base: new Float32Array(width * height), current: null, version: 0, frame: 0 };
    for (const stroke of strokes) {
      drawIntoBase(entry, stroke);
      entry.done.push(copyStroke(stroke));
    }
    changed = true;
  } else {
    if (entry.current && strokes.length === entry.done.length) {
      entry.current = null; // the stroke being painted was undone
      changed = true;
    }
    for (let i = entry.done.length; i < strokes.length; i++) {
      const stroke = strokes[i];
      const last = i === strokes.length - 1;
      let cur = entry.current;
      if (cur && i === entry.done.length) {
        // Continue the current stroke with its new points.
        if (stroke.points.length > cur.stroke.points.length) {
          const box = drawSegments(cur.alpha, width, height, stroke, cur.stroke.points.length);
          if (box) composite(cur.plane, entry.base, cur.alpha, stroke, box, width);
          cur.box = unionBox(cur.box, box);
          cur.stroke = copyStroke(stroke);
          changed = true;
        }
        if (!last) foldCurrent(entry);
        continue;
      }
      if (!last) {
        drawIntoBase(entry, stroke);
        entry.done.push(copyStroke(stroke));
        changed = true;
        continue;
      }
      // A new stroke at the end: keep its own coverage so it can grow cheaply.
      for (const other of cache.values()) if (other !== entry) foldCurrent(other);
      cur = { stroke: copyStroke(stroke), alpha: new Float32Array(width * height), box: null, plane: entry.base.slice() };
      cur.box = drawSegments(cur.alpha, width, height, stroke, 0);
      if (cur.box) composite(cur.plane, entry.base, cur.alpha, stroke, cur.box, width);
      entry.current = cur;
      changed = true;
    }
  }

  if (changed) entry.version = ++versionCounter;
  entry.frame = frameCounter;
  cache.delete(c.id);
  cache.set(c.id, entry); // most recently used last
  trimCache();
  return { plane: { width, height, data: entry.current ? entry.current.plane : entry.base }, version: `${c.id}:${entry.version}` };
}

/** Rasterises without the cache (reference for tests). */
export function rasterizeBrushUncached(c: BrushComponent, aspect: [number, number]): Plane {
  const width = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[0]));
  const height = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[1]));
  const data = new Float32Array(width * height);
  const full: Box = { x0: 0, y0: 0, x1: width, y1: height };
  for (const stroke of c.strokes) {
    const alpha = new Float32Array(width * height);
    drawSegments(alpha, width, height, stroke, 0);
    composite(data, data, alpha, stroke, full, width);
  }
  return { width, height, data };
}
