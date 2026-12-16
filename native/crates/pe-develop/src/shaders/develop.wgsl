// GPU version of the supported develop pipeline: a line-by-line translation of the CPU reference
// renderer in cpu/ (itself a port of pixelOps.ts). gpu.rs concatenates this file with color.wgsl,
// color_stage.wgsl and final_stage.wgsl. Keep them in step with cpu/; tests/gpu_matches_cpu.rs
// fails when they drift.

const MAX_POINT_COLORS: u32 = 8u;

struct PointColor {
    // Picked colour: hue (degrees), saturation, value; w: range (0..100).
    pick: vec4<f32>,
    // Hue, saturation and luminance shift (-100..100); w unused.
    shift: vec4<f32>,
};

// Filled by GpuParams in gpu.rs (same layout).
struct Params {
    // Rows of the linear matrix (white balance × exposure × calibration), xyz used.
    lin0: vec4<f32>,
    lin1: vec4<f32>,
    lin2: vec4<f32>,
    // Rows of the working → output space matrix.
    out0: vec4<f32>,
    out1: vec4<f32>,
    out2: vec4<f32>,
    // x: width, y: height (= output size), z: 1 when float results are written too.
    dims: vec4<u32>,
    // x: colour mixer active, y: black & white, z: colour grading active, w: point colour count.
    flags: vec4<u32>,
    // x: saturation, y: vibrance, z: calibration shadow tint.
    color: vec4<f32>,
    // Per colour band (bands 0–3, 4–7): hue shift, saturation and luminance factors, B&W mix.
    hsl_hue: array<vec4<f32>, 2>,
    hsl_sat: array<vec4<f32>, 2>,
    hsl_lum: array<vec4<f32>, 2>,
    bw_mix: array<vec4<f32>, 2>,
    // Colour-grading wheels: xyz tint, w luminance offset.
    grade_shadows: vec4<f32>,
    grade_midtones: vec4<f32>,
    grade_highlights: vec4<f32>,
    grade_global: vec4<f32>,
    // x: pivot, y: width of the tonal ranges.
    grade: vec4<f32>,
    // Vignette: x amount, y midpoint, z roundness, w feather.
    vignette: vec4<f32>,
    // x: vignette highlights, y: grain amount, z: grain size, w: grain roughness.
    finish: vec4<f32>,
    points: array<PointColor, MAX_POINT_COLORS>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> lut: array<f32>;
// RGBA8 (sRGB-encoded output space), one u32 per pixel, for display.
@group(0) @binding(3) var<storage, read_write> out_rgba8: array<u32>;
// Optional float results (tests): 6 floats per pixel, encoded working RGB then output RGB.
@group(0) @binding(4) var<storage, read_write> out_f32: array<f32>;

const LUT_SIZE: u32 = 4096u;
const MASTER_DOMAIN: f32 = 4.0;

fn sample_lut(row: u32, x: f32, domain: f32) -> f32 {
    let pos = clamp(x / domain, 0.0, 1.0) * f32(LUT_SIZE - 1u);
    let i0 = u32(floor(pos));
    let i1 = min(i0 + 1u, LUT_SIZE - 1u);
    let f = pos - f32(i0);
    let base = row * LUT_SIZE;
    return lut[base + i0] + (lut[base + i1] - lut[base + i0]) * f;
}

fn linear_stage(lin: vec3<f32>) -> vec3<f32> {
    let m = vec3<f32>(dot(params.lin0.xyz, lin), dot(params.lin1.xyz, lin), dot(params.lin2.xyz, lin));
    return vec3<f32>(encode1(max(m.r, 0.0)), encode1(max(m.g, 0.0)), encode1(max(m.b, 0.0)));
}

fn tone_stage(a: vec3<f32>) -> vec3<f32> {
    let t = vec3<f32>(sample_lut(0u, a.r, MASTER_DOMAIN), sample_lut(0u, a.g, MASTER_DOMAIN), sample_lut(0u, a.b, MASTER_DOMAIN));
    return vec3<f32>(sample_lut(1u, t.r, 1.0), sample_lut(2u, t.g, 1.0), sample_lut(3u, t.b, 1.0));
}

fn to_output(e: vec3<f32>) -> vec3<f32> {
    let l = vec3<f32>(decode1(e.r), decode1(e.g), decode1(e.b));
    let o = vec3<f32>(dot(params.out0.xyz, l), dot(params.out1.xyz, l), dot(params.out2.xyz, l));
    return clamp(vec3<f32>(encode1(o.r), encode1(o.g), encode1(o.b)), vec3<f32>(0.0), vec3<f32>(1.0));
}

@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    let w = params.dims.x;
    let h = params.dims.y;
    if (id.x >= w || id.y >= h) { return; }
    let i = id.y * w + id.x;
    let e = final_stage(color_stage(tone_stage(linear_stage(src[i].rgb))), id.xy);
    let o = to_output(e);
    let q = vec3<u32>(round(o * 255.0));
    out_rgba8[i] = q.r | (q.g << 8u) | (q.b << 16u) | (255u << 24u);
    if (params.dims.z == 1u) {
        let j = i * 6u;
        out_f32[j] = e.r; out_f32[j + 1u] = e.g; out_f32[j + 2u] = e.b;
        out_f32[j + 3u] = o.r; out_f32[j + 4u] = o.g; out_f32[j + 5u] = o.b;
    }
}
