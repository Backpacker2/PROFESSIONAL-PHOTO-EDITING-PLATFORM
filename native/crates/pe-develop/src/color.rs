//! Colour science shared by the CPU reference renderer and the GPU renderer.
//! Port of `src/modules/develop/color.ts`; keep the two in step.
//!
//! Working space: linear-light Rec.2020 primaries, D65 white. Tone and colour adjustments run on
//! "encoded" values: working values through the sRGB transfer curve (extended above 1.0).

pub type Mat3 = [f64; 9];
pub type Vec3 = [f64; 3];

/// Rec.2020 luminance weights.
pub const LUMA: Vec3 = [0.2627, 0.678, 0.0593];

#[inline]
pub fn luma(r: f64, g: f64, b: f64) -> f64 {
    LUMA[0] * r + LUMA[1] * g + LUMA[2] * b
}

/// sRGB transfer curve, linear → encoded. Mirrors negative values, extends above 1.
#[inline]
pub fn encode(v: f64) -> f64 {
    let a = v.abs();
    let e = if a <= 0.0031308 { a * 12.92 } else { 1.055 * a.powf(1.0 / 2.4) - 0.055 };
    if v < 0.0 {
        -e
    } else {
        e
    }
}

/// sRGB transfer curve, encoded → linear.
#[inline]
pub fn decode(v: f64) -> f64 {
    let a = v.abs();
    let l = if a <= 0.04045 { a / 12.92 } else { ((a + 0.055) / 1.055).powf(2.4) };
    if v < 0.0 {
        -l
    } else {
        l
    }
}

pub const IDENTITY3: Mat3 = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];

pub fn mul_mat3(a: &Mat3, b: &Mat3) -> Mat3 {
    let mut out = [0.0; 9];
    for r in 0..3 {
        for c in 0..3 {
            out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
        }
    }
    out
}

pub fn apply_mat3(m: &Mat3, v: Vec3) -> Vec3 {
    [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
        m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
    ]
}

pub fn invert_mat3(m: &Mat3) -> Option<Mat3> {
    let [a, b, c, d, e, f, g, h, i] = *m;
    let ca = e * i - f * h;
    let cb = -(d * i - f * g);
    let cc = d * h - e * g;
    let det = a * ca + b * cb + c * cc;
    if det.abs() < 1e-12 {
        return None;
    }
    let inv = 1.0 / det;
    Some([
        ca * inv,
        -(b * i - c * h) * inv,
        (b * f - c * e) * inv,
        cb * inv,
        (a * i - c * g) * inv,
        -(a * f - c * d) * inv,
        cc * inv,
        -(a * h - b * g) * inv,
        (a * e - b * d) * inv,
    ])
}

type Primaries = [[f64; 2]; 3];

/// Builds an RGB→XYZ matrix from primaries and white point chromaticities.
pub fn rgb_to_xyz_matrix(primaries: &Primaries, white: [f64; 2]) -> Mat3 {
    let xyz = |x: f64, y: f64| -> Vec3 { [x / y, 1.0, (1.0 - x - y) / y] };
    let r = xyz(primaries[0][0], primaries[0][1]);
    let g = xyz(primaries[1][0], primaries[1][1]);
    let b = xyz(primaries[2][0], primaries[2][1]);
    let p: Mat3 = [r[0], g[0], b[0], r[1], g[1], b[1], r[2], g[2], b[2]];
    let w = xyz(white[0], white[1]);
    let s = apply_mat3(&invert_mat3(&p).expect("primaries are independent"), w);
    [
        p[0] * s[0],
        p[1] * s[1],
        p[2] * s[2],
        p[3] * s[0],
        p[4] * s[1],
        p[5] * s[2],
        p[6] * s[0],
        p[7] * s[1],
        p[8] * s[2],
    ]
}

pub const D65: [f64; 2] = [0.3127, 0.329];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ColorSpace {
    Srgb,
    DisplayP3,
    AdobeRgb,
    Rec2020,
}

impl ColorSpace {
    fn primaries(self) -> Primaries {
        match self {
            ColorSpace::Srgb => [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]],
            ColorSpace::DisplayP3 => [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]],
            ColorSpace::AdobeRgb => [[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]],
            ColorSpace::Rec2020 => [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]],
        }
    }

    pub fn xyz_from(self) -> Mat3 {
        rgb_to_xyz_matrix(&self.primaries(), D65)
    }
}

/// Matrix converting linear values from one RGB space to another (same white point).
pub fn conversion_matrix(from: ColorSpace, to: ColorSpace) -> Mat3 {
    if from == to {
        return IDENTITY3;
    }
    mul_mat3(&invert_mat3(&to.xyz_from()).expect("invertible"), &from.xyz_from())
}

/// CIE Planckian chromaticity for a colour temperature (Kim et al. cubic spline).
pub fn kelvin_to_xy(kelvin: f64) -> [f64; 2] {
    let t_k = kelvin.clamp(1667.0, 25000.0);
    let t = 1e3 / t_k;
    let x = if t_k <= 4000.0 {
        -0.2661239 * t.powi(3) - 0.234358 * t.powi(2) + 0.8776956 * t + 0.17991
    } else {
        -3.0258469 * t.powi(3) + 2.1070379 * t.powi(2) + 0.2226347 * t + 0.24039
    };
    let y = if t_k <= 2222.0 {
        -1.1063814 * x.powi(3) - 1.3481102 * x.powi(2) + 2.18555832 * x - 0.20219683
    } else if t_k <= 4000.0 {
        -0.9549476 * x.powi(3) - 1.37418593 * x.powi(2) + 2.09137015 * x - 0.16748867
    } else {
        3.081758 * x.powi(3) - 5.8733867 * x.powi(2) + 3.75112997 * x - 0.37001483
    };
    [x, y]
}

/// Linear working-space RGB of a light source at `kelvin`, normalised to luminance 1.
pub fn kelvin_to_working_rgb(kelvin: f64) -> Vec3 {
    let [x, y] = kelvin_to_xy(kelvin);
    let xyz = [x / y, 1.0, (1.0 - x - y) / y];
    apply_mat3(&invert_mat3(&ColorSpace::Rec2020.xyz_from()).expect("invertible"), xyz)
}

/// The reference temperature that the relative Temperature slider is centred on.
pub const REFERENCE_KELVIN: f64 = 5500.0;

/// White balance gains for the relative Temperature/Tint sliders (see color.ts).
pub fn white_balance_gains(temperature: f64, tint: f64) -> Vec3 {
    let ref_mired = 1e6 / REFERENCE_KELVIN;
    let target_kelvin = 1e6 / (ref_mired - temperature * 1.2).max(10.0);
    let r = kelvin_to_working_rgb(REFERENCE_KELVIN);
    let t = kelvin_to_working_rgb(target_kelvin);
    let mut gains = [r[0] / t[0], r[1] / t[1], r[2] / t[2]];
    gains[1] *= 2f64.powf(-tint / 100.0 * 0.35);
    let norm = luma(gains[0], gains[1], gains[2]);
    [gains[0] / norm, gains[1] / norm, gains[2] / norm]
}

#[inline]
pub fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// RGB → HSV with h in [0, 360), s, v ≥ 0. Mirrors the TypeScript and shader implementations.
pub fn rgb_to_hsv(r: f64, g: f64, b: f64) -> Vec3 {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let d = max - min;
    let mut h = 0.0;
    if d > 1e-7 {
        // `%` on f64 is the same truncated remainder as JavaScript's.
        h = if max == r {
            ((g - b) / d) % 6.0
        } else if max == g {
            (b - r) / d + 2.0
        } else {
            (r - g) / d + 4.0
        };
        h *= 60.0;
        if h < 0.0 {
            h += 360.0;
        }
    }
    let s = if max > 1e-7 { d / max } else { 0.0 };
    [h, s, max]
}

/// HSV → RGB, h in degrees (any value, wrapped into 0..360).
pub fn hsv_to_rgb(h: f64, s: f64, v: f64) -> Vec3 {
    let hh = (((h % 360.0) + 360.0) % 360.0) / 60.0;
    let c = v * s;
    let x = c * (1.0 - ((hh % 2.0) - 1.0).abs());
    let m = v - c;
    let rgb = if hh < 1.0 {
        [c, x, 0.0]
    } else if hh < 2.0 {
        [x, c, 0.0]
    } else if hh < 3.0 {
        [0.0, c, x]
    } else if hh < 4.0 {
        [0.0, x, c]
    } else if hh < 5.0 {
        [x, 0.0, c]
    } else {
        [c, 0.0, x]
    };
    [rgb[0] + m, rgb[1] + m, rgb[2] + m]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_curve_round_trips() {
        for v in [-0.5, 0.0, 0.002, 0.18, 0.5, 1.0, 2.5] {
            assert!((decode(encode(v)) - v).abs() < 1e-12);
        }
    }

    #[test]
    fn hsv_round_trips() {
        for rgb in [[0.8, 0.2, 0.1], [0.1, 0.9, 0.4], [0.3, 0.2, 0.7], [0.5, 0.5, 0.5]] {
            let [h, s, v] = rgb_to_hsv(rgb[0], rgb[1], rgb[2]);
            let back = hsv_to_rgb(h, s, v);
            for c in 0..3 {
                assert!((back[c] - rgb[c]).abs() < 1e-12, "{rgb:?} -> {back:?}");
            }
        }
    }

    #[test]
    fn neutral_white_balance_is_identity() {
        let g = white_balance_gains(0.0, 0.0);
        for c in g {
            assert!((c - 1.0).abs() < 1e-9, "{g:?}");
        }
    }

    #[test]
    fn conversion_preserves_white() {
        let m = conversion_matrix(ColorSpace::Rec2020, ColorSpace::Srgb);
        let w = apply_mat3(&m, [1.0, 1.0, 1.0]);
        for c in w {
            assert!((c - 1.0).abs() < 1e-9);
        }
    }
}
