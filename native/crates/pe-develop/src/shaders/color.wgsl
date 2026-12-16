// Colour science helpers: translations of color.rs (itself a port of color.ts).

const LUMA: vec3<f32> = vec3<f32>(0.2627, 0.678, 0.0593);

fn luma(c: vec3<f32>) -> f32 {
    return dot(LUMA, c);
}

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

// RGB → HSV with h in [0, 360). WGSL's float `%` is the truncated remainder, as in Rust and JS.
fn rgb_to_hsv(c: vec3<f32>) -> vec3<f32> {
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
    let s = select(0.0, d / mx, mx > 1e-7);
    return vec3<f32>(h, s, mx);
}

fn hsv_to_rgb(hsv: vec3<f32>) -> vec3<f32> {
    let hh = (((hsv.x % 360.0) + 360.0) % 360.0) / 60.0;
    let c = hsv.z * hsv.y;
    let x = c * (1.0 - abs((hh % 2.0) - 1.0));
    var rgb: vec3<f32>;
    if (hh < 1.0) { rgb = vec3<f32>(c, x, 0.0); }
    else if (hh < 2.0) { rgb = vec3<f32>(x, c, 0.0); }
    else if (hh < 3.0) { rgb = vec3<f32>(0.0, c, x); }
    else if (hh < 4.0) { rgb = vec3<f32>(0.0, x, c); }
    else if (hh < 5.0) { rgb = vec3<f32>(x, 0.0, c); }
    else { rgb = vec3<f32>(c, 0.0, x); }
    return rgb + vec3<f32>(hsv.z - c);
}

// pow for a base ≥ 0 that is also defined at 0 (WGSL's pow is undefined there).
fn pow0(base: f32, e: f32) -> f32 {
    return select(pow(base, e), 0.0, base <= 0.0);
}
