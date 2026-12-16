//! Global tone mapping as lookup tables. Port of `src/modules/develop/toneLut.ts`.
//!
//! Layout: 4 rows of LUT_SIZE floats: [master, red, green, blue]. The master row covers encoded
//! input 0..MASTER_DOMAIN; the channel rows cover 0..1. CPU and GPU read the same table with the
//! same linear interpolation.

use crate::color::smoothstep;
use crate::curve::{curve_from_points, MonotoneCurve, Point};
use crate::settings::{is_identity_curve, Light, ToneCurve};

pub const LUT_SIZE: usize = 4096;
pub const MASTER_DOMAIN: f64 = 4.0;

fn highlight_rolloff(v: f64, highlights: f64, whites: f64) -> f64 {
    let recover = (-highlights).max(0.0) * 0.55 + (-whites).max(0.0) * 0.25;
    if recover <= 0.0 {
        return v;
    }
    let knee = 1.0 - recover;
    if v <= knee {
        return v;
    }
    let range = 1.0 - knee;
    knee + range * (1.0 - (-(v - knee) / range).exp())
}

fn apply_contrast(v: f64, c: f64) -> f64 {
    if c == 0.0 {
        return v;
    }
    let x = v.clamp(0.0, 1.0);
    if c > 0.0 {
        let s = if x < 0.5 { 2.0 * x * x } else { 1.0 - 2.0 * (1.0 - x) * (1.0 - x) };
        return x + (s - x) * c * 0.75;
    }
    let s = if x < 0.5 { 0.5 * (2.0 * x).sqrt() } else { 1.0 - 0.5 * (2.0 * (1.0 - x)).sqrt() };
    x + (s - x) * -c * 0.6
}

fn basic_tone_curve(light: &Light) -> MonotoneCurve {
    let s = light.shadows / 100.0;
    let h = light.highlights / 100.0;
    let w = light.whites / 100.0;
    let b = light.blacks / 100.0;
    let black = if b < 0.0 { Point { x: -b * 0.12, y: 0.0 } } else { Point { x: 0.0, y: b * 0.1 } };
    let white = if w > 0.0 { Point { x: 1.0 - w * 0.25, y: 1.0 } } else { Point { x: 1.0, y: 1.0 + w * 0.08 } };
    MonotoneCurve::new(&[
        black,
        Point { x: 0.25, y: 0.25 + s * 0.12 },
        Point { x: 0.5, y: 0.5 + s * 0.03 + h.max(0.0) * 0.02 },
        Point { x: 0.75, y: 0.75 + h.max(0.0) * 0.08 },
        white,
    ])
}

fn bump(x: f64, lo: f64, peak: f64, hi: f64) -> f64 {
    if x <= lo || x >= hi {
        0.0
    } else if x < peak {
        smoothstep(lo, peak, x)
    } else {
        1.0 - smoothstep(peak, hi, x)
    }
}

fn parametric(v: f64, tc: &ToneCurve) -> f64 {
    let s1 = tc.shadow_split / 100.0;
    let s2 = tc.midtone_split / 100.0;
    let s3 = tc.highlight_split / 100.0;
    let amp = 0.12;
    v + amp * (tc.shadows / 100.0) * bump(v, 0.0, s1 / 2.0, s2)
        + amp * (tc.darks / 100.0) * bump(v, 0.0, (s1 + s2) / 2.0, s3)
        + amp * (tc.lights / 100.0) * bump(v, s1, (s2 + s3) / 2.0, 1.0)
        + amp * (tc.highlights / 100.0) * bump(v, s2, (s3 + 1.0) / 2.0, 1.0001)
}

/// Builds the 4×LUT_SIZE tone table. `extra_contrast` is the profile's base contrast (-100..100).
pub fn build_tone_lut(light: &Light, tone_curve: &ToneCurve, extra_contrast: f64) -> Vec<f32> {
    let mut lut = vec![0f32; LUT_SIZE * 4];
    let basic = basic_tone_curve(light);
    let contrast = ((light.contrast + extra_contrast) / 100.0).clamp(-1.0, 1.0);
    let master = if is_identity_curve(&tone_curve.master) { None } else { Some(curve_from_points(&tone_curve.master)) };

    let mut previous = f64::NEG_INFINITY;
    for (i, slot) in lut.iter_mut().take(LUT_SIZE).enumerate() {
        let v = (i as f64 / (LUT_SIZE - 1) as f64) * MASTER_DOMAIN;
        let mut t = highlight_rolloff(v, light.highlights / 100.0, light.whites / 100.0);
        t = t.min(1.0);
        t = apply_contrast(t, contrast);
        t = basic.evaluate(t);
        t = parametric(t, tone_curve);
        t = t.clamp(0.0, 1.0);
        if t < previous {
            t = previous;
        }
        previous = t;
        if let Some(m) = &master {
            t = m.evaluate(t).clamp(0.0, 1.0);
        }
        *slot = t as f32;
    }

    for (c, points) in [&tone_curve.red, &tone_curve.green, &tone_curve.blue].into_iter().enumerate() {
        let curve = if is_identity_curve(points) { None } else { Some(curve_from_points(points)) };
        let row = (c + 1) * LUT_SIZE;
        for i in 0..LUT_SIZE {
            let x = i as f64 / (LUT_SIZE - 1) as f64;
            lut[row + i] = match &curve {
                Some(cv) => cv.evaluate(x).clamp(0.0, 1.0),
                None => x,
            } as f32;
        }
    }
    lut
}

/// Reads row `row` at position x (0..domain) with linear interpolation. Same maths as the shader.
#[inline]
pub fn sample_lut(lut: &[f32], row: usize, x: f64, domain: f64) -> f64 {
    let pos = (x / domain).clamp(0.0, 1.0) * (LUT_SIZE - 1) as f64;
    let i0 = pos.floor() as usize;
    let i1 = (i0 + 1).min(LUT_SIZE - 1);
    let f = pos - i0 as f64;
    let base = row * LUT_SIZE;
    let a = lut[base + i0] as f64;
    let b = lut[base + i1] as f64;
    a + (b - a) * f
}
