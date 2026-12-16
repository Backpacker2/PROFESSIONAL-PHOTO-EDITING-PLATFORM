//! Film grain noise. Port of `src/modules/develop/pipeline/noise.ts`: a deterministic integer
//! hash with 32-bit wrapping arithmetic, so the CPU, the shader and the web app give the same
//! grain.

use crate::color::smoothstep;

fn hash2(x: i32, y: i32, seed: u32) -> f64 {
    let mut h = (x as u32).wrapping_mul(0x27d4eb2d) ^ (y as u32).wrapping_mul(0x165667b1) ^ seed.wrapping_mul(0x9e3779b9);
    h = (h ^ (h >> 15)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13)).wrapping_mul(0xc2b2ae35);
    h ^= h >> 16;
    h as f64 / 4294967296.0
}

/// Smooth value noise with lattice spacing `cell` pixels, 0..1.
fn value_noise(px: f64, py: f64, cell: f64, seed: u32) -> f64 {
    let gx = px / cell;
    let gy = py / cell;
    let ix = gx.floor();
    let iy = gy.floor();
    let fx = smoothstep(0.0, 1.0, gx - ix);
    let fy = smoothstep(0.0, 1.0, gy - iy);
    // `| 0` in TypeScript: the lattice index as a 32-bit integer.
    let (ix, iy) = (ix as i64 as i32, iy as i64 as i32);
    let a = hash2(ix, iy, seed);
    let b = hash2(ix.wrapping_add(1), iy, seed);
    let c = hash2(ix, iy.wrapping_add(1), seed);
    let d = hash2(ix.wrapping_add(1), iy.wrapping_add(1), seed);
    (a + (b - a) * fx) * (1.0 - fy) + (c + (d - c) * fx) * fy
}

/// Film grain value for output pixel (x, y): mean 0, roughly -1..1.
pub fn grain_noise(x: u32, y: u32, size: f64, roughness: f64) -> f64 {
    let (px, py) = (x as f64 + 0.5, y as f64 + 0.5);
    let fine = value_noise(px, py, size, 17);
    let coarse = value_noise(px, py, size * 2.3, 29);
    let n = fine + (coarse - fine) * (1.0 - roughness) * 0.6;
    (n - 0.5) * 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_matches_typescript() {
        // Values printed by noise.ts (Node), incl. a negative coordinate and 32-bit overflow.
        assert_eq!(hash2(3, 7, 17), 0.8782166009768844);
        assert_eq!(hash2(-2, 5, 29), 0.21579491114243865);
        assert_eq!(hash2(100000, 3, 17), 0.8824258802924305);
    }
}
