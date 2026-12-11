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
 * The cache keeps, per component, the plane of the finished strokes (`base`) and the coverage of
 * the newest stroke. Strokes are compared by value: the develop store clones the settings on every
 * change, so stroke objects are rarely the same references. While the user paints only the new
 * segments are drawn, and all work is limited to the strokes' bounding boxes.
 */

/** Plane size along the source's long side. */
export const BRUSH_RESOLUTION = 1024;
/** Memory the cache may keep alive (each entry holds three planes). */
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
  points: number;
  /** Pixels its coverage touches in `alpha`. */
  box: Box | null;
}

interface CacheEntry {
  width: number;
  height: number;
  /** Finished strokes composited into `base` (copies, compared by value). */
  done: BrushStroke[];
  base: Float32Array;
  /** The stroke after `done` (the one being painted). */
  current: CurrentStroke | null;
  /** Coverage of the current stroke; zero outside `current.box`. */
  alpha: Float32Array;
  plane: Plane;
  version: number;
}

const cache = new Map<string, CacheEntry>();
/** Global counter: a rebuilt plane must never reuse a version an older plane had. */
let versionCounter = 0;

function sameSettings(a: BrushStroke, b: BrushStroke): boolean {
  return a.size === b.size && a.feather === b.feather && a.flow === b.flow && a.density === b.density && a.erase === b.erase;
}

function sameStroke(a: BrushStroke, b: BrushStroke): boolean {
  if (a === b) return true;
  if (!sameSettings(a, b) || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i++) if (a.points[i] !== b.points[i]) return false;
  return true;
}

/** True when `stroke` continues the cached stroke (same settings, its points start with the cached ones). */
function continues(stroke: BrushStroke, cached: CurrentStroke): boolean {
  if (!sameSettings(stroke, cached.stroke) || stroke.points.length < cached.points) return false;
  for (let i = 0; i < cached.points; i++) if (stroke.points[i] !== cached.stroke.points[i]) return false;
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
  const inner = r * (1 - stroke.feather);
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
    touched = unionBox(touched, { x0, y0, x1: x1 + 1, y1: y1 + 1 });
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const d = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
        if (d >= r) continue;
        const a = d <= inner ? 1 : 1 - smoothstep(inner, r, d);
        const i = y * width + x;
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

function copyBox(to: Float32Array, from: Float32Array, box: Box, width: number): void {
  for (let y = box.y0; y < box.y1; y++) to.set(from.subarray(y * width + box.x0, y * width + box.x1), y * width + box.x0);
}

function freshEntry(width: number, height: number): CacheEntry {
  return {
    width,
    height,
    done: [],
    base: new Float32Array(width * height),
    current: null,
    alpha: new Float32Array(width * height),
    plane: { width, height, data: new Float32Array(width * height) },
    version: 0,
  };
}

/** True when the cached strokes are still the first strokes of the component. */
function stillValid(entry: CacheEntry, strokes: readonly BrushStroke[]): boolean {
  if (entry.done.length > strokes.length) return false;
  for (let i = 0; i < entry.done.length; i++) if (!sameStroke(entry.done[i], strokes[i])) return false;
  if (!entry.current) return true;
  const next = strokes[entry.done.length];
  return next !== undefined && continues(next, entry.current);
}

const entryBytes = (e: CacheEntry) => e.base.byteLength * 3;

/** Drops the least recently used entries beyond the memory budget (always keeps the newest). */
function trimCache(): void {
  let total = 0;
  for (const e of cache.values()) total += entryBytes(e);
  for (const [id, e] of cache) {
    if (total <= CACHE_BYTES || cache.size <= 1) break;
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
  let entry = cache.get(c.id);
  if (!entry || entry.width !== width || entry.height !== height || !stillValid(entry, c.strokes)) {
    entry = freshEntry(width, height);
  }
  cache.delete(c.id);
  cache.set(c.id, entry); // most recently used last
  trimCache();

  const strokes = c.strokes;
  /** Area where `plane` must be refreshed from `base`. */
  let dirty: Box | null = null;
  /** The current stroke got new coverage. */
  let drew = false;
  for (let i = entry.done.length; i < strokes.length; i++) {
    const stroke = strokes[i];
    let current = entry.current;
    if (!current || !continues(stroke, current)) {
      current = { stroke, points: 0, box: null };
    }
    if (current.points < stroke.points.length) {
      current.box = unionBox(current.box, drawSegments(entry.alpha, width, height, stroke, current.points));
      drew = true;
    }
    current.stroke = copyStroke(stroke);
    current.points = stroke.points.length;
    if (i < strokes.length - 1) {
      // A finished stroke: fold it into the base and clear its coverage.
      if (current.box) {
        composite(entry.base, entry.base, entry.alpha, current.stroke, current.box, width);
        clearBox(entry.alpha, current.box, width);
        dirty = unionBox(dirty, current.box);
      }
      entry.done.push(current.stroke);
      entry.current = null;
    } else {
      entry.current = current;
    }
  }

  const currentBox = entry.current?.box ?? null;
  if (entry.version === 0) {
    entry.plane.data.set(entry.base);
  } else if (dirty) {
    copyBox(entry.plane.data, entry.base, dirty, width);
  } else if (!drew) {
    return { plane: entry.plane, version: `${c.id}:${entry.version}` }; // nothing changed
  }
  if (currentBox) composite(entry.plane.data, entry.base, entry.alpha, entry.current!.stroke, currentBox, width);
  entry.version = ++versionCounter;
  return { plane: entry.plane, version: `${c.id}:${entry.version}` };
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
