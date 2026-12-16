//! The GPU renderer (shaders/*.wgsl) must match the CPU reference renderer.
//!
//! Needs a GPU adapter (a software one such as llvmpipe/lavapipe or WARP is fine). Without one the
//! test fails, unless PE_ALLOW_NO_GPU=1 is set: then it prints that it did not run.

mod common;

use pe_develop::color::ColorSpace;
use pe_develop::cpu::render_cpu;
use pe_develop::gpu::GpuRenderer;
use pe_develop::params::{build_render_params, RenderContext};

/// GPU maths is f32 (pow, divisions); the CPU uses f64 and rounds to f32 between stages.
const FLOAT_TOLERANCE: f32 = 1e-5;

fn renderer() -> Option<GpuRenderer> {
    match GpuRenderer::new() {
        Ok(r) => Some(r),
        Err(e) if std::env::var("PE_ALLOW_NO_GPU").as_deref() == Ok("1") => {
            eprintln!("GPU test NOT RUN: {e}");
            None
        }
        Err(e) => panic!("{e} (set PE_ALLOW_NO_GPU=1 to allow running without a GPU)"),
    }
}

#[test]
fn gpu_matches_cpu_on_every_golden_case() {
    let Some(mut gpu) = renderer() else { return };
    println!("GPU: {}", gpu.adapter_name());
    let golden = common::load();
    let image = golden.image();
    gpu.set_source(&image).unwrap();
    for case in &golden.cases {
        let params = build_render_params(&case.settings(), &RenderContext::new(case.is_raw, golden.width, golden.height));
        let cpu = render_cpu(&image, &params, ColorSpace::Srgb);
        let out = gpu.render(&params, ColorSpace::Srgb, true).unwrap();
        let (de, ie) = common::max_diff(&out.encoded, &cpu.encoded);
        let (ds, _) = common::max_diff(&out.output, &cpu.output);
        println!("{:<28} encoded max diff {de:.2e}  sRGB max diff {ds:.2e}", case.name);
        assert!(de <= FLOAT_TOLERANCE, "{}: encoded value {ie} differs by {de} (gpu {} vs cpu {})", case.name, out.encoded[ie], cpu.encoded[ie]);
        assert!(ds <= FLOAT_TOLERANCE, "{}: sRGB differs by {ds}", case.name);
        // The 8-bit display output is the float output rounded.
        for (i, &byte) in out.rgba8.iter().enumerate() {
            let px = i / 4;
            let c = i % 4;
            let expected = if c == 3 { 255.0 } else { (cpu.output[px * 3 + c] * 255.0).round() };
            assert!((byte as f32 - expected).abs() <= 1.0, "{}: byte {i} is {byte}, expected {expected}", case.name);
        }
    }
}

#[test]
fn renders_a_preview_sized_image() {
    let Some(mut gpu) = renderer() else { return };
    // 2560 × 1707: the size of the web app's develop preview.
    let (w, h) = (2560u32, 1707u32);
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            data.extend_from_slice(&[x as f32 / w as f32, y as f32 / h as f32, 0.25, 1.0]);
        }
    }
    gpu.set_source(&pe_develop::LinearImage { width: w, height: h, data }).unwrap();
    let params = build_render_params(&Default::default(), &RenderContext::new(false, w, h));
    let out = gpu.render(&params, ColorSpace::Srgb, false).unwrap();
    assert_eq!(out.rgba8.len(), (w * h * 4) as usize);
    println!("{} × {}: compute {:.1} ms, read-back {:.1} ms", w, h, out.timings.compute_ms, out.timings.readback_ms);
}
