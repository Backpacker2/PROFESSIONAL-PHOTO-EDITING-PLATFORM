import { conversionMatrix, decode, encode, hsvToRgb, rgbToHsv, smoothstep, WORKING_TO_SRGB } from "./color";

/**
 * Point Color: shift the hue, saturation and luminance of one picked colour (and the colours
 * close to it), where the Color Mixer can only work on eight fixed hue bands.
 *
 * A swatch keeps the picked colour as HSV in the encoded working space, the space the Color
 * Mixer works in (see pipeline/pixelOps.ts). The colour is picked from the photo as shown, so
 * later steps (saturation, grading, tone) may have moved it a little; Range covers that.
 * Swatches apply one after another, each on the result of the previous one.
 */
export interface PointColor {
  id: string;
  /** Picked colour: hue in degrees (0..360), saturation and value (0..1). */
  hue: number;
  saturation: number;
  value: number;
  /** -100..100 */
  hueShift: number;
  saturationShift: number;
  luminanceShift: number;
  /** 0..100: how far from the picked colour still counts (hue, saturation and brightness). */
  range: number;
}

export const MAX_POINT_COLORS = 8;
/** Hue rotation at ±100, in degrees. */
export const POINT_HUE_REACH = 30;

/** Selection widths for a range of 0..100: full weight within half the width, none beyond it. */
export function pointColorWidths(range: number): { hue: number; saturation: number; value: number } {
  const r = Math.min(100, Math.max(0, range)) / 100;
  return { hue: 10 + r * 50, saturation: 0.15 + r * 0.6, value: 0.25 + r * 0.75 };
}

/**
 * How much a colour (HSV, as in the pipeline) belongs to a swatch, 0..1. Mirrors the GLSL
 * version in gl/shaders.ts. Near-grey colours never count: they have no reliable hue.
 */
export function pointColorWeight(h: number, s: number, v: number, swatch: PointColor): number {
  const widths = pointColorWidths(swatch.range);
  const dh = Math.abs(((h - swatch.hue + 540) % 360) - 180);
  const wh = 1 - smoothstep(widths.hue * 0.5, widths.hue, dh);
  const ws = 1 - smoothstep(widths.saturation * 0.5, widths.saturation, Math.abs(s - swatch.saturation));
  const wv = 1 - smoothstep(widths.value * 0.5, widths.value, Math.abs(v - swatch.value));
  return wh * ws * wv * smoothstep(0.03, 0.1, s);
}

/** Applies the swatches to one colour (HSV in, HSV out). Shared by the CPU pipeline and tests. */
export function applyPointColors(hsv: [number, number, number], swatches: readonly PointColor[]): [number, number, number] {
  let [h, s, v] = hsv;
  for (const swatch of swatches) {
    const w = pointColorWeight(h, s, v, swatch);
    if (w <= 0) continue;
    // Wrapped after every swatch, so the next one measures its hue distance from 0..360.
    h = (((h + w * (swatch.hueShift / 100) * POINT_HUE_REACH) % 360) + 360) % 360;
    s = Math.min(1, Math.max(0, s * (1 + w * (swatch.saturationShift / 100))));
    v = Math.max(0, v * (1 + w * (swatch.luminanceShift / 100) * 0.6));
  }
  return [h, s, v];
}

const SRGB_TO_WORKING = conversionMatrix("srgb", "rec2020");

/** The swatch colour for a pixel picked from the screen (8-bit sRGB): HSV in the working space. */
export function pickedToWorkingHsv(rgb: readonly [number, number, number]): [number, number, number] {
  const lin = rgb.map((c) => decode(c / 255));
  const m = SRGB_TO_WORKING;
  const work = [0, 1, 2].map((r) => Math.min(1, Math.max(0, encode(m[r * 3] * lin[0] + m[r * 3 + 1] * lin[1] + m[r * 3 + 2] * lin[2]))));
  return rgbToHsv(work[0], work[1], work[2]);
}

/** A CSS colour for showing a swatch (its picked colour, back in sRGB). */
export function swatchCss(swatch: Pick<PointColor, "hue" | "saturation" | "value">): string {
  const work = hsvToRgb(swatch.hue, swatch.saturation, swatch.value).map(decode);
  const m = WORKING_TO_SRGB;
  const srgb = [0, 1, 2].map((r) => Math.round(255 * Math.min(1, Math.max(0, encode(m[r * 3] * work[0] + m[r * 3 + 1] * work[1] + m[r * 3 + 2] * work[2])))));
  return `rgb(${srgb[0]}, ${srgb[1]}, ${srgb[2]})`;
}

export function newPointColor(id: string, hsv: readonly [number, number, number]): PointColor {
  return { id, hue: hsv[0], saturation: hsv[1], value: hsv[2], hueShift: 0, saturationShift: 0, luminanceShift: 0, range: 50 };
}

const num = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

/** Validates a swatch list from untrusted data (stored edits, presets, sync): numbers clamped, at most eight. */
export function sanitizePointColors(input: unknown): PointColor[] {
  if (!Array.isArray(input)) return [];
  const out: PointColor[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of input.entries()) {
    if (out.length >= MAX_POINT_COLORS) break;
    if (!raw || typeof raw !== "object") continue;
    const p = raw as Record<string, unknown>;
    const wanted = typeof p.id === "string" && p.id ? p.id.slice(0, 64) : `point-${index + 1}`;
    let id = wanted;
    for (let n = 2; ids.has(id); n++) id = `${wanted}-${n}`;
    ids.add(id);
    out.push({
      id,
      hue: num(p.hue, 0, 360, 0) % 360,
      saturation: num(p.saturation, 0, 1, 0.5),
      value: num(p.value, 0, 1, 0.5),
      hueShift: num(p.hueShift, -100, 100, 0),
      saturationShift: num(p.saturationShift, -100, 100, 0),
      luminanceShift: num(p.luminanceShift, -100, 100, 0),
      range: num(p.range, 0, 100, 50),
    });
  }
  return out;
}

/** True when a swatch changes something. */
export function pointColorActive(swatch: PointColor): boolean {
  return swatch.hueShift !== 0 || swatch.saturationShift !== 0 || swatch.luminanceShift !== 0;
}
