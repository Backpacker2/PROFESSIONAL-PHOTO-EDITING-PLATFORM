// Spatial filters: translation of cpu/filters.rs (itself a port of filters.ts). Same block
// boundaries, kernel radius and edge clamping; the kernel weights come from the CPU code.

// Where a plane lives in `planes`: offset (in floats), size, and the downsample factor
// relative to the image.
struct PlaneInfo {
    offset: u32,
    width: u32,
    height: u32,
    factor: u32,
};

// Bilinear sample at continuous plane coordinates (pixel centres at i + 0.5), edge-clamped.
fn plane_sample(d: PlaneInfo, px: f32, py: f32) -> f32 {
    let x = clamp(px - 0.5, 0.0, f32(d.width - 1u));
    let y = clamp(py - 0.5, 0.0, f32(d.height - 1u));
    let x0 = u32(floor(x));
    let y0 = u32(floor(y));
    let x1 = min(x0 + 1u, d.width - 1u);
    let y1 = min(y0 + 1u, d.height - 1u);
    let fx = x - f32(x0);
    let fy = y - f32(y0);
    let a = planes[d.offset + y0 * d.width + x0];
    let b = planes[d.offset + y0 * d.width + x1];
    let c = planes[d.offset + y1 * d.width + x0];
    let e = planes[d.offset + y1 * d.width + x1];
    return (a + (b - a) * fx) * (1.0 - fy) + (c + (e - c) * fx) * fy;
}

// Plane value at the centre of image pixel (x, y); x and y may lie one pixel outside.
fn plane_at(d: PlaneInfo, x: f32, y: f32) -> f32 {
    let f = f32(d.factor);
    return plane_sample(d, (x + 0.5) / f, (y + 0.5) / f);
}

// Central-difference gradient magnitude of a plane at image pixel (x, y).
fn edge_strength(d: PlaneInfo, x: f32, y: f32) -> f32 {
    let gx = plane_at(d, x + 1.0, y) - plane_at(d, x - 1.0, y);
    let gy = plane_at(d, x, y + 1.0) - plane_at(d, x, y - 1.0);
    return length(vec2<f32>(gx, gy));
}

// Image pixels of block (bx, by) of size pass_args.mode.x: x0, y0, x1, y1 (exclusive).
fn block_bounds(block: vec2<u32>) -> vec4<u32> {
    let f = pass_args.mode.x;
    return vec4<u32>(block * f, min((block + vec2<u32>(1u)) * f, params.dims.xy));
}

// Average luma of each block of the image.
@compute @workgroup_size(16, 16, 1)
fn luma_downsample(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = pass_args.plane.zw;
    if (id.x >= size.x || id.y >= size.y) { return; }
    let b = block_bounds(id.xy);
    var sum = 0.0;
    for (var y = b.y; y < b.w; y++) {
        for (var x = b.x; x < b.z; x++) {
            sum += luma(img_in[y * params.dims.x + x].rgb);
        }
    }
    plane_out[pass_args.plane.y + id.y * size.x + id.x] = sum / f32((b.z - b.x) * (b.w - b.y));
}

// One direction of the separable Gaussian blur, edge-clamped.
@compute @workgroup_size(16, 16, 1)
fn blur(@builtin(global_invocation_id) id: vec3<u32>) {
    let size = pass_args.plane.zw;
    if (id.x >= size.x || id.y >= size.y) { return; }
    let r = i32(pass_args.mode.x);
    let vertical = pass_args.mode.y == 1u;
    let p = vec2<i32>(id.xy);
    let last = vec2<i32>(size) - vec2<i32>(1);
    var s = 0.0;
    for (var i = -r; i <= r; i++) {
        var q = p;
        if (vertical) { q.y = clamp(p.y + i, 0, last.y); } else { q.x = clamp(p.x + i, 0, last.x); }
        let k = u32(i + r);
        s += plane_in[pass_args.plane.x + u32(q.y) * size.x + u32(q.x)] * pass_args.kernel[k / 4u][k % 4u];
    }
    plane_out[pass_args.plane.y + id.y * size.x + id.x] = s;
}
