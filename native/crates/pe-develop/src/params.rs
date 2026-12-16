//! Settings → numeric render parameters. Port of the relevant part of
//! `src/modules/develop/pipeline/params.ts` (`buildRenderParams`). Both renderers consume only
//! [`RenderParams`], so every slider-to-maths decision lives here.

use crate::color::{luma, mul_mat3, white_balance_gains, Mat3, Vec3};
use crate::settings::DevelopSettings;
use crate::tone_lut::build_tone_lut;

#[derive(Clone, Debug, Default)]
pub struct RenderContext {
    /// True for RAW sources (scene-linear data that needs a base tone rendering).
    pub is_raw: bool,
    /// Exposure offset in EV recommended by the RAW file (DNG BaselineExposure etc.).
    pub baseline_exposure: f64,
}

#[derive(Clone, Debug)]
pub struct RenderParams {
    /// White balance and exposure (and calibration, identity for now) in one matrix.
    pub linear_matrix: Mat3,
    /// 4 × LUT_SIZE tone table, see tone_lut.rs.
    pub tone_lut: Vec<f32>,
    pub saturation: f64,
    pub vibrance: f64,
}

/// Base contrast for RAW data of the Standard profile (profiles.ts). Other profiles are reported
/// as unsupported by `unsupported_settings`.
const STANDARD_RAW_CONTRAST: f64 = 25.0;

/// Rotates a colour's chroma around the grey axis and scales it, preserving its luma.
/// With the calibration sliders at zero this is the identity; kept so the matrix is built the
/// same way as in TypeScript (bit-for-bit comparable results).
fn shift_primary(column: Vec3, hue_degrees: f64, sat_factor: f64) -> Vec3 {
    let y = luma(column[0], column[1], column[2]);
    let c = [column[0] - y, column[1] - y, column[2] - y];
    let t = hue_degrees.to_radians();
    let k = 1.0 / 3f64.sqrt();
    let (sin, cos) = t.sin_cos();
    let dot = k * (c[0] + c[1] + c[2]);
    let cross = [k * (c[2] - c[1]), k * (c[0] - c[2]), k * (c[1] - c[0])];
    let rotated: Vec3 = std::array::from_fn(|i| c[i] * cos + cross[i] * sin + k * dot * (1.0 - cos));
    let out = [rotated[0] * sat_factor + y, rotated[1] * sat_factor + y, rotated[2] * sat_factor + y];
    let fix = y - luma(out[0], out[1], out[2]);
    [out[0] + fix, out[1] + fix, out[2] + fix]
}

fn calibration_matrix() -> Mat3 {
    let cols = [shift_primary([1.0, 0.0, 0.0], 0.0, 1.0), shift_primary([0.0, 1.0, 0.0], 0.0, 1.0), shift_primary([0.0, 0.0, 1.0], 0.0, 1.0)];
    [cols[0][0], cols[1][0], cols[2][0], cols[0][1], cols[1][1], cols[2][1], cols[0][2], cols[1][2], cols[2][2]]
}

pub fn build_render_params(settings: &DevelopSettings, ctx: &RenderContext) -> RenderParams {
    let s = settings.clamped();
    let amount = s.profile_amount / 100.0;
    let base_contrast = if ctx.is_raw { STANDARD_RAW_CONTRAST * amount.min(2.0) } else { 0.0 };

    let gains = white_balance_gains(s.white_balance.temperature, s.white_balance.tint);
    let exposure = 2f64.powf(s.light.exposure + if ctx.is_raw { ctx.baseline_exposure } else { 0.0 });
    let diag: Mat3 = [gains[0] * exposure, 0.0, 0.0, 0.0, gains[1] * exposure, 0.0, 0.0, 0.0, gains[2] * exposure];
    let linear_matrix = mul_mat3(&calibration_matrix(), &diag);

    RenderParams {
        linear_matrix,
        tone_lut: build_tone_lut(&s.light, &s.tone_curve, base_contrast),
        saturation: s.color.saturation / 100.0,
        vibrance: s.color.vibrance / 100.0,
    }
}
