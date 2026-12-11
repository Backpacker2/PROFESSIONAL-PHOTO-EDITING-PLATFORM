import type { CurvePoint } from "./settings";

/**
 * Monotone cubic interpolation (Fritsch–Carlson). Point curves in photo editors must never
 * overshoot or invert tones, which a plain cubic spline can do; this keeps the curve smooth
 * while preserving the monotonicity of the control points.
 */
export class MonotoneCurve {
  private readonly xs: number[];
  private readonly ys: number[];
  private readonly ms: number[];

  constructor(points: ReadonlyArray<{ x: number; y: number }>) {
    const sorted = dedupe([...points].sort((a, b) => a.x - b.x));
    if (sorted.length === 0) sorted.push({ x: 0, y: 0 }, { x: 1, y: 1 });
    if (sorted.length === 1) sorted.push({ x: sorted[0].x + 1, y: sorted[0].y });
    this.xs = sorted.map((p) => p.x);
    this.ys = sorted.map((p) => p.y);
    this.ms = tangents(this.xs, this.ys);
  }

  evaluate(x: number): number {
    const { xs, ys, ms } = this;
    const n = xs.length;
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    let hi = n - 1;
    while (hi - i > 1) {
      const mid = (i + hi) >> 1;
      if (xs[mid] <= x) i = mid;
      else hi = mid;
    }
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i] +
      (t3 - 2 * t2 + t) * h * ms[i] +
      (-2 * t3 + 3 * t2) * ys[i + 1] +
      (t3 - t2) * h * ms[i + 1]
    );
  }
}

function dedupe(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (const p of points) {
    if (out.length > 0 && Math.abs(out[out.length - 1].x - p.x) < 1e-9) out[out.length - 1] = { ...p };
    else out.push({ ...p });
  }
  return out;
}

function tangents(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      m[i] = tau * a * d[i];
      m[i + 1] = tau * b * d[i];
    }
  }
  return m;
}

/** Converts Lightroom-style 0..255 points to a 0..1 curve. */
export function curveFromPoints(points: readonly CurvePoint[]): MonotoneCurve {
  return new MonotoneCurve(points.map((p) => ({ x: p.x / 255, y: p.y / 255 })));
}
