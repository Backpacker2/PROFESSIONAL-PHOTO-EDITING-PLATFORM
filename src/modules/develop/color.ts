/**
 * Colour science shared by the CPU reference pipeline and the WebGL renderer.
 *
 * Working space: linear-light Rec.2020 primaries, D65 white. It is wide enough to hold
 * camera colours and every supported output space (sRGB, Display P3, Adobe RGB).
 * Tone and colour adjustments run on "encoded" values: the working values passed
 * through the sRGB transfer curve (extended above 1.0 so highlight data survives).
 */

export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Vec3 = [number, number, number];

/** Rec.2020 luminance weights. */
export const LUMA: Vec3 = [0.2627, 0.678, 0.0593];

export function luma(r: number, g: number, b: number): number {
  return LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
}

/** sRGB transfer curve, linear → encoded. Mirrors negative values, extends above 1. */
export function encode(v: number): number {
  const a = Math.abs(v);
  const e = a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055;
  return v < 0 ? -e : e;
}

/** sRGB transfer curve, encoded → linear. */
export function decode(v: number): number {
  const a = Math.abs(v);
  const l = a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4);
  return v < 0 ? -l : l;
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return out;
}

export function applyMat3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) throw new Error("Matrix is not invertible");
  const inv = 1 / det;
  return [
    A * inv,
    -(b * i - c * h) * inv,
    (b * f - c * e) * inv,
    B * inv,
    (a * i - c * g) * inv,
    -(a * f - c * d) * inv,
    C * inv,
    -(a * h - b * g) * inv,
    (a * e - b * d) * inv,
  ];
}

export const IDENTITY3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Builds an RGB→XYZ matrix from primaries and white point chromaticities. */
export function rgbToXyzMatrix(
  primaries: [[number, number], [number, number], [number, number]],
  white: [number, number],
): Mat3 {
  const xyz = (x: number, y: number): Vec3 => [x / y, 1, (1 - x - y) / y];
  const [r, g, b] = primaries.map(([x, y]) => xyz(x, y));
  const p: Mat3 = [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]];
  const w = xyz(white[0], white[1]);
  const s = applyMat3(invertMat3(p), w);
  return [p[0] * s[0], p[1] * s[1], p[2] * s[2], p[3] * s[0], p[4] * s[1], p[5] * s[2], p[6] * s[0], p[7] * s[1], p[8] * s[2]];
}

export const D65: [number, number] = [0.3127, 0.329];

export const PRIMARIES = {
  srgb: [
    [0.64, 0.33],
    [0.3, 0.6],
    [0.15, 0.06],
  ],
  displayP3: [
    [0.68, 0.32],
    [0.265, 0.69],
    [0.15, 0.06],
  ],
  adobeRgb: [
    [0.64, 0.33],
    [0.21, 0.71],
    [0.15, 0.06],
  ],
  rec2020: [
    [0.708, 0.292],
    [0.17, 0.797],
    [0.131, 0.046],
  ],
} as const satisfies Record<string, [[number, number], [number, number], [number, number]]>;

export type ColorSpaceId = keyof typeof PRIMARIES;

export const XYZ_FROM: Record<ColorSpaceId, Mat3> = {
  srgb: rgbToXyzMatrix(PRIMARIES.srgb, D65),
  displayP3: rgbToXyzMatrix(PRIMARIES.displayP3, D65),
  adobeRgb: rgbToXyzMatrix(PRIMARIES.adobeRgb, D65),
  rec2020: rgbToXyzMatrix(PRIMARIES.rec2020, D65),
};

/** Matrix converting linear values from one RGB space to another (same white point). */
export function conversionMatrix(from: ColorSpaceId, to: ColorSpaceId): Mat3 {
  if (from === to) return [...IDENTITY3] as Mat3;
  return mulMat3(invertMat3(XYZ_FROM[to]), XYZ_FROM[from]);
}

/** Linear sRGB → linear working (Rec.2020). */
export const SRGB_TO_WORKING = conversionMatrix("srgb", "rec2020");
/** Linear working (Rec.2020) → linear sRGB. */
export const WORKING_TO_SRGB = conversionMatrix("rec2020", "srgb");

/**
 * CIE daylight / Planckian chromaticity for a colour temperature (Kelvin),
 * using the Kim et al. cubic spline approximation of the Planckian locus.
 */
export function kelvinToXy(kelvin: number): [number, number] {
  const T = Math.min(25000, Math.max(1667, kelvin));
  const t = 1e3 / T;
  const x =
    T <= 4000
      ? -0.2661239 * t ** 3 - 0.234358 * t ** 2 + 0.8776956 * t + 0.17991
      : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039;
  let y: number;
  if (T <= 2222) y = -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683;
  else if (T <= 4000) y = -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867;
  else y = 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

/** Linear working-space RGB of a light source at `kelvin`, normalised to luminance 1. */
export function kelvinToWorkingRgb(kelvin: number): Vec3 {
  const [x, y] = kelvinToXy(kelvin);
  const xyz: Vec3 = [x / y, 1, (1 - x - y) / y];
  return applyMat3(invertMat3(XYZ_FROM.rec2020), xyz);
}

/** The reference temperature that the relative Temperature slider is centred on. */
export const REFERENCE_KELVIN = 5500;

/**
 * White balance gains for the relative Temperature/Tint sliders.
 * +temperature warms the image (as if the light were bluer than the camera assumed),
 * +tint shifts towards magenta. The mired scale matches `kelvinToIncremental` in presets.
 */
export function whiteBalanceGains(temperature: number, tint: number): Vec3 {
  const refMired = 1e6 / REFERENCE_KELVIN;
  const targetKelvin = 1e6 / Math.max(10, refMired - temperature * 1.2);
  const ref = kelvinToWorkingRgb(REFERENCE_KELVIN);
  const target = kelvinToWorkingRgb(targetKelvin);
  // Divide by the assumed illuminant: a bluer assumed light → warmer image.
  const gains: Vec3 = [target[0] / ref[0], target[1] / ref[1], target[2] / ref[2]];
  gains[0] = 1 / gains[0];
  gains[1] = 1 / gains[1];
  gains[2] = 1 / gains[2];
  const tintGain = Math.pow(2, -tint / 100 * 0.35);
  gains[1] *= tintGain;
  const norm = luma(gains[0], gains[1], gains[2]);
  return [gains[0] / norm, gains[1] / norm, gains[2] / norm];
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** RGB (any range) → HSV with h in [0, 360), s,v ≥ 0. Mirrors the GLSL implementation. */
export function rgbToHsv(r: number, g: number, b: number): Vec3 {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-7) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-7 ? d / max : 0;
  return [h, s, max];
}

export function hsvToRgb(h: number, s: number, v: number): Vec3 {
  const hh = (((h % 360) + 360) % 360) / 60;
  const c = v * s;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v - c;
  let rgb: Vec3;
  if (hh < 1) rgb = [c, x, 0];
  else if (hh < 2) rgb = [x, c, 0];
  else if (hh < 3) rgb = [0, c, x];
  else if (hh < 4) rgb = [0, x, c];
  else if (hh < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return [rgb[0] + m, rgb[1] + m, rgb[2] + m];
}
