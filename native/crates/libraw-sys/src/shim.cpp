// Small additions to LibRaw's C API, so Rust never needs the layout of LibRaw's large
// `libraw_data_t` struct (whose layout differs per platform: `long`, `time_t`, `FILE`, ...).
// Only plain C types cross the boundary; their layout is checked here and in src/lib.rs.

#include <cstddef>
#include <cstring>

#include "libraw/libraw.h"

extern "C" {

// Parameters that have no setter in LibRaw's C API.
void pe_libraw_set_half_size(libraw_data_t *lr, int value) { lr->params.half_size = value; }
void pe_libraw_set_use_camera_wb(libraw_data_t *lr, int value) { lr->params.use_camera_wb = value; }

// Camera data of the opened file. Keep in sync with `PhotoInfo` in src/lib.rs.
struct pe_libraw_photo_info {
  char make[64];
  char model[64];
  float iso_speed;
  float shutter;
  float aperture;
  float focal_len;
};

static void copy_c_string(char (&dest)[64], const char (&src)[64]) {
  std::memcpy(dest, src, sizeof dest);
  dest[sizeof dest - 1] = '\0';
}

void pe_libraw_get_photo_info(const libraw_data_t *lr, pe_libraw_photo_info *out) {
  copy_c_string(out->make, lr->idata.make);
  copy_c_string(out->model, lr->idata.model);
  out->iso_speed = lr->other.iso_speed;
  out->shutter = lr->other.shutter;
  out->aperture = lr->other.aperture;
  out->focal_len = lr->other.focal_len;
}

}  // extern "C"

// The Rust declarations in src/lib.rs assume exactly these layouts.
static_assert(sizeof(pe_libraw_photo_info) == 144, "pe_libraw_photo_info layout");
static_assert(sizeof(libraw_processed_image_t) == 20, "libraw_processed_image_t size");
static_assert(offsetof(libraw_processed_image_t, data_size) == 12, "libraw_processed_image_t.data_size");
static_assert(offsetof(libraw_processed_image_t, data) == 16, "libraw_processed_image_t.data");
