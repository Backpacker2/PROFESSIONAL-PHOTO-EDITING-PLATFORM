import { smoothstep } from "./color";
import { curveFromPoints, MonotoneCurve } from "./curve";
import { isIdentityCurve, type DevelopSettings } from "./settings";

/**
 * Global tone mapping as lookup tables.
 *
 * All global tone controls (Highlights/Shadows/Whites/Blacks, Contrast, the parametric
 * curve and the point curves) are folded into 1D tables. The CPU pipeline and the WebGL
 * shader read the same tables with the same linear interpolation, so they cannot drift.
 *
 * Layout: 4 rows of LUT_SIZE floats: [master, red, green, blue].
 * The master row covers encoded input 0..MASTER_DOMAIN (values above 1.0 are highlight
 * data that Highlights/Whites can recover); the channel rows cover 0..1.
 */

export const LUT_SIZE = 4096;
export const MASTER_DOMAIN = 4;

export interface ToneInputs {
  light: DevelopSettings["light"];
  toneCurve: DevelopSettings["toneCurve"];
}

/** Soft highlight roll-off used by negative Highlights / Whites (handles values above 1.0). */
function highlightRolloff(v: number, highlights: number, whites: number): number {
  // Knee: where compression starts. 1.0 = hard clip (no recovery).
  const recover = Math.max(0, -highlights) * 0.55 + Math.max(0, -whites) * 0.25;
  if (recover <= 0) return v;
  const knee = 1 - recover;
  if (v <= knee) return v;
  const range = 1 - knee;
  // Exponential shoulder: maps [knee, ∞) into [knee, knee + range), asymptotically.
  return knee + range * (1 - Math.exp(-(v - knee) / range));
}

/** Contrast S-curve around middle grey (encoded 0.5). c in [-1, 1]. */
function applyContrast(v: number, c: number): number {
  if (c === 0) return v;
  const x = Math.min(1, Math.max(0, v));
  if (c > 0) {
    const s = x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x);
    return x + (s - x) * c * 0.75;
  }
  const s = x < 0.5 ? 0.5 * Math.sqrt(2 * x) : 1 - 0.5 * Math.sqrt(2 * (1 - x));
  return x + (s - x) * -c * 0.6;
}

/** Curve through anchor points that carries Shadows, Highlights (+), Whites and Blacks. */
function basicToneCurve(light: ToneInputs["light"]): MonotoneCurve {
  const s = light.shadows / 100;
  const h = light.highlights / 100;
  const w = light.whites / 100;
  const b = light.blacks / 100;
  // Blacks: negative moves the black point right (crush), positive lifts the floor.
  const black = b < 0 ? { x: -b * 0.12, y: 0 } : { x: 0, y: b * 0.1 };
  // Whites: positive moves the white point left (brighter), negative lowers the ceiling.
  const white = w > 0 ? { x: 1 - w * 0.25, y: 1 } : { x: 1, y: 1 + w * 0.08 };
  return new MonotoneCurve([
    black,
    { x: 0.25, y: 0.25 + s * 0.12 },
    { x: 0.5, y: 0.5 + s * 0.03 + Math.max(0, h) * 0.02 },
    { x: 0.75, y: 0.75 + Math.max(0, h) * 0.08 },
    white,
  ]);
}

/** Lightroom-style parametric curve: four regions separated by three split points. */
function parametric(v: number, tc: ToneInputs["toneCurve"]): number {
  const s1 = tc.shadowSplit / 100;
  const s2 = tc.midtoneSplit / 100;
  const s3 = tc.highlightSplit / 100;
  const bump = (x: number, lo: number, peak: number, hi: number) =>
    x <= lo || x >= hi ? 0 : x < peak ? smoothstep(lo, peak, x) : 1 - smoothstep(peak, hi, x);
  const amp = 0.12;
  return (
    v +
    amp * (tc.shadows / 100) * bump(v, 0, s1 / 2, s2) +
    amp * (tc.darks / 100) * bump(v, 0, (s1 + s2) / 2, s3) +
    amp * (tc.lights / 100) * bump(v, s1, (s2 + s3) / 2, 1) +
    amp * (tc.highlights / 100) * bump(v, s2, (s3 + 1) / 2, 1.0001)
  );
}

/** Builds the 4×LUT_SIZE tone table. `extraContrast` is the profile's base contrast (-100..100). */
export function buildToneLut(inputs: ToneInputs, extraContrast = 0): Float32Array {
  const { light, toneCurve } = inputs;
  const lut = new Float32Array(LUT_SIZE * 4);
  const basic = basicToneCurve(light);
  const contrast = Math.max(-1, Math.min(1, (light.contrast + extraContrast) / 100));
  const master = isIdentityCurve(toneCurve.master) ? null : curveFromPoints(toneCurve.master);

  let previous = -Infinity;
  for (let i = 0; i < LUT_SIZE; i++) {
    const v = (i / (LUT_SIZE - 1)) * MASTER_DOMAIN;
    let t = highlightRolloff(v, light.highlights / 100, light.whites / 100);
    t = Math.min(1, t);
    t = applyContrast(t, contrast);
    t = basic.evaluate(t);
    t = parametric(t, toneCurve);
    t = Math.min(1, Math.max(0, t));
    // Slider combinations must never invert tones, so the slider part is forced monotone.
    // The user's own point curve is applied afterwards and may deliberately dip or invert.
    if (t < previous) t = previous;
    previous = t;
    if (master) t = Math.min(1, Math.max(0, master.evaluate(t)));
    lut[i] = t;
  }

  const channels = [toneCurve.red, toneCurve.green, toneCurve.blue];
  channels.forEach((points, c) => {
    const curve = isIdentityCurve(points) ? null : curveFromPoints(points);
    const row = (c + 1) * LUT_SIZE;
    for (let i = 0; i < LUT_SIZE; i++) {
      const x = i / (LUT_SIZE - 1);
      lut[row + i] = curve ? Math.min(1, Math.max(0, curve.evaluate(x))) : x;
    }
  });
  return lut;
}

/** Reads row `row` at position x (0..domain) with linear interpolation. Same maths as the shader. */
export function sampleLut(lut: Float32Array, row: number, x: number, domain: number): number {
  const pos = Math.min(Math.max(x / domain, 0), 1) * (LUT_SIZE - 1);
  const i0 = Math.floor(pos);
  const i1 = Math.min(i0 + 1, LUT_SIZE - 1);
  const f = pos - i0;
  const base = row * LUT_SIZE;
  return lut[base + i0] + (lut[base + i1] - lut[base + i0]) * f;
}
