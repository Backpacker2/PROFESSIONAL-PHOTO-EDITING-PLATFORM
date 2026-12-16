//! Minimal bindings to the vendored LibRaw (see README.md for the version and licence).
//!
//! Only the C API calls that pe-raw uses are declared, by hand. `libraw_data_t` stays opaque:
//! its layout depends on the platform, so options without a C setter and the photo metadata go
//! through two tiny helpers in `src/shim.cpp` that use plain C types only. The layouts that do
//! cross the boundary are asserted at compile time on both sides.

#![allow(non_camel_case_types)]

use std::ffi::{c_char, c_float, c_int, c_uint, c_ushort, c_void};
use std::marker::{PhantomData, PhantomPinned};

/// A LibRaw processor (opaque; created by `libraw_init`, freed by `libraw_close`).
#[repr(C)]
pub struct libraw_data_t {
    _private: [u8; 0],
    _not_send_sync_unpin: PhantomData<(*mut u8, PhantomPinned)>,
}

/// An image made by `libraw_dcraw_make_mem_image`; `data` holds `data_size` bytes.
#[repr(C)]
pub struct libraw_processed_image_t {
    /// `enum LibRaw_image_formats`; 2 = bitmap.
    pub kind: c_int,
    pub height: c_ushort,
    pub width: c_ushort,
    pub colors: c_ushort,
    pub bits: c_ushort,
    pub data_size: c_uint,
    pub data: [u8; 1],
}

/// Camera data of an opened file (`pe_libraw_photo_info` in shim.cpp); strings are NUL-terminated.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct pe_libraw_photo_info {
    pub make: [c_char; 64],
    pub model: [c_char; 64],
    pub iso_speed: c_float,
    pub shutter: c_float,
    pub aperture: c_float,
    pub focal_len: c_float,
}

const _: () = {
    use std::mem::{offset_of, size_of};
    assert!(size_of::<pe_libraw_photo_info>() == 144);
    assert!(size_of::<libraw_processed_image_t>() == 20);
    assert!(offset_of!(libraw_processed_image_t, data_size) == 12);
    assert!(offset_of!(libraw_processed_image_t, data) == 16);
};

/// `params.output_color` value for Rec.2020 primaries.
pub const OUTPUT_COLOR_REC2020: c_int = 8;
/// `params.user_qual` (demosaic) value for AHD.
pub const DEMOSAIC_AHD: c_int = 3;
/// `params.highlight` value for "blend".
pub const HIGHLIGHT_BLEND: c_int = 2;

extern "C" {
    pub fn libraw_init(flags: c_uint) -> *mut libraw_data_t;
    pub fn libraw_open_buffer(lr: *mut libraw_data_t, buffer: *const c_void, size: usize) -> c_int;
    pub fn libraw_unpack(lr: *mut libraw_data_t) -> c_int;
    pub fn libraw_dcraw_process(lr: *mut libraw_data_t) -> c_int;
    pub fn libraw_dcraw_make_mem_image(
        lr: *mut libraw_data_t,
        errc: *mut c_int,
    ) -> *mut libraw_processed_image_t;
    pub fn libraw_dcraw_clear_mem(image: *mut libraw_processed_image_t);
    pub fn libraw_close(lr: *mut libraw_data_t);

    pub fn libraw_strerror(errorcode: c_int) -> *const c_char;
    pub fn libraw_version() -> *const c_char;

    pub fn libraw_set_output_color(lr: *mut libraw_data_t, value: c_int);
    pub fn libraw_set_output_bps(lr: *mut libraw_data_t, value: c_int);
    pub fn libraw_set_gamma(lr: *mut libraw_data_t, index: c_int, value: c_float);
    pub fn libraw_set_no_auto_bright(lr: *mut libraw_data_t, value: c_int);
    pub fn libraw_set_highlight(lr: *mut libraw_data_t, value: c_int);
    pub fn libraw_set_demosaic(lr: *mut libraw_data_t, value: c_int);

    // src/shim.cpp
    pub fn pe_libraw_set_half_size(lr: *mut libraw_data_t, value: c_int);
    pub fn pe_libraw_set_use_camera_wb(lr: *mut libraw_data_t, value: c_int);
    pub fn pe_libraw_get_photo_info(lr: *const libraw_data_t, out: *mut pe_libraw_photo_info);
}
