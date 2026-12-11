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
 * While the user paints, only the newest stroke grows. The cache keeps the plane without that
 * stroke and the stroke's own coverage, so each update only draws the new segments.
 */

/** Plane size along the source's long side. */
export const BRUSH_RESOLUTION = 1024;

interface CacheEntry {
  width: number;
  height: number;
  /** Strokes composited into `base`, by reference. */
  done: BrushStroke[];
  base: Float32Array;
  /** Coverage of the stroke after `done` (the one being painted), and how many points it has. */
  current: { stroke: BrushStroke; points: number; alpha: Float32Array } | null;
  plane: Plane;
  version: number;
}

const cache = new Map<string, CacheEntry>();
/** Global counter: a rebuilt plane must never reuse a version an older plane had. */
let versionCounter = 0;
const CACHE_LIMIT = 32;

function sameSettings(a: BrushStroke, b: BrushStroke): boolean {
  return a.size === b.size && a.feather === b.feather && a.flow === b.flow && a.density === b.density && a.erase === b.erase;
}

/** True when `stroke` continues the cached stroke (same settings, its points start with the cached ones). */
function continues(stroke: BrushStroke, cached: { stroke: BrushStroke; points: number }): boolean {
  if (stroke === cached.stroke) return true;
  if (!sameSettings(stroke, cached.stroke) || stroke.points.length < cached.points) return false;
  for (let i = 0; i < cached.points; i++) if (stroke.points[i] !== cached.stroke.points[i]) return false;
  return true;
}

/** Max-accumulates the capsules of points[from-2 ..] into alpha. */
function drawSegments(alpha: Float32Array, width: number, height: number, stroke: BrushStroke, fromPoint: number): void {
  const long = Math.max(width, height);
  const r = Math.max(0.5, stroke.size * long);
  const inner = r * (1 - stroke.feather);
  const pts = stroke.points;
  const n = pts.length / 2;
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
}

function composite(out: Float32Array, base: Float32Array, alpha: Float32Array, stroke: BrushStroke): void {
  const { flow, density } = stroke;
  for (let i = 0; i < out.length; i++) {
    const a = alpha[i] * flow;
    // Painting moves the weight towards the density (never lowering it); erasing towards 0.
    out[i] = stroke.erase ? base[i] * (1 - a) : base[i] + Math.max(0, density - base[i]) * a;
  }
}

function freshEntry(width: number, height: number): CacheEntry {
  return {
    width,
    height,
    done: [],
    base: new Float32Array(width * height),
    current: null,
    plane: { width, height, data: new Float32Array(width * height) },
    version: 0,
  };
}

/** True when the cached strokes are still the first strokes of the component. */
function stillValid(entry: CacheEntry, strokes: readonly BrushStroke[]): boolean {
  if (entry.done.length > strokes.length) return false;
  if (!entry.done.every((s, i) => s === strokes[i])) return false;
  if (!entry.current) return true;
  const next = strokes[entry.done.length];
  return next !== undefined && continues(next, entry.current);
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
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);

  const strokes = c.strokes;
  let changed = false;
  for (let i = entry.done.length; i < strokes.length; i++) {
    const stroke = strokes[i];
    let current = entry.current;
    if (!current || !continues(stroke, current)) current = { stroke, points: 0, alpha: new Float32Array(width * height) };
    if (current.points < stroke.points.length || current.stroke !== stroke) {
      drawSegments(current.alpha, width, height, stroke, current.points);
      changed = true;
    }
    current.stroke = stroke;
    current.points = stroke.points.length;
    if (i < strokes.length - 1) {
      // A finished stroke: fold it into the base.
      composite(entry.base, entry.base, current.alpha, stroke);
      entry.done.push(stroke);
      entry.current = null;
      changed = true;
    } else {
      entry.current = current;
    }
  }
  if (changed || entry.version === 0) {
    if (entry.current) composite(entry.plane.data, entry.base, entry.current.alpha, entry.current.stroke);
    else entry.plane.data.set(entry.base);
    entry.version = ++versionCounter;
  }
  return { plane: entry.plane, version: `${c.id}:${entry.version}` };
}

/** Rasterises without the cache (reference for tests). */
export function rasterizeBrushUncached(c: BrushComponent, aspect: [number, number]): Plane {
  const width = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[0]));
  const height = Math.max(1, Math.round(BRUSH_RESOLUTION * aspect[1]));
  const data = new Float32Array(width * height);
  for (const stroke of c.strokes) {
    const alpha = new Float32Array(width * height);
    drawSegments(alpha, width, height, stroke, 0);
    composite(data, data, alpha, stroke);
  }
  return { width, height, data };
}
