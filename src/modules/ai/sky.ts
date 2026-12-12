import { boxMean, greyOf, guidedFilter, refineRadius, REFINE_EPS, type RgbaImage } from "./refine";

/**
 * Sky estimate without a model: pixels that look like sky (blue, or bright and nearly grey),
 * are smooth, and connect to the top edge through such pixels. It finds clear blue and overcast
 * skies above a horizon; it misses sunset colours, night skies and sky seen only through gaps
 * that do not reach the top edge, and it can take a smooth blue wall or water that touches the
 * top edge for sky. The UI labels it "estimated" for that reason.
 */

/** Largest local brightness variation (mean absolute gradient, 0..1) still counted as smooth. */
export const SKY_MAX_TEXTURE = 0.025;

/** True when the colour can be sky: blue, or bright and nearly grey (clouds, overcast). */
export function skyColour(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max > 0 ? (max - min) / max : 0;
  const blue = b >= r + 0.04 && b >= g - 0.02 && max > 0.3;
  const grey = saturation < 0.16 && max > 0.55;
  return blue || grey;
}

/** Sky coverage (0..1) per pixel of `image`. */
export function skyMask(image: RgbaImage): Float32Array {
  const { width, height, data } = image;
  const n = width * height;
  const grey = greyOf(image);
  // Texture: mean absolute gradient around each pixel.
  const gradient = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const dx = x + 1 < width ? Math.abs(grey[i + 1] - grey[i]) : 0;
      const dy = y + 1 < height ? Math.abs(grey[i + width] - grey[i]) : 0;
      gradient[i] = dx + dy;
    }
  }
  const texture = boxMean(gradient, width, height, Math.max(1, Math.round(Math.max(width, height) * 0.003)));
  const candidate = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    candidate[i] = texture[i] <= SKY_MAX_TEXTURE && skyColour(data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255) ? 1 : 0;
  }
  // Flood fill from the candidates on the top row (4-connected).
  const sky = new Float32Array(n);
  const stack: number[] = [];
  for (let x = 0; x < width; x++) {
    if (candidate[x]) {
      sky[x] = 1;
      stack.push(x);
    }
  }
  while (stack.length > 0) {
    const i = stack.pop()!;
    const x = i % width;
    const visit = (j: number) => {
      if (candidate[j] && sky[j] === 0) {
        sky[j] = 1;
        stack.push(j);
      }
    };
    if (x > 0) visit(i - 1);
    if (x + 1 < width) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < n) visit(i + width);
  }
  // Soft edges that follow the photo (tree tops, roof lines).
  return guidedFilter(grey, sky, width, height, refineRadius(width, height), REFINE_EPS);
}
