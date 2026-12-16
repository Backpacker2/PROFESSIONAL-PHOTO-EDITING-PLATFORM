//! Noise reduction pass of `cpuRenderer.ts` (`noiseReductionPass`): edge-aware filtering in
//! encoded space, a bilateral filter on luma and an edge-stopped average of the chroma.

use super::{par_map, RgbImage};
use crate::color::luma;
use crate::params::RenderParams;

pub fn noise_reduction(img: &RgbImage, p: &RenderParams) -> RgbImage {
    let (w, h) = (img.width as i64, img.height as i64);
    let r = p.nr_radius as i64;
    let spatial = 2.0 * (r as f64 * 0.6 + 0.5).powi(2);
    // Colour smoothness widens the chroma filter's reach (removes blotchy colour noise).
    let color_spatial = 2.0 * (r as f64 * p.nr_color_spread + 0.5).powi(2);
    let luma_range = 2.0 * p.nr_luma_sigma * p.nr_luma_sigma;
    let color_range = 2.0 * p.nr_color_sigma * p.nr_color_sigma;
    let luma_mix = (p.nr_luma * 1.5).min(1.0);
    let color_mix = (p.nr_color * 1.5).min(1.0);

    let data = par_map::<3>(img.width, img.height, |x, y| {
        let c = img.pixel(x, y);
        let yc = luma(c[0], c[1], c[2]);
        let (mut sum_y, mut weight_y) = (0.0, 0.0);
        let (mut sum_c, mut weight_c) = ([0.0; 3], 0.0);
        for dy in -r..=r {
            let yy = (y as i64 + dy).clamp(0, h - 1) as u32;
            for dx in -r..=r {
                let xx = (x as i64 + dx).clamp(0, w - 1) as u32;
                let n = img.pixel(xx, yy);
                let yn = luma(n[0], n[1], n[2]);
                let d2 = (dx * dx + dy * dy) as f64;
                let diff2 = (yn - yc) * (yn - yc);
                let wl = (-d2 / spatial).exp() * (-diff2 / luma_range).exp();
                let wc = (-d2 / color_spatial).exp() * (-diff2 / color_range).exp();
                sum_y += yn * wl;
                weight_y += wl;
                for (s, v) in sum_c.iter_mut().zip(n) {
                    *s += (v - yn) * wc;
                }
                weight_c += wc;
            }
        }
        let y_out = yc + (sum_y / weight_y - yc) * luma_mix;
        std::array::from_fn(|i| {
            let chroma = c[i] - yc;
            (y_out + chroma + (sum_c[i] / weight_c - chroma) * color_mix) as f32
        })
    });
    RgbImage { width: img.width, height: img.height, data }
}
