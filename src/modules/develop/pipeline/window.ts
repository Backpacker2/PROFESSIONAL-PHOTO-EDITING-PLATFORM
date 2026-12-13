import { darkChannelFactor } from "./cpuRenderer";
import { blurPlan, kernelRadius } from "./filters";
import { mapOutputToSource } from "./geometry";
import type { RenderParams } from "./params";

/**
 * Rendering part of the output at a time ("windows"): tiles of an export too large for one GPU
 * render, and the full-resolution detail Develop shows when zoomed in.
 *
 * A window renders the same pixels as the whole image would (the GPU passes count positions and
 * downsampling blocks from the image's corner, see u_origin in gl/shaders.ts), except near its
 * edges, where filters miss the neighbours outside it. So a window is rendered with a margin of
 * windowPadding(p) output pixels around it, which is then dropped. The source only needs the
 * part those padded output pixels sample (windowSourceRect).
 */

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Output pixels a blur of `sigma` (as the GPU runs it: downsampled, then a short kernel) reaches. */
function blurReach(sigma: number): number {
  const plan = blurPlan(sigma);
  // The block itself, the kernel on the downsampled plane, and one block of bilinear reading back.
  return plan.factor * (kernelRadius(plan.sigma) + 2);
}

/**
 * How far (in output pixels) a pixel's value depends on pixels around it, through every
 * neighbourhood filter the settings use, one after the other (a window's margin).
 */
export function windowPadding(p: RenderParams): number {
  let pad = 0;
  if (p.nrLuma > 0 || p.nrColor > 0) pad += p.nrRadius;
  if (p.dehaze > 0) pad += darkChannelFactor(p.outWidth, p.outHeight) * (1 + kernelRadius(1.5) + 2);
  pad += Math.max(p.clarity !== 0 ? blurReach(p.claritySigma) : 0, p.texture !== 0 ? blurReach(p.textureSigma) : 0);
  if (p.masks.some((m) => m.adjust.clarity !== 0)) pad += blurReach(p.claritySigma);
  pad += Math.max(
    p.glowAmount > 0 ? blurReach(p.glowSigma) : 0,
    p.halationAmount > 0 ? blurReach(p.halationSigma) : 0,
    p.softAmount > 0 ? blurReach(p.softSigma) : 0,
    p.tiltSigma > 0 ? blurReach(p.tiltSigma) : 0,
  );
  if (p.sharpenAmount > 0) pad += blurReach(p.sharpenSigma) + 1; // +1: the masking gradient
  if (p.bgMode !== 0) pad += Math.max(blurReach(p.bgEdgeSigma), p.bgMode === 3 ? blurReach(p.bgBlurSigma) : 0);
  return pad;
}

/** `rect` grown by `pad` on every side, kept within the output. */
export function padWindow(rect: PixelRect, pad: number, outWidth: number, outHeight: number): PixelRect {
  const x0 = Math.max(0, rect.x - pad);
  const y0 = Math.max(0, rect.y - pad);
  const x1 = Math.min(outWidth, rect.x + rect.width + pad);
  const y1 = Math.min(outHeight, rect.y + rect.height + pad);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The output split into tiles of at most `tile` × `tile` pixels, row by row. */
export function tileGrid(outWidth: number, outHeight: number, tile: number): PixelRect[] {
  const tiles: PixelRect[] = [];
  for (let y = 0; y < outHeight; y += tile) {
    for (let x = 0; x < outWidth; x += tile) tiles.push({ x, y, width: Math.min(tile, outWidth - x), height: Math.min(tile, outHeight - y) });
  }
  return tiles;
}

/**
 * The source pixels a window of output pixels reads (red, green and blue each, with the CA
 * shift), with a margin for bilinear reading, kept within the source. The geometry chain is
 * smooth, so sampling the window's edges densely and its inside on a coarser grid finds the
 * extent of what it reads.
 */
export function windowSourceRect(p: RenderParams, srcWidth: number, srcHeight: number, win: PixelRect): PixelRect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (ox: number, oy: number) => {
    const s = mapOutputToSource(p, srcWidth, srcHeight, ox, oy);
    x0 = Math.min(x0, s.rx, s.gx, s.bx);
    x1 = Math.max(x1, s.rx, s.gx, s.bx);
    y0 = Math.min(y0, s.ry, s.gy, s.by);
    y1 = Math.max(y1, s.ry, s.gy, s.by);
  };
  const steps = (start: number, size: number, step: number) => {
    const list: number[] = [];
    for (let v = start; v < start + size - 1; v += step) list.push(v);
    list.push(start + size - 1);
    return list;
  };
  const xsEdge = steps(win.x, win.width, 4);
  const ysEdge = steps(win.y, win.height, 4);
  for (const x of xsEdge) {
    add(x, win.y);
    add(x, win.y + win.height - 1);
  }
  for (const y of ysEdge) {
    add(win.x, y);
    add(win.x + win.width - 1, y);
  }
  for (const y of steps(win.y, win.height, 32)) for (const x of steps(win.x, win.width, 32)) add(x, y);

  const margin = 3; // bilinear neighbours and rounding
  const left = Math.max(0, Math.min(srcWidth - 1, Math.floor(x0) - margin));
  const top = Math.max(0, Math.min(srcHeight - 1, Math.floor(y0) - margin));
  const right = Math.min(srcWidth, Math.max(left + 1, Math.ceil(x1) + margin + 1));
  const bottom = Math.min(srcHeight, Math.max(top + 1, Math.ceil(y1) + margin + 1));
  return { x: left, y: top, width: right - left, height: bottom - top };
}
