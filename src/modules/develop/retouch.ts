/**
 * Retouching: spot healing, cloning and red-eye correction.
 *
 * Spots live in image space (normalised 0..1 over the uncropped source), so they stay on the same
 * content when the crop or rotation changes. Each spot is computed from the original pixels only
 * (see pipeline/retouchOps.ts); overlapping spots are blended in list order.
 */

export type SpotKind = "heal" | "clone" | "redEye";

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
  /** Centre of the area copied from (heal and clone; unused for red-eye). */
  sx: number;
  sy: number;
  /** 0..100: how much a red-eye correction darkens the pupil. */
  darken: number;
}

export const MAX_SPOTS = 500;

export const SPOT_LABELS: Record<SpotKind, string> = {
  heal: "Heal",
  clone: "Clone",
  redEye: "Red eye",
};

/** Starting values per kind. Heal blends its colour into the surroundings, so it needs less feather. */
export function newSpot(kind: SpotKind, id: string, x: number, y: number, radius: number, sx = x, sy = y): RetouchSpot {
  return {
    id,
    kind,
    x,
    y,
    radius,
    feather: kind === "clone" ? 50 : kind === "heal" ? 30 : 40,
    opacity: 100,
    sx,
    sy,
    darken: 50,
  };
}

const KINDS: readonly SpotKind[] = ["heal", "clone", "redEye"];
const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Validates a spot list from untrusted data: unknown kinds are dropped, numbers clamped. */
export function sanitizeRetouch(input: unknown): RetouchSpot[] {
  if (!Array.isArray(input)) return [];
  const out: RetouchSpot[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of input.slice(0, MAX_SPOTS).entries()) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    if (!KINDS.includes(s.kind as SpotKind)) continue;
    let id = typeof s.id === "string" && s.id ? s.id.slice(0, 64) : `spot-${index + 1}`;
    if (ids.has(id)) id = `${id}-${index + 1}`;
    ids.add(id);
    const x = num(s.x, 0, 1, 0.5);
    const y = num(s.y, 0, 1, 0.5);
    out.push({
      id,
      kind: s.kind as SpotKind,
      x,
      y,
      radius: num(s.radius, 0.001, 0.25, 0.02),
      feather: num(s.feather, 0, 100, 30),
      opacity: num(s.opacity, 0, 100, 100),
      sx: num(s.sx, 0, 1, x),
      sy: num(s.sy, 0, 1, y),
      darken: num(s.darken, 0, 100, 50),
    });
  }
  return out;
}
