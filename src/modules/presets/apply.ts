import {
  clampSettings,
  cloneSettings,
  getPath,
  leafPaths,
  setPath,
  type CurvePoint,
  type DevelopSettings,
} from "@/modules/develop/settings";
import type { Preset } from "./types";

/**
 * Applies a preset to existing settings.
 *
 * `amount` follows Lightroom's preset Amount slider: 1 = 100 % (the preset's values),
 * 0 = no change, 2 = 200 % (the change is doubled). Numeric sliders are interpolated
 * between the photo's current value and the preset value; curves are interpolated
 * point by point; switches and names (profile, B&W, modes) are applied when amount > 0.
 * Hue angles are never interpolated, because blending angles produces unrelated colours.
 */
export function applyPreset(base: DevelopSettings, preset: Pick<Preset, "settings">, amount = 1): DevelopSettings {
  const out = cloneSettings(base);
  if (amount <= 0) return out;

  for (const path of leafPaths(preset.settings)) {
    const target = getPath(preset.settings, path);
    const current = getPath(base, path);

    if (Array.isArray(target)) {
      if (isCurve(target) && isCurve(current)) setPath(out, path, blendCurve(current, target, amount));
      continue;
    }
    if (typeof target === "number" && typeof current === "number" && !path.endsWith(".hue")) {
      setPath(out, path, current + (target - current) * amount);
      continue;
    }
    if (current !== undefined) setPath(out, path, structuredClone(target));
  }
  return clampSettings(out);
}

function isCurve(value: unknown): value is CurvePoint[] {
  return Array.isArray(value) && value.every((p) => p && typeof p.x === "number" && typeof p.y === "number");
}

/** Linear interpolation of a point curve at x (points sorted by x). */
export function evaluateCurveLinear(points: CurvePoint[], x: number): number {
  if (points.length === 0) return x;
  if (x <= points[0].x) return points[0].y;
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i].x) {
      const a = points[i - 1];
      const b = points[i];
      const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
      return a.y + (b.y - a.y) * t;
    }
  }
  return points[points.length - 1].y;
}

function blendCurve(base: CurvePoint[], target: CurvePoint[], amount: number): CurvePoint[] {
  if (amount === 1) return target.map((p) => ({ ...p }));
  return target.map((p) => {
    const baseY = evaluateCurveLinear(base, p.x);
    const y = baseY + (p.y - baseY) * amount;
    return { x: p.x, y: Math.min(255, Math.max(0, y)) };
  });
}
