import {
  clampSettings,
  cloneSettings,
  getPath,
  leafPaths,
  setPath,
  type CurvePoint,
  type DevelopSettings,
} from "@/modules/develop/settings";
import { curveFromPoints } from "@/modules/develop/curve";
import type { AutoAnalysis } from "@/modules/develop/auto";
import type { AdaptiveFlags, Preset } from "./types";

/**
 * Applies a preset to existing settings.
 *
 * `amount` follows Lightroom's preset Amount slider: 1 = 100 % (the preset's values),
 * 0 = no change, 2 = 200 % (the change is doubled). Numeric sliders are interpolated
 * between the photo's current value and the preset value; curves are interpolated
 * point by point; switches and names (profile, B&W, modes) are applied when amount > 0.
 * Hue angles are never interpolated, because blending angles produces unrelated colours.
 *
 * Adaptive presets (Auto Tone) need the photo's measured `analysis`; without it the
 * auto values are not applied and the caller should measure the photo first.
 */
export function applyPreset(
  base: DevelopSettings,
  preset: Pick<Preset, "settings"> & { adaptive?: AdaptiveFlags },
  amount = 1,
  analysis?: AutoAnalysis,
): DevelopSettings {
  const out = cloneSettings(base);
  if (amount <= 0) return out;

  for (const path of leafPaths(preset.settings)) {
    const target = getPath(preset.settings, path);
    const current = getPath(base, path);

    if (Array.isArray(target)) {
      if (isCurve(target) && isCurve(current)) setPath(out, path, blendCurve(current, target, amount));
      continue;
    }
    if (typeof target === "number" && typeof current === "number" && !isHueAngle(path)) {
      setPath(out, path, current + (target - current) * amount);
      continue;
    }
    if (current !== undefined) setPath(out, path, structuredClone(target));
  }
  if (preset.adaptive?.autoTone && analysis) {
    for (const [key, value] of Object.entries(analysis.tone) as Array<[keyof typeof analysis.tone, number]>) {
      out.light[key] = base.light[key] + (value - base.light[key]) * amount;
    }
  }
  return clampSettings(out);
}

/** Colour grading wheel hues are angles (0..360); every other ".hue" is a −100..100 shift. */
function isHueAngle(path: string): boolean {
  return path.startsWith("colorGrading.") && path.endsWith(".hue");
}

function isCurve(value: unknown): value is CurvePoint[] {
  return Array.isArray(value) && value.every((p) => p && typeof p.x === "number" && typeof p.y === "number");
}

/**
 * Blends two point curves. Both are evaluated with the same smooth interpolation the renderer
 * uses, at every control point of either curve plus a coarse grid, so the shape of the photo's
 * own curve survives a partial amount.
 */
function blendCurve(base: CurvePoint[], target: CurvePoint[], amount: number): CurvePoint[] {
  if (amount === 1) return target.map((p) => ({ ...p }));
  const baseCurve = curveFromPoints(base);
  const targetCurve = curveFromPoints(target);
  const xs = new Set<number>();
  for (const p of [...base, ...target]) xs.add(Math.round(Math.min(255, Math.max(0, p.x))));
  for (let x = 0; x <= 256; x += 32) xs.add(Math.min(255, x));
  return [...xs]
    .sort((a, b) => a - b)
    .map((x) => {
      const b = baseCurve.evaluate(x / 255) * 255;
      const t = targetCurve.evaluate(x / 255) * 255;
      return { x, y: Math.round(Math.min(255, Math.max(0, b + (t - b) * amount)) * 100) / 100 };
    });
}
