//! Point Color: shifts the hue, saturation and luminance of colours close to a picked colour.
//! Port of `src/modules/develop/pointColor.ts` (the rendering part).

use crate::color::smoothstep;
use crate::settings::PointColor;

/// Hue rotation at ±100, in degrees.
const POINT_HUE_REACH: f64 = 30.0;

/// Selection widths (hue in degrees, saturation, value) for a range of 0..100: full weight
/// within half the width, none beyond it.
fn widths(range: f64) -> [f64; 3] {
    let r = range.clamp(0.0, 100.0) / 100.0;
    [10.0 + r * 50.0, 0.15 + r * 0.6, 0.25 + r * 0.75]
}

/// How much a colour (HSV, as in the pipeline) belongs to a swatch, 0..1. Near-grey colours never
/// count: they have no reliable hue.
fn weight(h: f64, s: f64, v: f64, swatch: &PointColor) -> f64 {
    let [width_h, width_s, width_v] = widths(swatch.range);
    let dh = (((h - swatch.hue + 540.0) % 360.0) - 180.0).abs();
    let wh = 1.0 - smoothstep(width_h * 0.5, width_h, dh);
    let ws = 1.0 - smoothstep(width_s * 0.5, width_s, (s - swatch.saturation).abs());
    let wv = 1.0 - smoothstep(width_v * 0.5, width_v, (v - swatch.value).abs());
    wh * ws * wv * smoothstep(0.03, 0.1, s)
}

/// Applies the swatches one after another (HSV in, HSV out).
pub fn apply_point_colors(hsv: [f64; 3], swatches: &[PointColor]) -> [f64; 3] {
    let [mut h, mut s, mut v] = hsv;
    for swatch in swatches {
        let w = weight(h, s, v, swatch);
        if w <= 0.0 {
            continue;
        }
        // Wrapped after every swatch, so the next one measures its hue distance from 0..360.
        h = (((h + w * (swatch.hue_shift / 100.0) * POINT_HUE_REACH) % 360.0) + 360.0) % 360.0;
        s = (s * (1.0 + w * (swatch.saturation_shift / 100.0))).clamp(0.0, 1.0);
        v = (v * (1.0 + w * (swatch.luminance_shift / 100.0) * 0.6)).max(0.0);
    }
    [h, s, v]
}
