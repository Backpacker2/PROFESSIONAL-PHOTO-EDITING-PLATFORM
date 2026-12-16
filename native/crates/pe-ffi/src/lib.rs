//! The interface the Swift app uses (generated bindings via UniFFI).
//!
//! An [`Editor`] holds one opened photo: its preview stays on the GPU, and every
//! [`Editor::render`] call develops it with new slider values and returns RGBA8 pixels (sRGB) to
//! show. Everything runs locally.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use pe_develop::color::ColorSpace;
use pe_develop::cpu::render_cpu;
use pe_develop::gpu::GpuRenderer;
use pe_develop::params::{build_render_params, RenderContext};
use pe_develop::settings::DevelopSettings;
use pe_develop::LinearImage;
use pe_raw::{downscale, open_file, OpenOptions};

uniffi::setup_scaffolding!();

/// The sliders of the proof of concept, with the web app's ranges.
#[derive(Clone, Debug, Default, uniffi::Record)]
pub struct Adjustments {
    /// -100 … 100
    pub temperature: f64,
    /// -100 … 100
    pub tint: f64,
    /// -5 … 5 EV
    pub exposure: f64,
    /// -100 … 100 (all below)
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub whites: f64,
    pub blacks: f64,
    pub vibrance: f64,
    pub saturation: f64,
}

impl Adjustments {
    fn to_settings(&self) -> DevelopSettings {
        let mut s = DevelopSettings::default();
        s.white_balance.temperature = self.temperature;
        s.white_balance.tint = self.tint;
        s.light.exposure = self.exposure;
        s.light.contrast = self.contrast;
        s.light.highlights = self.highlights;
        s.light.shadows = self.shadows;
        s.light.whites = self.whites;
        s.light.blacks = self.blacks;
        s.color.vibrance = self.vibrance;
        s.color.saturation = self.saturation;
        s
    }
}

#[derive(Clone, Debug, uniffi::Record)]
pub struct PhotoSummary {
    pub width: u32,
    pub height: u32,
    pub preview_width: u32,
    pub preview_height: u32,
    pub is_raw: bool,
    /// "Canon EOS M50", empty when unknown.
    pub camera: String,
    pub decode_ms: f64,
    /// "Apple M1 (Metal)", or "CPU" when no GPU could be used.
    pub renderer: String,
}

#[derive(Clone, Debug, uniffi::Record)]
pub struct RenderedFrame {
    pub width: u32,
    pub height: u32,
    /// RGBA8, sRGB, row-major, 4 bytes per pixel.
    pub rgba: Vec<u8>,
    /// Whole call: parameters, GPU work and read-back.
    pub total_ms: f64,
    pub compute_ms: f64,
    pub readback_ms: f64,
}

#[derive(Debug, uniffi::Error)]
pub enum EditorError {
    Open { message: String },
    Render { message: String },
    NoPhoto,
}

impl std::fmt::Display for EditorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EditorError::Open { message } => write!(f, "cannot open the photo: {message}"),
            EditorError::Render { message } => write!(f, "cannot render: {message}"),
            EditorError::NoPhoto => write!(f, "no photo is open"),
        }
    }
}

impl std::error::Error for EditorError {}

struct State {
    gpu: Option<GpuRenderer>,
    gpu_error: Option<String>,
    preview: Option<LinearImage>,
    /// Render context of the preview (RAW or not, preview and original size).
    context: RenderContext,
}

#[derive(uniffi::Object)]
pub struct Editor {
    state: Mutex<State>,
}

#[uniffi::export]
impl Editor {
    /// Creates an editor and opens the GPU (falls back to the CPU renderer without one).
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        let (gpu, gpu_error) = match GpuRenderer::new() {
            Ok(g) => (Some(g), None),
            Err(e) => (None, Some(e.to_string())),
        };
        Arc::new(Editor { state: Mutex::new(State { gpu, gpu_error, preview: None, context: RenderContext::new(false, 1, 1) }) })
    }

    /// Opens a photo (RAW, JPEG, PNG, TIFF) and prepares a preview of at most `max_size` pixels
    /// on the long side.
    pub fn open(&self, path: String, max_size: u32) -> Result<PhotoSummary, EditorError> {
        let photo = open_file(Path::new(&path), OpenOptions::default()).map_err(|e| EditorError::Open { message: e.to_string() })?;
        let preview = downscale(&photo.image, max_size.max(64));
        let mut st = self.state.lock().unwrap();
        let mut renderer = "CPU".to_string();
        if let Some(gpu) = st.gpu.as_mut() {
            match gpu.set_source(&preview) {
                Ok(()) => renderer = gpu.adapter_name(),
                Err(e) => st.gpu_error = Some(e.to_string()),
            }
        }
        let camera = format!("{} {}", photo.info.make, photo.info.model).trim().to_string();
        let summary = PhotoSummary {
            width: photo.image.width,
            height: photo.image.height,
            preview_width: preview.width,
            preview_height: preview.height,
            is_raw: photo.is_raw,
            camera,
            decode_ms: photo.decode_ms,
            renderer,
        };
        st.context = RenderContext {
            full_width: photo.image.width,
            full_height: photo.image.height,
            ..RenderContext::new(photo.is_raw, preview.width, preview.height)
        };
        st.preview = Some(preview);
        Ok(summary)
    }

    /// Develops the preview with these slider values.
    pub fn render(&self, adjustments: Adjustments) -> Result<RenderedFrame, EditorError> {
        let start = Instant::now();
        let mut guard = self.state.lock().unwrap();
        let st = &mut *guard;
        let preview = st.preview.as_ref().ok_or(EditorError::NoPhoto)?;
        let params = build_render_params(&adjustments.to_settings(), &st.context);
        let gpu_ready = st.gpu.is_some() && st.gpu_error.is_none();
        if let (true, Some(gpu)) = (gpu_ready, st.gpu.as_mut()) {
            let out = gpu.render(&params, ColorSpace::Srgb, false).map_err(|e| EditorError::Render { message: e.to_string() })?;
            return Ok(RenderedFrame {
                width: out.width,
                height: out.height,
                rgba: out.rgba8,
                total_ms: start.elapsed().as_secs_f64() * 1e3,
                compute_ms: out.timings.compute_ms,
                readback_ms: out.timings.readback_ms,
            });
        }
        let t = Instant::now();
        let out = render_cpu(preview, &params, ColorSpace::Srgb);
        let compute_ms = t.elapsed().as_secs_f64() * 1e3;
        let rgba = out.output.chunks_exact(3).flat_map(|p| [(p[0] * 255.0).round() as u8, (p[1] * 255.0).round() as u8, (p[2] * 255.0).round() as u8, 255]).collect();
        Ok(RenderedFrame { width: out.width, height: out.height, rgba, total_ms: start.elapsed().as_secs_f64() * 1e3, compute_ms, readback_ms: 0.0 })
    }

    /// Why the GPU is not used, if it is not.
    pub fn gpu_problem(&self) -> Option<String> {
        self.state.lock().unwrap().gpu_error.clone()
    }
}

/// LibRaw's version, e.g. "0.21.3-Release".
#[uniffi::export]
pub fn libraw_version() -> String {
    pe_raw::libraw_version()
}
