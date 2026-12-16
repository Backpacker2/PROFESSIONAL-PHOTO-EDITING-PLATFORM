//! CPU reference renderer: the specification the GPU renderer must match. Port of the stages of
//! `src/modules/develop/pipeline/cpuRenderer.ts` and `pixelOps.ts` that the supported settings
//! use: linear stage (white balance, exposure), tone LUT, vibrance/saturation, final clamp and
//! the output transform.
//!
//! Like the TypeScript renderer, every stage stores its result as f32 (the TS pipeline keeps
//! images in Float32Arrays between passes), so both give the same values.

use crate::color::{conversion_matrix, decode, encode, luma, rgb_to_hsv, ColorSpace, Mat3};
use crate::params::RenderParams;
use crate::tone_lut::{sample_lut, MASTER_DOMAIN};
use crate::LinearImage;

/// Hue centres of the eight colour bands, in degrees.
pub const BAND_HUES: [f64; 8] = [0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0];

/// Weights of the eight colour bands for a hue (degrees); they always sum to 1.
pub fn band_weights(hue: f64) -> [f64; 8] {
    let mut out = [0.0; 8];
    let n = BAND_HUES.len();
    for i in 0..n {
        let a = BAND_HUES[i];
        let b = if i + 1 < n { BAND_HUES[i + 1] } else { 360.0 };
        if hue >= a && hue < b {
            let t = (hue - a) / (b - a);
            out[i] = 1.0 - t;
            out[(i + 1) % n] += t;
            return out;
        }
    }
    out[0] = 1.0;
    out
}

#[inline]
fn f32r(v: f64) -> f64 {
    v as f32 as f64
}

/// Stage A: linear working RGB → white balance, exposure → encoded.
#[inline]
pub fn linear_stage(rgb: [f64; 3], m: &Mat3) -> [f64; 3] {
    let r = m[0] * rgb[0] + m[1] * rgb[1] + m[2] * rgb[2];
    let g = m[3] * rgb[0] + m[4] * rgb[1] + m[5] * rgb[2];
    let b = m[6] * rgb[0] + m[7] * rgb[1] + m[8] * rgb[2];
    [encode(r.max(0.0)), encode(g.max(0.0)), encode(b.max(0.0))]
}

/// Stage Tone: global tone LUT (dehaze is not ported yet). Input/output encoded.
#[inline]
pub fn tone_stage(c: [f64; 3], lut: &[f32]) -> [f64; 3] {
    let t = [sample_lut(lut, 0, c[0], MASTER_DOMAIN), sample_lut(lut, 0, c[1], MASTER_DOMAIN), sample_lut(lut, 0, c[2], MASTER_DOMAIN)];
    [sample_lut(lut, 1, t[0], 1.0), sample_lut(lut, 2, t[1], 1.0), sample_lut(lut, 3, t[2], 1.0)]
}

/// Stage Colour, vibrance and saturation part; ends with the 0..1 clamp of colorStage.
#[inline]
pub fn color_stage(input: [f64; 3], p: &RenderParams) -> [f64; 3] {
    let mut rgb = input;
    if p.saturation != 0.0 || p.vibrance != 0.0 {
        let [h, _, _] = rgb_to_hsv(rgb[0], rgb[1], rgb[2]);
        let w = band_weights(h);
        let y = luma(rgb[0], rgb[1], rgb[2]);
        let sat = rgb[0].max(rgb[1]).max(rgb[2]) - rgb[0].min(rgb[1]).min(rgb[2]);
        let skin = w[1] + w[0] * 0.5;
        let vib = if p.vibrance > 0.0 {
            p.vibrance * (1.0 - sat.min(1.0)) * (1.0 - 0.5 * skin)
        } else {
            p.vibrance * (1.0 - 0.5 * sat.min(1.0))
        };
        let k = ((1.0 + p.saturation) * (1.0 + vib)).max(0.0);
        rgb = [y + (rgb[0] - y) * k, y + (rgb[1] - y) * k, y + (rgb[2] - y) * k];
    }
    [rgb[0].clamp(0.0, 1.0), rgb[1].clamp(0.0, 1.0), rgb[2].clamp(0.0, 1.0)]
}

/// Encoded working value → encoded output space value (clamped 0..1).
#[inline]
pub fn output_stage(e: [f64; 3], to_output: &Mat3) -> [f64; 3] {
    let l = [decode(e[0]), decode(e[1]), decode(e[2])];
    let m = to_output;
    [
        encode(m[0] * l[0] + m[1] * l[1] + m[2] * l[2]).clamp(0.0, 1.0),
        encode(m[3] * l[0] + m[4] * l[1] + m[5] * l[2]).clamp(0.0, 1.0),
        encode(m[6] * l[0] + m[7] * l[1] + m[8] * l[2]).clamp(0.0, 1.0),
    ]
}

/// One pixel through the whole supported pipeline: (encoded working, encoded output).
#[inline]
pub fn render_pixel(lin: [f64; 3], p: &RenderParams, to_output: &Mat3) -> ([f32; 3], [f32; 3]) {
    let a = linear_stage(lin, &p.linear_matrix).map(f32r);
    let t = tone_stage(a, &p.tone_lut).map(f32r);
    let c = color_stage(t, p).map(f32r);
    // finalStage (sharpening, vignette, grain: not ported) only clamps here, which is a no-op.
    let o = output_stage(c, to_output);
    (c.map(|v| v as f32), o.map(|v| v as f32))
}

/// Result of a CPU render: encoded working-space RGB and encoded output-space RGB (3 floats
/// per pixel each).
pub struct CpuOutput {
    pub width: u32,
    pub height: u32,
    pub encoded: Vec<f32>,
    pub output: Vec<f32>,
}

/// Renders the supported pipeline on the CPU, one thread per available core.
pub fn render_cpu(src: &LinearImage, p: &RenderParams, output_space: ColorSpace) -> CpuOutput {
    let to_output = conversion_matrix(ColorSpace::Rec2020, output_space);
    let n = (src.width * src.height) as usize;
    let mut encoded = vec![0f32; n * 3];
    let mut output = vec![0f32; n * 3];
    let threads = std::thread::available_parallelism().map(|t| t.get()).unwrap_or(1);
    let chunk = n.div_ceil(threads).max(1);
    std::thread::scope(|scope| {
        for (ci, (enc, out)) in encoded.chunks_mut(chunk * 3).zip(output.chunks_mut(chunk * 3)).enumerate() {
            let to_output = &to_output;
            scope.spawn(move || {
                let start = ci * chunk;
                for j in 0..enc.len() / 3 {
                    let i = (start + j) * 4;
                    let lin = [src.data[i] as f64, src.data[i + 1] as f64, src.data[i + 2] as f64];
                    let (e, o) = render_pixel(lin, p, to_output);
                    enc[j * 3..j * 3 + 3].copy_from_slice(&e);
                    out[j * 3..j * 3 + 3].copy_from_slice(&o);
                }
            });
        }
    });
    CpuOutput { width: src.width, height: src.height, encoded, output }
}
