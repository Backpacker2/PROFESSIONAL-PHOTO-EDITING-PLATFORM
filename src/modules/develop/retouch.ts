/**
 * Retouching: spot healing, cloning, content-aware removal and red-eye correction.
 *
 * Spots live in image space (normalised 0..1 over the uncropped source), so they stay on the same
 * content when the crop or rotation changes. Each spot is computed from the original pixels only
 * (see pipeline/retouchOps.ts); overlapping spots are blended in list order.
 */

export type SpotKind = "heal" | "clone" | "remove" | "redEye";

/** Kinds that copy from a source area the user can move (the others work on the spot alone). */
export function hasSource(kind: SpotKind): boolean {
  return kind === "heal" || kind === "clone";
}

export interface RetouchSpot {
  id: string;
  kind: SpotKind;
  /** Centre of the spot (target area). */
  x: number;
  y: number;
  /** Radius as a fraction of the source's long side. */
  radius: number;
  /** 0..100: width of the soft edge as a share of the radius. */
  feather: number;
  /** 0..100 */
  opacity: number;
  /** Centre of the area copied from (heal and clone; unused for remove and red-eye). */
  sx: number;
  sy: number;
  /** 0..100: how much a red-eye correction darkens the pupil. */
  darken: number;
}

export const MAX_SPOTS = 500;
/**
 * Budget for the summed area of all spots (π·radius², in units of the long side squared; a 3:2
 * photo is 0.67, so this is 1.5 times the photo: room for 500 typical dust spots or five of the
 * largest size). Rendering costs about one pass over the covered pixels, so this keeps a crafted
 * or runaway edit from stalling previews and exports.
 */
export const MAX_RETOUCH_AREA = 1;

/**
 * Least budget a remove spot takes, however small: its fill costs up to a few tenths of a second
 * to compute whatever its size (see pipeline/inpaint.ts), so at most 40 of them fit. Measured on a
 * 24 MP photo, 40 spots take about 1 s when tiny, 6–7 s at 50–200 px radius and 14 s at the
 * largest size this minimum covers (500 px). They are computed in a worker (fillTask.ts), but an
 * export still waits for them. Heal and clone are cheap per spot.
 */
export const REMOVE_MIN_COST = MAX_RETOUCH_AREA / 40;

/** A spot's share of the budget: its area (π·radius²), at least REMOVE_MIN_COST for remove spots. */
export function spotCost(kind: SpotKind, radius: number): number {
  const area = Math.PI * radius * radius;
  return kind === "remove" ? Math.max(area, REMOVE_MIN_COST) : area;
}

/** True when spots of this summed cost fit in the budget (with room for rounding: 40 × 1/40 fits). */
export function fitsBudget(cost: number): boolean {
  return cost <= MAX_RETOUCH_AREA + 1e-9;
}

/** Summed cost of the spots (compare with MAX_RETOUCH_AREA). */
export function retouchArea(spots: readonly RetouchSpot[]): number {
  return spots.reduce((sum, s) => sum + spotCost(s.kind, s.radius), 0);
}

export const SPOT_LABELS: Record<SpotKind, string> = {
  heal: "Heal",
  clone: "Clone",
  remove: "Remove",
  redEye: "Red eye",
};

/**
 * Starting values per kind. Heal blends its colour into the surroundings, so it needs less
 * feather; a removal is built to continue its surroundings, so a narrow edge keeps the blemish out.
 */
export function newSpot(kind: SpotKind, id: string, x: number, y: number, radius: number, sx = x, sy = y): RetouchSpot {
  return {
    id,
    kind,
    x,
    y,
    radius,
    feather: kind === "clone" ? 50 : kind === "heal" ? 30 : kind === "remove" ? 15 : 40,
    opacity: 100,
    sx,
    sy,
    darken: 50,
  };
}

const KINDS: readonly SpotKind[] = ["heal", "clone", "remove", "redEye"];
const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Validates a spot list from untrusted data: unknown kinds are dropped, numbers clamped. */
export function sanitizeRetouch(input: unknown): RetouchSpot[] {
  if (!Array.isArray(input)) return [];
  const out: RetouchSpot[] = [];
  const ids = new Set<string>();
  let area = 0;
  for (const [index, raw] of input.slice(0, MAX_SPOTS).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    if (!KINDS.includes(s.kind as SpotKind)) continue;
    const wanted = typeof s.id === "string" && s.id ? s.id.slice(0, 64) : `spot-${index + 1}`;
    let id = wanted;
    for (let n = 2; ids.has(id); n++) id = `${wanted}-${n}`;
    const x = num(s.x, 0, 1, 0.5);
    const y = num(s.y, 0, 1, 0.5);
    const radius = num(s.radius, 0.001, 0.25, 0.02);
    area += spotCost(s.kind as SpotKind, radius);
    if (!fitsBudget(area)) break;
    ids.add(id);
    out.push({
      id,
      kind: s.kind as SpotKind,
      x,
      y,
      radius,
      feather: num(s.feather, 0, 100, 30),
      opacity: num(s.opacity, 0, 100, 100),
      sx: num(s.sx, 0, 1, x),
      sy: num(s.sy, 0, 1, y),
      darken: num(s.darken, 0, 100, 50),
    });
  }
  return out;
}
