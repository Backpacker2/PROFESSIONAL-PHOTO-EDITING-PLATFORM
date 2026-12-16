//! GPU renderer (wgpu: Metal on macOS/iOS, Vulkan on Linux/Android, DirectX 12 on Windows).
//! Runs the shaders in shaders/, which must match the CPU reference renderer in cpu/.
//!
//! The source image is uploaded once ([`GpuRenderer::set_source`]); each render only uploads the
//! parameters and the tone LUT, so moving a slider costs one dispatch plus the read-back.

use std::sync::mpsc;
use std::time::Instant;

use bytemuck::{Pod, Zeroable};
use wgpu::util::DeviceExt;

use crate::color::{conversion_matrix, ColorSpace, Mat3};
use crate::params::{GradeParams, RenderParams, MAX_POINT_COLORS};
use crate::tone_lut::LUT_SIZE;
use crate::LinearImage;

/// The shader modules, concatenated (WGSL has no includes; declaration order does not matter).
const SHADER: &str = concat!(
    include_str!("shaders/develop.wgsl"),
    include_str!("shaders/color.wgsl"),
    include_str!("shaders/color_stage.wgsl"),
    include_str!("shaders/final_stage.wgsl"),
);

/// `PointColor` in develop.wgsl.
#[repr(C)]
#[derive(Clone, Copy, Default, Pod, Zeroable)]
struct GpuPointColor {
    pick: [f32; 4],
    shift: [f32; 4],
}

/// `Params` in develop.wgsl: the same fields in the same order. Only 16-byte vectors, so the
/// Rust and WGSL layouts agree without padding.
#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct GpuParams {
    lin: [[f32; 4]; 3],
    out: [[f32; 4]; 3],
    dims: [u32; 4],
    flags: [u32; 4],
    color: [f32; 4],
    hsl_hue: [[f32; 4]; 2],
    hsl_sat: [[f32; 4]; 2],
    hsl_lum: [[f32; 4]; 2],
    bw_mix: [[f32; 4]; 2],
    grade_shadows: [f32; 4],
    grade_midtones: [f32; 4],
    grade_highlights: [f32; 4],
    grade_global: [f32; 4],
    grade: [f32; 4],
    vignette: [f32; 4],
    finish: [f32; 4],
    points: [GpuPointColor; MAX_POINT_COLORS],
}

impl GpuParams {
    fn new(p: &RenderParams, to_output: &Mat3, with_floats: bool) -> Self {
        let bands = |v: &[f64; 8]| -> [[f32; 4]; 2] { std::array::from_fn(|half| std::array::from_fn(|i| v[half * 4 + i] as f32)) };
        let grade = |g: &GradeParams| [g.tint[0] as f32, g.tint[1] as f32, g.tint[2] as f32, g.lum as f32];
        let mut points = [GpuPointColor::default(); MAX_POINT_COLORS];
        let count = p.point_colors.len().min(MAX_POINT_COLORS);
        for (slot, pc) in points.iter_mut().zip(&p.point_colors) {
            *slot = GpuPointColor {
                pick: [pc.hue as f32, pc.saturation as f32, pc.value as f32, pc.range as f32],
                shift: [pc.hue_shift as f32, pc.saturation_shift as f32, pc.luminance_shift as f32, 0.0],
            };
        }
        GpuParams {
            lin: rows(&p.linear_matrix),
            out: rows(to_output),
            dims: [p.out_width, p.out_height, with_floats as u32, 0],
            flags: [p.hsl_active as u32, p.bw_enabled as u32, p.grade_active as u32, count as u32],
            color: [p.saturation as f32, p.vibrance as f32, p.shadow_tint as f32, 0.0],
            hsl_hue: bands(&p.hsl_hue),
            hsl_sat: bands(&p.hsl_sat),
            hsl_lum: bands(&p.hsl_lum),
            bw_mix: bands(&p.bw_mix),
            grade_shadows: grade(&p.grade_shadows),
            grade_midtones: grade(&p.grade_midtones),
            grade_highlights: grade(&p.grade_highlights),
            grade_global: grade(&p.grade_global),
            grade: [p.grade_pivot as f32, p.grade_width as f32, 0.0, 0.0],
            vignette: [p.vignette_amount as f32, p.vignette_midpoint as f32, p.vignette_roundness as f32, p.vignette_feather as f32],
            finish: [p.vignette_highlights as f32, p.grain_amount as f32, p.grain_size as f32, p.grain_roughness as f32],
            points,
        }
    }
}

fn rows(m: &Mat3) -> [[f32; 4]; 3] {
    [
        [m[0] as f32, m[1] as f32, m[2] as f32, 0.0],
        [m[3] as f32, m[4] as f32, m[5] as f32, 0.0],
        [m[6] as f32, m[7] as f32, m[8] as f32, 0.0],
    ]
}

#[derive(Debug)]
pub enum GpuError {
    NoAdapter(String),
    Device(String),
    TooLarge { pixels: u64, max_pixels: u64 },
    NoSource,
    Readback(String),
}

impl std::fmt::Display for GpuError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GpuError::NoAdapter(e) => write!(f, "no GPU adapter: {e}"),
            GpuError::Device(e) => write!(f, "GPU device: {e}"),
            GpuError::TooLarge { pixels, max_pixels } => {
                write!(f, "image of {pixels} pixels exceeds this GPU's buffer limit ({max_pixels} pixels); render a smaller preview")
            }
            GpuError::NoSource => write!(f, "no source image uploaded"),
            GpuError::Readback(e) => write!(f, "GPU read-back failed: {e}"),
        }
    }
}

impl std::error::Error for GpuError {}

/// Timings of one render, in milliseconds.
#[derive(Clone, Copy, Debug, Default)]
pub struct GpuTimings {
    /// Parameter/LUT upload, dispatch and wait for the GPU.
    pub compute_ms: f64,
    /// Copying the result back to the CPU.
    pub readback_ms: f64,
}

struct Source {
    width: u32,
    height: u32,
    buffer: wgpu::Buffer,
}

pub struct GpuRenderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pipeline: wgpu::ComputePipeline,
    adapter_info: wgpu::AdapterInfo,
    max_binding: u64,
    source: Option<Source>,
}

pub struct GpuOutput {
    pub width: u32,
    pub height: u32,
    /// RGBA8, output space with the sRGB transfer curve, 4 bytes per pixel.
    pub rgba8: Vec<u8>,
    /// With `with_floats`: encoded working RGB (3 floats per pixel).
    pub encoded: Vec<f32>,
    /// With `with_floats`: encoded output-space RGB (3 floats per pixel).
    pub output: Vec<f32>,
    pub timings: GpuTimings,
}

impl GpuRenderer {
    /// Opens the default high-performance GPU.
    pub fn new() -> Result<Self, GpuError> {
        pollster::block_on(Self::new_async())
    }

    async fn new_async() -> Result<Self, GpuError> {
        let instance = wgpu::Instance::default();
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() })
            .await
            .map_err(|e| GpuError::NoAdapter(e.to_string()))?;
        let adapter_limits = adapter.limits();
        // Ask for the largest storage buffers the adapter offers: a 2560 px preview needs ~70 MB.
        let required_limits = wgpu::Limits {
            max_storage_buffer_binding_size: adapter_limits.max_storage_buffer_binding_size,
            max_buffer_size: adapter_limits.max_buffer_size,
            ..wgpu::Limits::downlevel_defaults()
        };
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor { label: Some("pe-develop"), required_limits, ..Default::default() })
            .await
            .map_err(|e| GpuError::Device(e.to_string()))?;
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("develop.wgsl"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("develop"),
            layout: None,
            module: &module,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        let max_binding = (adapter_limits.max_storage_buffer_binding_size as u64).min(adapter_limits.max_buffer_size);
        Ok(GpuRenderer { device, queue, pipeline, adapter_info: adapter.get_info(), max_binding, source: None })
    }

    /// Name and backend of the GPU, e.g. "Apple M1 (Metal)".
    pub fn adapter_name(&self) -> String {
        format!("{} ({:?})", self.adapter_info.name, self.adapter_info.backend)
    }

    /// Largest image (in pixels) this GPU can render in one piece.
    pub fn max_pixels(&self) -> u64 {
        self.max_binding / 24 // the float output (6 × f32 per pixel) is the largest buffer
    }

    /// Uploads the linear source image. Kept on the GPU until replaced.
    pub fn set_source(&mut self, image: &LinearImage) -> Result<(), GpuError> {
        let pixels = image.width as u64 * image.height as u64;
        let max_pixels = self.max_binding / 16;
        if pixels > max_pixels {
            return Err(GpuError::TooLarge { pixels, max_pixels });
        }
        let buffer = self.device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("source"),
            contents: bytemuck::cast_slice(&image.data),
            usage: wgpu::BufferUsages::STORAGE,
        });
        self.source = Some(Source { width: image.width, height: image.height, buffer });
        Ok(())
    }

    /// Renders the uploaded source. `with_floats` also returns the float results (for tests).
    pub fn render(&self, p: &RenderParams, output_space: ColorSpace, with_floats: bool) -> Result<GpuOutput, GpuError> {
        let src = self.source.as_ref().ok_or(GpuError::NoSource)?;
        let (w, h) = (src.width, src.height);
        // Crop is not ported yet: the output is the source size.
        assert_eq!((p.out_width, p.out_height), (w, h), "render params were built for another image size");
        let pixels = w as u64 * h as u64;
        if with_floats && pixels > self.max_pixels() {
            return Err(GpuError::TooLarge { pixels, max_pixels: self.max_pixels() });
        }
        let start = Instant::now();
        let to_output = conversion_matrix(ColorSpace::Rec2020, output_space);
        let gp = GpuParams::new(p, &to_output, with_floats);
        let d = &self.device;
        let uniform = d.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("params"),
            contents: bytemuck::bytes_of(&gp),
            usage: wgpu::BufferUsages::UNIFORM,
        });
        debug_assert_eq!(p.tone_lut.len(), LUT_SIZE * 4);
        let lut = d.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("tone lut"),
            contents: bytemuck::cast_slice(&p.tone_lut),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let rgba_size = pixels * 4;
        let float_size = if with_floats { pixels * 24 } else { 16 };
        let storage = |label, size| {
            d.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC, mapped_at_creation: false })
        };
        let readback = |label, size| {
            d.create_buffer(&wgpu::BufferDescriptor { label: Some(label), size, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false })
        };
        let out_rgba = storage("rgba8", rgba_size);
        let out_f32 = storage("floats", float_size);
        let read_rgba = readback("rgba8 read", rgba_size);
        let read_f32 = if with_floats { Some(readback("floats read", float_size)) } else { None };

        let layout = self.pipeline.get_bind_group_layout(0);
        let bind = d.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("develop"),
            layout: &layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: uniform.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: src.buffer.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 2, resource: lut.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 3, resource: out_rgba.as_entire_binding() },
                wgpu::BindGroupEntry { binding: 4, resource: out_f32.as_entire_binding() },
            ],
        });
        let mut encoder = d.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some("develop") });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor { label: Some("develop"), timestamp_writes: None });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &bind, &[]);
            pass.dispatch_workgroups(w.div_ceil(16), h.div_ceil(16), 1);
        }
        encoder.copy_buffer_to_buffer(&out_rgba, 0, &read_rgba, 0, rgba_size);
        if let Some(rf) = &read_f32 {
            encoder.copy_buffer_to_buffer(&out_f32, 0, rf, 0, float_size);
        }
        self.queue.submit([encoder.finish()]);

        let (tx, rx) = mpsc::channel();
        let tx2 = tx.clone();
        read_rgba.slice(..).map_async(wgpu::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        let mut waits = 1;
        if let Some(rf) = &read_f32 {
            rf.slice(..).map_async(wgpu::MapMode::Read, move |r| {
                let _ = tx2.send(r);
            });
            waits += 1;
        }
        d.poll(wgpu::PollType::Wait { submission_index: None, timeout: None }).map_err(|e| GpuError::Readback(e.to_string()))?;
        for _ in 0..waits {
            rx.recv().map_err(|e| GpuError::Readback(e.to_string()))?.map_err(|e| GpuError::Readback(e.to_string()))?;
        }
        let compute_ms = start.elapsed().as_secs_f64() * 1e3;

        let read_start = Instant::now();
        let rgba8 = read_rgba.slice(..).get_mapped_range().map_err(|e| GpuError::Readback(e.to_string()))?.to_vec();
        let (mut encoded, mut output) = (Vec::new(), Vec::new());
        if let Some(rf) = &read_f32 {
            let view = rf.slice(..).get_mapped_range().map_err(|e| GpuError::Readback(e.to_string()))?;
            let floats: &[f32] = bytemuck::cast_slice(&view);
            encoded.reserve(pixels as usize * 3);
            output.reserve(pixels as usize * 3);
            for px in floats.chunks_exact(6) {
                encoded.extend_from_slice(&px[0..3]);
                output.extend_from_slice(&px[3..6]);
            }
        }
        let readback_ms = read_start.elapsed().as_secs_f64() * 1e3;
        Ok(GpuOutput { width: w, height: h, rgba8, encoded, output, timings: GpuTimings { compute_ms, readback_ms } })
    }
}
