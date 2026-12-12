import { unzlibSync } from "fflate";

/**
 * Minimal PNG decoder for tests: 8- or 16-bit RGB (colour type 2) or RGBA (6), no interlacing.
 * `bytes` are the unfiltered samples (16-bit ones big-endian).
 */
export function decodePng(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let at = 8;
  const idat: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let depth = 0;
  let colourType = 0;
  const types: string[] = [];
  while (at < png.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    types.push(type);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = png[at + 16];
      colourType = png[at + 17];
    }
    if (type === "IDAT") idat.push(data);
    at += 12 + len;
  }
  const raw = unzlibSync(new Uint8Array(idat.flatMap((d) => [...d])));
  const bpp = (colourType === 6 ? 4 : 3) * (depth / 8);
  const rowBytes = width * bpp;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const type = raw[y * (rowBytes + 1)];
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[y * (rowBytes + 1) + 1 + i];
      const a = i >= bpp ? out[y * rowBytes + i - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * rowBytes + i] : 0;
      const c = y > 0 && i >= bpp ? out[(y - 1) * rowBytes + i - bpp] : 0;
      let p = 0;
      if (type === 1) p = a;
      else if (type === 2) p = b;
      else if (type === 3) p = (a + b) >> 1;
      else if (type === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * rowBytes + i] = (x + p) & 0xff;
    }
  }
  return { width, height, depth, colourType, bytes: out, types };
}
