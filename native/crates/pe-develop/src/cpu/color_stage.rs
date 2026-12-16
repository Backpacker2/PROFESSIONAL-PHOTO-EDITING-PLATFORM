//! Stage Colour of `pixelOps.ts` (`colorStage`): clarity and texture, colour mixer or black &
//! white, Point Color, vibrance/saturation, colour grading and the calibration shadow tint.
//! Input/output encoded.

use super::point_color::apply_point_colors;
use crate::f32r;
use crate::color::{hsv_to_rgb, luma, rgb_to_hsv, smoothstep};
use crate::params::{GradeParams, RenderParams};

/// Hue centres of the eight colour bands, in degrees.
pub const BAND_HUES: [f64; 8] = [0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0];

/// Weights of the eight colour bands for a hue (degrees): piecewise linear between neighbouring
/// band centres, so they always sum to 1. Rounded to f32, as the TypeScript Float32Array is.
pub fn band_weights(hue: f64) -> [f64; 8] {
    let mut out = [0.0; 8];
    let n = BAND_HUES.len();
    for i in 0..n {
        let a = BAND_HUES[i];
        let b = if i + 1 < n { BAND_HUES[i + 1] } else { 360.0 };
        if hue >= a && hue < b {
            let t = (hue - a) / (b - a);
            out[i] = f32r(1.0 - t);
            out[(i + 1) % n] = f32r(out[(i + 1) % n] + t);
            return out;
        }
    }
    out[0] = 1.0;
    out
}

/// Σ weights[i] · values[i].
fn weighted(weights: &[f64; 8], values: &[f64; 8]) -> f64 {
    weights.iter().zip(values).map(|(w, v)| w * v).sum()
}

fn add_grade(rgb: &mut [f64; 3], g: &GradeParams, w: f64) {
    for (c, tint) in rgb.iter_mut().zip(g.tint) {
        *c += (tint + g.lum) * w;
    }
}

/// Clarity and texture: local contrast on luminance only. `clarity_blur` and `texture_blur` are
/// the blurred luma at this pixel (only read when the amount is not 0).
// Out of line: keeps the stage small (and fast) when this setting is off.
#[inline(never)]
fn local_contrast(rgb: [f64; 3], clarity_blur: f64, texture_blur: f64, p: &RenderParams) -> [f64; 3] {
    let y = luma(rgb[0], rgb[1], rgb[2]);
    // Clarity acts on the midtones.
    let mid = 1.0 - (2.0 * y - 1.0) * (2.0 * y - 1.0);
    let y2 = (y + p.clarity * (y - clarity_blur) * 1.5 * mid + p.texture * (y - texture_blur) * 1.2).max(0.0);
    if y > 1e-4 {
        let k = y2 / y;
        rgb.map(|c| c * k)
    } else {
        [y2; 3]
    }
}

pub fn color_stage(input: [f64; 3], clarity_blur: f64, texture_blur: f64, p: &RenderParams) -> [f64; 3] {
    let mut rgb = input;
    if p.clarity != 0.0 || p.texture != 0.0 {
        rgb = local_contrast(rgb, clarity_blur, texture_blur, p);
    }
    // HSV and band weights are only needed by the mixer, B&W and vibrance/saturation.
    let uses_bands = p.hsl_active || p.bw_enabled || p.saturation != 0.0 || p.vibrance != 0.0;
    let [h, s, v] = if uses_bands { rgb_to_hsv(rgb[0], rgb[1], rgb[2]) } else { [0.0; 3] };
    let weights = if uses_bands { band_weights(h) } else { [0.0; 8] };
    let sat_weight = smoothstep(0.0, 0.25, s);

    if p.bw_enabled {
        // Black & white: per-band brightness mix of the original colours.
        let y = luma(rgb[0], rgb[1], rgb[2]);
        let gray = (y * (1.0 + weighted(&weights, &p.bw_mix) * s * 0.8)).max(0.0);
        rgb = [gray; 3];
    } else {
        if p.hsl_active {
            let dh = weighted(&weights, &p.hsl_hue);
            let sf = 1.0 + weighted(&weights, &p.hsl_sat);
            let lf = weighted(&weights, &p.hsl_lum);
            let s2 = (s * sf).clamp(0.0, 1.0);
            let v2 = (v * (1.0 + lf * 0.6 * sat_weight * (s * 2.0).min(1.0))).max(0.0);
            rgb = hsv_to_rgb(h + dh * sat_weight, s2, v2);
        }
        if !p.point_colors.is_empty() {
            let [ph, ps, pv] = apply_point_colors(rgb_to_hsv(rgb[0], rgb[1], rgb[2]), &p.point_colors);
            rgb = hsv_to_rgb(ph, ps, pv);
        }
        if p.saturation != 0.0 || p.vibrance != 0.0 {
            let y = luma(rgb[0], rgb[1], rgb[2]);
            let sat = rgb[0].max(rgb[1]).max(rgb[2]) - rgb[0].min(rgb[1]).min(rgb[2]);
            let skin = weights[1] + weights[0] * 0.5;
            let vib = if p.vibrance > 0.0 {
                p.vibrance * (1.0 - sat.min(1.0)) * (1.0 - 0.5 * skin)
            } else {
                p.vibrance * (1.0 - 0.5 * sat.min(1.0))
            };
            let k = ((1.0 + p.saturation) * (1.0 + vib)).max(0.0);
            rgb = rgb.map(|c| y + (c - y) * k);
        }
    }

    if p.grade_active || p.shadow_tint != 0.0 {
        let y = luma(rgb[0], rgb[1], rgb[2]);
        let (pivot, width) = (p.grade_pivot, p.grade_width);
        let hi = smoothstep(pivot - width, pivot + width, y);
        let mid = 1.0 - (2.0 * smoothstep(pivot - width * 1.6, pivot + width * 1.6, y) - 1.0).abs();
        let w_shadows = (1.0 - hi) * (1.0 - mid * 0.5);
        let w_highlights = hi * (1.0 - mid * 0.5);
        if p.grade_active {
            add_grade(&mut rgb, &p.grade_shadows, w_shadows);
            add_grade(&mut rgb, &p.grade_midtones, mid);
            add_grade(&mut rgb, &p.grade_highlights, w_highlights);
            add_grade(&mut rgb, &p.grade_global, 1.0);
        }
        if p.shadow_tint != 0.0 {
            rgb[1] *= 1.0 - p.shadow_tint * 0.12 * (1.0 - hi);
        }
    }

    rgb.map(|c| c.clamp(0.0, 1.0))
}
