//! Dehaze: port of `estimateAtmosphere`, `darkChannel` (cpuRenderer.ts) and the dehaze part of
//! `toneStage` (pixelOps.ts). Positive amounts remove haze with the dark channel prior; negative
//! amounts blend towards the atmospheric light.

use super::filters::{gaussian_blur_plane, reduce_blocks, ReducedPlane};
use super::RgbImage;
use crate::color::{apply_mat3, decode, encode, Mat3, Vec3};
use crate::LinearImage;

/// Target long side of the dark-channel plane.
pub const DARK_CHANNEL_SIZE: u32 = 96;
/// Blur of the dark-channel plane, in plane pixels.
pub const DARK_CHANNEL_SIGMA: f64 = 1.5;
/// Long side of the small copy of the source used for image statistics (STATS_PROXY_SIZE in
/// previewRenderer.ts).
pub const STATS_PROXY_SIZE: u32 = 512;

/// Atmospheric light used when dehaze is off (it is then not read).
pub const NO_ATMOSPHERE: Vec3 = [1.0, 1.0, 1.0];

/// Block-average copy of `img` with a long side of at most `max_size` (`downscaleImage` in
/// convert.ts); the image itself when it is small enough.
pub fn stats_proxy(img: &LinearImage, max_size: u32) -> std::borrow::Cow<'_, LinearImage> {
    let factor = img.width.max(img.height).div_ceil(max_size).max(1);
    if factor == 1 {
        return std::borrow::Cow::Borrowed(img);
    }
    let (w, h) = (img.width.div_ceil(factor), img.height.div_ceil(factor));
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for by in 0..h {
        for bx in 0..w {
            let mut sum = [0.0f64; 3];
            let mut n = 0.0;
            for y in by * factor..((by + 1) * factor).min(img.height) {
                for x in bx * factor..((bx + 1) * factor).min(img.width) {
                    let i = ((y * img.width + x) * 4) as usize;
                    for (s, &v) in sum.iter_mut().zip(&img.data[i..i + 3]) {
                        *s += v as f64;
                    }
                    n += 1.0;
                }
            }
            data.extend(sum.map(|s| (s / n) as f32));
            data.push(1.0);
        }
    }
    std::borrow::Cow::Owned(LinearImage { width: w, height: h, data })
}

/// Atmospheric light: mean linear colour (after white balance and exposure) of the brightest
/// 0.5 % of `proxy`, kept within 0.05..1 so the divisions in [`dehaze`] stay finite.
pub fn estimate_atmosphere(proxy: &LinearImage, linear_matrix: &Mat3) -> Vec3 {
    let mut values: Vec<(f64, Vec3)> = proxy
        .data
        .chunks_exact(4)
        .map(|px| {
            let rgb = apply_mat3(linear_matrix, [px[0] as f64, px[1] as f64, px[2] as f64]);
            (rgb[0].min(rgb[1]).min(rgb[2]), rgb)
        })
        .collect();
    // Stable, brightest first: ties (also -0 and +0) keep their order, as with JavaScript's sort.
    values.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let count = ((values.len() as f64 * 0.005).round() as usize).max(1);
    let mut a = [0.0; 3];
    for (_, rgb) in &values[..count] {
        for (sum, v) in a.iter_mut().zip(rgb) {
            *sum += v / count as f64;
        }
    }
    a.map(|v| v.clamp(0.05, 1.0))
}

/// Downsample factor of the dark-channel plane for an image size.
pub fn dark_channel_factor(width: u32, height: u32) -> u32 {
    width.max(height).div_ceil(DARK_CHANNEL_SIZE).max(1)
}

/// Dark channel: per-block minimum of min(rgb) / atmosphere in linear light, then blurred.
pub fn dark_channel(img: &RgbImage, atmosphere: Vec3) -> ReducedPlane {
    let factor = dark_channel_factor(img.width, img.height);
    let plane = reduce_blocks(img, factor, |xs, ys| {
        let mut m = f64::INFINITY;
        for y in ys {
            for x in xs.clone() {
                let c = img.pixel(x, y);
                let v = (decode(c[0]) / atmosphere[0]).min(decode(c[1]) / atmosphere[1]).min(decode(c[2]) / atmosphere[2]);
                m = m.min(v);
            }
        }
        m.clamp(0.0, 1.0) as f32
    });
    ReducedPlane { plane: gaussian_blur_plane(&plane, DARK_CHANNEL_SIGMA), factor }
}

/// Dehaze of one encoded pixel; `dark` is the dark channel there (only read for amount > 0).
// Out of line: keeps the stage small (and fast) when this setting is off.
#[inline(never)]
pub fn dehaze(enc: Vec3, amount: f64, dark: f64, atmosphere: Vec3) -> Vec3 {
    let lin = enc.map(decode);
    let out: Vec3 = if amount > 0.0 {
        let t = (1.0 - 0.95 * amount * dark).max(0.15);
        std::array::from_fn(|i| (lin[i] - atmosphere[i]) / t + atmosphere[i])
    } else {
        let k = -amount * 0.6;
        std::array::from_fn(|i| lin[i] + (atmosphere[i] - lin[i]) * k)
    };
    out.map(|v| encode(v.max(0.0)))
}
