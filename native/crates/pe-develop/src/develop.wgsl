// GPU version of the supported develop pipeline: a line-by-line translation of cpu.rs (which is
// itself a port of pixelOps.ts). Keep the three in step; tests/gpu_matches_cpu.rs fails when
// they drift.

struct Params {
    // Rows of the linear matrix (white balance × exposure), xyz used.
    lin0: vec4<f32>,
    lin1: vec4<f32>,
    lin2: vec4<f32>,
    // Rows of the working → output space matrix.
    out0: vec4<f32>,
    out1: vec4<f32>,
    out2: vec4<f32>,
    // x: saturation, y: vibrance.
    color: vec4<f32>,
    // x: width, y: height, z: 1 when float results are written too.
    dims: vec4<u32>,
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
const LUMA: vec3<f32> = vec3<f32>(0.2627, 0.678, 0.0593);

fn encode1(v: f32) -> f32 {
    let a = abs(v);
    var e: f32;
    if (a <= 0.0031308) { e = a * 12.92; } else { e = 1.055 * pow(a, 1.0 / 2.4) - 0.055; }
    return select(e, -e, v < 0.0);
}

fn decode1(v: f32) -> f32 {
    let a = abs(v);
    var l: f32;
    if (a <= 0.04045) { l = a / 12.92; } else { l = pow((a + 0.055) / 1.055, 2.4); }
    return select(l, -l, v < 0.0);
}

fn sample_lut(row: u32, x: f32, domain: f32) -> f32 {
    let pos = clamp(x / domain, 0.0, 1.0) * f32(LUT_SIZE - 1u);
    let i0 = u32(floor(pos));
    let i1 = min(i0 + 1u, LUT_SIZE - 1u);
    let f = pos - f32(i0);
    let base = row * LUT_SIZE;
    return lut[base + i0] + (lut[base + i1] - lut[base + i0]) * f;
}

fn hue_of(c: vec3<f32>) -> f32 {
    let mx = max(c.r, max(c.g, c.b));
    let mn = min(c.r, min(c.g, c.b));
    let d = mx - mn;
    var h = 0.0;
    if (d > 1e-7) {
        if (mx == c.r) { h = ((c.g - c.b) / d) % 6.0; }
        else if (mx == c.g) { h = (c.b - c.r) / d + 2.0; }
        else { h = (c.r - c.g) / d + 4.0; }
        h = h * 60.0;
        if (h < 0.0) { h = h + 360.0; }
    }
    return h;
}

// Weights of bands 0 (red, 0°) and 1 (orange, 30°): all that vibrance's skin protection needs.
fn skin_weight(h: f32) -> f32 {
    if (h < 30.0) { let t = h / 30.0; return 0.5 * (1.0 - t) + t; }
    if (h < 60.0) { return 1.0 - (h - 30.0) / 30.0; }
    if (h >= 300.0) { return 0.5 * ((h - 300.0) / 60.0); }
    return 0.0;
}

fn develop(lin: vec3<f32>) -> vec3<f32> {
    // Linear stage.
    let m = vec3<f32>(dot(params.lin0.xyz, lin), dot(params.lin1.xyz, lin), dot(params.lin2.xyz, lin));
    let a = vec3<f32>(encode1(max(m.r, 0.0)), encode1(max(m.g, 0.0)), encode1(max(m.b, 0.0)));
    // Tone stage.
    let t = vec3<f32>(sample_lut(0u, a.r, MASTER_DOMAIN), sample_lut(0u, a.g, MASTER_DOMAIN), sample_lut(0u, a.b, MASTER_DOMAIN));
    var rgb = vec3<f32>(sample_lut(1u, t.r, 1.0), sample_lut(2u, t.g, 1.0), sample_lut(3u, t.b, 1.0));
    // Colour stage: vibrance and saturation.
    let saturation = params.color.x;
    let vibrance = params.color.y;
    if (saturation != 0.0 || vibrance != 0.0) {
        let skin = skin_weight(hue_of(rgb));
        let y = dot(LUMA, rgb);
        let sat = max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b));
        var vib: f32;
        if (vibrance > 0.0) { vib = vibrance * (1.0 - min(1.0, sat)) * (1.0 - 0.5 * skin); }
        else { vib = vibrance * (1.0 - 0.5 * min(1.0, sat)); }
        let k = max(0.0, (1.0 + saturation) * (1.0 + vib));
        rgb = vec3<f32>(y) + (rgb - vec3<f32>(y)) * k;
    }
    return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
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
    let e = develop(src[i].rgb);
    let o = to_output(e);
    let q = vec3<u32>(round(o * 255.0));
    out_rgba8[i] = q.r | (q.g << 8u) | (q.b << 16u) | (255u << 24u);
    if (params.dims.z == 1u) {
        let j = i * 6u;
        out_f32[j] = e.r; out_f32[j + 1u] = e.g; out_f32[j + 2u] = e.b;
        out_f32[j + 3u] = o.r; out_f32[j + 4u] = o.g; out_f32[j + 5u] = o.b;
    }
}
