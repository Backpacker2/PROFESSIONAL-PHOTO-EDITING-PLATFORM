/**
 * Histogram of an 8-bit RGBA image (what the user sees on screen). Luminance uses Rec.709
 * weights because the values are display-referred sRGB.
 */
export interface Histogram {
  red: Uint32Array;
  green: Uint32Array;
  blue: Uint32Array;
  luminance: Uint32Array;
  /** Fraction of pixels with any channel at 0 / 255. */
  shadowClipping: number;
  highlightClipping: number;
  pixels: number;
}

/** Every `step`-th pixel is counted, which keeps large images fast with no visible difference. */
export function computeHistogram(rgba: Uint8Array | Uint8ClampedArray, step = 1): Histogram {
  const red = new Uint32Array(256);
  const green = new Uint32Array(256);
  const blue = new Uint32Array(256);
  const luminance = new Uint32Array(256);
  let low = 0;
  let high = 0;
  let pixels = 0;
  const stride = Math.max(1, Math.floor(step)) * 4;
  for (let i = 0; i + 2 < rgba.length; i += stride) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    red[r]++;
    green[g]++;
    blue[b]++;
    luminance[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]++;
    if (r === 0 || g === 0 || b === 0) low++;
    if (r === 255 || g === 255 || b === 255) high++;
    pixels++;
  }
  return {
    red,
    green,
    blue,
    luminance,
    shadowClipping: pixels ? low / pixels : 0,
    highlightClipping: pixels ? high / pixels : 0,
    pixels,
  };
}
