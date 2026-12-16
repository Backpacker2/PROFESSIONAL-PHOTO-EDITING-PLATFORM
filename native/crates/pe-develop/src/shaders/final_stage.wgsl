// Stage Final: translation of cpu/final_stage.rs and cpu/noise.rs.

// Same integer hash as noise.rs; WGSL integer arithmetic wraps like the Rust wrapping_mul.
fn hash2(x: i32, y: i32, seed: u32) -> f32 {
    var h = (bitcast<u32>(x) * 0x27d4eb2du) ^ (bitcast<u32>(y) * 0x165667b1u) ^ (seed * 0x9e3779b9u);
    h = (h ^ (h >> 15u)) * 0x85ebca6bu;
    h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
    h = h ^ (h >> 16u);
    return f32(h) / 4294967296.0;
}

fn value_noise(p: vec2<f32>, cell: f32, seed: u32) -> f32 {
    let g = p / cell;
    let i = floor(g);
    let f = smoothstep(vec2<f32>(0.0), vec2<f32>(1.0), g - i);
    let ix = i32(i.x);
    let iy = i32(i.y);
    let a = hash2(ix, iy, seed);
    let b = hash2(ix + 1, iy, seed);
    let c = hash2(ix, iy + 1, seed);
    let d = hash2(ix + 1, iy + 1, seed);
    return (a + (b - a) * f.x) * (1.0 - f.y) + (c + (d - c) * f.x) * f.y;
}

fn grain_noise(pixel: vec2<u32>, size: f32, roughness: f32) -> f32 {
    let p = vec2<f32>(pixel) + vec2<f32>(0.5);
    let fine = value_noise(p, size, 17u);
    let coarse = value_noise(p, size * 2.3, 29u);
    let n = fine + (coarse - fine) * (1.0 - roughness) * 0.6;
    return (n - 0.5) * 2.0;
}

fn vignette_shape(pixel: vec2<u32>) -> f32 {
    let size = vec2<f32>(params.dims.xy);
    let midpoint = params.vignette.y;
    let roundness = params.vignette.z;
    let feather = params.vignette.w;
    let q = abs(((vec2<f32>(pixel) + vec2<f32>(0.5)) / size - vec2<f32>(0.5)) * 2.0);
    let ax = 1.0 + (size.x / size.y - 1.0) * max(0.0, roundness);
    var power = 2.0;
    if (roundness < 0.0) { power = 2.0 - roundness * 6.0; }
    let corner = pow(pow(ax, power) + 1.0, 1.0 / power);
    let d = pow0(pow0(q.x * ax, power) + pow0(q.y, power), 1.0 / power) / corner;
    let start = 0.15 + midpoint * 0.75;
    let width = 0.05 + feather * 0.6;
    return smoothstep(start - width * 0.5, start + width * 0.5, d);
}

// Unsharp mask on luma, optionally restricted to edges.
fn sharpen(rgb: vec3<f32>, pixel: vec2<u32>) -> vec3<f32> {
    let amount = params.detail.y;
    let detail = params.detail.z;
    let masking = params.detail.w;
    let px = vec2<f32>(pixel);
    var d = luma(rgb) - plane_at(params.sharpen_plane, px.x, px.y);
    // Low Detail dampens large differences (halo suppression); high Detail keeps them.
    d = d * (detail + (1.0 - detail) / (1.0 + abs(d) * 30.0));
    var mask = 1.0;
    if (masking > 0.0) {
        mask = smoothstep(masking * 0.06, masking * 0.06 + 0.03, edge_strength(params.sharpen_plane, px.x, px.y));
    }
    return rgb + vec3<f32>(d * amount * mask);
}

fn final_stage(input: vec3<f32>, pixel: vec2<u32>) -> vec3<f32> {
    var rgb = input;
    if (params.detail.y > 0.0) { rgb = sharpen(rgb, pixel); }
    let amount = params.vignette.x;
    if (amount != 0.0) {
        let t = vignette_shape(pixel);
        let l = luma(rgb);
        if (amount < 0.0) {
            var k = 1.0 + amount * t;
            k = k + (1.0 - k) * params.finish.x * smoothstep(0.5, 1.0, l);
            rgb = rgb * k;
        } else {
            rgb = rgb + (vec3<f32>(1.0) - rgb) * (amount * t * 0.8);
        }
    }

    let grain_amount = params.finish.y;
    if (grain_amount > 0.0) {
        let l = luma(rgb);
        let weight = 0.3 + 0.7 * 4.0 * l * (1.0 - l);
        rgb = rgb + vec3<f32>(grain_noise(pixel, params.finish.z, params.finish.w) * grain_amount * 0.09 * weight);
    }

    return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
}
