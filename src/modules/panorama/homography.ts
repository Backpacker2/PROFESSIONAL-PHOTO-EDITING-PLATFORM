/**
 * Homographies (3 × 3, row-major, h[8] = 1) between overlapping frames: estimated from point
 * matches with RANSAC, refined by least squares on the inliers.
 */

export type Mat3 = Float64Array;

export function identity(): Mat3 {
  return Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
}

export function multiply(a: Mat3, b: Mat3): Mat3 {
  const out = new Float64Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return out;
}

export function determinant(m: Mat3): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error("Singular matrix.");
  const out = Float64Array.of(A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d);
  for (let k = 0; k < 9; k++) out[k] /= det;
  return out;
}

/** Maps (x, y) through `h`; returns [NaN, NaN] behind the camera. */
export function apply(h: Mat3, x: number, y: number): [number, number] {
  const w = h[6] * x + h[7] * y + h[8];
  if (w <= 1e-9) return [NaN, NaN];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/** Solves the n × n system `a·x = b` in place (Gaussian elimination with partial pivoting). */
function solve(a: Float64Array, b: Float64Array, n: number): Float64Array | null {
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r * n + col]) > Math.abs(a[pivot * n + col])) pivot = r;
    if (Math.abs(a[pivot * n + col]) < 1e-12) return null;
    if (pivot !== col) {
      for (let k = 0; k < n; k++) [a[col * n + k], a[pivot * n + k]] = [a[pivot * n + k], a[col * n + k]];
      [b[col], b[pivot]] = [b[pivot], b[col]];
    }
    for (let r = col + 1; r < n; r++) {
      const f = a[r * n + col] / a[col * n + col];
      for (let k = col; k < n; k++) a[r * n + k] -= f * a[col * n + k];
      b[r] -= f * b[col];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= a[r * n + k] * x[k];
    x[r] = s / a[r * n + r];
  }
  return x;
}

/** Similarity transform that centres the points and scales their mean distance to √2 (Hartley). */
function normaliser(points: ArrayLike<number>, indices: ArrayLike<number>): Mat3 {
  let mx = 0;
  let my = 0;
  for (let k = 0; k < indices.length; k++) {
    mx += points[indices[k] * 2];
    my += points[indices[k] * 2 + 1];
  }
  mx /= indices.length;
  my /= indices.length;
  let spread = 0;
  for (let k = 0; k < indices.length; k++) spread += Math.hypot(points[indices[k] * 2] - mx, points[indices[k] * 2 + 1] - my);
  const s = Math.SQRT2 / Math.max(1e-9, spread / indices.length);
  return Float64Array.of(s, 0, -s * mx, 0, s, -s * my, 0, 0, 1);
}

/**
 * Least-squares homography mapping `from[ia[k]]` to `to[ib[k]]` (at least four correspondences),
 * in normalised coordinates for numerical stability.
 */
export function fitHomography(from: ArrayLike<number>, ia: ArrayLike<number>, to: ArrayLike<number>, ib: ArrayLike<number>): Mat3 | null {
  const n = ia.length;
  if (n < 4) return null;
  const ta = normaliser(from, ia);
  const tb = normaliser(to, ib);
  // Normal equations of the 2n × 8 system (h33 fixed to 1).
  const ata = new Float64Array(64);
  const atb = new Float64Array(8);
  const row = new Float64Array(8);
  for (let k = 0; k < n; k++) {
    const [x, y] = apply(ta, from[ia[k] * 2], from[ia[k] * 2 + 1]);
    const [u, v] = apply(tb, to[ib[k] * 2], to[ib[k] * 2 + 1]);
    for (const [values, target] of [
      [[x, y, 1, 0, 0, 0, -u * x, -u * y], u],
      [[0, 0, 0, x, y, 1, -v * x, -v * y], v],
    ] as const) {
      row.set(values);
      for (let i = 0; i < 8; i++) {
        atb[i] += row[i] * target;
        for (let j = 0; j < 8; j++) ata[i * 8 + j] += row[i] * row[j];
      }
    }
  }
  const h = solve(ata, atb, 8);
  if (!h) return null;
  const normalised = Float64Array.of(h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1);
  const result = multiply(invert(tb), multiply(normalised, ta));
  if (Math.abs(result[8]) < 1e-12) return null;
  for (let k = 0; k < 9; k++) result[k] /= result[8];
  return result;
}

export interface HomographyFit {
  h: Mat3;
  /** Indices into the match list of the inliers. */
  inliers: number[];
}

/**
 * Robust homography from point matches (`matches` = [ia0, ib0, ia1, ib1, …]): RANSAC on four
 * random matches, keeping the model most matches agree with (within `tolerance` pixels), then
 * a least-squares refit on all of them. Deterministic (fixed random seed).
 */
export function ransacHomography(a: ArrayLike<number>, b: ArrayLike<number>, matches: Int32Array, tolerance = 3, iterations = 1500): HomographyFit | null {
  const count = matches.length / 2;
  if (count < 8) return null;
  let seed = 12345;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed % n;
  };
  const ia = new Int32Array(count);
  const ib = new Int32Array(count);
  for (let k = 0; k < count; k++) {
    ia[k] = matches[k * 2];
    ib[k] = matches[k * 2 + 1];
  }
  const inliersOf = (h: Mat3) => {
    const out: number[] = [];
    for (let k = 0; k < count; k++) {
      const [x, y] = apply(h, a[ia[k] * 2], a[ia[k] * 2 + 1]);
      if (Math.hypot(x - b[ib[k] * 2], y - b[ib[k] * 2 + 1]) <= tolerance) out.push(k);
    }
    return out;
  };
  let best: number[] = [];
  const sample = new Int32Array(4);
  for (let it = 0; it < iterations; it++) {
    for (let s = 0; s < 4; s++) {
      let k: number;
      do k = random(count);
      while (sample.subarray(0, s).includes(k));
      sample[s] = k;
    }
    const h = fitHomography(a, Array.from(sample, (k) => ia[k]), b, Array.from(sample, (k) => ib[k]));
    if (!h) continue;
    const inliers = inliersOf(h);
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 8) return null;
  // Refit on the inliers, then take the inliers of the refined model (twice: they settle quickly).
  let h: Mat3 | null = null;
  for (let pass = 0; pass < 2; pass++) {
    const fit = fitHomography(a, best.map((k) => ia[k]), b, best.map((k) => ib[k]));
    if (!fit) break;
    h = fit;
    const refined = inliersOf(fit);
    if (refined.length < 8) break;
    best = refined;
  }
  return h ? { h, inliers: best } : null;
}

/**
 * Focal length (pixels) implied by a homography between two frames of a camera rotating about
 * its centre, with coordinates relative to the image centre (Szeliski & Shum): null when the
 * homography does not fit a pure rotation well enough to tell.
 */
export function focalFromHomography(h: Mat3): number | null {
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
  const estimates: number[] = [];
  // f1 from the first two rows.
  let d1 = h6 * h7;
  let d2 = (h7 - h6) * (h7 + h6);
  let v1 = -(h0 * h1 + h3 * h4) / d1;
  let v2 = (h0 * h0 + h3 * h3 - h1 * h1 - h4 * h4) / d2;
  if (v1 < v2) [v1, v2] = [v2, v1];
  const f1 = v1 > 0 && v2 > 0 ? Math.sqrt(Math.abs(d1) > Math.abs(d2) ? v1 : v2) : v1 > 0 ? Math.sqrt(v1) : null;
  // f0 from the columns.
  d1 = h0 * h3 + h1 * h4;
  d2 = h0 * h0 + h1 * h1 - h3 * h3 - h4 * h4;
  v1 = -h2 * h5 / d1;
  v2 = (h5 * h5 - h2 * h2) / d2;
  if (v1 < v2) [v1, v2] = [v2, v1];
  const f0 = v1 > 0 && v2 > 0 ? Math.sqrt(Math.abs(d1) > Math.abs(d2) ? v1 : v2) : v1 > 0 ? Math.sqrt(v1) : null;
  for (const f of [f0, f1]) if (f !== null && Number.isFinite(f)) estimates.push(f);
  if (estimates.length === 0) return null;
  return estimates.length === 2 ? Math.sqrt(estimates[0] * estimates[1]) : estimates[0];
}
