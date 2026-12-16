//! Opens photos as linear working-space (Rec.2020) images for the develop pipeline.
//!
//! RAW files go through LibRaw with the same settings as the web app's decoder
//! (src/modules/raw/rawDecoder.ts): camera white balance, demosaicing (AHD), output in linear
//! Rec.2020, 16 bits, no gamma, no auto-brightening, highlight mode "blend". Other files (JPEG,
//! PNG, TIFF) are decoded by the `image` crate and converted from sRGB.
//!
//! LibRaw is used under its CDDL-1.0 / LGPL-2.1 licence; see docs/LICENSES.md.

use std::ffi::CStr;
use std::mem::MaybeUninit;
use std::path::Path;
use std::time::Instant;

use pe_develop::color::{apply_mat3, conversion_matrix, decode, ColorSpace};
use pe_develop::LinearImage;
use libraw_sys as lr;

#[derive(Debug)]
pub enum OpenError {
    Io(std::io::Error),
    LibRaw { step: &'static str, code: i32, message: String },
    Image(String),
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OpenError::Io(e) => write!(f, "cannot read the file: {e}"),
            OpenError::LibRaw { step, code, message } => write!(f, "LibRaw {step} failed ({code}): {message}"),
            OpenError::Image(e) => write!(f, "cannot decode the image: {e}"),
        }
    }
}

impl std::error::Error for OpenError {}

/// Camera data of a photo, as far as the decoder knows it.
#[derive(Clone, Debug, Default)]
pub struct PhotoInfo {
    pub make: String,
    pub model: String,
    pub iso: f32,
    pub shutter: f32,
    pub aperture: f32,
    pub focal_length: f32,
}

#[derive(Clone, Debug)]
pub struct OpenedPhoto {
    pub image: LinearImage,
    pub is_raw: bool,
    pub info: PhotoInfo,
    /// Time spent decoding, in milliseconds.
    pub decode_ms: f64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct OpenOptions {
    /// RAW only: 2×2 binning instead of demosaicing (much faster, half the size).
    pub half_size: bool,
}

/// RAW extensions LibRaw is asked to decode; anything else goes to the image crate first.
const RAW_EXTENSIONS: [&str; 16] = ["cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "rw2", "orf", "pef", "dng", "srw", "3fr", "iiq"];

pub fn is_raw_path(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| RAW_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Opens a photo file.
pub fn open_file(path: &Path, options: OpenOptions) -> Result<OpenedPhoto, OpenError> {
    let bytes = std::fs::read(path).map_err(OpenError::Io)?;
    if is_raw_path(path) {
        decode_raw(&bytes, options)
    } else {
        decode_image(&bytes)
    }
}

/// LibRaw's version string, e.g. "0.23.0-Snapshot202611".
pub fn libraw_version() -> String {
    unsafe { CStr::from_ptr(lr::libraw_version()) }.to_string_lossy().into_owned()
}

fn c_string(chars: &[std::os::raw::c_char]) -> String {
    let bytes: Vec<u8> = chars.iter().take_while(|&&c| c != 0).map(|&c| c as u8).collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn libraw_error(step: &'static str, code: i32) -> OpenError {
    let message = unsafe { CStr::from_ptr(lr::libraw_strerror(code)) }.to_string_lossy().into_owned();
    OpenError::LibRaw { step, code, message }
}

/// Closes the LibRaw handle however decoding ends.
struct Handle(*mut lr::libraw_data_t);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe { lr::libraw_close(self.0) };
    }
}

/// Decodes RAW data to a linear Rec.2020 image.
pub fn decode_raw(bytes: &[u8], options: OpenOptions) -> Result<OpenedPhoto, OpenError> {
    let start = Instant::now();
    let raw = unsafe { lr::libraw_init(0) };
    if raw.is_null() {
        return Err(OpenError::LibRaw { step: "init", code: -1, message: "out of memory".into() });
    }
    let handle = Handle(raw);
    unsafe {
        let code = lr::libraw_open_buffer(handle.0, bytes.as_ptr().cast(), bytes.len());
        if code != 0 {
            return Err(libraw_error("open", code));
        }
        // Same settings as rawDecoder.ts.
        let p = handle.0;
        lr::pe_libraw_set_half_size(p, options.half_size as i32);
        lr::pe_libraw_set_use_camera_wb(p, 1);
        lr::libraw_set_output_color(p, lr::OUTPUT_COLOR_REC2020);
        lr::libraw_set_output_bps(p, 16);
        lr::libraw_set_gamma(p, 0, 1.0);
        lr::libraw_set_gamma(p, 1, 1.0);
        lr::libraw_set_no_auto_bright(p, 1);
        lr::libraw_set_highlight(p, lr::HIGHLIGHT_BLEND);
        lr::libraw_set_demosaic(p, lr::DEMOSAIC_AHD);
        let code = lr::libraw_unpack(handle.0);
        if code != 0 {
            return Err(libraw_error("unpack", code));
        }
        let code = lr::libraw_dcraw_process(handle.0);
        if code != 0 {
            return Err(libraw_error("process", code));
        }
        let mut err = 0;
        let mem = lr::libraw_dcraw_make_mem_image(handle.0, &mut err);
        if mem.is_null() {
            return Err(libraw_error("make_mem_image", err));
        }
        let m = &*mem;
        let (w, h, colors, bits) = (m.width as u32, m.height as u32, m.colors as usize, m.bits);
        let n = (w * h) as usize;
        let result = if bits != 16 || colors < 3 || (m.data_size as usize) < n * colors * 2 {
            Err(OpenError::LibRaw { step: "make_mem_image", code: -1, message: format!("unexpected output: {colors} colours, {bits} bits") })
        } else {
            // `data` is declared as one byte but holds `data_size` bytes: index it through the
            // raw pointer, not through the reference.
            let samples = std::slice::from_raw_parts(std::ptr::addr_of!((*mem).data).cast::<u16>(), n * colors);
            let mut data = Vec::with_capacity(n * 4);
            for px in samples.chunks_exact(colors) {
                data.extend_from_slice(&[px[0] as f32 / 65535.0, px[1] as f32 / 65535.0, px[2] as f32 / 65535.0, 1.0]);
            }
            Ok(data)
        };
        lr::libraw_dcraw_clear_mem(mem);
        let data = result?;
        let mut meta = MaybeUninit::<lr::pe_libraw_photo_info>::uninit();
        lr::pe_libraw_get_photo_info(handle.0, meta.as_mut_ptr());
        let meta = meta.assume_init();
        let info = PhotoInfo {
            make: c_string(&meta.make),
            model: c_string(&meta.model),
            iso: meta.iso_speed,
            shutter: meta.shutter,
            aperture: meta.aperture,
            focal_length: meta.focal_len,
        };
        Ok(OpenedPhoto {
            image: LinearImage { width: w, height: h, data },
            is_raw: true,
            info,
            decode_ms: start.elapsed().as_secs_f64() * 1e3,
        })
    }
}

/// Decodes a JPEG/PNG/TIFF file (assumed sRGB) to a linear Rec.2020 image.
pub fn decode_image(bytes: &[u8]) -> Result<OpenedPhoto, OpenError> {
    let start = Instant::now();
    let img = image::load_from_memory(bytes).map_err(|e| OpenError::Image(e.to_string()))?;
    let rgb = img.to_rgb16();
    let (w, h) = rgb.dimensions();
    let m = conversion_matrix(ColorSpace::Srgb, ColorSpace::Rec2020);
    // 16-bit lookup of the sRGB curve: much faster than a pow() per sample.
    let curve: Vec<f64> = (0..=65535u32).map(|v| decode(v as f64 / 65535.0)).collect();
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for px in rgb.pixels() {
        let l = apply_mat3(&m, [curve[px[0] as usize], curve[px[1] as usize], curve[px[2] as usize]]);
        data.extend_from_slice(&[l[0] as f32, l[1] as f32, l[2] as f32, 1.0]);
    }
    Ok(OpenedPhoto {
        image: LinearImage { width: w, height: h, data },
        is_raw: false,
        info: PhotoInfo::default(),
        decode_ms: start.elapsed().as_secs_f64() * 1e3,
    })
}

/// Downscales (box filter in linear light) so the long side is at most `max_side`.
pub fn downscale(image: &LinearImage, max_side: u32) -> LinearImage {
    let long = image.width.max(image.height);
    if long <= max_side {
        return image.clone();
    }
    let scale = max_side as f64 / long as f64;
    let w = ((image.width as f64 * scale).round() as u32).max(1);
    let h = ((image.height as f64 * scale).round() as u32).max(1);
    let mut data = vec![0f32; (w * h * 4) as usize];
    for y in 0..h {
        let y0 = (y as u64 * image.height as u64 / h as u64) as u32;
        let y1 = (((y + 1) as u64 * image.height as u64).div_ceil(h as u64) as u32).max(y0 + 1);
        for x in 0..w {
            let x0 = (x as u64 * image.width as u64 / w as u64) as u32;
            let x1 = (((x + 1) as u64 * image.width as u64).div_ceil(w as u64) as u32).max(x0 + 1);
            let mut sum = [0f64; 3];
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let i = ((sy * image.width + sx) * 4) as usize;
                    for (total, &v) in sum.iter_mut().zip(&image.data[i..i + 3]) {
                        *total += v as f64;
                    }
                }
            }
            let count = ((y1 - y0) * (x1 - x0)) as f64;
            let o = ((y * w + x) * 4) as usize;
            for (out, total) in data[o..o + 3].iter_mut().zip(sum) {
                *out = (total / count) as f32;
            }
            data[o + 3] = 1.0;
        }
    }
    LinearImage { width: w, height: h, data }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downscale_keeps_the_average() {
        let img = LinearImage { width: 4, height: 2, data: [0.0, 0.2, 0.4, 1.0].repeat(4).into_iter().chain([1.0, 0.0, 0.0, 1.0].repeat(4)).collect() };
        let small = downscale(&img, 2);
        assert_eq!((small.width, small.height), (2, 1));
        assert!((small.data[0] - 0.5).abs() < 1e-6 && (small.data[1] - 0.1).abs() < 1e-6);
    }

    #[test]
    fn reports_its_libraw_version() {
        assert!(libraw_version().starts_with("0."));
    }
}
