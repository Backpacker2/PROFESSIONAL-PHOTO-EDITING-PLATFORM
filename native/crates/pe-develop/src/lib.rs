pub mod color;
pub mod cpu;
pub mod gpu;
pub mod curve;
pub mod params;
pub mod profiles;
pub mod settings;
pub mod tone_lut;

/// Linear working-space (Rec.2020) RGBA image, 4 floats per pixel, row-major.
#[derive(Clone, Debug)]
pub struct LinearImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<f32>,
}
