/**
 * Masks (local adjustments). A mask is a list of components that together decide *where* an
 * adjustment applies (weight 0..1 per pixel), plus the adjustment itself.
 *
 * Coordinates are stored in image space so a mask stays on the same content when the crop,
 * rotation or geometry change:
 *  - positions (x, y) are normalised to the uncropped source: 0..1 across its width and height;
 *  - sizes (radii, brush size) are fractions of the source's long side.
 *
 * Components are combined in order: the first one is the base; each next one is added
 * (maximum), subtracted (base × (1 − c)) or intersected (base × c). The pipeline functions that
 * evaluate them live in pipeline/maskOps.ts.
 */

import { AI_TARGETS, type AiTarget } from "@/modules/ai/targets";

export type ComponentMode = "add" | "subtract" | "intersect";

export interface BrushStroke {
  /** Brush radius as a fraction of the long side. */
  size: number;
  /** 0..1: share of the radius that fades out. */
  feather: number;
  /** 0..1: strength of the stroke. */
  flow: number;
  /** 0..1: highest mask weight a painting stroke builds up to (repeated strokes never exceed it). */
  density: number;
  /** Erasing strokes remove mask weight instead of adding it. */
  erase: boolean;
  /** Flat list of image-space points: x0, y0, x1, y1, … */
  points: number[];
}

interface ComponentBase {
  id: string;
  mode: ComponentMode;
  invert: boolean;
}

export interface LinearComponent extends ComponentBase {
  type: "linear";
  /** Full effect at (x0, y0), fading to none at (x1, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RadialComponent extends ComponentBase {
  type: "radial";
  cx: number;
  cy: number;
  /** Radii as fractions of the long side. */
  rx: number;
  ry: number;
  /** Rotation in degrees. */
  angle: number;
  /** 0..100: width of the soft edge. */
  feather: number;
}

export interface BrushComponent extends ComponentBase {
  type: "brush";
  strokes: BrushStroke[];
}

export interface ColorRangeComponent extends ComponentBase {
  type: "color";
  /** Sampled colour (encoded working RGB, 0..1). */
  sample: [number, number, number];
  /** 0..100: how far from the sample colours still count. */
  range: number;
}

export interface LuminanceRangeComponent extends ComponentBase {
  type: "luminance";
  /** 0..100: luminance range that is fully selected. */
  low: number;
  high: number;
  /** 0..100: soft fall-off outside the range. */
  smoothness: number;
}

/**
 * A selection computed on the device from the photo itself (subject, people, sky…; see
 * modules/ai). The plane is computed when the mask is first rendered and is not stored.
 */
export interface AiComponent extends ComponentBase {
  type: "ai";
  target: AiTarget;
}

export type MaskComponent = LinearComponent | RadialComponent | BrushComponent | ColorRangeComponent | LuminanceRangeComponent | AiComponent;
export type ComponentType = MaskComponent["type"];

/** The local adjustment of a mask. Sliders are -100..100 except exposure (EV). */
export interface LocalAdjustments {
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  clarity: number;
  saturation: number;
}

export interface Mask {
  id: string;
  name: string;
  /** Hidden masks are kept but not rendered. */
  visible: boolean;
  invert: boolean;
  /** 0..100: overall strength. */
  opacity: number;
  components: MaskComponent[];
  adjust: LocalAdjustments;
}

export const MAX_MASKS = 16;
export const MAX_COMPONENTS = 16;
export const MAX_STROKES = 2000;
export const MAX_STROKE_POINTS = 20000;
/** Largest brush radius (fraction of the long side). */
export const MAX_BRUSH_SIZE = 0.3;
/**
 * Budget for the rasterisation work of all brush strokes of one photo (see strokeCost). One unit
 * takes roughly 10 ms to draw, so drawing everything again (opening the photo, export) stays
 * around 2–3 s at the limit, even for a crafted edit. Hundreds of normal strokes fit.
 */
export const MAX_BRUSH_COST = 250;
/** Total brush points of one photo. */
export const MAX_TOTAL_POINTS = 500_000;

export const COMPONENT_LABELS: Record<ComponentType, string> = {
  linear: "Linear gradient",
  radial: "Radial gradient",
  brush: "Brush",
  color: "Colour range",
  luminance: "Luminance range",
  ai: "AI selection",
};

/** Slider definitions of the local adjustments (shared by the panel and validation). */
export const LOCAL_SLIDERS: ReadonlyArray<{ key: keyof LocalAdjustments; label: string; min: number; max: number; step: number }> = [
  { key: "temperature", label: "Temperature", min: -100, max: 100, step: 1 },
  { key: "tint", label: "Tint", min: -100, max: 100, step: 1 },
  { key: "exposure", label: "Exposure", min: -4, max: 4, step: 0.05 },
  { key: "contrast", label: "Contrast", min: -100, max: 100, step: 1 },
  { key: "highlights", label: "Highlights", min: -100, max: 100, step: 1 },
  { key: "shadows", label: "Shadows", min: -100, max: 100, step: 1 },
  { key: "whites", label: "Whites", min: -100, max: 100, step: 1 },
  { key: "blacks", label: "Blacks", min: -100, max: 100, step: 1 },
  { key: "clarity", label: "Clarity", min: -100, max: 100, step: 1 },
  { key: "saturation", label: "Saturation", min: -100, max: 100, step: 1 },
];

export function defaultLocalAdjustments(): LocalAdjustments {
  return { temperature: 0, tint: 0, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, clarity: 0, saturation: 0 };
}

/** A new component with sensible starting geometry (centred on the image). */
export function newComponent(type: ComponentType, id: string, mode: ComponentMode = "add"): MaskComponent {
  const base = { id, mode, invert: false };
  switch (type) {
    case "linear":
      return { ...base, type, x0: 0.5, y0: 0.25, x1: 0.5, y1: 0.6 };
    case "radial":
      return { ...base, type, cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.18, angle: 0, feather: 50 };
    case "brush":
      return { ...base, type, strokes: [] };
    case "color":
      return { ...base, type, sample: [0.5, 0.5, 0.5], range: 30 };
    case "luminance":
      return { ...base, type, low: 60, high: 100, smoothness: 30 };
    case "ai":
      return { ...base, type, target: "subject" };
  }
}

export function newMask(id: string, name: string, component: MaskComponent): Mask {
  return { id, name, visible: true, invert: false, opacity: 100, components: [component], adjust: defaultLocalAdjustments() };
}

/** True when the mask changes nothing (no components, hidden, zero opacity or no adjustment). */
export function isMaskActive(mask: Mask): boolean {
  return (
    mask.visible &&
    mask.opacity > 0 &&
    mask.components.length > 0 &&
    LOCAL_SLIDERS.some(({ key }) => mask.adjust[key] !== 0)
  );
}

/**
 * Rough rasterisation work of a stroke: the summed bounding boxes of its segments, in units of the
 * image area (1 = drawing over the whole image once).
 */
export function strokeCost(s: BrushStroke): number {
  const pad = 2 * s.size;
  const n = s.points.length / 2;
  if (n === 1) return pad * pad;
  let cost = 0;
  for (let k = 0; k + 1 < n; k++) {
    const dx = Math.abs(s.points[(k + 1) * 2] - s.points[k * 2]);
    const dy = Math.abs(s.points[(k + 1) * 2 + 1] - s.points[k * 2 + 1]);
    cost += (dx + pad) * (dy + pad);
  }
  return cost;
}

/** The AI targets the visible, active masks need (see isMaskActive). */
export function aiTargetsUsed(masks: readonly Mask[] | undefined): Set<AiTarget> {
  const out = new Set<AiTarget>();
  for (const m of masks ?? []) {
    if (!isMaskActive(m)) continue;
    for (const c of m.components) if (c.type === "ai") out.add(c.target);
  }
  return out;
}

/** Total brush work and points of a mask list (compare with MAX_BRUSH_COST and MAX_TOTAL_POINTS). */
export function brushUsage(masks: readonly Mask[]): { cost: number; points: number } {
  let cost = 0;
  let points = 0;
  for (const m of masks) {
    for (const c of m.components) {
      if (c.type !== "brush") continue;
      for (const s of c.strokes) {
        cost += strokeCost(s);
        points += s.points.length / 2;
      }
    }
  }
  return { cost, points };
}

/** True when `stroke` can be added to a photo whose other strokes use `usage`. */
export function strokeFits(usage: { cost: number; points: number }, stroke: BrushStroke): boolean {
  return usage.cost + strokeCost(stroke) <= MAX_BRUSH_COST && usage.points + stroke.points.length / 2 <= MAX_TOTAL_POINTS;
}

// ---------------------------------------------------------------------------------------------
// Validation of untrusted data (stored documents, preset and settings files).

const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const str = (v: unknown, fallback: string, maxLength = 200): string => (typeof v === "string" ? v.slice(0, maxLength) : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const MODES: readonly ComponentMode[] = ["add", "subtract", "intersect"];

/** `id`, or `id-2`, `id-3`… when it is already taken. */
function uniqueId(id: string, taken: Set<string>): string {
  let out = id;
  for (let n = 2; taken.has(out); n++) out = `${id}-${n}`;
  taken.add(out);
  return out;
}

/** What is left of the brush limits while a mask list is validated. */
interface Budget {
  cost: number;
  points: number;
}

function sanitizeStroke(input: unknown, budget: Budget): BrushStroke | null {
  if (!input || typeof input !== "object") return null;
  const s = input as Record<string, unknown>;
  if (!Array.isArray(s.points)) return null;
  const points: number[] = [];
  const limit = Math.min(MAX_STROKE_POINTS, budget.points) * 2;
  for (let i = 0; i + 1 < s.points.length && points.length < limit; i += 2) {
    const x = s.points[i];
    const y = s.points[i + 1];
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    points.push(Math.min(2, Math.max(-1, x)), Math.min(2, Math.max(-1, y)));
  }
  if (points.length === 0) return null;
  const stroke: BrushStroke = {
    size: num(s.size, 0.001, MAX_BRUSH_SIZE, 0.05),
    feather: num(s.feather, 0, 1, 0.5),
    flow: num(s.flow, 0, 1, 1),
    density: num(s.density, 0, 1, 1),
    erase: bool(s.erase, false),
    points,
  };
  const cost = strokeCost(stroke);
  if (cost > budget.cost) return null;
  budget.cost -= cost;
  budget.points -= points.length / 2;
  return stroke;
}

function sanitizeComponent(input: unknown, fallbackId: string, ids: Set<string>, budget: Budget): MaskComponent | null {
  if (!input || typeof input !== "object") return null;
  const c = input as Record<string, unknown>;
  const base = {
    id: uniqueId(str(c.id, fallbackId, 64) || fallbackId, ids),
    mode: MODES.includes(c.mode as ComponentMode) ? (c.mode as ComponentMode) : "add",
    invert: bool(c.invert, false),
  };
  switch (c.type) {
    case "linear":
      return { ...base, type: "linear", x0: num(c.x0, -2, 3, 0.5), y0: num(c.y0, -2, 3, 0.25), x1: num(c.x1, -2, 3, 0.5), y1: num(c.y1, -2, 3, 0.6) };
    case "radial":
      return {
        ...base,
        type: "radial",
        cx: num(c.cx, -2, 3, 0.5),
        cy: num(c.cy, -2, 3, 0.5),
        rx: num(c.rx, 0.001, 3, 0.25),
        ry: num(c.ry, 0.001, 3, 0.18),
        angle: num(c.angle, -360, 360, 0),
        feather: num(c.feather, 0, 100, 50),
      };
    case "brush": {
      const strokes: BrushStroke[] = [];
      for (const raw of Array.isArray(c.strokes) ? c.strokes.slice(0, MAX_STROKES) : []) {
        if (budget.points <= 0) break;
        const stroke = sanitizeStroke(raw, budget);
        if (stroke) strokes.push(stroke);
      }
      return { ...base, type: "brush", strokes };
    }
    case "color": {
      const s = Array.isArray(c.sample) ? c.sample : [];
      return { ...base, type: "color", sample: [num(s[0], 0, 1, 0.5), num(s[1], 0, 1, 0.5), num(s[2], 0, 1, 0.5)], range: num(c.range, 0, 100, 30) };
    }
    case "luminance": {
      const low = num(c.low, 0, 100, 60);
      return { ...base, type: "luminance", low, high: num(c.high, low, 100, 100), smoothness: num(c.smoothness, 0, 100, 30) };
    }
    case "ai":
      return { ...base, type: "ai", target: AI_TARGETS.includes(c.target as AiTarget) ? (c.target as AiTarget) : "subject" };
    default:
      return null;
  }
}

/** Validates a mask list from untrusted data: unknown fields are dropped, numbers clamped. */
export function sanitizeMasks(input: unknown): Mask[] {
  if (!Array.isArray(input)) return [];
  const out: Mask[] = [];
  /** Mask and component ids must be unique (renderer caches are keyed by component id). */
  const ids = new Set<string>();
  const budget: Budget = { cost: MAX_BRUSH_COST, points: MAX_TOTAL_POINTS };
  for (const [index, raw] of input.slice(0, MAX_MASKS).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    const id = uniqueId(str(m.id, `mask-${index + 1}`, 64) || `mask-${index + 1}`, ids);
    const components = (Array.isArray(m.components) ? m.components.slice(0, MAX_COMPONENTS) : [])
      .map((c, i) => sanitizeComponent(c, `${id}-c${i + 1}`, ids, budget))
      .filter((c): c is MaskComponent => c !== null);
    const adjustIn = m.adjust && typeof m.adjust === "object" ? (m.adjust as Record<string, unknown>) : {};
    const adjust = defaultLocalAdjustments();
    for (const { key, min, max } of LOCAL_SLIDERS) adjust[key] = num(adjustIn[key], min, max, 0);
    out.push({
      id,
      name: str(m.name, `Mask ${index + 1}`, 80) || `Mask ${index + 1}`,
      visible: bool(m.visible, true),
      invert: bool(m.invert, false),
      opacity: num(m.opacity, 0, 100, 100),
      components,
      adjust,
    });
  }
  return out;
}
